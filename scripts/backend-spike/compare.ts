/**
 * #444: draws the same jobs on the CPU reference and on one candidate backend,
 * and compares the raw buffers with the tolerances stated beforehand.
 *
 *   node --import tsx scripts/backend-spike/compare.ts <binary> <webgpu|vulkan> [report.json]
 *
 * The device is software. The result says whether pixels agree, and nothing
 * about speed or about a real GPU. This code is not part of the renderer.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { viewProjection } from '../../native/render/backend';
import { projectPoint, rasterize, type CameraParams } from '../../native/render/raster';
import { resolveScene, type ResolvedScene, type Triangle } from '../../native/render/scene';
import { readTake } from '../../native/render/take-manifest';
import { cameraOf } from '../../native/render/still';
import { frozenFixture } from '../../native/render/testing/fixture';
import type { Vec3 } from '../../native/render/math';

export const tolerances = JSON.parse(readFileSync(new URL('./tolerances.json', import.meta.url), 'utf8')) as {
  kernels: { coverage: { interiorMismatches: number; edgeBandPixels: number }; 'depth-test': { idMismatches: number }; 'texture-nearest': { maxChannelError: number } };
  scene: { maxIdMismatchFraction: number; maxDistanceToReferenceBoundaryPixels: number };
};
type Kernel = 'coverage' | 'depth-test' | 'texture-nearest' | 'scene';
interface Case { name: string; kernel: Kernel; scene: ResolvedScene; camera: CameraParams; width: number; height: number }
export interface Pixels { linear: ArrayLike<number>; ids: ArrayLike<number> }
export interface Outcome { name: string; kernel: Kernel; pass: boolean; measured: Record<string, number> }

const camera: CameraParams = { id: 'spike', revision: 1, position: [0, 0, 0], target: [0, 0, -1], verticalFovDeg: 90, near: 0.1 };
const white = { id: 'white', version: 1, base: [1, 1, 1] as Vec3, texture: null, unlit: true };
const four = { ...white, texture: { width: 2, height: 2, linear: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0.25, 0.5, 0.75]) } };
const sceneOf = (triangles: Triangle[], material: ResolvedScene['materials'][number] = white): ResolvedScene => ({
  takeId: 'spike', takeDigest: 'spike', lights: [], materials: [material], triangles,
  instances: [0, 1].map(i => ({ id: `i${i}`, name: `i${i}`, proxy: false })),
});
/** Half of a square whose sides are `half` of the view half-width, at depth z, as in kernel-corpus.test.ts. */
function triangle(indices: [number, number, number], instance: number, z: number, half = 0.5): Triangle {
  const s = -z * half, corners: Vec3[] = [[-s, s, z], [s, s, z], [s, -s, z], [-s, -s, z]], uv: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  return { p: indices.map(i => corners[i]) as Triangle['p'], uv: indices.map(i => uv[i]) as Triangle['uv'], normal: [0, 0, 1], instance, material: 0 };
}
const square = (z: number, half?: number) => [triangle([0, 1, 2], 0, z, half), triangle([0, 2, 3], 1, z, half)];

export async function cases(): Promise<Case[]> {
  const small = { camera, width: 8, height: 8 };
  const [first, same, closer] = [triangle([0, 1, 2], 0, -25), triangle([0, 1, 2], 1, -25), triangle([0, 1, 2], 1, -2)];
  const take = await frozenFixture(), read = readTake(take.bundle, take.digest);
  return [
    { ...small, name: 'square with a shared diagonal', kernel: 'coverage', scene: sceneOf(square(-2)) },
    // Sides at 2.5 and 5.5 px: they run exactly through pixel centres.
    { ...small, name: 'square with sides on pixel centres', kernel: 'coverage', scene: sceneOf(square(-2, 0.375)) },
    { ...small, name: 'equal depth, first then second', kernel: 'depth-test', scene: sceneOf([first, same]) },
    { ...small, name: 'equal depth, second then first', kernel: 'depth-test', scene: sceneOf([same, first]) },
    { ...small, name: 'nearer surface drawn last', kernel: 'depth-test', scene: sceneOf([first, closer]) },
    { ...small, name: 'nearer surface drawn first', kernel: 'depth-test', scene: sceneOf([closer, first]) },
    { ...small, name: 'four texels over a square', kernel: 'texture-nearest', scene: sceneOf(square(-2), four) },
    { name: 'reference still geometry', kernel: 'scene', scene: resolveScene(read), camera: cameraOf(read, 'cam-1'), width: 320, height: 180 },
  ];
}

/** Reversed depth, near/w: like the reference it stores a multiple of 1/depth and keeps the greater. */
function jobOf(c: Case) {
  const m = viewProjection(c.camera, c.width, c.height);
  m.splice(8, 4, 0, 0, 0, c.camera.near);
  const texture = c.kernel === 'texture-nearest' ? c.scene.materials[0].texture! : { width: 1, height: 1, linear: [1, 1, 1] };
  return {
    width: c.width, height: c.height,
    matrix: Array.from({ length: 16 }, (_, i) => m[(i % 4) * 4 + Math.floor(i / 4)]),
    vertices: c.scene.triangles.flatMap(t => t.p.map((p, k) => ({ data: [...p, ...t.uv[k]], instance: t.instance }))),
    texture: { width: texture.width, height: texture.height, rgba: Array.from({ length: texture.width * texture.height }, (_, i) => [...Array.from(texture.linear).slice(i * 3, i * 3 + 3), 1]).flat() },
  };
}

function segmentDistance([px, py]: number[], a: number[], b: number[]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / length2)) : 0;
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}

export function judge(c: Case, seen: Pixels, expected: Pixels = rasterize(c.scene, c.camera, { width: c.width, height: c.height, samples: 1, seed: 7 })): Outcome {
  const { width: W, height: H, name, kernel } = c, size = W * H;
  if (seen.ids.length !== size) throw new Error(`${name}: expected ${size} ids, got ${seen.ids.length}`);
  const pixels = Array.from({ length: size }, (_, i) => i);
  if (kernel === 'coverage') {
    const edges = c.scene.triangles.flatMap(t => {
      const q = t.p.map(p => projectPoint(c.camera, W, H, p)!);
      return [[q[0], q[1]], [q[1], q[2]], [q[2], q[0]]];
    });
    const wrong = pixels.filter(i => (seen.ids[i] < 0) !== (expected.ids[i] < 0));
    const interior = wrong.filter(i => Math.min(...edges.map(([a, b]) => segmentDistance([i % W + 0.5, Math.floor(i / W) + 0.5], a, b))) > tolerances.kernels.coverage.edgeBandPixels);
    return { name, kernel, pass: interior.length <= tolerances.kernels.coverage.interiorMismatches, measured: { interiorMismatches: interior.length, edgeMismatches: wrong.length - interior.length, coveredPixels: pixels.filter(i => expected.ids[i] >= 0).length } };
  }
  const covered = pixels.filter(i => expected.ids[i] >= 0);
  if (kernel === 'texture-nearest') {
    // Coverage is judged above; compare the pixels both drew.
    const both = covered.filter(i => seen.ids[i] >= 0);
    const worst = Math.max(...both.flatMap(i => [0, 1, 2].map(k => Math.abs(seen.linear[i * 4 + k] - expected.linear[i * 3 + k]))));
    return { name, kernel, pass: both.length > 0 && worst <= tolerances.kernels['texture-nearest'].maxChannelError, measured: { maxChannelError: worst, comparedPixels: both.length } };
  }
  const wrong = pixels.filter(i => seen.ids[i] !== expected.ids[i]);
  if (kernel === 'depth-test') {
    // Interior pixels only: the diagonal side belongs to the fill rule.
    const inside = wrong.filter(i => expected.ids[i] >= 0 && seen.ids[i] >= 0);
    const compared = covered.filter(i => seen.ids[i] >= 0).length;
    return { name, kernel, pass: compared > 0 && inside.length <= tolerances.kernels['depth-test'].idMismatches, measured: { idMismatches: inside.length, comparedPixels: compared } };
  }
  const reach = tolerances.scene.maxDistanceToReferenceBoundaryPixels;
  const nearBoundary = (i: number) => {
    const x = i % W, y = Math.floor(i / W);
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const [nx, ny] = [x + dx, y + dy];
      if (nx >= 0 && ny >= 0 && nx < W && ny < H && expected.ids[ny * W + nx] !== expected.ids[i]) return true;
    }
    return false;
  };
  const far = wrong.filter(i => !nearBoundary(i)).length, fraction = wrong.length / size;
  return { name, kernel, pass: far === 0 && fraction <= tolerances.scene.maxIdMismatchFraction, measured: { idMismatches: wrong.length, idMismatchFraction: fraction, awayFromBoundary: far, comparedPixels: size } };
}

export async function compare(binary: string, candidate: string) {
  const list = await cases();
  const out = execFileSync(binary, [candidate], { input: JSON.stringify(list.map(jobOf)), maxBuffer: 256 * 1024 * 1024 });
  const { device, images } = JSON.parse(out.toString()) as { device: { type: string }; images: Pixels[] };
  if (device.type !== 'cpu') throw new Error('Expected a software device');
  return { schema: 'scenographist.backend-spike/v1', candidate, evidence: 'software-device', device, outcomes: list.map((c, i) => judge(c, images[i])) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [binary, candidate, file] = process.argv.slice(2), report = await compare(binary, candidate);
  if (file) writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report.device));
  for (const o of report.outcomes) console.log(`${o.pass ? 'pass' : 'FAIL'}  ${o.kernel}: ${o.name}  ${JSON.stringify(o.measured)}`);
  if (!report.outcomes.every(o => o.pass)) process.exitCode = 1;
}
