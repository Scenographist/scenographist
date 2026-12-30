/**
 * The render kernels of #446, one record at a time, on the CPU in float64.
 * spec.json states shapes, ranges and limits; `conformance.ts` applies them.
 * The arithmetic is that of raster.ts and color.ts: conformance-suite.ts rebuilds
 * a whole still from these functions and requires the same bits.
 *
 * Nothing here runs on a device or chooses a backend (D5).
 */
import { displayByte } from '../color';
import { add, dot, normalize, scale, sub, type Vec3 } from '../math';
import { wrapped } from '../raster';
import type { ResolvedScene } from '../scene';

type LightParams = ResolvedScene['lights'][number];

export type Numbers = ArrayLike<number>;
const at3 = (a: Numbers, i: number): Vec3 => [a[i], a[i + 1], a[i + 2]];

export const worldToView = (v: Numbers, p: Numbers) => { const d = sub(at3(v, 0), at3(p, 0)); return [dot(d, at3(p, 3)), dot(d, at3(p, 6)), dot(d, at3(p, 9))]; };

/** Up to four vertices of view[3], world[3], uv[2], in polygon order. */
export function nearClip(v: Numbers, [near]: Numbers & Iterable<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const a = Array.from({ length: 8 }, (_, k) => v[i * 8 + k]), b = Array.from({ length: 8 }, (_, k) => v[((i + 1) % 3) * 8 + k]);
    if (a[2] >= near) out.push(...a);
    if (a[2] >= near !== b[2] >= near) { const t = (near - a[2]) / (b[2] - a[2]); out.push(...a.map((x, k) => x + (b[k] - x) * t)); }
  }
  return [out.length / 8, ...out, ...new Array(32 - out.length).fill(0)];
}

export const perspectiveProject = (v: Numbers, p: Numbers) => {
  const [t, aspect, W, H] = [p[0], p[1], p[2], p[3]];
  return [((v[0] / v[2] / (t * aspect) + 1) / 2) * W, ((1 - v[1] / v[2] / t) / 2) * H, 1 / v[2]];
};

export function coverage(v: Numbers): number[] {
  const [x0, y0, x1, y1, x2, y2, sx, sy] = Array.from(v), area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(area) < 1e-12) return [0, 0, 0, 0];
  const b0 = ((x1 - sx) * (y2 - sy) - (x2 - sx) * (y1 - sy)) / area, b1 = ((x2 - sx) * (y0 - sy) - (x0 - sx) * (y2 - sy)) / area, b2 = 1 - b0 - b1;
  return b0 < 0 || b1 < 0 || b2 < 0 ? [0, 0, 0, 0] : [1, b0, b1, b2];
}

export function depthTest(v: Numbers): number[] {
  let depth = 0, id = -1;
  for (let i = 0; i < v.length; i += 2) { const w = Math.fround(v[i]); if (w > depth) { depth = w; id = v[i + 1]; } }
  return [depth, id];
}

export function interpolate(v: Numbers): number[] {
  const iw = v[0] * v[3] + v[1] * v[4] + v[2] * v[5], k = [0, 1, 2].map(i => (v[i] * v[3 + i]) / iw), mix = (o: number, n: number) => k[0] * v[o] + k[1] * v[o + n] + k[2] * v[o + 2 * n];
  return [mix(6, 2), mix(7, 2), mix(12, 3), mix(13, 3), mix(14, 3)];
}

export function textureNearest(v: Numbers, p: Numbers): number[] {
  const texel = (u: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(u * n)));
  const i = 2 + (texel(v[1], p[1]) * p[0] + texel(v[0], p[0])) * 3;
  return [p[i], p[i + 1], p[i + 2]];
}

/** Each light's own part, so the limit can follow the light that is there. */
export function lightTerms(v: Numbers, p: Numbers): Vec3[] {
  const albedo = at3(v, 0), P = at3(v, 3), out: Vec3[] = [];
  let N = at3(v, 6);
  if (dot(N, sub(at3(p, 0), P)) < 0) N = scale(N, -1);
  for (let i = 5; i < p.length; i += 7) {
    const L = sub(at3(p, i), P), d2 = dot(L, L), cos = dot(N, normalize(L));
    if (cos <= 0) continue;
    const e = (p[i + 6] * cos) / d2 / Math.PI;
    out.push([albedo[0] * p[i + 3] * e, albedo[1] * p[i + 4] * e, albedo[2] * p[i + 5] * e]);
  }
  return out;
}
export const lambert = (v: Numbers, p: Numbers): number[] => v[9] ? at3(v, 0) : scale(lightTerms(v, p).reduce(add, scale(at3(v, 0), p[3])), p[4]);

export const proxyHatch = (v: Numbers): number[] => v[5] && Math.floor((v[3] + v[4]) / 6) % 2 === 0 ? [0.5 * v[0] + 0.5, 0.5 * v[1], 0.5 * v[2] + 0.5] : at3(v, 0);

/** Sums at float32, like the accumulation buffer. */
export function accumulate(v: Numbers, [n]: Numbers & Iterable<number>): number[] {
  const sum = new Float32Array(3);
  for (let i = 0; i < n * 3; i++) sum[i % 3] += v[i];
  return [0, 1, 2].map(k => Math.fround(sum[k] / n));
}

export function idPass(v: Numbers): number[] {
  const fragments = [2, 12].flatMap(o => {
    const [hit, ...b] = coverage([v[o], v[o + 1], v[o + 3], v[o + 4], v[o + 6], v[o + 7], v[0] + 0.5, v[1] + 0.5]);
    return [hit ? b[0] * v[o + 2] + b[1] * v[o + 5] + b[2] * v[o + 8] : 0, v[o + 9]];
  });
  return [depthTest(fragments)[1]];
}

export const displayEncode = (v: Numbers): number[] => [displayByte(v[0]), displayByte(v[1]), displayByte(v[2])];

/** What the host gives beam-shape for one light: position, axis, half beam angle in radians, exponent (0 = even cone). */
export function beamParams({ position, beam }: Pick<LightParams, 'position'> & { beam: NonNullable<LightParams['beam']> }): number[] {
  const { direction, beamAngle, fieldAngle = beamAngle } = beam;
  return [...position, ...direction, (beamAngle * Math.PI) / 360, fieldAngle <= beamAngle * 1.001 ? 0 : Math.log(Math.log(10) / Math.LN2) / Math.log(fieldAngle / beamAngle)];
}
/** Radians between the light's axis and the way to the point. */
export function beamAngleAt(v: Numbers, p: Numbers): number {
  const axis = at3(p, 3);
  return Math.acos(Math.max(-1, Math.min(1, -dot(axis, normalize(sub(at3(p, 0), at3(v, 0)))) / Math.hypot(...axis))));
}
export const beamStrength = (angle: number, half: number, n: number) => n ? Math.exp(-Math.LN2 * (angle / half) ** n) : angle <= half ? 1 : 0;
export const beamShape = (v: Numbers, p: Numbers): number[] => [beamStrength(beamAngleAt(v, p), p[6], p[7])];

const WRAPS = ['clamp', 'repeat', 'mirror'] as const;
export const textureWrap = (v: Numbers, p: Numbers): number[] => [wrapped(v[0], WRAPS[p[0]]), wrapped(v[1], WRAPS[p[1]])];
