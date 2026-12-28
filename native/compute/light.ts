/**
 * Simulation recipe `light.direct@1` (#372): direct light from a take's point
 * lights at chosen points, with shadows, on the CPU. E = Σ I·cosθ / d².
 * No reflected light, no beam shapes, no measured fixture data: a planning
 * estimate, not a photometric or safety calculation.
 */
import { cross, dot, length, normalize, scale, sub, type Vec3 } from '../render/math';
import { resolveScene, type Triangle } from '../render/scene';
import { readTake } from '../render/take-manifest';

export interface LightPoint { id: string; position_m: Vec3; normal: Vec3 }
/** A surface this close to either end of the ray is the point's own surface or the lamp, metres. */
const EPS = 1e-6;
/** Rec.709 luminance weights: a coloured lamp gives less light than its white intensity. */
const LUMINANCE: Vec3 = [0.2126, 0.7152, 0.0722];

/** Whether a triangle crosses the segment from `from` along unit `dir`, strictly inside `reach` (Möller–Trumbore, two-sided). */
export function blocks({ p }: Pick<Triangle, 'p'>, from: Vec3, dir: Vec3, reach: number): boolean {
  const e1 = sub(p[1], p[0]), e2 = sub(p[2], p[0]), h = cross(dir, e2), a = dot(e1, h);
  if (Math.abs(a) < 1e-14) return false;
  const s = sub(from, p[0]), u = dot(s, h) / a;
  if (u < 0 || u > 1) return false;
  const q = cross(s, e1), v = dot(dir, q) / a, t = dot(e2, q) / a;
  return v >= 0 && u + v <= 1 && t > EPS && t < reach - EPS;
}
export function directLight(take: Uint8Array, params: { takeDigest: string; points: LightPoint[] }) {
  const { points, takeDigest } = params, finite = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (!Array.isArray(points) || !points.length || points.length > 1024) throw new Error('Give 1 to 1024 points');
  if (points.some(p => typeof p?.id !== 'string' || !finite(p.position_m) || !finite(p.normal) || !(length(p.normal) > 0)) || new Set(points.map(p => p.id)).size !== points.length)
    throw new Error('Every point needs its own id, a finite position and a direction');
  const scene = resolveScene(readTake(take, takeDigest));
  const aimed = scene.lights.find(l => l.beam);
  if (aimed) throw new Error(`Light ${aimed.id} has a beam, which this estimate does not model`);
  return {
    schema: 'scenographist.direct-light/1' as const, evidence: 'cpu-reference' as const, takeDigest, units: 'lux' as const,
    model: 'direct light from point sources; no reflections, beam shapes or measured fixture data' as const,
    points: points.map(point => {
      const normal = normalize(point.normal), lights = scene.lights.map(light => {
        const to = sub(light.position, point.position_m), d = length(to), dir = scale(to, 1 / d), cos = dot(dir, normal);
        if (!(d > EPS)) throw new Error(`Point ${point.id} is inside light ${light.id}`);
        const blocked = cos > 0 && scene.triangles.some(t => blocks(t, point.position_m, dir, d));
        return { id: light.id, blocked, lux: cos > 0 && !blocked ? light.intensityCd * dot(light.color, LUMINANCE) * cos / d ** 2 : 0 };
      });
      return { id: point.id, lux: lights.reduce((n, l) => n + l.lux, 0), lights };
    }),
  };
}
