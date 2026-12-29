/**
 * Geometry recipe `geometry.measure@1` (#372): size, area and volume of every
 * object with a surface in a frozen take, on the CPU in float64. A group has
 * none, and its parts are listed one by one. `notShown` names what the take
 * holds that is not measured, or is measured as a box.
 */
import { cross, dot, length, sub, type Vec3 } from '../render/math';
import { resolveScene, type Triangle } from '../render/scene';
import { readTake } from '../render/take-manifest';

/** Vertices closer than this are one vertex when deciding whether a surface is closed, metres. */
export const WELD_M = 1e-6;
export interface Measured {
  id: string; triangles: number;
  bounds_m: { min: Vec3; max: Vec3 };
  area_m2: number;
  /** null when the surface has a gap: a volume would be meaningless. */
  volume_m3: number | null;
}
function measure(id: string, triangles: Triangle[]): Measured {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let area = 0, volume = 0;
  const edges = new Map<string, number>(), key = (p: Vec3) => p.map(x => Math.round(x / WELD_M)).join(',');
  const origin = triangles[0].p[0];
  for (const { p } of triangles) {
    for (const q of p) for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], q[i]); max[i] = Math.max(max[i], q[i]); }
    area += length(cross(sub(p[1], p[0]), sub(p[2], p[0]))) / 2;
    // From a corner of the object, so distance from the scene origin costs no precision.
    volume += dot(sub(p[0], origin), cross(sub(p[1], origin), sub(p[2], origin))) / 6;
    const k = p.map(key);
    for (let i = 0; i < 3; i++) {
      const a = k[i], b = k[(i + 1) % 3];
      if (a !== b) { const [name, step] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1]; edges.set(name, (edges.get(name) ?? 0) + step); }
    }
  }
  return { id, triangles: triangles.length, bounds_m: { min, max }, area_m2: area, volume_m3: [...edges.values()].every(n => n === 0) ? Math.abs(volume) : null };
}
export function measureTake(take: Uint8Array, takeDigest: string) {
  const read = readTake(take, takeDigest), scene = resolveScene(read);
  return {
    schema: 'scenographist.geometry-measure/1' as const, evidence: 'cpu-reference' as const, takeDigest, units: 'metres' as const, weld_m: WELD_M,
    objects: scene.instances.flatMap(({ id }, index) => { const own = scene.triangles.filter(t => t.instance === index); return own.length ? [measure(id, own)] : []; }),
    ...(read.notShown?.length ? { notShown: read.notShown } : {}),
  };
}
