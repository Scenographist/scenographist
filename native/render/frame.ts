/**
 * One frame of a shot (#392): render every shutter sample at its project
 * tick, average in scene-linear, and write a half-float EXR master. Metadata
 * pins frame index, take (A1) digest, plan digest, renderer, byte count and
 * checksum, plus landmark pixels for receiver checks.
 */
import { createHash } from 'node:crypto';
import { COLOR_CONFIG } from './color';
import { RENDERER } from './engine';
import { writeExr } from './exr';
import { rasterize, type RasterResult } from './raster';
import { resolveScene } from './scene';
import { frameFile, frameTimes, planDigest, takeAt, validatePlan, type ShotPlan } from './shot';
import { cameraOf, checkAspect } from './still';
import type { VerifiedTake } from './take-manifest';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** x/y: an interior pixel for colour checks, or null when the instance is too thin to have one. */
export interface Landmark { x: number | null; y: number | null; pixels: number; centroidX: number; centroidY: number }
export interface FrameMeta {
  kind: 'frame'; evidence: 'cpu-fixture';
  /** What executed this frame. Only the CPU reference exists in this build (see backend.ts). */
  backend: { kind: 'cpu-reference' };
  shotId: string; frameId: string; index: number; file: string;
  planDigest: string; take: { takeId: string; takeDigest: string }; camera: { id: string; revision: number };
  outputTick: number; projectTicks: number[]; timeSeconds: string;
  width: number; height: number;
  renderer: { name: string; version: string; engineDigest: string };
  color: { working: string; encoding: 'scene-linear half-float EXR' };
  output: { mediaType: 'image/x-exr'; bytes: number; sha256: string };
  /** Per visible instance: an interior pixel (its 5×5 neighbourhood is the same instance) nearest its centroid. */
  landmarks: Record<string, Landmark>;
  /** From a compiled take only: what this frame leaves out. */
  notShown?: { id: string; reason: string }[];
}

export function landmarks(r: RasterResult, ids: string[]): Record<string, Landmark> {
  const { width: W, height: H } = r, acc = new Map<number, { sx: number; sy: number; n: number }>();
  r.ids.forEach((id, p) => { if (id < 0) return; const a = acc.get(id) ?? { sx: 0, sy: 0, n: 0 }; a.sx += p % W; a.sy += Math.floor(p / W); a.n++; acc.set(id, a); });
  const out: Record<string, Landmark> = {};
  for (const [id, a] of Array.from(acc)) {
    const cx = a.sx / a.n, cy = a.sy / a.n;
    let best: [number, number] | null = null, bestD = Infinity;
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      if (r.ids[y * W + x] !== id) continue;
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (d >= bestD) continue;
      let interior = true;
      for (let dy = -2; dy <= 2 && interior; dy++) for (let dx = -2; dx <= 2; dx++) if (r.ids[(y + dy) * W + x + dx] !== id) { interior = false; break; }
      if (interior) { best = [x, y]; bestD = d; }
    }
    out[ids[id]] = { x: best?.[0] ?? null, y: best?.[1] ?? null, pixels: a.n, centroidX: Math.round(cx * 100) / 100, centroidY: Math.round(cy * 100) / 100 };
  }
  return out;
}

export function renderFrame(take: VerifiedTake, plan: ShotPlan, index: number, engineDigest: string): { exr: Uint8Array; linear: Float32Array; meta: FrameMeta } {
  validatePlan(plan, take);
  if (engineDigest !== plan.renderer.engineDigest) throw new Error(`Renderer ${engineDigest.slice(0, 12)} is not the shot's pinned build ${plan.renderer.engineDigest.slice(0, 12)}`);
  const time = frameTimes(plan, take).find(f => f.index === index);
  if (!time) throw new RangeError(`Frame ${index} is outside ${plan.frames.first}–${plan.frames.last}`);
  const lens = (t: VerifiedTake) => cameraOf(t, plan.camera.id, plan.camera.revision), camera = lens(take), { width, height, samples, seed } = plan.render;
  checkAspect(camera, width, height);
  const sum = new Float32Array(width * height * 3);
  const left = new Map<string, { id: string; reason: string }>();
  let first: RasterResult | null = null, ids: string[] = [];
  for (const s of time.samples) {
    const now = takeAt(take, plan.trace, s), scene = resolveScene(now);
    for (const n of now.notShown ?? []) left.set(`${n.id}\n${n.reason}`, n);
    const r = rasterize(scene, lens(now), { width, height, samples, seed });
    for (let i = 0; i < sum.length; i++) sum[i] += r.linear[i];
    if (!first) { first = r; ids = scene.instances.map(x => x.id); }
  }
  for (let i = 0; i < sum.length; i++) sum[i] /= time.samples.length;
  const pd = planDigest(plan);
  const exr = writeExr(sum, width, height, {
    'scenographist:frame': `${time.frameId} ${time.timeSeconds}s`, 'scenographist:plan': pd,
    'scenographist:take': `${take.manifest.source.takeId} ${take.digest}`, 'scenographist:renderer': `${RENDERER.name}@${RENDERER.version} ${engineDigest}`,
    'scenographist:color': `${COLOR_CONFIG.working} scene-linear`,
  });
  return {
    exr, linear: sum,
    meta: {
      kind: 'frame', evidence: 'cpu-fixture', backend: { kind: 'cpu-reference' }, shotId: plan.shotId, frameId: time.frameId, index, file: frameFile(plan, index), planDigest: pd,
      take: { takeId: take.manifest.source.takeId, takeDigest: take.digest }, camera: { id: camera.id, revision: camera.revision },
      outputTick: time.outputTick, projectTicks: time.samples.map(s => s.projectTick), timeSeconds: time.timeSeconds, width, height,
      renderer: { ...RENDERER, engineDigest }, color: { working: COLOR_CONFIG.working, encoding: 'scene-linear half-float EXR' },
      output: { mediaType: 'image/x-exr', bytes: exr.length, sha256: sha(exr) }, landmarks: landmarks(first!, ids),
      ...(left.size ? { notShown: Array.from(left.values()) } : {}),
    },
  };
}
