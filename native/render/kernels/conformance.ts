/** Deterministic cases and the pass rules of spec.json. A candidate gets float32 and int32 words in, and gives the same out. */
import { readFileSync } from 'node:fs';
import { srgbEncode } from '../color';
import { cross, mulberry32, normalize, type Vec3 } from '../math';
import * as ref from './reference';
import type { Numbers } from './reference';

export const SPEC = JSON.parse(readFileSync(new URL('./spec.json', import.meta.url), 'utf8')) as {
  device: { subPixelPrecisionBits: number };
  dispatch: { maxInvocationsPerWorkgroup: number; maxWorkgroupsPerDispatch: number; maxStorageBindingBytes: number };
  fixtures: { seed: number; inputsSha256: string; expectedSha256: string; added: { seed: number; inputsSha256: string; expectedSha256: string } };
  bands: { edgePixels: number; texel: number; displayCode: number; beamRadians: number };
  kernels: Record<string, { params: string; in: string; out: string; range: string; ops: number; tolerance: string; failure: string }>;
};
const u = 2 ** -23, { bands } = SPEC, ops = (id: KernelId) => SPEC.kernels[id].ops * u, f = Math.fround;

export type KernelId = 'world-to-view' | 'near-clip' | 'perspective-project' | 'coverage' | 'depth-test' | 'perspective-correct-interpolation'
  | 'texture-nearest' | 'lambert-point-lights' | 'proxy-hatch' | 'sample-accumulate' | 'id-pass' | 'display-encode' | 'beam-shape' | 'texture-wrap';
/** One dispatch: the same parameters, many records. */
export interface Case { kernel: KernelId; name: string; params: number[]; records: number[][] }
interface Kernel {
  /** One letter per word: f = float32, i = int32. */
  in: string; out: string;
  reference: (v: Numbers, p: number[]) => number[];
  /** The largest accepted difference per output, or null when spec.json leaves this record unscored. */
  limits: (v: Numbers, p: number[], expected: number[]) => number[] | null;
}

const sum = (n: number[]) => n.reduce((a, b) => a + b, 0), abs = Math.abs, repeat = (s: string, n: number) => s.repeat(n);
/** Distance from the sample to each edge's line, and each height, in pixels. */
function edges(v: Numbers) {
  const p = [0, 1, 2].map(i => [v[i * 2], v[i * 2 + 1]]), s = [v[6], v[7]];
  const doubled = (a: number[], b: number[], c: number[]) => abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
  const lengths = [0, 1, 2].map(i => Math.hypot(p[(i + 1) % 3][0] - p[(i + 2) % 3][0], p[(i + 1) % 3][1] - p[(i + 2) % 3][1])), area = doubled(p[0], p[1], p[2]);
  return { area, distances: lengths.map((l, i) => doubled(p[(i + 1) % 3], p[(i + 2) % 3], s) / l), heights: lengths.map(l => area / l) };
}
const nearEdge = (v: Numbers) => { const e = edges(v); return e.area > 0 && Math.min(...e.distances) <= bands.edgePixels; };

export const KERNEL: Record<KernelId, Kernel> = {
  'world-to-view': { in: repeat('f', 3), out: 'fff', reference: ref.worldToView,
    limits: (v, p) => [3, 6, 9].map(o => ops('world-to-view') * sum([0, 1, 2].map(k => abs((v[k] - p[k]) * p[o + k])))) },
  'near-clip': { in: repeat('f', 24), out: 'i' + repeat('f', 32), reference: (v, p) => ref.nearClip(v, p),
    limits: (v, [near]) => {
      const out = [0];
      for (let i = 0; i < 3; i++) {
        const a = i * 8, b = ((i + 1) % 3) * 8, inside = [v[a + 2] >= near, v[b + 2] >= near], edge = Array.from({ length: 8 }, (_, k) => ops('near-clip') * (abs(v[a + k]) + abs(v[b + k])));
        out.push(...(inside[0] ? edge : []), ...(inside[0] !== inside[1] ? edge : []));
      }
      return [...out, ...new Array(33 - out.length).fill(0)];
    } },
  'perspective-project': { in: 'fff', out: 'fff', reference: ref.perspectiveProject,
    limits: (v, p, e) => [ops('perspective-project') * (abs(v[0] / v[2] / (p[0] * p[1])) + 1) * p[2], ops('perspective-project') * (abs(v[1] / v[2] / p[0]) + 1) * p[3], 4 * u * e[2]] },
  coverage: { in: repeat('f', 8), out: 'ifff', reference: ref.coverage,
    limits: (v, _p, e) => { if (nearEdge(v)) return null; const b = e[0] ? bands.edgePixels * sum(edges(v).heights.map(h => 1 / h)) : 0; return [0, b, b, b]; } },
  'depth-test': { in: repeat('fi', 4), out: 'fi', reference: ref.depthTest, limits: () => [0, 0] },
  'perspective-correct-interpolation': { in: repeat('f', 21), out: repeat('f', 5), reference: ref.interpolate,
    limits: v => [6, 7, 12, 13, 14].map((o, i) => ops('perspective-correct-interpolation') * Math.max(...[0, 1, 2].map(k => abs(v[o + k * (i < 2 ? 2 : 3)])))) },
  'texture-nearest': { in: 'ff', out: 'fff', reference: ref.textureNearest,
    limits: (v, p) => [0, 1].some(k => { const x = v[k] * p[k]; return x > 0 && x < p[k] && abs(x - Math.round(x)) <= bands.texel && x !== Math.round(x); }) ? null : [0, 0, 0] },
  'lambert-point-lights': { in: repeat('f', 9) + 'i', out: 'fff', reference: ref.lambert,
    limits: (v, p) => {
      if (v[9]) return [0, 0, 0];
      const reach = [0, 0, 0];
      for (let i = 5; i < p.length; i += 7) {
        const d2 = sum([0, 1, 2].map(k => (p[i + k] - v[3 + k]) ** 2));
        if (d2) reach.forEach((_, k) => { reach[k] += (v[k] * p[i + 3 + k] * p[i + 6]) / (Math.PI * d2); });
      }
      return reach.map((r, k) => p[4] * (4 * u * p[3] * v[k] + ops('lambert-point-lights') * r));
    } },
  'proxy-hatch': { in: repeat('f', 5) + 'i', out: 'fff', reference: ref.proxyHatch, limits: v => [0, 1, 2].map(k => v[5] ? ops('proxy-hatch') * (abs(v[k]) + 1) : 0) },
  'sample-accumulate': { in: repeat('f', 192), out: 'fff', reference: (v, p) => ref.accumulate(v, p), limits: (_v, p, e) => e.map(x => (p[0] + 3) * u * x) },
  'id-pass': { in: 'ii' + repeat(repeat('f', 9) + 'i', 2), out: 'i', reference: ref.idPass,
    limits: v => {
      const tri = [2, 12].map(o => [v[o], v[o + 1], v[o + 3], v[o + 4], v[o + 6], v[o + 7], v[0] + 0.5, v[1] + 0.5]);
      if (tri.some(nearEdge)) return null;
      const w = tri.map((t, i) => { const [hit, ...b] = ref.coverage(t), o = 2 + i * 10; return hit ? b[0] * v[o + 2] + b[1] * v[o + 5] + b[2] * v[o + 8] : 0; });
      const same = Array.from({ length: 9 }, (_, k) => v[2 + k] === v[12 + k]).every(Boolean);
      return w[0] && w[1] && !same && abs(w[0] - w[1]) <= 32 * u * Math.max(...w) ? null : [0];
    } },
  'display-encode': { in: 'fff', out: 'iii', reference: ref.displayEncode,
    limits: v => [0, 1, 2].map(k => { const x = srgbEncode(v[k]) * 255; return abs(x - Math.floor(x) - 0.5) <= bands.displayCode ? 1 : 0; }) },
  'beam-shape': { in: 'fff', out: 'f', reference: ref.beamShape,
    limits: (v, p, [s]) => {
      const angle = ref.beamAngleAt(v, p), [half, n] = [p[6], p[7]], at = (a: number) => ref.beamStrength(Math.max(0, a), half, n);
      if (!n) return abs(angle - half) <= bands.beamRadians ? null : [0];
      const r = angle / half, q = Math.LN2 * r ** n, t = r ? n * abs(Math.log2(r)) : 0;
      return [Math.max(at(angle - bands.beamRadians) - s, s - at(angle + bands.beamRadians)) + (s ? s * u * (5 * q * (t + n + 1) + 2 * q + 3) : 0) + 2 ** -60];
    } },
  'texture-wrap': { in: 'ff', out: 'ff', reference: ref.textureWrap, limits: (_v, p) => [0, 1].map(k => [0, 1, 4][p[k]] * u) },
};

/** The host's own refusal, before any dispatch: WGSL lets a device assume that NaN and infinity never happen. */
export function checkCase({ kernel, name, params, records }: Case) {
  const words = KERNEL[kernel].in;
  if (!params.every(Number.isFinite)) throw new RangeError(`${kernel}, ${name}: a parameter is not a finite number`);
  records.forEach((r, i) => {
    if (r.length !== words.length) throw new RangeError(`${kernel}, ${name}: record ${i} has ${r.length} words instead of ${words.length}`);
    r.forEach((x, k) => {
      if (!Number.isFinite(x) || (words[k] === 'i' ? x !== (x | 0) : x !== f(x))) throw new RangeError(`${kernel}, ${name}: record ${i}, word ${k} is not a finite ${words[k] === 'i' ? 'int32' : 'float32'}`);
    });
  });
}

/** A vector of random size and place, from a pinned seed. */
function source(seed: number) {
  const r = mulberry32(seed), within = (lo: number, hi: number) => f(lo + (hi - lo) * r());
  return { within, vec: (s: number): Vec3 => [within(-s, s), within(-s, s), within(-s, s)], int: (n: number) => Math.floor(r() * n) };
}
const many = (n: number, make: (i: number) => number[]) => Array.from({ length: n }, (_, i) => make(i).map(x => x === (x | 0) ? x : f(x)));

export const cases = (): Case[] => [...firstCases(), ...addedCases()];

function firstCases(): Case[] {
  const { within, vec, int } = source(SPEC.fixtures.seed), unit = (): Vec3 => normalize(vec(1)).map(f) as Vec3;
  const axes = () => { const w = unit(), r = normalize(cross(w, [0, 1, 0])), up = cross(r, w); return [...r, ...up, ...w].map(f); };
  const vertex = (z: number) => [...vec(20).slice(0, 2), z, ...vec(1000), within(0, 1), within(0, 1)];
  const triangle = (size: number, x = within(0, 1280), y = within(0, 720)) => [0, 1, 2].flatMap(() => [f(x + within(-size, size)), f(y + within(-size, size))]);
  const texture = (w: number, h: number) => [w, h, ...Array.from({ length: w * h * 3 }, () => within(0, 1))];
  const lights = (n: number) => Array.from({ length: n }, () => [...vec(8), within(0, 1), within(0, 1), within(0, 1), within(0, 5000)]).flat();
  const facing = [0, 0, 5, f(0.08), 1], id = () => int(2 ** 31), screen = (size: number) => { const t = triangle(size, 0, 0); return [0, 1, 2].flatMap(i => [t[i * 2], t[i * 2 + 1], within(0.01, 5)]); };
  const big = [-1000, -1000, 1, 3000, -1000, 1, -1000, 3000, 1];
  return [
    { kernel: 'world-to-view', name: 'random points and cameras near the origin', params: [...vec(5), ...axes()], records: many(256, () => vec(20)) },
    { kernel: 'world-to-view', name: 'a stage 1000 m from the origin', params: [f(999.9), f(1.4), f(-998.7), ...axes()], records: many(256, () => [within(990, 1000), within(0, 5), within(-1000, -990)]) },
    { kernel: 'near-clip', name: 'random triangles across the plane', params: [f(0.1)], records: many(256, () => [0, 1, 2].flatMap(() => vertex(within(-5, 5)))) },
    { kernel: 'near-clip', name: 'all in front, all behind, one corner on the plane', params: [0.5], records: [[1, 2, 3], [-1, -2, -3], [0.5, 1, 2], [0.5, -1, -2], [0.5, 0.5, 0.5]].map(z => z.flatMap(d => vertex(d))) },
    { kernel: 'perspective-project', name: 'inside a 4096 × 2304 frame', params: [f(Math.tan((25 * Math.PI) / 180)), f(4096 / 2304), 4096, 2304], records: many(256, () => { const z = within(0.1, 60); return [within(-0.8, 0.8) * z, within(-0.45, 0.45) * z, z]; }) },
    { kernel: 'perspective-project', name: 'far outside the frame', params: [1, 1, 320, 180], records: many(64, () => [within(-50, 50), within(-50, 50), within(0.1, 1)]) },
    { kernel: 'coverage', name: 'random triangles and samples', params: [], records: many(1024, i => { const t = triangle([1, 5, 60, 900][i % 4], 640, 360); return [...t, f((t[0] + t[2] + t[4]) / 3 + within(-1, 1) * [1, 4, 40, 500][i % 4]), f((t[1] + t[3] + t[5]) / 3)]; }) },
    { kernel: 'coverage', name: 'no area: a point, a line and a repeated corner', params: [], records: [[4, 4, 4, 4, 4, 4, 4, 4], [0, 0, 8, 8, 4, 4, 4, 4], [2, 2, 2, 2, 9, 5, 2, 2]] },
    // Records 2k and 2k + 1 are the two halves of one square, sampled on their shared side.
    { kernel: 'coverage', name: 'shared side', params: [], records: [0.5, 1.5, 7.5].flatMap(s => [[0, 0, 8, 0, 8, 8, s, s], [0, 0, 8, 8, 0, 8, s, s]]) },
    { kernel: 'depth-test', name: 'random draws, some equal, some absent', params: [], records: many(512, () => { const w = [within(0.001, 10), within(0.001, 10)]; return [0, 1, 2, 3].flatMap(() => [[0, ...w][int(3)], id()]); }) },
    { kernel: 'depth-test', name: 'neighbouring float32 depths', params: [], records: [[f(1 / 25), 1, f(f(1 / 25) + 2 ** -28), 2, f(1 / 25), 3, 0, 4], [f(1 / 25), 1, f(1 / 25), 2, 0, 3, 0, 4], [0, 1, 0, 2, 0, 3, 0, 4]] },
    { kernel: 'perspective-correct-interpolation', name: 'random corners', params: [], records: many(256, () => { const b0 = within(0, 1), b1 = f(within(0, 1) * (1 - b0)); return [b0, b1, f(Math.max(0, 1 - b0 - b1)), within(0.001, 10), within(0.001, 10), within(0.001, 10), ...Array.from({ length: 6 }, () => within(0, 1)), ...vec(50), ...vec(50), ...vec(50)]; }) },
    { kernel: 'texture-nearest', name: '7 × 5 texels, inside and outside', params: texture(7, 5), records: many(512, () => [within(-0.5, 1.5), within(-0.5, 1.5)]) },
    { kernel: 'texture-nearest', name: 'corners, exact boundaries and far outside', params: texture(4, 4), records: [[0, 0], [1, 1], [0.25, 0.5], [0.75, 0.25], [-9, 9], [1e6, -1e6]] },
    { kernel: 'lambert-point-lights', name: 'eight lights', params: [...vec(6), f(0.08), 1.5, ...lights(8)], records: many(256, i => [within(0, 1), within(0, 1), within(0, 1), ...vec(6), ...unit(), i % 8 ? 0 : 1]) },
    { kernel: 'lambert-point-lights', name: 'light at the point, behind it, and none lit', params: [...facing, 0, 0, 0, 1, 1, 1, 100, 0, 0, -3, 1, 1, 1, 100], records: [[0.5, 0.5, 0.5, 0, 0, 0, 0, 0, 1, 0], [0.5, 0.5, 0.5, 0, 0, 0, 0, 0, -1, 0], [4, 2, 1, 0, 0, 0, 0, 0, 1, 1]] },
    { kernel: 'lambert-point-lights', name: 'no lights', params: facing, records: [[0.5, 0.25, 1, 0, 0, 0, 0, 0, 1, 0]] },
    { kernel: 'proxy-hatch', name: 'every stripe edge on pixel centres to 8192', params: [], records: many(2730, i => [0.25, 0.5, 2, i * 3 + 0.5, i * 3 + 5.5, 1]) },
    { kernel: 'proxy-hatch', name: 'jittered samples, half not proxies', params: [], records: many(256, i => [within(0, 4), within(0, 4), within(0, 4), within(0, 4096), within(0, 2304), i % 2]) },
    ...[1, 4, 16, 64].map(n => ({ kernel: 'sample-accumulate' as const, name: `${n} sample${n > 1 ? 's' : ''}`, params: [n], records: many(32, i => Array.from({ length: 192 }, (_, k) => k < n * 3 ? within(0, i % 4 ? 1 : 65504) : 0)) })),
    { kernel: 'id-pass', name: 'random pairs', params: [], records: many(512, () => [int(64) - 32, int(64) - 32, ...screen(60), id(), ...screen(60), id()]) },
    { kernel: 'id-pass', name: 'tie, large ids and background', params: [], records: [[4, 4, ...big, 16777217, ...big, 5], [4, 4, ...big, 5, ...big, 16777217], [4, 4, ...big, 2147483647, ...big.map((x, k) => k % 3 === 2 ? 0.5 : x), 0], [-2000, 0, ...big, 1, ...big, 2]] },
    { kernel: 'display-encode', name: 'every code value and its neighbours', params: [], records: many(256, i => { const e = i / 255, x = e <= 0.04045 ? e / 12.92 : ((e + 0.055) / 1.055) ** 2.4; return [x, x * 0.999, x * 1.001]; }) },
    { kernel: 'display-encode', name: 'outside the range, and the curve\'s join', params: [], records: [[-1, 0, 1], [2, 65504, -65504], [f(0.0031308), f(0.0031307), f(0.0031309)]] },
  ];
}

/** From their own seed, so the cases above keep their pinned bytes. */
function addedCases(): Case[] {
  const { within, vec, int } = source(SPEC.fixtures.added.seed), unit = (): Vec3 => normalize(vec(1)).map(f) as Vec3;
  /** Points from the axis out to `reach` times the half beam angle, 0.5 to 40 m away. */
  const beam = (name: string, beamAngle: number, fieldAngle: number | undefined, reach: number): Case => {
    const d = unit(), [x, y, z] = d, position = vec(20), params = ref.beamParams({ position, beam: { direction: d, beamAngle, fieldAngle } }).map(f);
    const side = normalize(cross(d, abs(y) < 0.9 ? [0, 1, 0] : [1, 0, 0])), up = cross(side, d);
    return { kernel: 'beam-shape', name, params, records: many(256, i => {
      const a = Math.min(Math.PI, (i < 2 ? 0 : within(0, reach)) * params[6]), turn = within(0, 2 * Math.PI), far = within(0.5, 40);
      return [x, y, z].map((c, k) => position[k] + far * (Math.cos(a) * c + Math.sin(a) * (Math.cos(turn) * side[k] + Math.sin(turn) * up[k])));
    }) };
  };
  const wraps = (u: number, v: number, name: string): Case => ({ kernel: 'texture-wrap', name, params: [u, v], records: [
    ...many(128, () => [within(-4, 4), within(-4, 4)]), ...many(32, () => [int(2001) - 1000 + within(0, 1), int(2001) - 1000 + within(0, 1)]),
    ...[[0, 1], [1, 0], [-1, 2], [2, -1], [-2, 3], [0.5, -0.5], [f(-1e-9), f(1e-9)], [1.5, 2.5]]] });
  return [
    beam('a profile spot, 19° and 26°', 19, 26, 3), beam('a narrow beam, 1° and 2°', 1, 2, 4), beam('a wide flood, 120° and 170°', 120, 170, 3),
    beam('a soft field, 10° and 60°', 10, 60, 12), beam('nearly even, 30° and 30.3°', 30, 30.3, 1.2),
    beam('an even cone, 36°', 36, undefined, 2), beam('a narrow even cone, 1°', 1, undefined, 2),
    wraps(1, 1, 'repeat'), wraps(2, 2, 'mirror'), wraps(1, 2, 'repeat across, mirror down'), wraps(0, 0, 'clamp leaves it alone'),
  ];
}

export interface Verdict { kernel: KernelId; name: string; pass: boolean; records: number; scored: number; failures: number; /** Largest difference as a share of its limit; 0 when every limit is exact. */ worst: number; first: string | null }
/** `seen` holds one array of numbers per record. */
export function judge(c: Case, seen: number[][]): Verdict {
  const k = KERNEL[c.kernel], problems: string[] = [];
  let scored = 0, worst = 0;
  if (seen.length !== c.records.length) throw new RangeError(`${c.kernel}, ${c.name}: ${seen.length} results for ${c.records.length} records`);
  c.records.forEach((v, i) => {
    const expected = k.reference(v, c.params), limits = k.limits(v, c.params, expected), got = seen[i];
    if (got.length !== k.out.length) throw new RangeError(`${c.kernel}, ${c.name}: result ${i} has ${got.length} words instead of ${k.out.length}`);
    if (c.kernel === 'coverage' && c.name === 'shared side' && i % 2 && !(seen[i - 1][0] || got[0])) problems.push(`records ${i - 1} and ${i}: neither half covers their shared side`);
    if (!limits) return;
    scored++;
    const wrong = expected.findIndex((e, j) => { const d = abs(got[j] - e); if (limits[j] > 0 && k.out[j] === 'f') worst = Math.max(worst, d / limits[j]); return !(d <= limits[j]); });
    if (wrong >= 0) problems.push(`record ${i}, word ${wrong}: ${got[wrong]} instead of ${expected[wrong]} ± ${limits[wrong]}`);
  });
  return { kernel: c.kernel, name: c.name, pass: !problems.length, records: seen.length, scored, failures: problems.length, worst, first: problems[0] ?? null };
}
