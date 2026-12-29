/**
 * Simulation recipe `light.direct@1` (#372): direct light from a take's point
 * lights at chosen points, with shadows, on the CPU. E = Σ I·s·cosθ / d²,
 * where s is the beam's strength in that direction, as the renderer has it.
 * No reflected light and no measured fixture data: a planning estimate, not a
 * photometric or safety calculation. `notShown` names what the take holds and
 * this leaves out, such as a lamp whose output is not known.
 */
import { beamShape } from '../../shared/lens/stage/light';
import { dot, length, normalize, scale, sub, type Vec3 } from '../render/math';
import { resolveScene, type Triangle } from '../render/scene';
import { readTake } from '../render/take-manifest';

export interface LightPoint { id: string; position_m: Vec3; normal: Vec3 }
/** A surface this close to either end of the ray is the point's own surface or the lamp, metres. */
const EPS = 1e-6;
/** Rec.709 luminance weights: a coloured lamp gives less light than its white intensity. */
const LUMINANCE: Vec3 = [0.2126, 0.7152, 0.0722];

/**
 * Whether a triangle crosses the segment from `from` along unit `dir`, strictly inside `reach`, seen from either side.
 * After Woop, Benthin and Wald (2013): two triangles that share an edge work out the same area for it with opposite
 * signs, so no ray slips between them.
 */
export function blocks({ p }: Pick<Triangle, 'p'>, from: Vec3, dir: Vec3, reach: number): boolean {
  const dx = Math.abs(dir[0]), dy = Math.abs(dir[1]), dz = Math.abs(dir[2]), z = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2, x = z === 2 ? 0 : z + 1, y = x === 2 ? 0 : x + 1;
  const leanX = dir[x] / dir[z], leanY = dir[y] / dir[z], [a, b, c] = p;
  const az = a[z] - from[z], bz = b[z] - from[z], cz = c[z] - from[z];
  const ax = a[x] - from[x] - leanX * az, ay = a[y] - from[y] - leanY * az, bx = b[x] - from[x] - leanX * bz, by = b[y] - from[y] - leanY * bz, cx = c[x] - from[x] - leanX * cz, cy = c[y] - from[y] - leanY * cz;
  const u = cx * by - cy * bx, v = ax * cy - ay * cx, w = bx * ay - by * ax, area = u + v + w;
  if (((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) || area === 0) return false;
  const t = (u * az + v * bz + w * cz) / area / dir[z];
  return t > EPS && t < reach - EPS;
}
export function directLight(take: Uint8Array, params: { takeDigest: string; points: LightPoint[] }) {
  const { points, takeDigest } = params, finite = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (!Array.isArray(points) || !points.length || points.length > 1024) throw new Error('Give 1 to 1024 points');
  if (points.some(p => typeof p?.id !== 'string' || !finite(p.position_m) || !finite(p.normal) || !(length(p.normal) > 0)) || new Set(points.map(p => p.id)).size !== points.length)
    throw new Error('Every point needs its own id, a finite position and a direction');
  const read = readTake(take, takeDigest), scene = resolveScene(read);
  return {
    schema: 'scenographist.direct-light/1' as const, evidence: 'cpu-reference' as const, takeDigest, units: 'lux' as const,
    model: 'direct light from point sources with even or smooth beams; no reflections or measured fixture data' as const,
    points: points.map(point => {
      const normal = normalize(point.normal), lights = scene.lights.map(light => {
        const to = sub(light.position, point.position_m), d = length(to), dir = scale(to, 1 / d), cos = dot(dir, normal);
        if (!(d > EPS)) throw new Error(`Point ${point.id} is inside light ${light.id}`);
        const shape = light.beam ? beamShape(light.beam, (Math.acos(Math.max(-1, Math.min(1, -dot(light.beam.direction, dir)))) * 180) / Math.PI) : 1;
        const blocked = cos > 0 && scene.triangles.some(t => blocks(t, point.position_m, dir, d));
        return { id: light.id, blocked, lux: cos > 0 && !blocked ? light.intensityCd * shape * dot(light.color, LUMINANCE) * cos / d ** 2 : 0 };
      });
      return { id: point.id, lux: lights.reduce((n, l) => n + l.lux, 0), lights };
    }),
    ...(read.notShown?.length ? { notShown: read.notShown } : {}),
  };
}
