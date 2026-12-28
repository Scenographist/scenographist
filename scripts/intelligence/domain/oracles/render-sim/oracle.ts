// SCENO-INT-39 (#619): rendering and simulation oracle receipt.
//
// Renders small hand-built scenes with the CPU reference rasterizer
// (native/render/raster.ts) and walks the games-lens capsule
// (shared/lens/games/collision.ts), then compares every answer with the
// closed-form or independently written reference in reference.mjs at the
// tolerance fixed in tolerances.mjs. The simulation section checks the
// integrator library itself: no general physics integrator exists in the
// product at this revision, so that binding is recorded as not run.
// Product functions are passed in, so tests can substitute wrong versions.
//
// Usage: node --import tsx scripts/intelligence/domain/oracles/render-sim/oracle.ts [--out file]
//        node --import tsx scripts/intelligence/domain/oracles/render-sim/oracle.ts --verify file --sha <trusted commit>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as raster from '../../../../../native/render/raster';
import type { ResolvedScene, Triangle } from '../../../../../native/render/scene';
import { displayByte } from '../../../../../native/render/color';
import { hexToCie } from '../../../../../shared/export/mvr';
import { linearColor } from '../../../../../shared/materials';
import * as collision from '../../../../../shared/lens/games/collision';
import {
  EXPECTED_ORDER, INTEGRATORS, oscillator, observedOrder,
  refFloorPoint, refFloorRadiance, refPlanTimeOfImpact, refProject, refRectPixels, refSrgbDecode, refStratifiedFraction, refXyY,
} from './reference.mjs';
import { REQUIRED_NOT_RUN, TOLERANCES, TOLERANCE_TABLE_VERSION } from './tolerances.mjs';
import { validateOracleReceipt, verdictOf } from './validate.mjs';
import { compareReplay } from '../../replay.mjs';

export const SCHEMA = 'scenographist.render-sim-oracle/1';
export const ROOT = resolve(import.meta.dirname, '../../../../..');
const DIR = 'scripts/intelligence/domain/oracles/render-sim';

export const SUBJECT_FILES = ['native/render/raster.ts', 'native/render/math.ts', 'native/render/color.ts', 'shared/export/mvr.ts', 'shared/materials.ts', 'shared/lens/games/collision.ts', 'shared/lens/geometry.ts', 'shared/scene.ts'];
export const CHECKER_FILES = [`${DIR}/oracle.ts`, `${DIR}/reference.mjs`, `${DIR}/tolerances.mjs`, `${DIR}/validate.mjs`, 'scripts/intelligence/domain/replay.mjs'];

export interface Product {
  rasterize: typeof raster.rasterize;
  projectPoint: typeof raster.projectPoint;
  stepCapsule: typeof collision.stepCapsule;
  surfaceHeight: typeof collision.surfaceHeight;
  displayByte: typeof displayByte;
  linearColor: typeof linearColor;
  hexToCie: typeof hexToCie;
}
export const PRODUCT: Product = { rasterize: raster.rasterize, projectPoint: raster.projectPoint, stepCapsule: collision.stepCapsule, surfaceHeight: collision.surfaceHeight, displayByte, linearColor, hexToCie };

type Vec3 = [number, number, number];
type Value = number | string;
export interface Measurement { id: string; quantity: string; unit: string; inputs: Record<string, Value>; expected: Value; actual: Value; tolerance: number; verdict: 'pass' | 'fail' }

// --- Scene construction -----------------------------------------------------------------------

interface Mat { base: Vec3; unlit: boolean }
/** A quad as two triangles sharing the a-c diagonal. */
function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, instance: number, material: number, normal: Vec3): Triangle[] {
  const uv: Triangle['uv'] = [[0, 0], [1, 0], [1, 1]];
  return [{ p: [a, b, c], uv, normal, instance, material }, { p: [a, c, d], uv, normal, instance, material }];
}
function scene(triangles: Triangle[], materials: Mat[], lights: ResolvedScene['lights'] = []): ResolvedScene {
  const instances = [...new Set(triangles.map((t) => t.instance))].sort((a, b) => a - b).map((i) => ({ id: `i${i}`, name: `oracle-${i}`, proxy: false }));
  return {
    takeId: 'oracle', takeDigest: 'oracle',
    instances,
    materials: materials.map((m, i) => ({ id: `m${i}`, version: 1, base: m.base, unlit: m.unlit, texture: null })),
    lights, triangles, unitConversions: 0,
  };
}
/** Screen-facing rectangle at depth d in front of a camera at the origin looking down -Z. */
const wall = (x0: number, x1: number, y0: number, y1: number, d: number, inst: number, mat: number) =>
  quad([x0, y0, -d], [x1, y0, -d], [x1, y1, -d], [x0, y1, -d], inst, mat, [0, 0, 1]);
const FRONT = { id: 'front', revision: 1, position: [0, 0, 0] as Vec3, target: [0, 0, -1] as Vec3, verticalFovDeg: 90, near: 0.05 };
const WHITE: Mat = { base: [1, 1, 1], unlit: true };

// --- Cases ------------------------------------------------------------------------------------

function caseList(p: Product) {
  const out: Measurement[] = [];
  const add = (id: string, quantity: string, inputs: Record<string, Value>, expected: Value, actual: () => Value) => {
    const { unit, tolerance } = TOLERANCES[quantity as keyof typeof TOLERANCES];
    let a: Value;
    try { a = actual(); } catch (e) { a = `threw: ${(e as Error).name}`; }
    if (typeof a === 'number' && !Number.isFinite(a)) a = `non-finite: ${String(a)}`;
    out.push({ id, quantity, unit, inputs, expected, actual: a, tolerance, verdict: verdictOf({ unit, expected, actual: a, tolerance }) });
  };
  // Inputs hold everything the expected value depends on: ../recompute.py works each one out from the receipt alone.
  const S = 64;
  const countId = (r: raster.RasterResult, inst: number) => r.ids.reduce((n, v) => n + (v === inst ? 1 : 0), 0);

  const view = (c: { position: Vec3; target: Vec3; verticalFovDeg: number; near: number }, width: number, height: number) =>
    ({ cameraAt: c.position.join(), cameraTo: c.target.join(), verticalFovDeg: c.verticalFovDeg, near: c.near, width, height });
  const front = view(FRONT, S, S);
  /** Screen-facing rectangle as text: x0,x1,y0,y1,depth in front of the camera. */
  const rect = (...v: number[]) => v.join();

  // Projection of an off-axis camera, corners of a unit box and a point behind the camera.
  const cam = { id: 'oblique', revision: 1, position: [1.3, 1.7, 4.2] as Vec3, target: [0.2, 0.9, -0.5] as Vec3, verticalFovDeg: 50, near: 0.1 };
  const corners: Vec3[] = [];
  for (const x of [-0.5, 0.5]) for (const y of [0, 1]) for (const z of [-0.5, 0.5]) corners.push([x, y, z]);
  const oblique = view(cam, 320, 180);
  corners.forEach((c, i) => {
    const e = refProject(cam, 320, 180, c)!;
    add(`projection.corner${i}.x`, 'projection.px', { ...oblique, axis: 'x', x: c[0], y: c[1], z: c[2] }, e[0], () => p.projectPoint(cam, 320, 180, c)![0]);
    add(`projection.corner${i}.y`, 'projection.px', { ...oblique, axis: 'y', x: c[0], y: c[1], z: c[2] }, e[1], () => p.projectPoint(cam, 320, 180, c)![1]);
    add(`projection.corner${i}.depth`, 'projection.depth', { ...oblique, x: c[0], y: c[1], z: c[2] }, e[2], () => p.projectPoint(cam, 320, 180, c)![2]);
  });
  add('projection.behind', 'projection.side', { ...oblique, x: 3, y: 2.5, z: 9 }, 'behind', () => (p.projectPoint(cam, 320, 180, [3, 2.5, 9]) === null ? 'behind' : 'front'));

  // Coverage of rectangles whose edges sit on whole or quarter pixels (never on a pixel centre): x = 32 + 16·X, y = 32 - 16·Y.
  for (const [x0, x1, y0, y1] of [[-1, 0.75, -0.5, 1], [-0.390625, 0.234375, -1.140625, 0.078125], [0.546875, 3, -3, -0.671875]]) {
    const a = refProject(FRONT, S, S, [x0, y1, -2])!, b = refProject(FRONT, S, S, [x1, y0, -2])!;
    const exp = refRectPixels(a[0], b[0], a[1], b[1], S, S);
    add(`coverage.rect.${x0}.${x1}.${y0}.${y1}`, 'coverage.pixels', { ...front, x0, x1, y0, y1, depth: 2 }, exp,
      () => countId(p.rasterize(scene(wall(x0, x1, y0, y1, 2, 0, 0), [WHITE]), FRONT, { width: S, height: S, samples: 1, seed: 1 }), 0));
  }

  // Fill rule: the quad's diagonal runs through pixel centres; no pixel inside may be lost.
  {
    const x0 = -1, x1 = 1, y0 = -1, y1 = 1; // screen 16..48 both ways; diagonal y = x passes every centre (i+0.5, i+0.5)
    add('fill.diagonal-through-centres', 'fill.crack-pixels', { ...front, surfaces: rect(x0, x1, y0, y1, 2), pixelsFrom: 17, pixelsBefore: 47 }, 0, () => {
      const r = p.rasterize(scene(wall(x0, x1, y0, y1, 2, 0, 0), [WHITE]), FRONT, { width: S, height: S, samples: 1, seed: 1 });
      let holes = 0;
      for (let y = 17; y < 47; y++) for (let x = 17; x < 47; x++) if (r.ids[y * S + x] !== 0) holes++;
      return holes;
    });
    // Two separate quads sharing a vertical edge that runs through pixel centres (x = 32.5).
    add('fill.shared-edge-no-gap', 'fill.crack-pixels', { ...front, surfaces: `${rect(-1, 0.03125, -1, 1, 2)} ${rect(0.03125, 1, -1, 1, 2)}`, pixelsFrom: 17, pixelsBefore: 47 }, 0, () => {
      const left = wall(-1, 0.03125, -1, 1, 2, 0, 0), right = wall(0.03125, 1, -1, 1, 2, 1, 0);
      const rr = p.rasterize(scene([...left, ...right], [WHITE]), FRONT, { width: S, height: S, samples: 1, seed: 1 });
      let gaps = 0;
      for (let y = 17; y < 47; y++) for (let x = 17; x < 47; x++) if (rr.ids[y * S + x] < 0) gaps++;
      return gaps;
    });
  }

  // Depth: nearer wins whatever the order; an exact tie keeps the first submitted.
  for (const order of ['near-first', 'far-first'] as const) {
    const near = wall(-0.5, 0.5, -0.5, 0.5, 2, 0, 0), far = wall(-1, 1, -1, 1, 4, 1, 0);
    const tris = order === 'near-first' ? [...near, ...far] : [...far, ...near];
    add(`depth.${order}`, 'depth.winner', { ...front, order, i0: rect(-0.5, 0.5, -0.5, 0.5, 2), i1: rect(-1, 1, -1, 1, 4), pixel: '32,32' }, 'i0',
      () => `i${p.rasterize(scene(tris, [WHITE]), FRONT, { width: S, height: S, samples: 1, seed: 1 }).ids[32 * S + 32]}`);
  }
  add('depth.tie-first-submitted', 'depth.winner', { ...front, rule: 'strictly-nearer-replaces', order: 'i0-first', i0: rect(-1, 1, -1, 1, 2), i1: rect(-1, 1, -1, 1, 2), pixel: '32,32' }, 'i0',
    () => `i${p.rasterize(scene([...wall(-1, 1, -1, 1, 2, 0, 0), ...wall(-1, 1, -1, 1, 2, 1, 0)], [WHITE]), FRONT, { width: S, height: S, samples: 1, seed: 1 }).ids[32 * S + 32]}`);

  // Stratified antialiasing: a vertical edge at x = 32 + 16·X.
  const bg = raster.RENDER_DEFAULTS.background[0];
  for (const seed of [1, 7, 12345]) {
    // edge at 10.25 px: X = (10.25 - 32) / 16
    const X = (10.25 - 32) / 16, f = 1 - refStratifiedFraction(0.25, 4);
    add(`coverage.stratified-exact.seed${seed}`, 'coverage.stratified-exact', { edgePx: 10.25, pixel: 10, background: bg, surface: 1, samples: 16, seed }, bg * (1 - f) + f,
      () => p.rasterize(scene(wall(X, 9, -9, 9, 2, 0, 0), [WHITE]), FRONT, { width: S, height: S, samples: 16, seed }).linear[(32 * S + 10) * 3]);
    const X2 = (10.4 - 32) / 16;
    add(`coverage.stratified-bound.seed${seed}`, 'coverage.stratified-bound', { edgePx: 10.4, pixel: 10, samples: 16, seed }, 0.6,
      () => (p.rasterize(scene(wall(X2, 9, -9, 9, 2, 0, 0), [WHITE]), FRONT, { width: S, height: S, samples: 16, seed }).linear[(32 * S + 10) * 3] - bg) / (1 - bg));
  }

  // One seed cannot show a biased or ignored jitter: average the in-stratum edge over many seeds on a small image.
  add('coverage.stratified-mean', 'coverage.stratified-mean', { edgePx: 2.4, pixel: 2, samples: 16, seeds: 256 }, 0.6, () => {
    const N = 8, sc = scene(wall((2.4 - N / 2) / (N / 4), 9, -9, 9, 2, 0, 0), [WHITE]);
    let sum = 0;
    for (let seed = 1; seed <= 256; seed++) sum += (p.rasterize(sc, FRONT, { width: N, height: N, samples: 16, seed }).linear[(4 * N + 2) * 3] - bg) / (1 - bg);
    return sum / 256;
  });

  // Furnace: a view filled by unlit white is exactly 1 everywhere; ambient-only grey is albedo x ambient.
  add('furnace.unlit-white', 'furnace.unlit-max-error', { surface: 1, unlit: 'yes', samples: 16 }, 0, () => {
    const r = p.rasterize(scene(wall(-9, 9, -9, 9, 2, 0, 0), [WHITE]), FRONT, { width: S, height: S, samples: 16, seed: 3 });
    return r.linear.reduce((m, v) => Math.max(m, Math.abs(v - 1)), 0);
  });
  for (const albedo of [0.5, 0.18]) {
    add(`furnace.ambient.${albedo}`, 'furnace.ambient-ratio', { albedo, ambient: 0.08 }, 1, () => {
      const r = p.rasterize(scene(wall(-9, 9, -9, 9, 2, 0, 0), [{ base: [albedo, albedo, albedo], unlit: false }]), FRONT, { width: S, height: S, samples: 4, seed: 3, ambient: 0.08 });
      return r.linear.reduce((w, v) => { const q = v / (albedo * 0.08); return Math.abs(q - 1) > Math.abs(w - 1) ? q : w; }, 1);
    });
  }

  // Lambert floor under a point light: per-pixel ratio, inverse square and the albedo identity.
  const floor = (albedo: number) => scene(quad([-20, 0, -20], [20, 0, -20], [20, 0, 20], [-20, 0, 20], 0, 0, [0, 1, 0]), [{ base: [albedo, albedo, albedo], unlit: false }],
    [{ id: 'l', revision: 1, position: [0.4, 2, -0.3], color: [1, 1, 1], intensityCd: 50 }]);
  const down = { id: 'down', revision: 1, position: [0, 3, 2.5] as Vec3, target: [0, 0, 0] as Vec3, verticalFovDeg: 60, near: 0.05 };
  const FW = 96, FH = 64, albedo = 0.6;
  const floorView = { ...view(down, FW, FH), floorY: 0, albedo };
  const lit = (() => { try { return p.rasterize(floor(albedo), down, { width: FW, height: FH, samples: 1, seed: 1, ambient: 0.08 }); } catch { return null; } })();
  for (let y = 4; y < FH; y += 12) for (let x = 4; x < FW; x += 12) {
    const P = refFloorPoint(down, FW, FH, x + 0.5, y + 0.5);
    if (!P) continue;
    const e = refFloorRadiance({ albedo, ambient: 0.08, exposure: 1, light: { position: [0.4, 2, -0.3], color: 1, intensityCd: 50 }, point: P });
    add(`radiance.floor.${x}.${y}`, 'radiance.ratio', { ...floorView, ambient: 0.08, exposure: 1, light: '0.4,2,-0.3', intensityCd: 50, px: x + 0.5, py: y + 0.5, reference: e }, 1, () => lit!.linear[(y * FW + x) * 3] / e);
  }
  {
    // A light straight above the pixel at the image centre, at heights h and 2h: direct term ratio is exactly 4.
    const centre = refFloorPoint(down, FW, FH, FW / 2 + 0.5, FH / 2 + 0.5)!;
    const direct = (h: number) => {
      const sc = floor(albedo); sc.lights[0].position = [centre[0], h, centre[2]];
      const r = p.rasterize(sc, down, { width: FW, height: FH, samples: 1, seed: 1, ambient: 0 });
      return r.linear[((FH / 2) * FW + FW / 2) * 3];
    };
    add('energy.inverse-square.h1-h2', 'energy.inverse-square', { ...floorView, ambient: 0, intensityCd: 50, h1: 1.5, h2: 3 }, 4, () => direct(1.5) / direct(3));
    // pi x radiance / irradiance = albedo: the reflected exitance never exceeds the incident light.
    add('energy.lambert-albedo', 'energy.lambert-albedo', { ...floorView, ambient: 0, intensityCd: 50, h: 1.5 }, albedo, () => (Math.PI * direct(1.5)) / (50 / (1.5 * 1.5)));
  }

  // Simulation library: convergence order and exact energy behaviour on a closed-form oscillator.
  const osc = oscillator(2), s0 = { x: 1, v: 0 };
  // Three end times and two step counts, so an order cannot come from one lucky point.
  for (const [name, ns] of [['explicit-euler', [512, 1024]], ['semi-implicit-euler', [512, 1024]], ['rk4', [64, 128]]] as const)
    for (const T of [1, 2, 3.7]) for (const n of ns)
      add(`sim.order.${name}.T${T}.n${n}`, 'sim.order', { method: name, x0: 1, v0: 0, omega: 2, T, n }, EXPECTED_ORDER[name], () => observedOrder(INTEGRATORS[name], osc, s0, T, n).order);
  {
    const w = 2, dt = 0.05, n = 200;
    add('sim.energy.explicit-euler-growth', 'sim.energy-ratio', { method: 'explicit-euler', energy: 'physical', x0: 1, v0: 0, omega: w, dt, n }, (1 + w * w * dt * dt) ** n, () => {
      let s = s0; for (let i = 0; i < n; i++) s = INTEGRATORS['explicit-euler'](s, dt, osc.accel);
      return osc.energy(s.x, s.v) / osc.energy(s0.x, s0.v);
    });
    add('sim.energy.semi-implicit-modified', 'sim.energy-ratio', { method: 'semi-implicit-euler', energy: 'modified', x0: 1, v0: 0, omega: w, dt, n: 10_000 }, 1, () => {
      const H = (s: { x: number; v: number }) => 0.5 * s.v * s.v + 0.5 * w * w * s.x * s.x - 0.5 * w * w * dt * s.x * s.v;
      let s = s0, worst = 1; for (let i = 0; i < 10_000; i++) { s = INTEGRATORS['semi-implicit-euler'](s, dt, osc.accel); const r = H(s) / H(s0); if (Math.abs(r - 1) > Math.abs(worst - 1)) worst = r; }
      return worst;
    });
  }

  // Walk-mode collision against a thin wall, a low box and a ramp (defaults from the games schema).
  const M = { capsuleRadius: 0.35, capsuleHeight: 1.8, stepHeight: 0.45 };
  const box = (id: string, shape: 'box' | 'wedge', x: number, y: number, z: number, width: number, height: number, depth: number) =>
    ({ objectId: id, shape, position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, size: { width, height, depth }, visualOnly: false });
  type Box = ReturnType<typeof box>;
  /** A walk as text: where it starts, how far it goes in how many steps, and every solid as shape:centre:size. A wedge rises along +Z. */
  const walk = (from: { x: number; y: number; z: number }, dx: number, dz: number, solids: Box[], m = M, steps = 1) => ({
    from: `${from.x},${from.y},${from.z}`, dx, dz, steps, radius: m.capsuleRadius, height: m.capsuleHeight, stepHeight: m.stepHeight,
    solids: solids.map((b) => `${b.shape}:${b.position.x},${b.position.y},${b.position.z}:${b.size.width},${b.size.height},${b.size.depth}`).join(' '),
  });
  const wallC = box('wall', 'box', 0, 1.5, -2, 4, 3, 0.2);
  const expanded = { minX: -2 - M.capsuleRadius, maxX: 2 + M.capsuleRadius, minZ: -2.1 - M.capsuleRadius, maxZ: -1.9 + M.capsuleRadius };
  for (const dz of [-1.5, -1.7, -1.6, -2.5, -10]) {
    const start = { x: 0, y: 0, z: 0 }, d = { x: 0, z: dz };
    const toi = refPlanTimeOfImpact(start, d, expanded);
    const exp = toi === null || toi >= 1 ? 'accepted' : 'refused';
    add(`collision.wall.dz${dz}`, 'collision.outcome', walk(start, 0, dz, [wallC]), exp, () => {
      const r = p.stepCapsule(start, d, [wallC], M);
      return r === start ? 'refused' : 'accepted';
    });
  }
  {
    // Grazing: walking along the wall's side in exact contact is not a hit; overlapping by 1 mm is.
    const side = box('side', 'box', 2, 1.5, -2, 2, 3, 2), r = 0.5, m = { ...M, capsuleRadius: r }; // interior x 1..3, z -3..-1
    const open = { minX: 1 - r, maxX: 3 + r, minZ: -3 - r, maxZ: -1 + r };
    for (const [name, x] of [['graze', 0.5], ['overlap-1mm', 0.501]] as const) {
      const start = { x, y: 0, z: 0 }, d = { x: 0, z: -2 };
      add(`collision.side.${name}`, 'collision.outcome', walk(start, 0, -2, [side], m), refPlanTimeOfImpact(start, d, open) === null ? 'accepted' : 'refused',
        () => (p.stepCapsule(start, d, [side], m) === start ? 'refused' : 'accepted'));
    }
    // Stopping exactly on the front face (z -0.5 is contact) is accepted.
    const start = { x: 2, y: 0, z: 0 }, d = { x: 0, z: -0.5 };
    add('collision.stop-on-face', 'collision.outcome', walk(start, 0, -0.5, [side], m), refPlanTimeOfImpact(start, d, open) === null ? 'accepted' : 'refused',
      () => (p.stepCapsule(start, d, [side], m) === start ? 'refused' : 'accepted'));
  }
  // Long and fast moves (100 m/s in a capped 0.1 s frame is 10 m): the whole path counts, not only its end.
  for (const [name, thickness, radius, x, dx, dz] of [
    ['touching-0.9m', 0.2, 0.35, 0, 0, -0.9], ['thin-1mm', 0.001, 0.35, 0, 0, -10], ['thin-1mm-narrow', 0.001, 0.001, 0, 0, -10],
    ['diagonal-hit', 0.2, 0.35, -1, 6, -8], ['diagonal-end-clip', 0.2, 0.35, 2.2, 0.5, -4], ['diagonal-miss', 0.2, 0.35, 2, 6, -8], ['beside', 0.2, 0.35, 2.36, 0, -10],
  ] as const) {
    const near = -1.9, start = { x, y: 0, z: name === 'touching-0.9m' ? near + radius : 0 }, d = { x: dx, z: dz };
    const open = { minX: -2 - radius, maxX: 2 + radius, minZ: near - thickness - radius, maxZ: near + radius };
    const barrier = box('wall', 'box', 0, 1.5, near - thickness / 2, 4, 3, thickness), m = { ...M, capsuleRadius: radius };
    add(`collision.sweep.${name}`, 'collision.outcome', walk(start, dx, dz, [barrier], m), refPlanTimeOfImpact(start, d, open) === null ? 'accepted' : 'refused',
      () => (p.stepCapsule(start, d, [barrier], m) === start ? 'refused' : 'accepted'));
  }
  // Step-size sensitivity: the same walk in 1, 7 or 60 equal steps ends at the same closed-form height.
  const flight = [0, 1, 2, 3, 4].map((i) => box(`tread-${i}`, 'box', 0, 0.1 * (i + 1), -2 - i, 2, 0.2 * (i + 1), 1));
  const slope = box('ramp', 'wedge', 0, 0.5, 0, 2, 1, 4);
  for (const n of [1, 7, 60]) {
    const go = (start: { x: number; y: number; z: number }, dz: number, list: ReturnType<typeof box>[]) => {
      let s = start; for (let i = 0; i < n; i++) s = p.stepCapsule(s, { x: 0, z: dz / n }, list, M);
      return Math.abs(s.z - (start.z + dz)) < 1e-9 ? s.y : Number.NaN;
    };
    add(`collision.steps.stair.n${n}`, 'collision.ground-height', walk({ x: 0, y: 0, z: 0 }, 0, -6, flight, M, n), 1, () => go({ x: 0, y: 0, z: 0 }, -6, flight));
    // From the floor in front of the low edge (z -2) to z 1: height (1 + 2) / 4.
    add(`collision.steps.ramp-up.n${n}`, 'collision.ground-height', walk({ x: 0, y: 0, z: -3 }, 0, 4, [slope], M, n), 0.75, () => go({ x: 0, y: 0, z: -3 }, 4, [slope]));
  }
  add('collision.ramp-high-end', 'collision.outcome', walk({ x: 0, y: 0, z: 3 }, 0, -2, [slope]), 'refused', () => {
    const s = { x: 0, y: 0, z: 3 };
    return p.stepCapsule(s, { x: 0, z: -2 }, [slope], M) === s ? 'refused' : 'accepted';
  });
  const kerb = box('kerb', 'box', 0, 0.1, -1, 2, 0.2, 2), riser = box('riser', 'box', 0, 0.25, -1, 2, 0.5, 2);
  add('collision.step-up', 'collision.ground-height', walk({ x: 0, y: 0, z: 0 }, 0, -1, [kerb]), 0.2,
    () => p.stepCapsule({ x: 0, y: 0, z: 0 }, { x: 0, z: -1 }, [kerb], M).y);
  add('collision.too-tall', 'collision.outcome', walk({ x: 0, y: 0, z: 0 }, 0, -1, [riser]), 'refused', () => {
    const s = { x: 0, y: 0, z: 0 };
    return p.stepCapsule(s, { x: 0, z: -1 }, [riser], M) === s ? 'refused' : 'accepted';
  });
  for (const z of [-1.5, 0, 1]) {
    // Ramp 4 m deep rising 1 m along local +Z, centred at the origin: height = (z + 2) / 4.
    add(`collision.ramp.z${z}`, 'collision.ground-height', { x: 0, z, surfaceOf: 'wedge:0,0.5,0:2,1,4' }, (z + 2) / 4, () => p.surfaceHeight(slope, 0, z) ?? Number.NaN);
  }

  // Colour: every 8-bit sRGB value decoded, every display code at both sides of its rounding threshold.
  const hex = (...rgb: number[]) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  add('colour.decode-all-codes', 'colour.decode-max-error', { codes: 256 }, 0, () => {
    let worst = 0;
    for (let v = 0; v < 256; v++) p.linearColor(hex(v, 255 - v, (v * 7) % 256)).forEach((c, i) => {
      worst = Math.max(worst, Math.abs(c - refSrgbDecode([v, 255 - v, (v * 7) % 256][i] / 255)));
    });
    return worst;
  });
  add('colour.display-thresholds', 'colour.wrong-codes', { thresholds: 255, offset: 1e-9 }, 0, () => {
    let wrong = 0;
    for (let n = 0; n < 255; n++) {
      const edge = refSrgbDecode((n + 0.5) / 255);
      if (p.displayByte(edge - 1e-9) !== n) wrong++;
      if (p.displayByte(edge + 1e-9) !== n + 1) wrong++;
    }
    return wrong;
  });
  // The view clamps; it has no tone curve.
  for (const [linear, code] of [[-0.5, 0], [0, 0], [1, 255], [4, 255]]) add(`colour.display-clamp.${linear}`, 'colour.display-code', { linear }, code, () => p.displayByte(linear));
  // A pixel half covered by white in front of black is 0.5 in light, code 188. Averaging encoded samples would give 128.
  add('colour.average-then-encode', 'colour.display-code', { surface: 1, behind: 0, edgePx: 40.5, pixel: 40, samples: 16 }, 188, () => {
    const pair = [...wall(0.53125, 9, -9, 9, 2, 0, 0), ...wall(-9, 9, -9, 9, 3, 1, 1)]; // edge at x = 40.5 px
    const r = p.rasterize(scene(pair, [WHITE, { base: [0, 0, 0], unlit: true }]), FRONT, { width: S, height: S, samples: 16, seed: 1 });
    return p.displayByte(r.linear[(32 * S + 40) * 3]);
  });
  // MVR fixture colour: white, black, primaries, a lamp colour, a dark colour and one with three different channels.
  for (const rgb of [[255, 255, 255], [0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 204, 136], [3, 2, 9], [18, 171, 86]]) {
    const e = refXyY(rgb), id = hex(...rgb).slice(1);
    const actual = (i: number) => () => Number(p.hexToCie(hex(...rgb)).split(',')[i]);
    const inputs = { r: rgb[0], g: rgb[1], b: rgb[2] };
    add(`colour.mvr.${id}.x`, 'colour.chromaticity', { ...inputs, axis: 'x' }, e[0], actual(0));
    add(`colour.mvr.${id}.y`, 'colour.chromaticity', { ...inputs, axis: 'y' }, e[1], actual(1));
    add(`colour.mvr.${id}.luminance`, 'colour.luminance', inputs, e[2], actual(2));
  }
  return out;
}

export interface Finding { id: string; severity: 'info' | 'low' | 'medium'; statement: string }
/** Derived by probing the product, not asserted. */
function findingsOf(p: Product): Finding[] {
  const out: Finding[] = [];
  // Probe: a rectangle whose four edges all lie on pixel centres. Inclusive coverage alone cannot decide
  // those pixels; a top-left rule would. Count rows and columns that come out partly covered.
  try {
    const S = 64, r = p.rasterize(scene(wall(-0.40625, 0.21875, -1.15625, 0.09375, 2, 0, 0), [WHITE]), FRONT, { width: S, height: S, samples: 1, seed: 1 });
    const inclusive = refRectPixels(25.5, 35.5, 30.5, 50.5, S, S);
    let got = 0; for (let i = 0; i < r.ids.length; i++) if (r.ids[i] === 0) got++;
    if (got !== inclusive) out.push({
      id: 'no-tie-break-fill-rule', severity: 'info',
      statement: `With every edge exactly on pixel centres, the CPU reference covered ${got} pixels where inclusive edges give ${inclusive} ` +
        'and a top-left rule would give a different but consistent count: rounding decides each centre pixel, so a centre-aligned edge can come out ragged. ' +
        'Shared edges show no cracks (fill.* cases). Matters only if a GPU renderer is compared pixel-exact on centre-aligned edges; the visual tolerance band absorbs it.',
    });
  } catch { /* the measurements already record a throwing rasterizer */ }
  return out;
}

const sha256 = (path: string) => createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');

export function buildOracleReceipt(opts: { product?: Product; revision?: string; dirtyFiles?: string[] } = {}) {
  const measurements = caseList(opts.product ?? PRODUCT);
  const failed = measurements.filter((m) => m.verdict === 'fail').length;
  return {
    schema: SCHEMA,
    domain: 'oracle-render',
    toleranceTable: TOLERANCE_TABLE_VERSION,
    revision: opts.revision ?? null,
    dirtyFiles: opts.dirtyFiles ?? [],
    subject: SUBJECT_FILES.map((path) => ({ path, sha256: sha256(path) })),
    checker: CHECKER_FILES.map((path) => ({ path, sha256: sha256(path) })),
    reference: { path: `${DIR}/reference.mjs`, importsProductCode: false },
    deviceClass: 'cpu-reference',
    evidenceKind: 'fixture',
    measurements,
    findings: findingsOf(opts.product ?? PRODUCT),
    summary: { total: measurements.length, passed: measurements.length - failed, failed },
    verdict: failed === 0 ? 'pass' : 'fail',
    notRun: [
      { area: 'gpu-renderer', reason: 'GPU_RENDERERS in native/render/backend.ts is empty at this revision; only the CPU reference renders.' },
      { area: 'shader-validation', reason: 'No shader is compiled or run here. The WGSL in scripts/backend-spike ran on a software device outside CI (docs/backend-spike.md); the GLSL that client/src/components/lens/fixture-light.ts edits is not checked against this reference.' },
      { area: 'physics-integrator', reason: 'The product has no general integrator; the integrator oracles check the library itself and wait for a product binding.' },
      { area: 'physical-device', reason: 'No GPU or other hardware is used. CPU reference only.' },
    ],
  };
}
export type OracleReceipt = ReturnType<typeof buildOracleReceipt>;
export { REQUIRED_NOT_RUN };

const git = (args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/** The checkout this runs in: its commit, and any judged or checking file that differs from it. */
export function checkoutState() {
  const dirty = git(['status', '--porcelain', '--', ...SUBJECT_FILES, ...CHECKER_FILES]).split('\n').filter(Boolean).map((l) => l.replace(/^\s*\S+\s+/, ''));
  return { revision: git(['rev-parse', 'HEAD']), dirtyFiles: dirty };
}

/** Full check: well formed, passing, and identical to a rebuild from this checkout at the commit the caller trusts. */
export function verifyReceipt(doc: unknown, trustedRevision: string, state = checkoutState(), fresh = buildOracleReceipt(state)) {
  const problems: { code: string; where: string }[] = validateOracleReceipt(doc);
  if (state.revision !== trustedRevision) problems.push({ code: 'checkout-not-trusted-revision', where: state.revision });
  problems.push(...compareReplay(doc, fresh, trustedRevision));
  if ((doc as { verdict?: unknown })?.verdict !== 'pass') problems.push({ code: 'not-passing', where: 'verdict' });
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const outFile = arg('--out'), verifyFile = arg('--verify');
  if (verifyFile) {
    const problems = verifyReceipt(JSON.parse(readFileSync(verifyFile, 'utf8')), arg('--sha') ?? '');
    for (const q of problems.slice(0, 20)) console.log(`${q.code} ${q.where}`);
    console.log(`${verifyFile}: ${problems.length ? `refused (${problems.length} problems)` : 'verified by replay'}`);
    process.exitCode = problems.length ? 1 : 0;
  } else {
    const receipt = buildOracleReceipt(checkoutState());
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    if (outFile) {
      writeFileSync(outFile, text);
      console.log(`${relative(process.cwd(), outFile)}: ${receipt.verdict} ${receipt.summary.passed}/${receipt.summary.total}`);
    } else process.stdout.write(text);
    process.exitCode = receipt.verdict === 'pass' ? 0 : 1;
  }
}
