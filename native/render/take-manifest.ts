/**
 * A frozen take as the renderer holds it in memory: what a compiled take
 * (#445) says once `compiled-take.ts` has checked and read it. This is not a
 * file format. The compiled file is the only scene input.
 */
import type { TrackValue } from '../../shared/playback/engine';
import type { Score } from '../../shared/playback/score';
import { COMPILED_BUNDLE, readCompiledTake, type CompiledBundle } from './compiled-take';

export type Xyz = { x: number; y: number; z: number };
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
  /** The scene object's kind (deck, truss, screen …), for segmentation. A native part has none. */
  kind?: string;
}
export interface TakeCamera { id: string; revision: number; name: string; position_m: Xyz; target_m: Xyz; verticalFovDeg: number; near_m: number; /** Which way is up in the picture; world up when absent. */ up?: Xyz; /** Width over height the lens settings are for. */ aspect?: number }
export interface TakeLight { id: string; revision: number; kind: 'point'; position_m: Xyz; colorLinear: [number, number, number]; /** On the axis, when it has a beam. */ intensityCd: number; /** Unit direction, and full angles at half and a tenth of the peak. Without one it shines all round. */ beam?: { direction: Xyz; beamAngle: number; fieldAngle?: number } }
/** A cue that holds the score until its Go, in ticks of project time. */
export interface TakeManualCue { id: string; tick: number }
export interface TakeManifest {
  source: { projectId: string; sceneId: string; takeId: string; takeNumber?: number; sceneRevision: number };
  meshes: TakeMesh[];
  materials: TakeMaterial[];
  instances: TakeInstance[];
  cameras: TakeCamera[];
  lights: TakeLight[];
  manualCues?: TakeManualCue[];
}
/** Indexed triangles with per-vertex UVs, in metres. */
export interface MeshFile { positions: number[]; uvs: number[]; indices: number[]; /** A material ID for each triangle, in place of the instance's: an uploaded model has its own. */ faceMaterials?: string[] }
/** A texture: 8-bit sRGB-encoded RGB, row-major from the top-left. */
export interface TextureFile { width: number; height: number; rgb: ArrayLike<number> }

export class TakeError extends Error {
  constructor(readonly code: 'digest' | 'frame' | 'file' | 'missing' | 'reference' | 'proxy' | 'camera' | 'number', message: string, readonly assetId?: string) { super(message); this.name = 'TakeError'; }
}

export interface VerifiedTake { manifest: TakeManifest; digest: string; files: Map<string, Uint8Array>; meshes: Map<string, MeshFile>; textures: Map<string, TextureFile>;
  /** The frozen take it was derived from, and what the renderer leaves out. */
  frozenTakeDigest: string; notShown: { id: string; reason: string }[];
  /** From a take with a score: the score, and the whole scene as its tracks have it. */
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
  for (const [id, d] of Array.from(meshes)) {
    const corners = d.positions.length / 3;
    need(Number.isInteger(corners) && d.positions.every(Number.isFinite) && d.uvs.every(Number.isFinite), id, 'every vertex needs three numbers');
    need(d.indices.length % 3 === 0 && d.indices.every(i => Number.isInteger(i) && i >= 0 && i < corners), id, 'every triangle needs three existing corners');
  }
}

/**
 * Verifies a take before anything is prepared: the compiled file against the
 * digest the job pinned, every file it names, every reference and every number.
 * Missing or corrupt required inputs name the affected asset.
 */
export function readTake(bundleBytes: Uint8Array, expectedDigest: string): VerifiedTake {
  const bundle = JSON.parse(Buffer.from(bundleBytes).toString('utf8')) as CompiledBundle;
  if (bundle?.contract !== COMPILED_BUNDLE) throw new TakeError('digest', 'This is not a compiled take');
  return readCompiledTake(bundle, expectedDigest);
}
