/**
 * Reads a compiled take (#445, `docs/native-compiled-take.md`) for the
 * renderer. The compiled file and its meshes are the only scene input: nothing
 * is looked up elsewhere. What the renderer cannot show is listed in
 * `notShown`, so a picture never passes for more than it is.
 */
import { createHash } from 'node:crypto';
import { SOURCE_FRAME } from '../../shared/export/take-publication';
import { cameraOptics } from '../../shared/lens/film/optics';
import { aspectValue } from '../../shared/lens/film/schema';
import { rotate, sub, unrotate } from '../../shared/lens/geometry';
import { kelvinRgb, peakCandela } from '../../shared/lens/stage/light';
import { COMPILED_NATIVE_TAKE, COMPILED_NATIVE_TAKE_V2, type compileFrozenNativeTake } from '../../shared/native/frozen-take';
import { cueState, type ObjectCueState } from '../../shared/playback/scene-state';
import type { Score } from '../../shared/playback/score';
import { score48ToLegacy, versionedScoreSchema } from '../../shared/playback/score48';
import type { SceneObject } from '../../shared/scene';
import { canonicalJson } from './canonical';
import { COLOR_CONFIG, COLOR_CONFIG_DIGEST, srgbDecode } from './color';
import { modelFiles, sceneShapes, uploadMaterialId } from './scene-objects';
import { readUpload, type Upload } from './upload-mesh';
import { checkNumbers, fileEntry, TakeError, TAKE_ADAPTER, type MeshFile, type TextureFile, type TakeInstance, type TakeLight, type TakeManifest, type TakeMesh, type VerifiedTake, type Xyz } from './take-manifest';

type Compiled = Awaited<ReturnType<typeof compileFrozenNativeTake>>['compiled'];
export const COMPILED_BUNDLE = 'scenographist.compiled-take-bundle/0' as const;
/** The compiled file's own bytes, and each mesh it names by SHA-256. */
export interface CompiledBundle { contract: typeof COMPILED_BUNDLE; compiled: string /* base64 */; files: Record<string, string /* base64 */> }

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
export function encodeCompiledBundle(compiled: Uint8Array, files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const { definitions, scene, score } = JSON.parse(Buffer.from(compiled).toString('utf8')) as Compiled;
  const wanted = Array.from(new Set([...definitions.map(d => d.mesh.sha256), ...Array.from(modelFiles(scene?.objects ?? [])), ...(score ? [score.sha256] : [])]));
  const missing = wanted.find(hash => !files.has(hash));
  if (missing) throw new TakeError('missing', `File ${missing} is missing`, missing);
  return Buffer.from(canonicalJson({
    contract: COMPILED_BUNDLE, compiled: Buffer.from(compiled).toString('base64'),
    files: Object.fromEntries(wanted.map(hash => [hash, Buffer.from(files.get(hash)!).toString('base64')])),
  } satisfies CompiledBundle));
}

/** The grey the native meshes carry themselves, for a part with no material of its own. */
const PLAIN = 'unassigned';
/** A mount for the parts of an instance. It has no triangles. */
const MOUNT = 'mount';
const NEAR_M = 0.05;
const xyz = ([x, y, z]: number[]): Xyz => ({ x, y, z });
const hexLinear = (hex: string) => [1, 3, 5].map(i => srgbDecode(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];

/** One mesh for each feature, in definition space and metres, from the GLB that `writeNativeGlb` writes. */
function featureMeshes(glb: Uint8Array): Map<string, MeshFile> {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength), jsonBytes = view.getUint32(12, true), bin = 20 + jsonBytes + 8;
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a || view.getUint32(bin - 4, true) !== 0x004e4942) throw new Error('not a GLB with one binary chunk');
  const json = JSON.parse(Buffer.from(glb.subarray(20, 20 + jsonBytes)).toString('utf8')) as {
    nodes: { mesh?: number; translation?: number[]; extras: { featureId?: string } }[];
    meshes: { primitives: { attributes: Record<string, number>; indices: number }[] }[];
    accessors: { bufferView: number; componentType: number; count: number; type: string }[]; bufferViews: { byteOffset: number }[];
  };
  const values = (index: number): number[] => {
    const a = json.accessors[index], at = bin + json.bufferViews[a.bufferView].byteOffset, n = a.count * ({ SCALAR: 1, VEC2: 2, VEC3: 3 } as Record<string, number>)[a.type];
    const [step, get] = a.componentType === 5126 ? [4, view.getFloat32] as const : a.componentType === 5125 ? [4, view.getUint32] as const : a.componentType === 5123 ? [2, view.getUint16] as const : [0, null] as const;
    if (!get) throw new Error(`number type ${a.componentType} is not read`);
    return Array.from({ length: n }, (_, i) => get.call(view, at + i * step, true));
  };
  const out = new Map<string, MeshFile>();
  for (const node of json.nodes) if (node.mesh !== undefined) {
    const { primitives } = json.meshes[node.mesh], shift = node.translation ?? [0, 0, 0];
    if (primitives.length !== 1 || !node.extras.featureId) throw new Error('a part needs one surface and a feature ID');
    const { attributes, indices } = primitives[0];
    out.set(node.extras.featureId, { units: 'metres', positions: values(attributes.POSITION).map((v, i) => v + shift[i % 3]), uvs: values(attributes.TEXCOORD_0), indices: values(indices) });
  }
  return out;
}

export function readCompiledTake(bundle: CompiledBundle, expectedDigest: string): VerifiedTake {
  const bytes = Buffer.from(bundle.compiled, 'base64'), digest = sha(bytes);
  if (digest !== expectedDigest) throw new TakeError('digest', `Compiled take digest ${digest.slice(0, 12)} does not match the pinned ${String(expectedDigest).slice(0, 12)}`);
  const c = JSON.parse(bytes.toString('utf8')) as Compiled;
  if (c.contract !== (c.scene ? COMPILED_NATIVE_TAKE_V2 : COMPILED_NATIVE_TAKE)) throw new TakeError('digest', 'Unknown compiled take contract');
  if (canonicalJson(c.frame) !== canonicalJson(SOURCE_FRAME)) throw new TakeError('frame', 'Take is not in the scene frame (metres, +Y up, right-handed, XYZ degrees)');

  const files = new Map<string, Uint8Array>();
  const parts = new Map<string, Map<string, MeshFile>>();
  for (const { id, mesh } of c.definitions) {
    const b64 = bundle.files?.[mesh.sha256];
    if (b64 === undefined) throw new TakeError('missing', `The mesh of ${id} is missing`, id);
    const data = Buffer.from(b64, 'base64');
    if (data.length !== mesh.byteLength || sha(data) !== mesh.sha256) throw new TakeError('file', `The mesh of ${id} does not match its frozen length and SHA-256`, id);
    files.set(mesh.sha256, data);
    try { parts.set(id, featureMeshes(data)); } catch (e) { throw new TakeError('file', `The mesh of ${id} cannot be read: ${(e as Error).message}`, id); }
  }

  // Uploaded and generated models, checked against their frozen length and SHA-256 before anything is read.
  const uploads = new Map<string, Upload | string>();
  for (const hash of Array.from(modelFiles(c.scene?.objects ?? []))) {
    const entry = c.scene!.files.find(f => f.sha256 === hash), b64 = bundle.files?.[hash];
    if (!entry || b64 === undefined) throw new TakeError('missing', `The model file ${hash} is missing`, hash);
    const data = Buffer.from(b64, 'base64');
    if (data.length !== entry.byteLength || sha(data) !== hash) throw new TakeError('file', `The model file ${hash} does not match its frozen length and SHA-256`, hash);
    files.set(hash, data);
    let upload: Upload;
    try { upload = readUpload(data); } catch (e) { uploads.set(hash, (e as Error).message); continue; }
    for (const [image, t] of Array.from(upload.textures)) if (entry.textures.find(x => x.image === image)?.sha256 !== t.sha256) throw new TakeError('file', `Texture ${image} of the model file ${hash} is not the frozen one`, hash);
    uploads.set(hash, upload);
  }
  const score = c.score ? readScore(c.score, bundle, files) : null;
  const at = (state: ReadonlyMap<string, ObjectCueState> | null): VerifiedTake => sceneAt(c, digest, { files, parts, uploads, score }, state);
  if (!score) return at(null);
  const known = cuedObjects(c), ids = new Set(known.map(o => o.id));
  // The cue rules pass over a target that the take does not hold, so its cue is named here.
  const away = new Map(score.tracks.flatMap(t => ['object', 'light', 'camera'].includes(t.target.kind) && !ids.has(t.target.id) ? [[t.id, t.target.id]] : []));
  const missing = score.cues.flatMap(cue => {
    const targets = Array.from(new Set(cue.changes.flatMap(change => away.get(change.trackId) ?? [])));
    return targets.length ? [{ id: cue.id, reason: `it changes ${targets.join(', ')}, which this take does not hold` }] : [];
  });
  return { ...at(null), playback: { score, at: values => { const now = at(cueState(known, values)); return { ...now, notShown: [...(now.notShown ?? []), ...missing] }; } } };
}

type FrozenScore = NonNullable<Compiled['score']>;
/** The score file, checked against the take, in the engine's ticks. */
function readScore(entry: FrozenScore, bundle: CompiledBundle, files: Map<string, Uint8Array>): Score {
  const b64 = bundle.files?.[entry.sha256];
  if (b64 === undefined) throw new TakeError('missing', `The score file ${entry.sha256} is missing`, 'score');
  const data = Buffer.from(b64, 'base64');
  if (sha(data) !== entry.sha256) throw new TakeError('file', 'The score does not match its frozen SHA-256', 'score');
  let raw: unknown;
  try { raw = JSON.parse(data.toString('utf8')); } catch { raw = null; }
  const parsed = versionedScoreSchema.safeParse(raw);
  if (!parsed.success || parsed.data.version !== entry.version) throw new TakeError('file', 'The score cannot be read, or is not of its frozen version', 'score');
  files.set(entry.sha256, data);
  return parsed.data.version === 2 ? score48ToLegacy(parsed.data) : parsed.data;
}
/** Everything a cue can name or carry along, in the form the cue rules read. A lamp goes with the bar it hangs on. */
const cuedObjects = (c: Compiled) => [
  ...(c.scene?.objects ?? []), ...(c.cameraLighting?.cameras ?? []).map(o => ({ ...o, kind: 'camera', parentId: null })),
  ...(c.cameraLighting?.fixtures ?? []).map(o => ({ ...o, kind: 'fixture', parentId: null, params: o.lighting })), ...(c.cameraLighting?.positions ?? []).map(o => ({ ...o, kind: 'lighting_position', parentId: null })),
] as unknown as SceneObject[];

interface Read { files: Map<string, Uint8Array>; parts: Map<string, Map<string, MeshFile>>; uploads: Map<string, Upload | string>; score: Score | null }
/** The take as saved, or as its cues have it at one moment. */
function sceneAt(c: Compiled, digest: string, { files, parts, uploads, score }: Read, state: ReadonlyMap<string, ObjectCueState> | null): VerifiedTake {
  const now = <T extends { id: string; visible: boolean; position: Xyz; rotation: Xyz }>(o: T): T => { const s = state?.get(o.id); return s ? { ...o, visible: s.visible, position: s.position, rotation: s.rotation } : o; };
  const meshes = new Map<string, MeshFile>([[MOUNT, { units: 'metres', positions: [], uvs: [], indices: [] }]]);
  const textures = new Map<string, TextureFile>(), textureId = (hash: string, image: number) => `${hash}#image${image}`;
  const version = c.source.sceneRevision, notShown: { id: string; reason: string }[] = [];
  // The native parts and the other objects list the materials they use from the one palette.
  const palette = new Map(c.materials.map(m => [m.id, m]));
  for (const m of c.scene?.materials ?? []) {
    const same = palette.get(m.id);
    if (same && canonicalJson(same) !== canonicalJson(m)) throw new TakeError('reference', `The material ${m.id} has two meanings in this take`, m.id);
    palette.set(m.id, m);
  }
  const used = Array.from(palette.values());
  const materials: TakeManifest['materials'] = [{ id: PLAIN, version, baseColorLinear: [0.6, 0.6, 0.6] }, ...used.map(m => ({ id: m.id, version, baseColorLinear: hexLinear(m.color) }))];
  if (palette.has(PLAIN)) throw new TakeError('reference', `The material ID ${PLAIN} is reserved`, PLAIN);
  for (const m of used) if (m.metalness > 0) notShown.push({ id: m.id, reason: 'metal is drawn as a matt colour' });

  const instances: TakeInstance[] = [];
  for (const i of c.instances) {
    const own = { rotation_deg: xyz([0, 0, 0]), position_m: xyz([0, 0, 0]), scale: xyz([1, 1, 1]) };
    instances.push({ id: i.id, name: i.id, meshId: MOUNT, parentId: i.parentId, position_m: xyz(i.position), rotation_deg: xyz(i.rotation), scale: own.scale, materialId: PLAIN });
    for (const p of i.parts) {
      const mesh = parts.get(i.definitionId!)?.get(p.featureId), meshId = p.featureId;
      if (!mesh) throw new TakeError('missing', `${i.id} has no mesh for its part ${p.featureId}`, i.id);
      meshes.set(meshId, mesh);
      const material = p.materialOverride ?? PLAIN;
      if (!materials.some(m => m.id === material)) throw new TakeError('reference', `${i.id} uses unknown material ${material}`, material);
      instances.push({ id: `${i.id}/${p.featureId}`, name: p.name, meshId, parentId: i.id, ...own, materialId: material });
    }
  }
  const shapes = sceneShapes((c.scene?.objects ?? []).map(now), id => palette.has(id) ? id : null, PLAIN, uploads), standIns = new Map<string, TakeMesh>();
  for (const hash of Array.from(shapes.drawn)) {
    const upload = uploads.get(hash) as Upload, name = uploadMaterialId(hash);
    for (const [image, t] of Array.from(upload.textures)) textures.set(textureId(hash, image), t);
    for (const m of Array.from(upload.materials.values())) materials.push({ id: name(m.index), version, baseColorLinear: m.baseColorLinear, ...(m.unlit ? { unlit: true } : {}),
      ...(m.texture ? { texture: { file: textureId(hash, m.texture.image), version, wrap: m.texture.wrap } } : {}) });
  }
  for (const { mesh, data } of shapes.meshes) {
    if (meshes.has(mesh.id)) throw new TakeError('reference', `Two parts of the take have the same ID ${mesh.id}`, mesh.id);
    meshes.set(mesh.id, data);
    if (mesh.fidelity === 'proxy') standIns.set(mesh.id, mesh);
  }
  instances.push(...shapes.instances);
  notShown.push(...shapes.notShown);
  const known = new Set(instances.map(i => i.id));
  if (known.size !== instances.length) throw new TakeError('reference', 'Two parts of the take have the same ID');
  for (const i of instances) if (i.parentId !== null && !known.has(i.parentId)) throw new TakeError('reference', `${i.id} has unknown parent ${i.parentId}`, i.parentId);

  // Cameras look down their own -Z with +Y up; the field of view is that of the framed part of the sensor.
  const cameras = (c.cameraLighting?.cameras ?? []).map(now).map(({ id, name, position, rotation, optics }) => {
    const forward = rotate({ x: 0, y: 0, z: -1 }, rotation);
    return { id, name, revision: version, position_m: position, target_m: { x: position.x + forward.x, y: position.y + forward.y, z: position.z + forward.z },
      up: rotate({ x: 0, y: 1, z: 0 }, rotation), verticalFovDeg: cameraOptics(optics).vertical, aspect: aspectValue[optics.aspect], near_m: NEAR_M };
  });
  const lights: TakeLight[] = [];
  for (const saved of c.cameraLighting?.fixtures ?? []) {
    const { id, position, rotation, visible, lighting: l } = now(saved);
    if (!visible) continue;
    // A lamp that a cue moves or turns takes its aim with it, as in Studio.
    const own = sub(l.focus, saved.position), aim = state?.has(id) ? rotate(unrotate(own, saved.rotation), rotation) : own;
    const candela = peakCandela(l), far = Math.hypot(aim.x, aim.y, aim.z);
    if (candela === null) { notShown.push({ id, reason: 'its light output is not known' }); continue; }
    if (!(far > 0)) { notShown.push({ id, reason: 'it is aimed at its own position' }); continue; }
    if (l.gobo) notShown.push({ id, reason: 'its gobo is not drawn' });
    const white = l.colourTemperature === undefined ? [1, 1, 1] : kelvinRgb(l.colourTemperature), filter = hexLinear(l.colour);
    lights.push({ id, revision: version, kind: 'point', position_m: position, colorLinear: filter.map((v, k) => v * white[k]) as [number, number, number], intensityCd: candela * (l.level ?? 1) * (state?.get(id)?.level ?? 1),
      beam: { direction: { x: aim.x / far, y: aim.y / far, z: aim.z / far }, beamAngle: l.beamAngle, ...(l.fieldAngle === undefined ? {} : { fieldAngle: l.fieldAngle }) } });
  }
  if (score && !state) notShown.push({ id: 'score', reason: 'cues are not applied: this is the scene before any cue' });
  if (score && state) for (const cue of score.cues) if (cue.trigger.type === 'zone-entry') notShown.push({ id: cue.id, reason: 'it waits for a visitor to enter a zone, so it does not fire' });

  const manifest: TakeManifest = {
    contract: TAKE_ADAPTER,
    source: { projectId: c.source.projectId, sceneId: c.source.sceneId, takeId: c.source.takeId, sceneRevision: version },
    frame: SOURCE_FRAME, color: { configDigest: COLOR_CONFIG_DIGEST, display: COLOR_CONFIG.display, view: COLOR_CONFIG.view },
    meshes: Array.from(meshes.keys(), id => standIns.get(id) ?? { id, file: id, fidelity: 'exact' as const }), materials, instances, cameras, lights,
    ...(score ? { manualCues: score.cues.flatMap(cue => cue.trigger.type === 'manual' ? [{ id: cue.id, tick: cue.trigger.at }] : []) } : {}),
    files: Array.from(files, ([hash, data]) => fileEntry(hash, hash === c.score?.sha256 ? 'application/json' : 'model/gltf-binary', data)),
  };
  checkNumbers(manifest, meshes);
  return { manifest, digest, files, meshes, textures, frozenTakeDigest: c.takeDigest, notShown };
}
