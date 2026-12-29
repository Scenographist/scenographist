/**
 * Reference still (#391): verify the frozen take, resolve one camera at its
 * frozen revision, rasterize, apply the pinned view transform once and write
 * a PNG whose metadata binds it to take, camera and renderer.
 *
 * Evidence class is always "cpu-fixture". GPU acceptance is recorded apart.
 */
import { createHash } from 'node:crypto';
import os from 'node:os';
import { canonicalJson } from './canonical';
import { COLOR_CONFIG, COLOR_CONFIG_DIGEST, toDisplay } from './color';
import { RENDERER } from './engine';
import type { Vec3 } from './math';
import { encodePng, inspectPng } from './png';
import { resolveProfile, type ProfileName } from './profiles';
import { rasterize, type CameraParams, type RasterResult } from './raster';
import { resolveScene, type ResolvedScene } from './scene';
import { readTake, TakeError, type VerifiedTake } from './take-manifest';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

export interface StillRequest {
  takeDigest: string;
  cameraId: string;
  /** When given, the camera must still be at this frozen revision. */
  cameraRevision?: number;
  profile: ProfileName | string;
  width?: number; height?: number; samples?: number;
  seed: number;
  /** Proxy meshes the designer explicitly approved for a preview. */
  approvedProxies?: string[];
  frameIndex?: number;
  /** Multiplies the light before the display transform; 1 when absent. Stage lights need far less than 1. */
  exposure?: number;
}

export interface StillMetadata {
  kind: 'still';
  evidence: 'cpu-fixture';
  renderer: { name: string; version: string; engineDigest: string };
  backend: { kind: 'cpu-reference'; platform: string; arch: string; runtime: string; cpu: string };
  /** For a compiled take, `takeDigest` is the compiled file's and `frozenTakeDigest` the take's it came from. */
  take: { takeId: string; takeDigest: string; sceneRevision: number; frozenTakeDigest?: string };
  camera: { id: string; revision: number };
  lights: { id: string; revision: number }[];
  materials: { id: string; version: number }[];
  frameIndex: number;
  profile: ProfileName;
  width: number; height: number; samples: number; seed: number;
  color: { configDigest: string; working: string; display: string; view: string };
  proxies: string[];
  exposure?: number;
  /** What the take holds and this renderer leaves out, with the reason. */
  notShown?: { id: string; reason: string }[];
  elapsedMs: { verify: number; prepare: number; raster: number; encode: number; total: number };
  output: { mediaType: 'image/png'; bytes: number; sha256: string };
  /** SHA-256 of the canonical {take, camera, frame, output} tuple: the checksum binding the image to its take and camera. */
  binding: string;
}

export function cameraOf(take: VerifiedTake, id: string, revision?: number): CameraParams {
  const c = take.manifest.cameras.find(x => x.id === id);
  if (!c) throw new TakeError('camera', `Camera ${id} is not in take ${take.manifest.source.takeId}`, id);
  if (revision !== undefined && c.revision !== revision) throw new TakeError('camera', `Camera ${id} is at revision ${c.revision} in this take, not ${revision}`, id);
  const v = (p: { x: number; y: number; z: number }): Vec3 => [p.x, p.y, p.z];
  return { id: c.id, revision: c.revision, position: v(c.position_m), target: v(c.target_m), verticalFovDeg: c.verticalFovDeg, near: c.near_m, ...(c.up ? { up: v(c.up) } : {}), ...(c.aspect ? { aspect: c.aspect } : {}) };
}
/** A camera with lens settings frames one shape of picture. Another shape would show more or less than it does. */
export function checkAspect(c: CameraParams, width: number, height: number) {
  if (c.aspect && Math.abs(width / c.aspect - height) > 1) throw new TakeError('camera', `Camera ${c.id} frames ${c.aspect.toFixed(2)}:1. At ${width} wide the picture must be ${Math.round(width / c.aspect)} high, not ${height}`, c.id);
}

export const bindingOf = (m: Pick<StillMetadata, 'take' | 'camera' | 'frameIndex' | 'output'>) =>
  sha(canonicalJson({ take: m.take, camera: m.camera, frameIndex: m.frameIndex, output: { sha256: m.output.sha256, bytes: m.output.bytes } }));

export interface StillResult { png: Uint8Array; metadata: StillMetadata; raster: RasterResult; scene: ResolvedScene; camera: CameraParams }

export function renderStill(bundle: Uint8Array, req: StillRequest, engineDigest: string, prepared?: { take: VerifiedTake; scene: ResolvedScene }): StillResult {
  const t0 = performance.now();
  // Size and samples are validated before the take is read or any buffer is allocated.
  const size = resolveProfile({ profile: req.profile, width: req.width, height: req.height, samples: req.samples });
  const take = prepared?.take ?? readTake(bundle, req.takeDigest);
  const t1 = performance.now();
  const camera = cameraOf(take, req.cameraId, req.cameraRevision);
  checkAspect(camera, size.width, size.height);
  const exposure = req.exposure ?? 1;
  if (!(Number.isFinite(exposure) && exposure > 0)) throw new TakeError('number', 'The exposure must be more than 0');
  const allowProxies = size.profile === 'preview' ? req.approvedProxies ?? [] : [];
  const scene = prepared?.scene ?? resolveScene(take, { allowProxies });
  if (size.profile === 'final' && scene.instances.some(i => i.proxy)) throw new TakeError('proxy', 'A final still cannot use proxy geometry');
  const t2 = performance.now();
  const raster = rasterize(scene, camera, { width: size.width, height: size.height, samples: size.samples, seed: req.seed, exposure });
  const t3 = performance.now();
  const frameIndex = req.frameIndex ?? 0;
  const m = take.manifest;
  // Only deterministic fields go into the file, so equal inputs give equal bytes.
  const png = encodePng(toDisplay(raster.linear, size.width, size.height), size.width, size.height, {
    'scenographist:take': `${m.source.takeId} ${take.digest}`, 'scenographist:camera': `${camera.id}@${camera.revision}`,
    'scenographist:frame': String(frameIndex), 'scenographist:renderer': `${RENDERER.name}@${RENDERER.version} ${engineDigest}`,
    'scenographist:color': `${COLOR_CONFIG.display}/${COLOR_CONFIG.view} ${COLOR_CONFIG_DIGEST}`,
    ...(req.exposure === undefined ? {} : { 'scenographist:exposure': String(exposure) }),
  });
  const t4 = performance.now();
  const ms = (x: number) => Math.round(x * 10) / 10;
  const base = {
    take: { takeId: m.source.takeId, takeDigest: take.digest, sceneRevision: m.source.sceneRevision, ...(take.frozenTakeDigest ? { frozenTakeDigest: take.frozenTakeDigest } : {}) },
    camera: { id: camera.id, revision: camera.revision }, frameIndex,
    output: { mediaType: 'image/png' as const, bytes: png.length, sha256: sha(png) },
  };
  const metadata: StillMetadata = {
    kind: 'still', evidence: 'cpu-fixture',
    renderer: { ...RENDERER, engineDigest },
    backend: { kind: 'cpu-reference', platform: process.platform, arch: process.arch, runtime: `node ${process.versions.node}`, cpu: os.cpus()[0]?.model ?? 'unavailable' },
    ...base,
    lights: scene.lights.map(l => ({ id: l.id, revision: l.revision })),
    materials: scene.materials.map(x => ({ id: x.id, version: x.version })),
    profile: size.profile, width: size.width, height: size.height, samples: size.samples, seed: req.seed,
    color: { configDigest: COLOR_CONFIG_DIGEST, working: COLOR_CONFIG.working, display: COLOR_CONFIG.display, view: COLOR_CONFIG.view },
    proxies: scene.instances.filter(i => i.proxy).map(i => i.id),
    ...(req.exposure === undefined ? {} : { exposure }), ...(take.notShown?.length ? { notShown: take.notShown } : {}),
    elapsedMs: { verify: ms(t1 - t0), prepare: ms(t2 - t1), raster: ms(t3 - t2), encode: ms(t4 - t3), total: ms(t4 - t0) },
    binding: bindingOf(base),
  };
  return { png, metadata, raster, scene, camera };
}

/** A final still must decode completely, match its metadata and not be blank. */
export function verifyStill(png: Uint8Array, metadata: StillMetadata): string[] {
  const problems: string[] = [];
  let info: ReturnType<typeof inspectPng>;
  try { info = inspectPng(png); } catch (e) { return [`Image does not decode: ${(e as Error).message}`]; }
  if (info.width !== metadata.width || info.height !== metadata.height) problems.push(`Image is ${info.width}×${info.height}, metadata says ${metadata.width}×${metadata.height}`);
  if (png.length !== metadata.output.bytes || sha(png) !== metadata.output.sha256) problems.push('Image bytes do not match the recorded checksum');
  if (bindingOf(metadata) !== metadata.binding) problems.push('Take/camera binding does not match');
  let min = 255, max = 0;
  for (let i = 0; i < info.rgb.length; i++) { const v = info.rgb[i]; if (v < min) min = v; if (v > max) max = v; }
  if (max - min < 16) problems.push('Image is blank (no visible contrast)');
  return problems;
}
