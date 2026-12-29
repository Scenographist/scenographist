/**
 * Local adapter for S05's immutable take manifest (A1, #374), read-only.
 *
 * A1 is not published: no PR, branch or comment. This adapter carries only
 * what the still and shot recipes read, using A1's proposed payload where the
 * issue names it: SOURCE_FRAME, source.sceneRevision, instance IDs, parent
 * transforms, geometry source and fidelity, material/texture bindings,
 * camera and light definitions, and a file list with media type, byte length
 * and SHA-256. The contract string says it is a local adapter. It is not a
 * proposal for A1. `readTake` also reads the published compiled take (#445),
 * through `compiled-take.ts`, and gives both in this one form.
 */
import { createHash } from 'node:crypto';
import { SOURCE_FRAME } from '../../shared/export/take-publication';
import type { TrackValue } from '../../shared/playback/engine';
import type { Score } from '../../shared/playback/score';
import { canonicalJson } from './canonical';
import { COLOR_CONFIG_DIGEST } from './color';
import { COMPILED_BUNDLE, readCompiledTake, type CompiledBundle } from './compiled-take';

export const TAKE_ADAPTER = 'local-adapter:a1-take-manifest/0' as const;
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

export type Xyz = { x: number; y: number; z: number };
export interface TakeFile { path: string; mediaType: string; bytes: number; sha256: string }
export interface TakeMesh {
  id: string;
  file: string;
  /** exact: authored or native geometry. proxy: a stand-in, usable only in a preview the designer approved. */
  fidelity: 'exact' | 'proxy';
}
export type TextureWrap = 'clamp' | 'repeat' | 'mirror';
export interface TakeMaterial {
  id: string;
  version: number;
  /** Scene-linear Rec.709 albedo, 0..1. */
  baseColorLinear: [number, number, number];
  /** Unlit materials emit their colour (and texture) unchanged: used for colour patches. */
  unlit?: boolean;
  texture?: { file: string; version: number; /** Across and down, outside 0..1. Held at the edge when absent. */ wrap?: [TextureWrap, TextureWrap] };
}
export interface TakeInstance {
  id: string;
  name: string;
  meshId: string;
  parentId: string | null;
  /** Parent-relative, in SOURCE_FRAME. */
  position_m: Xyz;
  rotation_deg: Xyz;
  scale: Xyz;
  materialId: string;
  /** The scene object's kind (deck, truss, screen …), for segmentation. Takes frozen before this field have none. */
  kind?: string;
}
export interface TakeCamera { id: string; revision: number; name: string; position_m: Xyz; target_m: Xyz; verticalFovDeg: number; near_m: number; /** Which way is up in the picture; world up when absent. */ up?: Xyz; /** Width over height the lens settings are for. */ aspect?: number }
export interface TakeLight { id: string; revision: number; kind: 'point'; position_m: Xyz; colorLinear: [number, number, number]; /** On the axis, when it has a beam. */ intensityCd: number; /** Unit direction, and full angles at half and a tenth of the peak. Without one it shines all round. */ beam?: { direction: Xyz; beamAngle: number; fieldAngle?: number } }
/**
 * Score extension point (A1 reserves "optional score/stem references"; the
 * score itself is T1's). Only what a shot reads: keyed linear tracks on
 * instance positions and light intensity, and manual cue ticks that hold.
 */
export interface TakeTrack { id: string; target: { kind: 'instance' | 'light'; id: string }; param: 'position.x' | 'position.y' | 'position.z' | 'intensityCd'; curve: 'linear'; keys: { tick: number; value: number }[] }
export interface TakeManualCue { id: string; tick: number }
export interface TakeManifest {
  contract: typeof TAKE_ADAPTER;
  source: { projectId: string; sceneId: string; takeId: string; takeNumber?: number; sceneRevision: number };
  frame: typeof SOURCE_FRAME;
  color: { configDigest: string; display: string; view: string };
  meshes: TakeMesh[];
  materials: TakeMaterial[];
  instances: TakeInstance[];
  cameras: TakeCamera[];
  lights: TakeLight[];
  files: TakeFile[];
  tracks?: TakeTrack[];
  manualCues?: TakeManualCue[];
}
/** A mesh file: indexed triangles with per-vertex UVs, in the units it declares. */
export interface MeshFile { units: 'metres' | 'millimetres'; positions: number[]; uvs: number[]; indices: number[]; /** A material ID for each triangle, in place of the instance's: an uploaded model has its own. */ faceMaterials?: string[] }
/** A texture file: 8-bit sRGB-encoded RGB, row-major from the top-left. */
export interface TextureFile { width: number; height: number; rgb: ArrayLike<number> }

export class TakeError extends Error {
  constructor(readonly code: 'digest' | 'frame' | 'file' | 'missing' | 'reference' | 'proxy' | 'camera' | 'color' | 'number', message: string, readonly assetId?: string) { super(message); this.name = 'TakeError'; }
}

const byId = <T extends { id: string }>(xs: T[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
/** Unordered collections are sorted by identity before hashing, so equal takes have equal digests. */
export function normalizeManifest(m: TakeManifest): TakeManifest {
  return { ...m, ...(m.tracks ? { tracks: byId(m.tracks) } : {}), ...(m.manualCues ? { manualCues: byId(m.manualCues) } : {}), meshes: byId(m.meshes), materials: byId(m.materials), instances: byId(m.instances), cameras: byId(m.cameras), lights: byId(m.lights), files: [...m.files].sort((a, b) => (a.path < b.path ? -1 : 1)) };
}
export const manifestDigest = (m: TakeManifest) => sha(canonicalJson(normalizeManifest(m)));

/** A frozen take as transported to a node: the manifest and the bytes it lists. */
export interface TakeBundle { manifest: TakeManifest; files: Record<string, string /* base64 */> }
export const encodeBundle = (b: TakeBundle) => Buffer.from(canonicalJson(b));

export interface VerifiedTake { manifest: TakeManifest; digest: string; files: Map<string, Uint8Array>; meshes: Map<string, MeshFile>; textures: Map<string, TextureFile>;
  /** From a compiled take only: the frozen take it was derived from, and what the renderer leaves out. */
  frozenTakeDigest?: string; notShown?: { id: string; reason: string }[];
  /** From a compiled take with a score: the score, and the whole scene as its tracks have it. */
  playback?: { score: Score; at: (values: readonly TrackValue[]) => VerifiedTake } }

const finite = (...n: unknown[]) => n.every(Number.isFinite), notNegative = (n: unknown[]) => n.every(x => Number.isFinite(x) && (x as number) >= 0);
const point = (p: Xyz) => finite(p?.x, p?.y, p?.z);
/** Numbers no renderer can use. They would give a blank or negative image that looks like a finished one. */
export function checkNumbers(m: TakeManifest, meshes: Map<string, MeshFile>) {
  const need = (ok: boolean, id: string, what: string) => { if (!ok) throw new TakeError('number', `${id}: ${what}`, id); };
  for (const c of m.cameras) {
    need(point(c.position_m) && point(c.target_m) && ['x', 'y', 'z'].some(k => c.position_m[k as keyof Xyz] !== c.target_m[k as keyof Xyz]), c.id, 'the camera needs a position and a different target');
    need(finite(c.verticalFovDeg) && c.verticalFovDeg > 0 && c.verticalFovDeg < 180, c.id, 'the field of view must be between 0° and 180°');
    need(finite(c.near_m) && c.near_m > 0, c.id, 'the near plane must be more than 0 m away');
  }
  for (const l of m.lights) need(point(l.position_m) && notNegative([l.intensityCd, ...l.colorLinear]), l.id, 'the light needs a position, and an intensity and colour of 0 or more');
  for (const x of m.materials) need(notNegative(x.baseColorLinear), x.id, 'the colour must be 0 or more');
  for (const i of m.instances) need(point(i.position_m) && point(i.rotation_deg) && point(i.scale), i.id, 'the position, rotation and scale must be numbers');
  for (const t of m.tracks ?? []) need(t.keys.every(k => finite(k.value) && (t.param !== 'intensityCd' || k.value >= 0)), t.id, 'every key needs a usable value');
  for (const [id, d] of Array.from(meshes)) {
    const corners = d.positions.length / 3;
    need(Number.isInteger(corners) && d.positions.every(Number.isFinite) && d.uvs.every(Number.isFinite), id, 'every vertex needs three numbers');
    need(d.indices.length % 3 === 0 && d.indices.every(i => Number.isInteger(i) && i >= 0 && i < corners), id, 'every triangle needs three existing corners');
  }
}

/**
 * Verifies a take before anything is prepared: the manifest digest against the
 * one the job pinned, the frame, every file's length and SHA-256, every
 * cross-reference and every number. Missing or corrupt required inputs name the affected asset.
 */
export function readTake(bundleBytes: Uint8Array, expectedDigest: string): VerifiedTake {
  const bundle = JSON.parse(Buffer.from(bundleBytes).toString('utf8')) as TakeBundle | CompiledBundle;
  if ('contract' in bundle && bundle.contract === COMPILED_BUNDLE) return readCompiledTake(bundle, expectedDigest);
  const m = (bundle as TakeBundle).manifest;
  if (m?.contract !== TAKE_ADAPTER) throw new TakeError('digest', 'Unknown take manifest contract');
  const digest = manifestDigest(m);
  if (digest !== expectedDigest) throw new TakeError('digest', `Take manifest digest ${digest.slice(0, 12)} does not match the frozen take ${expectedDigest.slice(0, 12)}`);
  if (canonicalJson(m.frame) !== canonicalJson(SOURCE_FRAME)) throw new TakeError('frame', 'Take is not in the scene frame (metres, +Y up, right-handed, XYZ degrees)');
  if (m.color.configDigest !== COLOR_CONFIG_DIGEST) throw new TakeError('color', `Take pins colour configuration ${m.color.configDigest.slice(0, 12)}, this renderer has ${COLOR_CONFIG_DIGEST.slice(0, 12)}`);
  const files = new Map<string, Uint8Array>();
  for (const f of m.files) {
    const b64 = bundle.files?.[f.path];
    if (b64 === undefined) throw new TakeError('missing', `Required file ${f.path} is missing`, f.path);
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length !== f.bytes || sha(bytes) !== f.sha256) throw new TakeError('file', `File ${f.path} does not match its frozen length and SHA-256`, f.path);
    files.set(f.path, bytes);
  }
  const listed = new Set(m.files.map(f => f.path));
  const meshes = new Map<string, MeshFile>(), textures = new Map<string, TextureFile>();
  for (const mesh of m.meshes) {
    if (!listed.has(mesh.file)) throw new TakeError('missing', `Mesh ${mesh.id} refers to ${mesh.file}, which the take does not contain`, mesh.id);
    const data = JSON.parse(Buffer.from(files.get(mesh.file)!).toString('utf8')) as MeshFile;
    if (data.indices.length === 0 || data.positions.length === 0) throw new TakeError('missing', `Mesh ${mesh.id} is empty`, mesh.id);
    meshes.set(mesh.id, data);
  }
  for (const mat of m.materials) if (mat.texture) {
    if (!listed.has(mat.texture.file)) throw new TakeError('missing', `Texture for material ${mat.id} is missing`, mat.id);
    textures.set(mat.texture.file, JSON.parse(Buffer.from(files.get(mat.texture.file)!).toString('utf8')) as TextureFile);
  }
  const meshIds = new Set(m.meshes.map(x => x.id)), matIds = new Set(m.materials.map(x => x.id)), instIds = new Set(m.instances.map(x => x.id));
  for (const i of m.instances) {
    if (!meshIds.has(i.meshId)) throw new TakeError('missing', `Instance ${i.id} refers to mesh ${i.meshId}, which the take does not contain`, i.meshId);
    if (!matIds.has(i.materialId)) throw new TakeError('reference', `Instance ${i.id} refers to unknown material ${i.materialId}`, i.materialId);
    if (i.parentId !== null && !instIds.has(i.parentId)) throw new TakeError('reference', `Instance ${i.id} has unknown parent ${i.parentId}`, i.parentId);
  }
  for (const i of m.instances) if (i.kind !== undefined && !(typeof i.kind === 'string' && /^[\x21-\x7e]{1,100}$/.test(i.kind))) throw new TakeError('reference', `Instance ${i.id} has an unusable kind`, i.id);
  for (const t of m.tracks ?? []) {
    const known = t.target.kind === 'instance' ? instIds.has(t.target.id) : m.lights.some(l => l.id === t.target.id);
    if (!known) throw new TakeError('reference', `Track ${t.id} targets unknown ${t.target.kind} ${t.target.id}`, t.target.id);
    if (!t.keys.length || t.keys.some((k, i) => !Number.isSafeInteger(k.tick) || k.tick < 0 || (i > 0 && k.tick <= t.keys[i - 1].tick))) throw new TakeError('reference', `Track ${t.id} keys must have increasing whole ticks`, t.id);
  }
  checkNumbers(m, meshes);
  return { manifest: m, digest, files, meshes, textures };
}

export const fileEntry = (path: string, mediaType: string, bytes: Uint8Array): TakeFile => ({ path, mediaType, bytes: bytes.length, sha256: sha(bytes) });
