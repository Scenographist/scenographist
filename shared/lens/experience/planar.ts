/** Bounded XZ primitives used by the optional planning analyses, in metres. */
import type { Vec2 } from "../geometry";
import { boundsSchema, sceneObjectSchema, type Scene } from "../../scene";
import {
  containsPoint,
  distance,
  onSegment,
  pointSegmentDistance,
  validPolygon,
} from "./geometry";

export const PLAN_EPSILON_M = 1e-9;
export const MAX_PLAN_WORK = 2_000_000;
/** Strip and edge visits in one area sum; outlines that cross each other very many times are refused. */
const MAX_AREA_WORK = 10_000_000;
export type PlanPolygon = readonly Vec2[];
export function checkPoint(p: Vec2) {
  if (
    !p ||
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.z) ||
    Math.abs(p.x) > 10000 ||
    Math.abs(p.z) > 10000
  )
    throw new Error("Plan coordinates must be finite metres within ±10000");
}
export function checkPolygon(p: PlanPolygon) {
  if (!Array.isArray(p) || p.length > 64 || p.length < 3)
    throw new Error("Plan polygons need 3–64 vertices");
  p.forEach(checkPoint);
  if (!validPolygon([...p]))
    throw new Error("Plan polygons must be simple and nondegenerate");
}
export function checkWork(work: number) {
  if (!Number.isFinite(work) || work > MAX_PLAN_WORK)
    throw new Error("Planning analysis exceeds its work budget");
}
export function checkIds(items: readonly { id: string }[]) {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (typeof id !== "string" || !id.trim() || id.length > 100 || seen.has(id))
      throw new Error("Planning IDs must be nonempty and unique");
    seen.add(id);
  }
}
export function checkAnalysisScene(scene: Pick<Scene, "objects" | "bounds">) {
  if (!Array.isArray(scene.objects) || scene.objects.length > 1000)
    throw new Error("Planning scene exceeds object budget");
  boundsSchema.parse(scene.bounds);
  checkIds(scene.objects);
  for (const object of scene.objects) {
    sceneObjectSchema.parse(object);
    if (
      Object.values(object.position).some((v) => Math.abs(v) > 10000) ||
      Object.values(object.rotation).some((v) => Math.abs(v) > 360000) ||
      Object.values(object.size).some((v) => v < 1e-6 || v > 20000)
    )
      throw new Error(
        "Object pose or dimensions exceed finite planning bounds",
      );
  }
}
const cross = (a: Vec2, b: Vec2) => a.x * b.z - a.z * b.x;
const sub = (a: Vec2, b: Vec2) => ({ x: a.x - b.x, z: a.z - b.z });
export const along = (a: Vec2, b: Vec2, t: number) => ({
  x: a.x + (b.x - a.x) * t,
  z: a.z + (b.z - a.z) * t,
});
const clamp = (t: number) => Math.max(0, Math.min(1, t));
export interface SegmentContact {
  kind: "crossing" | "touch" | "overlap";
  a: [number, number];
  b: [number, number];
  points: Vec2[];
}
/** Contact of closed segments. Repeated route waypoints are allowed. */
export function segmentContact(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  d: Vec2,
): SegmentContact | null {
  const r = sub(b, a),
    s = sub(d, c),
    q = sub(c, a),
    lr = distance(a, b),
    ls = distance(c, d);
  const fraction = (p: Vec2, origin: Vec2, v: Vec2, l: number) =>
    clamp(((p.x - origin.x) * v.x + (p.z - origin.z) * v.z) / (l * l));
  // Below the declared spatial tolerance, treat the segment as its first
  // point. This also prevents lr*lr underflow for finite subnormal input.
  if (lr <= PLAN_EPSILON_M || ls <= PLAN_EPSILON_M) {
    const p = lr <= PLAN_EPSILON_M ? a : c,
      u = lr <= PLAN_EPSILON_M ? c : a,
      v = lr <= PLAN_EPSILON_M ? d : b;
    if (!onSegment(p, u, v)) return null;
    const ta = lr <= PLAN_EPSILON_M ? 0 : fraction(p, a, r, lr),
      tb = ls <= PLAN_EPSILON_M ? 0 : fraction(p, c, s, ls);
    return { kind: "touch", a: [ta, ta], b: [tb, tb], points: [{ ...p }] };
  }
  const den = cross(r, s);
  // Also parallel when the shorter segment turns away by no more than the tolerance: the edges of two boxes turned
  // together differ by coordinate rounding, and would otherwise meet in one point instead of along their length.
  const parallel =
    Math.abs(den) <=
    Math.max(
      PLAN_EPSILON_M * Math.max(lr, ls),
      8 * Number.EPSILON * (Math.abs(r.x * s.z) + Math.abs(r.z * s.x)),
    );
  if (!parallel) {
    const ta = cross(q, s) / den,
      tb = cross(q, r) / den;
    const ea = PLAN_EPSILON_M / lr,
      eb = PLAN_EPSILON_M / ls;
    if (ta < -ea || ta > 1 + ea || tb < -eb || tb > 1 + eb) return null;
    const u = clamp(ta),
      v = clamp(tb);
    return {
      kind: u > ea && u < 1 - ea && v > eb && v < 1 - eb ? "crossing" : "touch",
      a: [u, u],
      b: [v, v],
      points: [along(a, b, u)],
    };
  }
  if (Math.abs(cross(q, r)) / lr > PLAN_EPSILON_M) return null;
  const t0 = (q.x * r.x + q.z * r.z) / (lr * lr),
    t1 = ((d.x - a.x) * r.x + (d.z - a.z) * r.z) / (lr * lr);
  const lo = Math.max(0, Math.min(t0, t1)),
    hi = Math.min(1, Math.max(t0, t1));
  if ((lo - hi) * lr > PLAN_EPSILON_M) return null;
  const start = clamp(lo),
    end = clamp(Math.max(lo, hi)),
    p = along(a, b, start),
    v = along(a, b, end);
  const bt = [fraction(p, c, s, ls), fraction(v, c, s, ls)].sort(
    (x, y) => x - y,
  ) as [number, number];
  const overlap = (end - start) * lr > PLAN_EPSILON_M;
  return {
    kind: overlap ? "overlap" : "touch",
    a: [start, end],
    b: bt,
    points: overlap ? [p, v] : [p],
  };
}
export const polygonEdges = (p: PlanPolygon) =>
  p.map((a, i) => [a, p[(i + 1) % p.length]] as const);
export function segmentGap(a: Vec2, b: Vec2, c: Vec2, d: Vec2) {
  return segmentContact(a, b, c, d)
    ? 0
    : Math.min(
        pointSegmentDistance(a, c, d),
        pointSegmentDistance(b, c, d),
        pointSegmentDistance(c, a, b),
        pointSegmentDistance(d, a, b),
      );
}
export function pointLocation(
  p: Vec2,
  polygon: PlanPolygon,
): "inside" | "boundary" | "outside" {
  if (polygonEdges(polygon).some(([a, b]) => onSegment(p, a, b)))
    return "boundary";
  return containsPoint(p, [...polygon]) ? "inside" : "outside";
}
/** Partition the complete segment at polygon boundaries, including collinear travel. */
export function segmentZones(a: Vec2, b: Vec2, polygon: PlanPolygon) {
  const cuts = [0, 1];
  for (const [c, d] of polygonEdges(polygon)) {
    const hit = segmentContact(a, b, c, d);
    if (hit) cuts.push(...hit.a);
  }
  cuts.sort((x, y) => x - y);
  const unique = cuts.filter(
    (t, i) => i === 0 || (t - cuts[i - 1]) * distance(a, b) > PLAN_EPSILON_M,
  );
  const intervals: {
    start: number;
    end: number;
    location: "inside" | "boundary";
  }[] = [];
  for (let i = 1; i < unique.length; i++) {
    const start = unique[i - 1],
      end = unique[i];
    const location = pointLocation(along(a, b, (start + end) / 2), polygon);
    if (
      location !== "outside" &&
      (end - start) * distance(a, b) > PLAN_EPSILON_M
    )
      intervals.push({ start, end, location });
  }
  return intervals;
}
type Interval = [number, number];
type Edge = { minX: number; maxX: number; a: Vec2; b: Vec2; owner: number };
/** Sorted, disjoint union. */
function merged(intervals: Interval[]) {
  const out: Interval[] = [];
  for (const [lo, hi] of intervals.sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && lo <= last[1]) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}
/**
 * Area inside `region` and inside at least one of `polygons`, all simple.
 * The plan is cut at every vertex and edge crossing. Between two cuts no edges cross, so the covered length changes
 * linearly and its middle value times the strip's width is the exact area. Nothing is stitched into output rings, so
 * flush, turned edges can only shift the result by coordinate rounding; the Boolean library threw or lost whole pieces.
 */
function coveredArea(region: PlanPolygon, polygons: readonly PlanPolygon[]) {
  const edges: Edge[] = [region, ...polygons].flatMap((polygon, owner) =>
    polygonEdges(polygon)
      .filter(([a, b]) => a.x !== b.x)
      .map(([a, b]) => ({ minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), a, b, owner })),
  );
  edges.sort((p, q) => p.minX - q.minX);
  const cuts = edges.flatMap((e) => [e.minX, e.maxX]);
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length && edges[j].minX < edges[i].maxX; j++) {
      if (edges[i].owner === edges[j].owner) continue;
      const { a, b } = edges[i],
        { a: c, b: d } = edges[j],
        r = sub(b, a),
        s = sub(d, c),
        t = cross(sub(c, a), s) / cross(r, s),
        x = a.x + r.x * t;
      // Not finite for parallel edges, which need no cut.
      if (x > edges[j].minX && x < Math.min(edges[i].maxX, edges[j].maxX)) cuts.push(x);
    }
  cuts.sort((p, q) => p - q);
  let area = 0,
    next = 0,
    work = 0,
    active: Edge[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const lo = cuts[i - 1],
      hi = cuts[i];
    if (hi <= lo) continue;
    const x = lo + (hi - lo) / 2;
    while (next < edges.length && edges[next].minX <= lo) active.push(edges[next++]);
    active = active.filter((e) => e.maxX >= hi);
    work += active.length;
    if (work > MAX_AREA_WORK) throw new Error("Planning analysis exceeds its work budget");
    const crossings = new Map<number, number[]>();
    for (const { a, b, owner } of active) {
      const z = a.z + (b.z - a.z) * ((x - a.x) / (b.x - a.x)),
        list = crossings.get(owner);
      if (list) list.push(z);
      else crossings.set(owner, [z]);
    }
    const inside: Interval[] = [],
      covered: Interval[] = [];
    crossings.forEach((zs, owner) => {
      zs.sort((p, q) => p - q);
      for (let k = 1; k < zs.length; k += 2) (owner === 0 ? inside : covered).push([zs[k - 1], zs[k]]);
    });
    let length = 0;
    const union = merged(covered);
    for (const [p, q] of inside)
      for (const [r, s] of union) length += Math.max(0, Math.min(q, s) - Math.max(p, r));
    area += length * (hi - lo);
  }
  return area;
}
export const intersectionArea = (a: PlanPolygon, b: PlanPolygon) => coveredArea(a, [b]);
export const unionInside = (venue: PlanPolygon, polygons: readonly PlanPolygon[]) => coveredArea(venue, polygons);
/**
 * Boundary-inclusive full polygon containment; vertices alone fail for concave venues.
 * Both polygons are simple, so `inner` lies within `outer` when its whole outline does. Each edge is cut where the
 * outer outline meets it and beside each outer corner; between cuts the outline is straight, so the cuts and midpoints
 * decide. An overhang up to PLAN_EPSILON_M counts as touching. The Boolean library is not used here: it can throw, or
 * leave slivers, for turned boxes that sit flush with an edge.
 */
export function polygonWithin(inner: PlanPolygon, outer: PlanPolygon) {
  return polygonEdges(inner).every(([a, b]) => {
    const length = distance(a, b);
    if (length <= PLAN_EPSILON_M) return pointLocation(a, outer) !== "outside";
    const cuts = [0, 1];
    for (const [c, d] of polygonEdges(outer)) {
      const hit = segmentContact(a, b, c, d);
      if (hit) cuts.push(...hit.a);
      cuts.push(clamp(((c.x - a.x) * (b.x - a.x) + (c.z - a.z) * (b.z - a.z)) / (length * length)));
    }
    cuts.sort((x, y) => x - y);
    return cuts.every(
      (t, i) =>
        pointLocation(along(a, b, t), outer) !== "outside" &&
        (i === 0 || pointLocation(along(a, b, (cuts[i - 1] + t) / 2), outer) !== "outside"),
    );
  });
}
