/**
 * Render backend selection for #391, without a GPU renderer yet.
 *
 * This module is the seam a real accelerated backend plugs into. It lists the
 * kernels the scene subset needs, keeps device probing injectable and apart
 * from scene parsing, records requested vs observed backend, labels a fallback
 * as CPU, and refuses metadata that would claim device execution for a CPU
 * render. This build contains no GPU renderer, so a GPU can never be
 * "selected" here, even when a probe reports a device.
 */
import { deviceNameKind, type DeviceNameKind } from '../../shared/device-class';
import type { CameraParams } from './raster';
import { cameraBasis } from './raster';
import { dot, type Vec3 } from './math';
import { PROFILES } from './profiles';
import type { ResolvedScene } from './scene';
import type { StillMetadata } from './still';
import { readTake, type VerifiedTake } from './take-manifest';

/** #391 task 51: every operation the CPU reference performs on the current scene subset. A GPU backend must implement each one. */
export const KERNELS = [
  { id: 'world-to-view', cpu: 'raster.ts rasterize: view = (d·r, d·u, d·f), d = p − camera', parity: 'exact in float64; see projection error bound for float32' },
  { id: 'near-clip', cpu: 'raster.ts clipNear: polygon clip against depth ≥ near, attributes interpolated linearly', parity: 'same plane; GPUs clip in clip space' },
  { id: 'perspective-project', cpu: 'px = ((x/z)/(tan(fov/2)·aspect) + 1)/2·W, py = (1 − (y/z)/tan(fov/2))/2·H', parity: 'matches viewProjection() below' },
  { id: 'coverage', cpu: 'edge functions, inclusive (b ≥ 0) at each sample offset', parity: 'GPU top-left fill rule differs on shared edges: bounded by the edge-band comparison metric' },
  { id: 'depth-test', cpu: 'stores 1/z, keeps strictly greater', parity: 'compare float32 stored depth; equal depth retains the earlier draw' },
  { id: 'perspective-correct-interpolation', cpu: 'k_i = b_i·w_i / Σ b·w for uv and world position', parity: 'hardware interpolation is perspective-correct by default' },
  { id: 'texture-nearest', cpu: 'floor(u·W), floor(v·H), clamped; texels decoded sRGB→linear once', parity: 'sampler must be nearest, no mipmaps, and clamp unless the material binding names a wrap' },
  { id: 'lambert-point-lights', cpu: 'albedo·(ambient 0.08 + Σ I·cos/d²/π)·exposure, two-sided normal, unlit bypass', parity: 'per-pixel, not per-vertex' },
  { id: 'proxy-hatch', cpu: 'checker overlay on proxy instances (preview only)', parity: 'screen-space, 6 px period' },
  { id: 'sample-accumulate', cpu: 'n×n stratified offsets jittered by mulberry32(seed), arithmetic mean in linear', parity: 'same offsets must be supplied; no hardware MSAA' },
  { id: 'id-pass', cpu: 'instance id at pixel centre (0.5, 0.5)', parity: 'integer target' },
  { id: 'display-encode', cpu: 'COLOR_CONFIG sRGB / Standard, displayByte = round(encode(linear)·255)', parity: 'encode once, after accumulation' },
] as const;
/** What real takes also need (#445). Kept apart, because GPU receipts already list the twelve above. */
export const ADDED_KERNELS = [
  { id: 'beam-shape', cpu: 'beamShape(angle from the axis): exp(-ln 2·(angle/half beam)^n), or an even cone; multiplies the candela', parity: 'angle from a cross and a dot product, never from acos' },
  { id: 'texture-wrap', cpu: 'raster.ts wrapped: clamp, repeat or mirror, before texture-nearest', parity: 'a sampler\'s own address modes are not used' },
] as const;

export type Probed<T> = { state: 'available'; value: T } | { state: 'unavailable'; reason: string };
export interface DeviceInfo { adapter: string; device: string; driver: string | null }
/** Injected; never imports or parses a scene. */
export type DeviceProbe = () => Promise<Probed<DeviceInfo>>;
export const noDeviceProbe: DeviceProbe = async () => ({ state: 'unavailable', reason: 'no GPU device probe installed in this build' });

/** GPU renderers compiled into this build. Empty: the CPU reference is the only renderer. */
export const GPU_RENDERERS: readonly string[] = Object.freeze([]);

export interface BackendSelection {
  requested: 'gpu' | 'cpu';
  status: 'selected' | 'fallback' | 'unavailable';
  /** What will actually execute. null when nothing will. */
  observed: { kind: 'cpu-reference'; device: 'cpu' } | { kind: 'gpu'; renderer: string; device: DeviceInfo } | null;
  /** The label every output of this run carries. */
  label: 'cpu' | 'gpu' | 'none';
  /** The probe result, kept verbatim, so a present device with no renderer is visible. */
  probe: Probed<DeviceInfo> | null;
  reason: string | null;
  /** Set when a GPU renderer was selected. The label names the code path; on a software or virtual device that path is not GPU evidence. */
  deviceKind?: DeviceNameKind;
}

export async function selectBackend(requested: 'gpu' | 'cpu', o: { probe?: DeviceProbe; allowCpuFallback: boolean; gpuRenderers?: readonly string[] }): Promise<BackendSelection> {
  const cpu = { kind: 'cpu-reference' as const, device: 'cpu' as const };
  if (requested === 'cpu') return { requested, status: 'selected', observed: cpu, label: 'cpu', probe: null, reason: null };
  const probe = await (o.probe ?? noDeviceProbe)();
  const renderers = o.gpuRenderers ?? GPU_RENDERERS;
  let reason: string;
  if (probe.state !== 'available') reason = `GPU unavailable: ${probe.reason}`;
  else if (!renderers.length) reason = `GPU ${probe.value.device} present, but this build has no GPU renderer`;
  else {
    const { adapter, device, driver } = probe.value;
    return { requested, status: 'selected', observed: { kind: 'gpu', renderer: renderers[0], device: probe.value }, label: 'gpu', probe, reason: null, deviceKind: deviceNameKind(adapter, device, driver) };
  }
  return o.allowCpuFallback
    ? { requested, status: 'fallback', observed: cpu, label: 'cpu', probe, reason }
    : { requested, status: 'unavailable', observed: null, label: 'none', probe, reason };
}

/** #391 task 52: both backends draw from the one profile table; a backend cannot widen it. */
export const profileFor = (_selection: BackendSelection, name: keyof typeof PROFILES) => PROFILES[name];

/** #391 task 57: inputs reach any backend only through the current take reader, digest-checked, and are never mutated. */
export function backendInput(bundle: Uint8Array, takeDigest: string): VerifiedTake {
  return readTake(bundle, takeDigest);
}

/**
 * #391 task 58: the camera as one 4×4 matrix (row-major), the form a GPU vertex
 * stage consumes. clip = M · [p, 1]; px = (clip.x/clip.w + 1)/2·W; py = (1 − clip.y/clip.w)/2·H; depth = clip.w.
 */
export function viewProjection(c: CameraParams, width: number, height: number): number[] {
  const { f, r, u } = cameraBasis(c), t = Math.tan((c.verticalFovDeg * Math.PI) / 360), a = width / height, pos = c.position;
  return [
    r[0] / (t * a), r[1] / (t * a), r[2] / (t * a), -dot(r, pos) / (t * a),
    u[0] / t, u[1] / t, u[2] / t, -dot(u, pos) / t,
    f[0], f[1], f[2], -dot(f, pos),
    f[0], f[1], f[2], -dot(f, pos),
  ];
}
export function projectWithMatrix(m: number[], width: number, height: number, p: Vec3, round: (x: number) => number = x => x): [number, number, number] {
  const q = [round(p[0]), round(p[1]), round(p[2]), 1], mm = m.map(round);
  const row = (k: number) => round(round(round(mm[k] * q[0] + mm[k + 1] * q[1]) + mm[k + 2] * q[2]) + mm[k + 3]);
  const x = row(0), y = row(4), w = row(12);
  return [round(((round(x / w) + 1) / 2) * width), round(((1 - round(y / w)) / 2) * height), w];
}

/** #391 task 59: material bindings in one deterministic order (sorted id), with the source each pixel colour comes from. */
export function materialBindings(scene: ResolvedScene) {
  return scene.materials.map((m, slot) => ({ slot, id: m.id, version: m.version, source: m.texture ? 'texture×base' as const : 'base-constant' as const, lighting: m.unlit ? 'unlit' as const : 'lambert' as const, ...(m.texture?.wrap ? { wrap: m.texture.wrap } : {}) }));
}

/**
 * #391 task 60: the backend record that travels with an output. It describes
 * what executed; it cannot claim device execution for a CPU render.
 */
export function outputBackendRecord(meta: Pick<StillMetadata, 'evidence' | 'backend'>, selection: BackendSelection) {
  if (selection.observed === null) throw new Error(`No output can exist: backend ${selection.status} (${selection.reason})`);
  if (selection.observed.kind === 'gpu' && meta.backend.kind === 'cpu-reference') throw new Error('Selection says GPU but the output came from the CPU reference');
  if (selection.observed.kind === 'cpu-reference' && meta.backend.kind !== 'cpu-reference') throw new Error('Selection says CPU but the output claims another backend');
  return {
    evidence: meta.evidence,
    requested: selection.requested,
    executed: meta.backend.kind,
    label: selection.label,
    fallback: selection.status === 'fallback',
    deviceExecution: selection.observed.kind === 'gpu' && selection.deviceKind === 'not-software',
    reason: selection.reason,
  };
}
