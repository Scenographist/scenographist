// Player metrics, overlays and kit grouping for the games lens (#17).
// Pure; computed in the browser with no credit cost.
import { formatLengthIn, type DisplayUnits } from "../../units";
import type { SceneObject } from "../../scene";
import {
  boxOf,
  deg,
  planGap,
  segmentHitsObject,
  type Vec3,
  openingType,
} from "../geometry";
import type { GamesSettings } from "./schema";
import { colliders, surfaceHeight } from "./collision";

export interface MetricViolation {
  kind: "narrow-door" | "low-door" | "gap-too-wide" | "gap-too-high";
  objectIds: string[];
  measured: number;
  limit: number;
  message: string;
}
const isDoor = (o: SceneObject) =>
  o.kind === "opening" ? openingType(o) === "door" : /\bdoor/i.test(o.role) || /\bdoor/i.test(o.name);
/** Clear width of an opening is the larger plan dimension; depth is the wall. */
export function openingSize(o: Pick<SceneObject, "size">) {
  return { width: Math.max(o.size.width, o.size.depth), height: o.size.height };
}
const walkableKinds = new Set(["platform", "stair", "ramp", "box", "volume"]);
const connectorKinds = new Set(["stair", "ramp"]);
export function walkableSurfaces(objects: SceneObject[]) {
  return objects.filter(
    (o) =>
      o.visible &&
      walkableKinds.has(o.kind) &&
      Math.abs(o.rotation.x) < 1e-6 &&
      Math.abs(o.rotation.z) < 1e-6,
  );
}
export function playerMetrics(objects: SceneObject[], m: GamesSettings, units: DisplayUnits = "metric"): MetricViolation[] {
  const fmt = (v: number) => formatLengthIn(v, units, 2);
  const out: MetricViolation[] = [];
  for (const o of objects.filter(isDoor)) {
    const size = openingSize(o);
    if (size.width < m.minDoorWidth - 1e-9)
      out.push({
        kind: "narrow-door",
        objectIds: [o.id],
        measured: size.width,
        limit: m.minDoorWidth,
        message: `${o.name} is ${fmt(size.width)} wide, minimum ${fmt(m.minDoorWidth)}`,
      });
    if (size.height < m.minDoorHeight - 1e-9)
      out.push({
        kind: "low-door",
        objectIds: [o.id],
        measured: size.height,
        limit: m.minDoorHeight,
        message: `${o.name} is ${fmt(size.height)} high, minimum ${fmt(m.minDoorHeight)}`,
      });
  }
  // A surface higher than the player can jump from the floor must be reached
  // from a neighbouring surface, a stair or a ramp.
  const surfaces = walkableSurfaces(objects);
  const elevated = surfaces.filter(
    (o) => !connectorKinds.has(o.kind) && boxOf(o).max.y > m.jumpHeight + 1e-9,
  );
  for (const o of elevated) {
    const box = boxOf(o);
    const touchesConnector = surfaces.some(
      (c) => connectorKinds.has(c.kind) && planGap(box, boxOf(c)) < 1e-6,
    );
    if (touchesConnector) continue;
    const neighbours = elevated
      .filter((n) => n.id !== o.id)
      .map((n) => ({ n, gap: planGap(box, boxOf(n)), dy: Math.abs(boxOf(n).max.y - box.max.y) }))
      .sort((a, b) => a.gap - b.gap);
    const nearest = neighbours[0];
    if (!nearest) {
      // No raised neighbour: a lower surface within a jump (a crate) is a
      // stepping stone; otherwise the floor is the only way up.
      const step = surfaces.some(
        (n) =>
          n.id !== o.id &&
          !elevated.includes(n) &&
          planGap(box, boxOf(n)) <= m.jumpDistance + 1e-9 &&
          box.max.y - boxOf(n).max.y <= m.jumpHeight + 1e-9,
      );
      if (!step)
        out.push({
          kind: "gap-too-high",
          objectIds: [o.id],
          measured: box.max.y,
          limit: m.jumpHeight,
          message: `${o.name} is ${fmt(box.max.y)} up with no way onto it (jump ${fmt(m.jumpHeight)})`,
        });
      continue;
    }
    if (nearest.gap > m.jumpDistance + 1e-9)
      out.push({
        kind: "gap-too-wide",
        objectIds: [o.id, nearest.n.id],
        measured: nearest.gap,
        limit: m.jumpDistance,
        message: `Gap of ${fmt(nearest.gap)} to ${nearest.n.name} is too wide to jump (${fmt(m.jumpDistance)})`,
      });
    else if (nearest.gap > 1e-6 && nearest.dy > m.jumpHeight + 1e-9)
      out.push({
        kind: "gap-too-high",
        objectIds: [o.id, nearest.n.id],
        measured: nearest.dy,
        limit: m.jumpHeight,
        message: `Step of ${fmt(nearest.dy)} to ${nearest.n.name} is higher than the jump (${fmt(m.jumpHeight)})`,
      });
  }
  // Each pair is reported once.
  const seen = new Set<string>();
  return out.filter((v) => {
    const key = `${v.kind}:${[...v.objectIds].sort().join(",")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
/** Slope of a ramp's top surface in degrees; 0 for flat surfaces. */
export function slopeAngle(o: Pick<SceneObject, "kind" | "size">) {
  return o.kind === "ramp" ? deg(Math.atan2(o.size.height, o.size.depth)) : 0;
}
export function isWalkable(o: SceneObject, m: GamesSettings) {
  return walkableSurfaces([o]).length === 1 && slopeAngle(o) <= m.slopeLimit + 1e-9;
}
/** Clear or blocked between two picked points, against the collision set. */
export function lineOfSight(a: Vec3, b: Vec3, objects: SceneObject[]) {
  const blockers = Array.from(new Set(colliders(objects)
    .filter((c) => segmentHitsObject(a, b, c, 1e-4) !== null)
    .map((c) => c.objectId)));
  return { clear: blockers.length === 0, blockers };
}
export type CoverClass = "none" | "low" | "high";
/**
 * Cover against the capsule: high when the object is at least capsule height,
 * low when it reaches half the capsule (crouched cover), otherwise none. The
 * thresholds are this build's choice (open question on #17).
 */
export function coverClass(o: Pick<SceneObject, "size" | "position">, m: GamesSettings): CoverClass {
  const top = o.position.y + o.size.height / 2;
  if (top >= m.capsuleHeight - 1e-9) return "high";
  if (top >= m.capsuleHeight / 2 - 1e-9) return "low";
  return "none";
}
export function pathLength(points: Vec3[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++)
    total += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y,
      points[i].z - points[i - 1].z,
    );
  return total;
}
export function pathTrace(points: Vec3[], m: Pick<GamesSettings, "runSpeed">) {
  const length = pathLength(points);
  return { length, seconds: length / m.runSpeed };
}
export interface KitPiece {
  key: string;
  label: string;
  count: number;
  objectIds: string[];
  provenance: SceneObject["provenance"][];
}
/** Group objects sharing an asset, or the same kind and size to the centimetre. */
export function kitPieces(objects: SceneObject[], units: DisplayUnits = "metric"): KitPiece[] {
  const groups = new Map<string, KitPiece>();
  for (const o of objects) {
    if (["camera", "fixture", "seating_block", "lighting_position", "rigging_point", "cable", "standing_area"].includes(o.kind)) continue;
    const cm = (v: number) => Math.round(v * 100);
    const key = o.asset
      ? `asset:${o.asset}`
      : `${o.kind}:${cm(o.size.width)}x${cm(o.size.depth)}x${cm(o.size.height)}`;
    const label = o.asset
      ? o.name
      : `${o.kind} ${[o.size.width, o.size.depth, o.size.height].map(v => formatLengthIn(v, units, 2)).join(" × ")}`;
    const group = groups.get(key) ?? { key, label, count: 0, objectIds: [], provenance: [] };
    group.count++;
    group.objectIds.push(o.id);
    group.provenance.push(o.provenance);
    groups.set(key, group);
  }
  return Array.from(groups.values()).sort((a, b) => b.count - a.count);
}
export function snapToGrid(value: number, grid: number) {
  return Math.round(value / grid) * grid;
}
export function snapPosition<T extends { x: number; z: number }>(p: T, grid: number): T {
  return { ...p, x: snapToGrid(p.x, grid), z: snapToGrid(p.z, grid) };
}
/** LOD triangle targets: each level halves the one before. */
export function lodTriangleCounts(lod0: number) {
  return [0, 1, 2, 3].map((level) => Math.max(1, Math.floor(lod0 / 2 ** level)));
}
/** Height of the walkable surface under a plan point (0 on the floor). */
export function groundHeight(objects: SceneObject[], x: number, z: number) {
  let top = 0;
  for (const c of colliders(walkableSurfaces(objects))) {
    const h = surfaceHeight(c, x, z);
    if (h !== null && h > top) top = h;
  }
  return top;
}
/** Line of sight between two plan points, at eye height above the ground at each. */
export function eyeLineOfSight(a: { x: number; z: number }, b: { x: number; z: number }, objects: SceneObject[], eyeHeight: number) {
  const from = { x: a.x, y: groundHeight(objects, a.x, a.z) + eyeHeight, z: a.z };
  const to = { x: b.x, y: groundHeight(objects, b.x, b.z) + eyeHeight, z: b.z };
  return { from, to, ...lineOfSight(from, to, objects) };
}
export interface ObjectBudgetRow {
  objectId: string;
  name: string;
  triangles: number | null;
  /** "job" when dress stored the count, "browser" when measured here. */
  source: "job" | "browser" | null;
  share: number;
  over: boolean;
  provenance: SceneObject["provenance"];
}
/**
 * Per-object triangle budget for objects with an asset. Each object's share
 * is the platform's triangle budget split evenly across them (a working
 * default). A fresh source-file measurement wins over an older stored count.
 * Over-budget rows come first, then the largest.
 */
export function objectBudgets(
  objects: SceneObject[],
  budgetTriangles: number,
  jobTriangles: Map<string, number>,
  measured: Map<string, number>,
): ObjectBudgetRow[] {
  const withAsset = objects.filter((o) => o.asset);
  const share = Math.floor(budgetTriangles / Math.max(1, withAsset.length));
  return withAsset
    .map((o) => {
      const job = jobTriangles.get(o.id);
      const seen = measured.get(o.id);
      const triangles = seen ?? job ?? null;
      return {
        objectId: o.id,
        name: o.name,
        triangles,
        source: seen !== undefined ? ("browser" as const) : job !== undefined ? ("job" as const) : null,
        share,
        over: triangles !== null && triangles > share,
        provenance: o.provenance,
      };
    })
    .sort((a, b) => Number(b.over) - Number(a.over) || (b.triangles ?? -1) - (a.triangles ?? -1) || a.name.localeCompare(b.name));
}
/** Latest succeeded, current job's triangle count per object. */
export function jobTriangleCounts(
  jobs: { objectId: string | null; status: string; superseded: boolean; triangleCount: number | null; createdAt: string }[],
) {
  const out = new Map<string, number>();
  const sorted = [...jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const j of sorted)
    if (j.objectId && j.status === "succeeded" && !j.superseded && j.triangleCount !== null) out.set(j.objectId, j.triangleCount);
  return out;
}

// --- Areas, routes and observer visibility (#17 design pass) ----------------
// All three are geometric estimates from the scene's boxes, not engine
// navmesh or visibility results. Generated objects count by their measured
// box and are flagged visual only.

/** Walkable top area in square metres, and the surfaces failing the metrics. */
export function areaSummary(objects: SceneObject[], m: GamesSettings, violations: MetricViolation[] = playerMetrics(objects, m)) {
  const surfaces = walkableSurfaces(objects);
  const walkable = surfaces.filter((o) => isWalkable(o, m));
  const flagged = new Set(violations.flatMap((v) => v.objectIds));
  const failing = surfaces
    .filter((o) => !isWalkable(o, m) || flagged.has(o.id))
    .map((o) => ({ id: o.id, name: o.name, reason: !isWalkable(o, m) ? ("steep" as const) : ("unreachable" as const) }));
  return { walkableArea: walkable.reduce((s, o) => s + o.size.width * o.size.depth, 0), walkableCount: walkable.length, failing };
}

export interface RouteBlocker {
  id: string;
  name: string;
  /** Height of the blocker's top above the ground where the segment starts. */
  rise: number;
  visualOnly: boolean;
}
export interface RouteSegment {
  from: Vec3;
  to: Vec3;
  length: number;
  blockers: RouteBlocker[];
}
/**
 * A waypoint route on the ground. A segment is blocked by any collider it
 * crosses that is taller than the step height above the ground at either end.
 * Times use run speed and walk speed (half run speed, as walk mode moves).
 */
export function routeSegments(points: { x: number; z: number }[], objects: SceneObject[], m: GamesSettings) {
  const solid = colliders(objects);
  const names = new Map(objects.map((o) => [o.id, o.name]));
  const ground = points.map((p) => ({ x: p.x, y: groundHeight(objects, p.x, p.z), z: p.z }));
  const segments: RouteSegment[] = [];
  for (let i = 1; i < ground.length; i++) {
    const a = ground[i - 1],
      b = ground[i];
    const lift = m.stepHeight + 0.01;
    const blockers = solid
      .filter((c) => segmentHitsObject({ x: a.x, y: a.y + lift, z: a.z }, { x: b.x, y: b.y + lift, z: b.z }, c, 1e-4) !== null)
      // A cut wall is several boxes; it blocks once.
      .filter((c, k, hit) => hit.findIndex((x) => x.objectId === c.objectId) === k)
      .map((c) => ({
        id: c.objectId,
        name: names.get(c.objectId) ?? c.objectId,
        rise: c.position.y + c.size.height / 2 - Math.min(a.y, b.y),
        visualOnly: c.visualOnly,
      }));
    segments.push({ from: a, to: b, length: Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), blockers });
  }
  const length = segments.reduce((s, x) => s + x.length, 0);
  return { segments, length, runSeconds: length / m.runSpeed, walkSeconds: length / (m.runSpeed * 0.5) };
}

export interface VisibilityCell {
  x: number;
  z: number;
  visible: boolean;
}
/**
 * What an observer standing at a plan point sees: reachable cells sampled on
 * a grid over the bounds (a cell is reachable when nothing taller than the
 * step height stands on it), each visible when the line from the observer's
 * eye to a player's eye there is clear. Cover objects (coverClass low/high)
 * are listed with the number of cells they hide.
 */
export function observerVisibility(
  observer: { x: number; z: number },
  objects: SceneObject[],
  m: GamesSettings,
  bounds: { width: number; depth: number },
  spacing = 1,
) {
  const solid = colliders(objects);
  const step = Math.max(spacing, Math.sqrt((bounds.width * bounds.depth) / 2500));
  const eye = { x: observer.x, y: groundHeight(objects, observer.x, observer.z) + m.eyeHeight, z: observer.z };
  const cells: VisibilityCell[] = [];
  const hidden = new Map<string, number>();
  const nx = Math.max(1, Math.round(bounds.width / step)),
    nz = Math.max(1, Math.round(bounds.depth / step));
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      const x = -bounds.width / 2 + ((i + 0.5) / nx) * bounds.width,
        z = -bounds.depth / 2 + ((j + 0.5) / nz) * bounds.depth;
      const g = groundHeight(objects, x, z);
      const knee = { x, y: g + m.stepHeight + 0.01, z };
      const blocked = solid.some((c) => {
        const b = boxOf(c);
        const top = surfaceHeight(c, x, z);
        return top !== null && knee.y >= b.min.y && knee.y <= top;
      });
      if (blocked) continue;
      const target = { x, y: g + m.eyeHeight, z };
      const hits = Array.from(new Set(solid.filter((c) => segmentHitsObject(eye, target, c, 1e-4) !== null).map((c) => c.objectId)));
      for (const id of hits) hidden.set(id, (hidden.get(id) ?? 0) + 1);
      cells.push({ x, z, visible: hits.length === 0 });
    }
  const byId = new Map(objects.map((o) => [o.id, o]));
  const cover = Array.from(hidden.entries())
    .map(([id, cells]) => ({ id, cells, o: byId.get(id)! }))
    .filter(({ o }) => o && !["floor", "platform"].includes(o.kind) && coverClass(o, m) !== "none")
    .map(({ id, cells, o }) => ({ id, name: o.name, cover: coverClass(o, m), cells, visualOnly: o.provenance === "visual only" || o.asset !== null }))
    .sort((a, b) => b.cells - a.cells);
  return { eye, cells, visible: cells.filter((c) => c.visible).length, total: cells.length, step, cover };
}
