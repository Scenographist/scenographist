/**
 * Generative finish of a still (#1166): an image model redraws the reference
 * still at low strength, held to the scene by its depth, normals and object
 * kinds. The result is a picture of the design, not a physical render, and the
 * file and its metadata say so.
 *
 * The recipe decides what is asked, checked and recorded. The model sits behind
 * `FinishBackend`. None is installed: the only one that exists is a fake for
 * the tests, and what it makes is labelled a test picture.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical';
import { RENDERER } from './engine';
import { checkLayout, type LayoutCheck } from './layout-check';
import { dot } from './math';
import { geometryPasses, type GeometryPasses } from './passes';
import { encodePng, inspectPng } from './png';
import { cameraBasis, type CameraParams } from './raster';
import { renderStill, type StillMetadata, type StillRequest } from './still';

export const FINISH_RECIPE = { id: 'finish.image', version: '1', device: 'gpu', enforcedLimits: true, runtime: 'node', inputs: ['take'], outputs: ['finish', 'finish-meta'] } as const;
export const FINISH_LABEL = 'Generative finish, not a physical render';
export const FIXTURE_LABEL = 'Test picture from a fake model';
/** Above this the model may ignore the still. Provisional: no real model has been run. */
export const MAX_STRENGTH = 0.5;

/** One set of weights, by the digest of its file manifest. */
export interface ModelRef { id: string; revision: string; digest: string }
export interface FinishRequest extends Omit<StillRequest, 'approvedProxies' | 'frameIndex'> {
  model: ModelRef;
  /** Applied in this order. */
  adapters?: (ModelRef & { weight: number })[];
  prompt: string;
  negativePrompt?: string;
  /** How far the model may leave the still: above 0, at most MAX_STRENGTH. */
  strength: number;
  steps: number;
  guidance: number;
  /** How strongly each pass holds the picture, 0 to 2. */
  controls: { depth: number; normal: number; segmentation: number };
}

/** What the model gets. All of it comes from the frozen take. */
export interface Conditioning {
  width: number; height: number;
  /** The reference still, display sRGB. */
  base: Uint8Array;
  /** 1 at the nearest surface, towards 0 with distance, 0 where there is nothing. */
  nearness: Float32Array;
  /** As the camera sees it: right, up, towards the camera. 0, 0, 0 where there is nothing. */
  normal: Float32Array;
  /** 0 is nothing, n is kinds[n - 1]. A model's own colours for kinds belong to its backend. */
  kind: Uint32Array;
  kinds: string[];
}
export interface FinishBackend {
  readonly name: string; readonly version: string;
  /** `fixture` never ran a model. */
  readonly evidence: 'fixture' | 'model';
  /** What is really loaded. It must be what the job names. */
  readonly model: ModelRef; readonly adapters: readonly ModelRef[];
  run(c: Conditioning, r: FinishRequest): Promise<{ width: number; height: number; rgb: Uint8Array; peakMemoryBytes: number | null }>;
}

export interface FinishMetadata {
  kind: 'generated-finish';
  label: string;
  evidence: 'fixture' | 'model';
  backend: { name: string; version: string };
  model: ModelRef;
  adapters: (ModelRef & { weight: number })[];
  /** Digests, because the text belongs to the job. */
  prompt: { sha256: string; negativeSha256: string | null };
  settings: { seed: number; steps: number; guidance: number; strength: number; controls: FinishRequest['controls'] };
  take: StillMetadata['take']; camera: StillMetadata['camera'];
  profile: StillMetadata['profile']; width: number; height: number;
  base: { sha256: string; binding: string; renderer: StillMetadata['renderer'] };
  conditioning: { nearness: string; normal: string; kind: string; kinds: string[] };
  layout: Pick<LayoutCheck, 'schema' | 'status' | 'limits' | 'seenShare' | 'skipped'>;
  elapsedMs: { base: number; passes: number; model: number; check: number };
  peakMemoryBytes: number | null;
  output: { mediaType: 'image/png'; bytes: number; sha256: string };
  /** SHA-256 of everything above except the times and memory. */
  binding: string;
}

export class FinishError extends Error {
  constructor(public readonly code: 'request' | 'model' | 'view' | 'output' | 'layout', message: string) { super(message); this.name = 'FinishError'; }
}

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const bytesOf = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const round = (ms: number) => Math.round(ms * 10) / 10;

const KEYS = ['takeDigest', 'cameraId', 'cameraRevision', 'profile', 'width', 'height', 'samples', 'seed', 'model', 'adapters', 'prompt', 'negativePrompt', 'strength', 'steps', 'guidance', 'controls'];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[], where: string) => {
  const extra = Object.keys(v).find(k => !keys.includes(k));
  if (extra) throw new FinishError('request', `Unknown ${where} ${JSON.stringify(extra).slice(0, 60)}`);
};
function number(v: unknown, name: string, min: number, max: number, whole = false) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (whole && !Number.isInteger(v))) throw new FinishError('request', `${name} must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}`);
}
function reference(v: unknown, name: string, extra: string[] = []) {
  if (!isObject(v)) throw new FinishError('request', `${name} is missing`);
  only(v, ['id', 'revision', 'digest', ...extra], `${name} field`);
  if (![v.id, v.revision].every(x => typeof x === 'string' && /^[\w./-]{1,120}$/.test(x)) || typeof v.digest !== 'string' || !/^[0-9a-f]{64}$/.test(v.digest)) throw new FinishError('request', `${name} needs an id, a revision and a SHA-256 digest`);
}
/** Everything that can be refused before the take is read. The still's own fields are checked by the still recipe. */
export function validateFinish(input: unknown): FinishRequest {
  if (!isObject(input)) throw new FinishError('request', 'The job has no parameters');
  only(input, KEYS, 'parameter');
  if (typeof input.takeDigest !== 'string' || typeof input.cameraId !== 'string' || typeof input.profile !== 'string') throw new FinishError('request', 'The job needs a take, a camera and a profile');
  number(input.seed, 'seed', 0, 2 ** 32 - 1, true);
  reference(input.model, 'model');
  const adapters = input.adapters ?? [];
  if (!Array.isArray(adapters) || adapters.length > 4) throw new FinishError('request', 'adapters must be a list of at most 4');
  adapters.forEach((a, i) => { reference(a, `adapter ${i + 1}`, ['weight']); number(a.weight, `adapter ${i + 1} weight`, 0, 2); });
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 4000) throw new FinishError('request', 'prompt must be text of at most 4000 characters');
  if (input.negativePrompt !== undefined && (typeof input.negativePrompt !== 'string' || input.negativePrompt.length > 4000)) throw new FinishError('request', 'negativePrompt must be text of at most 4000 characters');
  number(input.strength, 'strength', 0.01, MAX_STRENGTH);
  number(input.steps, 'steps', 1, 100, true);
  number(input.guidance, 'guidance', 0, 30);
  if (!isObject(input.controls)) throw new FinishError('request', 'controls are missing');
  only(input.controls, ['depth', 'normal', 'segmentation'], 'control');
  for (const k of ['depth', 'normal', 'segmentation'] as const) number(input.controls[k], `controls.${k}`, 0, 2);
  // With no pass at all, nothing would hold the picture to the scene.
  if (!Object.values(input.controls).some(v => (v as number) > 0)) throw new FinishError('request', 'At least one control must be above 0');
  return input as unknown as FinishRequest;
}

export function conditioningOf(base: Uint8Array, g: GeometryPasses, camera: CameraParams): Conditioning {
  const n = g.width * g.height, nearness = new Float32Array(n), normal = new Float32Array(n * 3), { r, u, f } = cameraBasis(camera);
  let nearest = Infinity;
  for (const d of g.depth) if (d < nearest) nearest = d;
  for (let p = 0; p < n; p++) {
    if (!g.object[p]) continue;
    nearness[p] = nearest / g.depth[p];
    const v: [number, number, number] = [g.normal[p * 3], g.normal[p * 3 + 1], g.normal[p * 3 + 2]];
    normal.set([dot(v, r), dot(v, u), -dot(v, f)], p * 3);
  }
  return { width: g.width, height: g.height, base, nearness, normal, kind: g.kind, kinds: g.kinds };
}

const sameModel = (a: ModelRef, b: ModelRef) => a.id === b.id && a.revision === b.revision && a.digest === b.digest;
const nameOf = (m: ModelRef) => `${m.id}@${m.revision} (${m.digest.slice(0, 12)})`;
export const finishBinding = (m: Omit<FinishMetadata, 'binding'> & { binding?: string }) => {
  const { elapsedMs: _times, peakMemoryBytes: _memory, binding: _own, ...rest } = m;
  return sha(canonicalJson(rest));
};
const contrast = (rgb: Uint8Array) => {
  let min = 255, max = 0;
  for (const v of rgb) { if (v < min) min = v; if (v > max) max = v; }
  return max - min;
};

export async function finishStill(bundle: Uint8Array, input: unknown, backend: FinishBackend | null, engineDigest: string): Promise<{ png: Uint8Array; metadata: FinishMetadata }> {
  const r = validateFinish(input), adapters = r.adapters ?? [];
  if (!backend) throw new FinishError('model', 'No image model is installed on this machine');
  if (!sameModel(backend.model, r.model)) throw new FinishError('model', `The job names ${nameOf(r.model)}, this machine has ${nameOf(backend.model)}`);
  if (adapters.length !== backend.adapters.length || adapters.some((a, i) => !sameModel(a, backend.adapters[i]))) throw new FinishError('model', 'The adapters on this machine are not the ones the job names');

  const t0 = performance.now();
  const still = renderStill(bundle, { takeDigest: r.takeDigest, cameraId: r.cameraId, cameraRevision: r.cameraRevision, profile: r.profile, width: r.width, height: r.height, samples: r.samples, seed: r.seed }, engineDigest);
  const { width, height } = still.metadata, base = inspectPng(still.png).rgb;
  const t1 = performance.now();
  const passes = geometryPasses(still.scene, still.camera, { width, height }), c = conditioningOf(base, passes, still.camera);
  // If the still itself does not pass, the check could not judge the finished picture. Find out before the model runs.
  const before = checkLayout(passes, { width, height, rgb: base });
  if (before.status !== 'kept') throw new FinishError('view', `The layout cannot be checked in this view: ${before.reasons.join('; ') || 'no outline is large enough'}`);
  const conditioning = { nearness: sha(bytesOf(c.nearness)), normal: sha(bytesOf(c.normal)), kind: sha(bytesOf(c.kind)), kinds: [...c.kinds] };
  const t2 = performance.now();
  // Copies, so that a backend that writes to its input changes neither the record nor the check.
  const made = await backend.run({ ...c, base: base.slice(), nearness: c.nearness.slice(), normal: c.normal.slice(), kind: c.kind.slice(), kinds: [...c.kinds] }, structuredClone(r));
  const t3 = performance.now();
  if (made.width !== width || made.height !== height || made.rgb.length !== width * height * 3) throw new FinishError('output', `The model returned ${made.width}×${made.height}, not ${width}×${height}`);
  if (contrast(made.rgb) < 16) throw new FinishError('output', 'The model returned a blank picture');
  const layout = checkLayout(passes, made);
  if (layout.status !== 'kept') throw new FinishError('layout', `The picture does not keep the layout: ${layout.reasons.slice(0, 4).join('; ')}`);
  const t4 = performance.now();

  const label = backend.evidence === 'model' ? FINISH_LABEL : FIXTURE_LABEL;
  const png = encodePng(made.rgb, width, height, {
    'scenographist:label': label, 'scenographist:take': `${still.metadata.take.takeId} ${still.metadata.take.takeDigest}`, 'scenographist:camera': `${still.camera.id}@${still.camera.revision}`,
    'scenographist:model': `${r.model.id}@${r.model.revision} ${r.model.digest}`, 'scenographist:base': still.metadata.output.sha256,
  });
  const recorded: Omit<FinishMetadata, 'binding'> = {
    kind: 'generated-finish', label, evidence: backend.evidence, backend: { name: backend.name, version: backend.version },
    model: { ...r.model }, adapters: adapters.map(a => ({ ...a })),
    prompt: { sha256: sha(r.prompt), negativeSha256: r.negativePrompt ? sha(r.negativePrompt) : null },
    settings: { seed: r.seed, steps: r.steps, guidance: r.guidance, strength: r.strength, controls: { ...r.controls } },
    take: still.metadata.take, camera: still.metadata.camera, profile: still.metadata.profile, width, height,
    base: { sha256: still.metadata.output.sha256, binding: still.metadata.binding, renderer: { ...RENDERER, engineDigest } },
    conditioning, layout: { schema: layout.schema, status: layout.status, limits: layout.limits, seenShare: layout.seenShare, skipped: layout.skipped },
    elapsedMs: { base: round(t1 - t0), passes: round(t2 - t1), model: round(t3 - t2), check: round(t4 - t3) }, peakMemoryBytes: made.peakMemoryBytes,
    output: { mediaType: 'image/png', bytes: png.length, sha256: sha(png) },
  };
  return { png, metadata: { ...recorded, binding: finishBinding(recorded) } };
}

/** What a receiver can check without the model: the file is the recorded one, whole, and says what it is. */
export function verifyFinish(png: Uint8Array, m: FinishMetadata): string[] {
  let info: ReturnType<typeof inspectPng>;
  try { info = inspectPng(png); } catch (e) { return [`Image does not decode: ${(e as Error).message}`]; }
  const problems: string[] = [];
  if (info.width !== m.width || info.height !== m.height) problems.push('Image size does not match the metadata');
  if (png.length !== m.output.bytes || sha(png) !== m.output.sha256) problems.push('Image bytes do not match the recorded checksum');
  if (finishBinding(m) !== m.binding) problems.push('The metadata was changed');
  if (m.kind !== 'generated-finish' || m.label !== (m.evidence === 'model' ? FINISH_LABEL : FIXTURE_LABEL) || info.text['scenographist:label'] !== m.label) problems.push('The picture does not say how it was made');
  if (m.layout.status !== 'kept') problems.push('The layout was not confirmed');
  return problems;
}
