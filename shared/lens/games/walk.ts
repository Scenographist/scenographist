/**
 * Walking any scene at eye height (#5, #543). The solids a person meets: walls
 * with their openings cut out, stairs as steps, ramps as thin slabs, and turned
 * objects in small pieces, so a wall at 30° does not block the square around it.
 * Rooms drawn as volumes are space, not solids. A generated model is its box.
 * A look at the scene from inside, not an accessibility or egress check.
 */
import { partVisible } from "../../part-tree";
import { stairSteps, type Scene, type SceneObject } from "../../scene";
import { experienceOf } from "../experience/saved";
import { rotate, unrotate, type Vec3 } from "../geometry";
import { stepCapsule, type Collider } from "./collision";
import { gamesSettings } from "./schema";

/** A standing adult, unhurried; a game scene uses its own player metrics. */
export const WALKER = { capsuleHeight: 1.8, capsuleRadius: 0.25, stepHeight: 0.25, eyeHeight: 1.6, speed: 1.4, fast: 3 };
export type Walker = typeof WALKER;
export function walkerFor(scene: Pick<Scene, "discipline" | "settings">): Walker {
  if (scene.discipline !== "game") return WALKER;
  const { capsuleHeight, capsuleRadius, stepHeight, eyeHeight, runSpeed } = gamesSettings(scene);
  return { capsuleHeight, capsuleRadius, stepHeight, eyeHeight, speed: runSpeed / 2, fast: runSpeed };
}

const PIECE = 0.25, MAX_PIECES = 400, EPS = 1e-6;
interface LocalBox { min: Vec3; max: Vec3 }
const centre = (b: LocalBox): Vec3 => ({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2, z: (b.min.z + b.max.z) / 2 });
const extent = (b: LocalBox) => ({ width: b.max.x - b.min.x, height: b.max.y - b.min.y, depth: b.max.z - b.min.z });
const whole = ({ width: w, height: h, depth: d }: SceneObject["size"]): LocalBox => ({ min: { x: -w / 2, y: -h / 2, z: -d / 2 }, max: { x: w / 2, y: h / 2, z: d / 2 } });
const level = (o: SceneObject) => Math.abs(o.rotation.x) < 0.01 && Math.abs(o.rotation.z) < 0.01;
const NOT_SOLID = new Set(["world", "opening", "figure", "camera", "fixture", "lighting_position", "seating_block", "volume"]);

/** The openings that lie in a wall: its children, and those drawn into it that have no parent yet. */
function holesIn(wall: SceneObject, openings: SceneObject[]): LocalBox[] {
  const along = wall.size.width >= wall.size.depth ? "x" : "z", across = along === "x" ? "z" : "x", own = whole(wall.size);
  return openings.flatMap((o) => {
    if (o.parentId && o.parentId !== wall.id) return [];
    const at = unrotate({ x: o.position.x - wall.position.x, y: o.position.y - wall.position.y, z: o.position.z - wall.position.z }, wall.rotation);
    const axis = unrotate(rotate({ x: o.size.width >= o.size.depth ? 1 : 0, y: 0, z: o.size.width >= o.size.depth ? 0 : 1 }, o.rotation), wall.rotation);
    if (Math.abs(axis[across]) > 0.02 || Math.abs(at[across]) > (own.max[across] - own.min[across]) / 2 + EPS) return [];
    const half = Math.max(o.size.width, o.size.depth) / 2;
    const hole = { min: { ...own.min }, max: { ...own.max } };
    hole.min[along] = Math.max(own.min[along], at[along] - half);
    hole.max[along] = Math.min(own.max[along], at[along] + half);
    hole.min.y = Math.max(own.min.y, at.y - o.size.height / 2);
    hole.max.y = Math.min(own.max.y, at.y + o.size.height / 2);
    return hole.max[along] - hole.min[along] > EPS && hole.max.y - hole.min.y > EPS ? [hole] : [];
  });
}
/** What is left of a box round one hole that goes right through it. */
function cut(box: LocalBox, hole: LocalBox, along: "x" | "z"): LocalBox[] {
  if (hole.min[along] >= box.max[along] - EPS || hole.max[along] <= box.min[along] + EPS || hole.min.y >= box.max.y - EPS || hole.max.y <= box.min.y + EPS) return [box];
  const part = (over: { from?: number; to?: number; low?: number; high?: number }): LocalBox => ({
    min: { ...box.min, [along]: over.from ?? box.min[along], y: over.low ?? box.min.y }, max: { ...box.max, [along]: over.to ?? box.max[along], y: over.high ?? box.max.y } });
  const from = Math.max(box.min[along], hole.min[along]), to = Math.min(box.max[along], hole.max[along]);
  return [part({ to: from }), part({ from: to }), part({ from, to, high: hole.min.y }), part({ from, to, low: hole.max.y })]
    .filter((b) => b.max[along] - b.min[along] > EPS && b.max.y - b.min.y > EPS);
}

function localBoxes(o: SceneObject, openings: SceneObject[]): LocalBox[] {
  const box = whole(o.size), { width, depth, height } = o.size;
  if (!level(o) || o.asset) return [box];
  if (o.kind === "wall") {
    const along = width >= depth ? "x" : "z";
    return holesIn(o, openings).reduce((left, hole) => left.flatMap((b) => cut(b, hole, along)), [box]);
  }
  if (o.kind === "stair") {
    // As primitives.ts draws it: solid blocks from the floor, low at -Z.
    const { riser, going: wanted } = o.params as { riser: number; going: number };
    const steps = stairSteps(height, riser), rise = height / steps, going = Math.min(wanted, depth / steps);
    return Array.from({ length: steps }, (_, i) => ({ min: { x: -width / 2, y: -height / 2, z: -depth / 2 + going * i },
      max: { x: width / 2, y: -height / 2 + rise * (i + 1), z: i === steps - 1 ? depth / 2 : -depth / 2 + going * (i + 1) } }));
  }
  if (o.kind === "ramp") {
    const n = Math.min(MAX_PIECES, Math.max(1, Math.ceil(Math.max(depth, height) / 0.1)));
    return Array.from({ length: n }, (_, i) => ({ min: { x: -width / 2, y: -height / 2, z: -depth / 2 + (depth * i) / n },
      max: { x: width / 2, y: -height / 2 + (height * (i + 0.5)) / n, z: -depth / 2 + (depth * (i + 1)) / n } }));
  }
  return [box];
}
/** Square to the scene as it is; otherwise in pieces small enough to follow the turn. */
function pieces(b: LocalBox, o: SceneObject): LocalBox[] {
  const turn = ((o.rotation.y % 90) + 90) % 90;
  if (!level(o) || turn < 0.01 || turn > 89.99) return [b];
  const { width, depth } = extent(b), side = Math.max(PIECE, Math.sqrt((width * depth) / MAX_PIECES));
  const nx = Math.ceil(width / side), nz = Math.ceil(depth / side);
  return Array.from({ length: nx * nz }, (_, i) => {
    const x = i % nx, z = Math.floor(i / nx);
    return { min: { x: b.min.x + (width * x) / nx, y: b.min.y, z: b.min.z + (depth * z) / nz }, max: { x: b.min.x + (width * (x + 1)) / nx, y: b.max.y, z: b.min.z + (depth * (z + 1)) / nz } };
  });
}

export function walkSolids(objects: SceneObject[]): Collider[] {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const visible = objects.filter((o) => partVisible(objects, o, byId));
  const openings = visible.filter((o) => o.kind === "opening" && level(o));
  return visible.filter((o) => !NOT_SOLID.has(o.kind)).flatMap((o) => localBoxes(o, openings).flatMap((b) => pieces(b, o)).map((b): Collider => {
    const c = rotate(centre(b), o.rotation);
    return { objectId: o.id, shape: "box", position: { x: o.position.x + c.x, y: o.position.y + c.y, z: o.position.z + c.z }, rotation: o.rotation, size: extent(b), visualOnly: o.provenance === "visual only" || o.asset !== null };
  }));
}

/** Only what is close enough to matter to one step. */
const near = (list: Collider[], p: Vec3, reach: number) =>
  list.filter((c) => Math.hypot(c.position.x - p.x, c.position.z - p.z) <= Math.hypot(c.size.width, c.size.depth, c.size.height) / 2 + reach);
const inside = (bounds: Scene["bounds"], p: { x: number; z: number }) => ({
  x: Math.min(bounds.width / 2, Math.max(-bounds.width / 2, p.x)), z: Math.min(bounds.depth / 2, Math.max(-bounds.depth / 2, p.z)) });

/** One step, sliding along what is in the way instead of stopping dead. */
export function walkStep(p: Vec3, move: { x: number; z: number }, list: Collider[], who: Walker, bounds: Scene["bounds"]): Vec3 {
  const to = inside(bounds, { x: p.x + move.x, z: p.z + move.z }), dx = to.x - p.x, dz = to.z - p.z;
  if (!dx && !dz) return p;
  const close = near(list, p, Math.hypot(dx, dz) + who.capsuleRadius + 0.1);
  for (const part of [{ x: dx, z: dz }, { x: dx, z: 0 }, { x: 0, z: dz }]) {
    if (!part.x && !part.z) continue;
    const next = stepCapsule(p, part, close, who);
    if (next !== p) return next;
  }
  return p;
}
/** Whether somebody can stand on the floor there, or on something they could step onto. */
function standing(at: { x: number; z: number }, list: Collider[], who: Walker): Vec3 | null {
  const p = { x: at.x, y: 0, z: at.z };
  // A step to the same place: refused when a solid is there.
  const next = stepCapsule(p, { x: 0, z: 0 }, near(list, p, who.capsuleRadius + 0.1), who);
  return next === p ? null : next;
}

export interface WalkStart extends Vec3 { yaw: number }
const facing = (from: { x: number; z: number }, to: { x: number; z: number }) => (Math.atan2(from.x - to.x, from.z - to.z) * 180) / Math.PI;
/**
 * Where a walk begins: at the start of the visitor route, looking along it;
 * without a route at the middle of the front edge, looking in. When something
 * stands there, the nearest free place; null when there is none.
 */
export function walkStart(scene: Pick<Scene, "objects" | "bounds" | "settings">, list: Collider[], who: Walker): WalkStart | null {
  const { bounds } = scene;
  const route = (() => { try { return experienceOf(scene)?.routes.find((r) => r.points.length > 1)?.points; } catch { return undefined; } })();
  const first = inside(bounds, route?.[0] ?? { x: 0, z: Math.max(0, bounds.depth / 2 - 1) });
  const ahead = route?.find((q) => Math.hypot(q.x - first.x, q.z - first.z) > 0.01) ?? { x: first.x, z: first.z - 1 };
  const reach = Math.hypot(bounds.width, bounds.depth), ring = Math.max(0.5, reach / 60);
  // Each ring is tried from straight ahead, so a block is passed rather than stood behind.
  const heading = Math.atan2(ahead.z - first.z, ahead.x - first.x);
  for (let r = 0; r <= reach; r += ring) {
    const n = r ? Math.min(48, Math.ceil((2 * Math.PI * r) / ring)) : 1;
    for (let i = 0; i < n; i++) {
      const at = { x: first.x + Math.cos(heading + (2 * Math.PI * i) / n) * r, z: first.z + Math.sin(heading + (2 * Math.PI * i) / n) * r };
      if (Math.abs(at.x) > bounds.width / 2 || Math.abs(at.z) > bounds.depth / 2) continue;
      const p = standing(at, list, who);
      if (p) return { ...p, yaw: facing(p, r ? { x: p.x + ahead.x - first.x, z: p.z + ahead.z - first.z } : ahead) };
    }
  }
  return null;
}
