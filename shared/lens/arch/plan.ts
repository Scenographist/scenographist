import { formatLengthIn, type DisplayUnits } from "../../units";
// Plan, area table, section and clearances for the architecture and
// interiors lens (#18). Pure; handoff-packages (#20) calls the same code.
import type { SceneObject } from "../../scene";
import {
  boxOf,
  footprint,
  pointInPolygon,
  polygonArea,
  rotate,
  type Vec2,
  openingType,
} from "../geometry";

const isWall = (o: SceneObject) =>
  o.kind === "wall" || /^wall\b/i.test(o.role) || /^wall\b/i.test(o.name);
const isOpening = (o: SceneObject) => o.kind === "opening";
/** Rooms are #7 volume objects, or any object whose role starts with "room". */
export const isRoom = (o: SceneObject) => o.kind === "volume" || /^room\b/i.test(o.role);

export interface PlanWall {
  id: string;
  outline: Vec2[];
  thickness: number;
  length: number;
  start: Vec2;
  end: Vec2;
}
export interface PlanOpening {
  id: string;
  type: "door" | "window";
  outline: Vec2[];
  width: number;
  /** Door swing: hinge point, radius and the arc's sampled points. */
  swing: { hinge: Vec2; radius: number; arc: Vec2[] } | null;
}
export interface PlanRoom {
  id: string;
  name: string;
  outline: Vec2[];
  area: number;
  centre: Vec2;
}
function axis(o: SceneObject) {
  const long = o.size.width >= o.size.depth;
  const half = (long ? o.size.width : o.size.depth) / 2;
  const dir = rotate(long ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 }, { x: 0, y: o.rotation.y, z: 0 });
  return {
    start: { x: o.position.x - dir.x * half, z: o.position.z - dir.z * half },
    end: { x: o.position.x + dir.x * half, z: o.position.z + dir.z * half },
    length: half * 2,
    thickness: long ? o.size.depth : o.size.width,
    long,
  };
}
export function planWalls(objects: SceneObject[]): PlanWall[] {
  return objects.filter(isWall).map((o) => {
    const a = axis(o);
    return { id: o.id, outline: footprint(o), thickness: a.thickness, length: a.length, start: a.start, end: a.end };
  });
}
/**
 * Openings read params.type ("door" | "window"), params.hinge ("left" |
 * "right") and params.swing ("in" | "out") when #7 provides them; a name or
 * role containing "window" marks a window. Defaults: door, left hinge,
 * swinging to the opening's local +Z side.
 */
export function planOpenings(objects: SceneObject[]): PlanOpening[] {
  return objects.filter(isOpening).map((o) => {
    const p = o.params as { type?: string; hinge?: string; swing?: string };
    const type = openingType(o);
    const a = axis(o);
    let swing: PlanOpening["swing"] = null;
    if (type === "door") {
      const hinge = p.hinge === "right" ? a.end : a.start;
      const other = p.hinge === "right" ? a.start : a.end;
      const closed = Math.atan2(other.z - hinge.z, other.x - hinge.x);
      const normal = rotate(a.long ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }, { x: 0, y: o.rotation.y, z: 0 });
      const side = p.swing === "out" ? -1 : 1;
      const open = Math.atan2(normal.z * side, normal.x * side);
      let delta = open - closed;
      while (delta > Math.PI) delta -= 2 * Math.PI;
      while (delta < -Math.PI) delta += 2 * Math.PI;
      const arc = Array.from({ length: 13 }, (_, i) => {
        const t = closed + (delta * i) / 12;
        return { x: hinge.x + a.length * Math.cos(t), z: hinge.z + a.length * Math.sin(t) };
      });
      swing = { hinge, radius: a.length, arc };
    }
    return { id: o.id, type, outline: footprint(o), width: a.length, swing };
  });
}
export function planRooms(objects: SceneObject[]): PlanRoom[] {
  return objects.filter(isRoom).map((o) => {
    const outline = footprint(o);
    return {
      id: o.id,
      name: o.name,
      outline,
      area: polygonArea(outline),
      centre: { x: o.position.x, z: o.position.z },
    };
  });
}
export interface AreaRow {
  id: string;
  name: string;
  area: number;
}
/** One row per room with its area in square metres, plus the total. */
export function areaTable(objects: SceneObject[]) {
  const rows: AreaRow[] = planRooms(objects).map((r) => ({ id: r.id, name: r.name, area: r.area }));
  return { rows, total: rows.reduce((sum, r) => sum + r.area, 0) };
}
/** Dimension strings: one per wall along its axis, labelled with its length. */
export function dimensionStrings(objects: SceneObject[]) {
  return planWalls(objects).map((w) => ({
    id: w.id,
    from: w.start,
    to: w.end,
    length: w.length,
    thickness: w.thickness,
  }));
}

// --- Section cut ---------------------------------------------------------
export interface SectionPiece {
  id: string;
  name: string;
  /** Distance along the cut line, metres. */
  s0: number;
  s1: number;
  y0: number;
  y1: number;
}
function clipSegment(a: Vec2, b: Vec2, poly: Vec2[]): [number, number] | null {
  // Cyrus–Beck against a convex polygon (object footprints are rectangles).
  let t0 = 0,
    t1 = 1;
  const d = { x: b.x - a.x, z: b.z - a.z };
  const area = polygonArea(poly);
  if (!area) return null;
  let signed = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i],
      q = poly[(i + 1) % poly.length];
    signed += p.x * q.z - q.x * p.z;
  }
  const ccw = signed > 0 ? 1 : -1;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i],
      q = poly[(i + 1) % poly.length];
    const n = { x: (q.z - p.z) * ccw, z: -(q.x - p.x) * ccw };
    const num = n.x * (p.x - a.x) + n.z * (p.z - a.z),
      den = n.x * d.x + n.z * d.z;
    if (Math.abs(den) < 1e-12) {
      if (num < 0) return null;
      continue;
    }
    const t = num / den;
    if (den < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}
export function sectionCut(objects: SceneObject[], a: Vec2, b: Vec2) {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const pieces: SectionPiece[] = [];
  for (const o of objects.filter((o) => o.visible && o.kind !== "camera")) {
    const hit = clipSegment(a, b, footprint(o));
    if (!hit) continue;
    const box = boxOf(o);
    pieces.push({ id: o.id, name: o.name, s0: hit[0] * len, s1: hit[1] * len, y0: box.min.y, y1: box.max.y });
  }
  const rooms = objects.filter(isRoom).filter((o) => clipSegment(a, b, footprint(o)));
  const levels = Array.from(
    new Set(
      [0, ...objects.filter((o) => ["platform", "stair", "ramp"].includes(o.kind)).map((o) => boxOf(o).max.y)]
        .map((y) => Math.round(y * 1000) / 1000),
    ),
  ).sort((x, y) => x - y);
  const ceilings = rooms.map((r) => ({ id: r.id, name: r.name, height: boxOf(r).max.y - boxOf(r).min.y, top: boxOf(r).max.y }));
  return { length: len, pieces, levels, ceilings };
}

// --- Clearances ------------------------------------------------------------
const structural = new Set([
  "wall", "opening", "volume", "platform", "stair", "ramp", "column", "figure",
  "camera", "fixture", "lighting_position", "seating_block", "masking", "led_wall", "part",
]);
export const isFurniture = (o: SceneObject) =>
  !structural.has(o.kind) && !isWall(o) && !isRoom(o) && ["props", "set", "lights"].includes(o.group);
function clearanceFor(o: SceneObject, rules: Record<string, number>) {
  const key = Object.keys(rules).find((k) => k !== "default" && (o.role.toLowerCase().includes(k) || o.name.toLowerCase().includes(k)));
  return rules[key ?? "default"] ?? 0;
}
/**
 * Required free zone: the band of the given depth in front of the object
 * (its local +Z side, the convention for an object's front in this build).
 */
export function freeZone(o: SceneObject, depth: number): Vec2[] {
  if (depth <= 0) return [];
  const w = o.size.width / 2,
    d = o.size.depth / 2;
  return [
    { x: -w, z: d },
    { x: w, z: d },
    { x: w, z: d + depth },
    { x: -w, z: d + depth },
  ].map((p) => {
    const r = rotate({ x: p.x, y: 0, z: p.z }, { x: 0, y: o.rotation.y, z: 0 });
    return { x: o.position.x + r.x, z: o.position.z + r.z };
  });
}
function overlaps(a: Vec2[], b: Vec2[]) {
  // Separating axis test for convex polygons.
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i],
        q = poly[(i + 1) % poly.length];
      const n = { x: q.z - p.z, z: -(q.x - p.x) };
      const project = (s: Vec2[]) => s.map((v) => v.x * n.x + v.z * n.z);
      const pa = project(a),
        pb = project(b);
      if (Math.max(...pa) <= Math.min(...pb) + 1e-9 || Math.max(...pb) <= Math.min(...pa) + 1e-9) return false;
    }
  return true;
}
function rayToPolygon(o: Vec2, d: Vec2, poly: Vec2[]) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i],
      q = poly[(i + 1) % poly.length];
    const e = { x: q.x - p.x, z: q.z - p.z };
    const den = d.x * e.z - d.z * e.x;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p.x - o.x) * e.z - (p.z - o.z) * e.x) / den;
    const u = ((p.x - o.x) * d.z - (p.z - o.z) * d.x) / den;
    if (t >= 0 && u >= 0 && u <= 1) best = Math.min(best, t);
  }
  return best;
}
export interface ClearanceConflict {
  kind: "free-zone" | "route";
  objectIds: string[];
  measured?: number;
  minimum?: number;
  at?: Vec2;
  message: string;
}
export interface Route {
  from: Vec2;
  to: Vec2;
  width: number;
  narrowest: Vec2;
}
/**
 * Free-zone conflicts around furniture, and the narrowest width along each
 * straight route between two door openings. Width at a point is measured
 * perpendicular to the route to the nearest obstacle on each side (walls and
 * furniture), capped at maxWidth.
 */
export function clearances(
  objects: SceneObject[],
  rules: { minRouteWidth: number; clearances: Record<string, number>; units?: DisplayUnits },
  maxWidth = 5,
) {
  const conflicts: ClearanceConflict[] = [];
  const furniture = objects.filter((o) => o.visible && isFurniture(o));
  const solids = objects.filter((o) => o.visible && (isFurniture(o) || isWall(o) || o.kind === "column"));
  const zones = furniture.map((o) => ({ id: o.id, zone: freeZone(o, clearanceFor(o, rules.clearances)) }));
  for (const { id, zone } of zones) {
    if (!zone.length) continue;
    for (const s of solids) {
      if (s.id === id) continue;
      if (overlaps(zone, footprint(s))) {
        const owner = furniture.find((f) => f.id === id)!;
        conflicts.push({
          kind: "free-zone",
          objectIds: [id, s.id],
          message: `${s.name} sits in the free space in front of ${owner.name}`,
        });
      }
    }
  }
  const doors = planOpenings(objects).filter((o) => o.type === "door");
  const centre = (poly: Vec2[]) => ({
    x: poly.reduce((s, p) => s + p.x, 0) / poly.length,
    z: poly.reduce((s, p) => s + p.z, 0) / poly.length,
  });
  const routes: Route[] = [];
  const obstacles = solids.map((o) => footprint(o));
  for (let i = 0; i < doors.length; i++)
    for (let j = i + 1; j < doors.length; j++) {
      const a = centre(doors[i].outline),
        b = centre(doors[j].outline);
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1e-6) continue;
      const dir = { x: (b.x - a.x) / len, z: (b.z - a.z) / len };
      const left = { x: -dir.z, z: dir.x },
        right = { x: dir.z, z: -dir.x };
      let narrowest = { width: Infinity, at: a };
      for (let k = 1; k < 20; k++) {
        const t = k / 20;
        const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        // Points inside the door's own wall are where the route crosses it.
        if (len * t < 0.3 || len * (1 - t) < 0.3) continue;
        const blocked = obstacles.some((poly) => pointInPolygon(p, poly));
        const width = blocked
          ? 0
          : Math.min(maxWidth / 2, ...obstacles.map((poly) => rayToPolygon(p, left, poly))) +
            Math.min(maxWidth / 2, ...obstacles.map((poly) => rayToPolygon(p, right, poly)));
        if (width < narrowest.width) narrowest = { width, at: p };
      }
      if (!Number.isFinite(narrowest.width)) continue;
      routes.push({ from: a, to: b, width: narrowest.width, narrowest: narrowest.at });
      if (narrowest.width < rules.minRouteWidth - 1e-9)
        conflicts.push({
          kind: "route",
          objectIds: [doors[i].id, doors[j].id],
          measured: narrowest.width,
          minimum: rules.minRouteWidth,
          at: narrowest.at,
          message: `route narrows to ${formatLengthIn(narrowest.width, rules.units, 2)}, minimum ${formatLengthIn(rules.minRouteWidth, rules.units, 2)}`,
        });
    }
  return { conflicts, routes, zones };
}
