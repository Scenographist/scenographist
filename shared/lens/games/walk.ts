/**
 * Walking any scene at eye height (#5, #543). The person is an upright
 * cylinder; what they meet are boxes turned the way they stand: walls with
 * their doors cut out, stairs as steps, ramps and raked floors as slopes, and
 * native assets. Rooms drawn as volumes are space, not solids. A generated
 * model is its box. Falling and jumping are in play.ts. The colliders a game export
 * writes are in collision.ts: there a stair is one box and a drawn volume is solid.
 * A look at the scene from inside, not an accessibility or egress check.
 */
import { MARK_EQUIPMENT } from "../../equipment/kinds";
import { composeNativeWorld, NATIVE_COMPOSITION_KEY } from "../../native/composition";
import { isProductionKind, productionBlocks, type ProductionRecipe } from "../../native/production";
import { compileNativeRecipe } from "../../native/recipe";
import { partVisible } from "../../part-tree";
import { SEATED_EYE_HEIGHT_M } from "../../xr/navigation";
import { stairSteps, type Scene, type SceneObject } from "../../scene";
import { experienceOf } from "../experience/saved";
import { openingType, rotate, unrotate, type Vec3 } from "../geometry";
import { gamesSettings } from "./schema";
import { playStartOf } from "./play-start";

/** A standing adult, unhurried; a game scene uses its own player metrics. */
export const WALKER = { capsuleHeight: 1.8, capsuleRadius: 0.25, stepHeight: 0.25, eyeHeight: 1.6, slopeLimit: 45, speed: 1.4, fast: 3 };
/** `jump` is how high, and how wide a gap from edge to edge at full speed. Only a game's player jumps. */
export type Walker = typeof WALKER & { jump?: { height: number; distance: number } };
export function walkerFor(scene: Pick<Scene, "discipline" | "settings">): Walker {
  if (scene.discipline !== "game") return WALKER;
  const { capsuleHeight, capsuleRadius, stepHeight, eyeHeight, slopeLimit, runSpeed, jumpHeight, jumpDistance } = gamesSettings(scene);
  return { capsuleHeight, capsuleRadius, stepHeight, eyeHeight, slopeLimit, speed: runSpeed / 2, fast: runSpeed, jump: { height: jumpHeight, distance: jumpDistance } };
}

/** An upright box, turned in plan: `u` and `v` are its two directions there. Its top may slope. */
export interface WalkSolid {
  x: number; z: number;
  u: { x: number; z: number }; v: { x: number; z: number };
  halfU: number; halfV: number;
  low: number;
  /** Top height at the middle, and how much it rises for each metre of x and z. */
  top: number; riseX: number; riseZ: number;
  /** Somewhere a walk can begin when the floor itself is covered. */
  deck: boolean;
}

const EPS = 1e-6, STRAIGHT = Math.cos((2 * Math.PI) / 180);
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const size = (a: Vec3) => Math.hypot(a.x, a.y, a.z);

/** The solid for a box given by its centre and three half edges, however it is turned. */
function solidOf(centre: Vec3, edges: [Vec3, Vec3, Vec3], deck = false): WalkSolid | null {
  const lengths = edges.map(size);
  if (lengths.some((l) => !(l > EPS))) return null;
  const steep = edges.map((e, i) => Math.abs(e.y) / lengths[i]);
  const up = steep.indexOf(Math.max(...steep)), [a, b] = [0, 1, 2].filter((i) => i !== up);
  const flat = (i: number) => { const l = Math.hypot(edges[i].x, edges[i].z) || 1; return { x: edges[i].x / l, z: edges[i].z / l }; };
  const wide = lengths[up] < 0.25 && Math.min(lengths[a], lengths[b]) > 1;
  if (steep[up] >= STRAIGHT)
    return { x: centre.x, z: centre.z, u: flat(a), v: flat(b), halfU: lengths[a], halfV: lengths[b], low: centre.y - lengths[up], top: centre.y + lengths[up], riseX: 0, riseZ: 0, deck: deck || wide };
  // A raked floor or a leaning board: thin, and nearer flat than upright.
  const sign = Math.sign(edges[up].y) || 1, normal = { x: (edges[up].x * sign) / lengths[up], y: steep[up], z: (edges[up].z * sign) / lengths[up] };
  const half = { x: edges.reduce((n, e) => n + Math.abs(e.x), 0), y: edges.reduce((n, e) => n + Math.abs(e.y), 0), z: edges.reduce((n, e) => n + Math.abs(e.z), 0) };
  if (steep[up] > Math.SQRT1_2 && lengths[up] * 4 < Math.min(lengths[a], lengths[b])) {
    const u = flat(a), v = flat(b), square = Math.abs(u.x * v.x + u.z * v.z) < 0.02;
    return { x: centre.x, z: centre.z, u: square ? u : { x: 1, z: 0 }, v: square ? v : { x: 0, z: 1 },
      halfU: square ? Math.hypot(edges[a].x, edges[a].z) : half.x, halfV: square ? Math.hypot(edges[b].x, edges[b].z) : half.z,
      low: centre.y - half.y, top: centre.y + lengths[up] / normal.y, riseX: -normal.x / normal.y, riseZ: -normal.z / normal.y, deck: deck || wide };
  }
  // Anything else that leans is the box round it.
  return { x: centre.x, z: centre.z, u: { x: 1, z: 0 }, v: { x: 0, z: 1 }, halfU: half.x, halfV: half.z, low: centre.y - half.y, top: centre.y + half.y, riseX: 0, riseZ: 0, deck: false };
}

interface LocalBox { min: Vec3; max: Vec3 }
const whole = ({ width: w, height: h, depth: d }: SceneObject["size"]): LocalBox => ({ min: { x: -w / 2, y: -h / 2, z: -d / 2 }, max: { x: w / 2, y: h / 2, z: d / 2 } });
const NOT_SOLID = new Set<string>([...MARK_EQUIPMENT, "world", "opening", "figure", "camera", "fixture", "lighting_position", "seating_block", "volume"]);
const DECKS = new Set(["platform", "stepped_platform"]);

/** The doorways that lie in a wall: its children, and those drawn into it that have no parent yet. */
function holesIn(wall: SceneObject, doors: SceneObject[]): LocalBox[] {
  const along = wall.size.width >= wall.size.depth ? "x" : "z", across = along === "x" ? "z" : "x", own = whole(wall.size);
  return doors.flatMap((o) => {
    if (o.parentId && o.parentId !== wall.id) return [];
    const at = unrotate({ x: o.position.x - wall.position.x, y: o.position.y - wall.position.y, z: o.position.z - wall.position.z }, wall.rotation);
    const wide = unrotate(rotate({ x: o.size.width / 2, y: 0, z: 0 }, o.rotation), wall.rotation), deep = unrotate(rotate({ x: 0, y: 0, z: o.size.depth / 2 }, o.rotation), wall.rotation);
    const half = Math.abs(wide[along]) + Math.abs(deep[along]), through = Math.abs(wide[across]) + Math.abs(deep[across]), away = Math.abs(at[across]) - own.max[across];
    // Its own wall's door may sit a little proud of it; a loose one must be in the wall and square to it.
    if (o.parentId ? away >= through : away > EPS || Math.min(Math.abs(wide[along]), Math.abs(wide[across])) > 0.03 * (o.size.width / 2)) return [];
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

function localBoxes(o: SceneObject, doors: SceneObject[]): LocalBox[] {
  const box = whole(o.size), { width, depth, height } = o.size;
  if (o.asset) return [box];
  if (o.kind === "wall") {
    const along = width >= depth ? "x" : "z";
    return holesIn(o, doors).reduce((left, hole) => left.flatMap((b) => cut(b, hole, along)), [box]);
  }
  if (o.kind === "stair") {
    // As primitives.ts draws it: solid blocks from the floor, low at -Z.
    const { riser, going: wanted } = o.params as { riser: number; going: number };
    const steps = stairSteps(height, riser), rise = height / steps, going = Math.min(wanted, depth / steps);
    return Array.from({ length: steps }, (_, i) => ({ min: { x: -width / 2, y: -height / 2, z: -depth / 2 + going * i },
      max: { x: width / 2, y: -height / 2 + rise * (i + 1), z: i === steps - 1 ? depth / 2 : -depth / 2 + going * (i + 1) } }));
  }
  return [box];
}

function objectSolids(o: SceneObject, doors: SceneObject[]): WalkSolid[] {
  const solids = localBoxes(o, doors).flatMap((b) => {
    const middle = rotate({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2, z: (b.min.z + b.max.z) / 2 }, o.rotation);
    return solidOf(add(o.position, middle), [rotate({ x: (b.max.x - b.min.x) / 2, y: 0, z: 0 }, o.rotation), rotate({ x: 0, y: (b.max.y - b.min.y) / 2, z: 0 }, o.rotation),
      rotate({ x: 0, y: 0, z: (b.max.z - b.min.z) / 2 }, o.rotation)], DECKS.has(o.kind) && !o.asset) ?? [];
  });
  // A ramp rises along its local +Z, from its foot to its full height.
  if (o.kind === "ramp" && !o.asset && rotate({ x: 0, y: 1, z: 0 }, o.rotation).y >= STRAIGHT) {
    const up = rotate({ x: 0, y: 0, z: 1 }, o.rotation), rise = o.size.height / o.size.depth;
    return solids.map((s) => ({ ...s, top: o.position.y, riseX: up.x * rise, riseZ: up.z * rise }));
  }
  return solids;
}
/** Native assets are drawn from the same analytic boxes (native-starters.tsx). */
function nativeSolids(settings: Scene["settings"]): WalkSolid[] {
  if (!settings[NATIVE_COMPOSITION_KEY]) return [];
  try {
    const { world, instances } = composeNativeWorld(settings[NATIVE_COMPOSITION_KEY]);
    const features = new Map(world.definitions.map((recipe) => [recipe.id, isProductionKind(recipe.kind) ? productionBlocks(recipe as ProductionRecipe) : compileNativeRecipe(recipe).features.map((f) => ({ ...f, yaw: 0 }))]));
    return instances.flatMap((instance) => {
      const m = instance.worldMatrix, column = (i: number, by: number): Vec3 => ({ x: m[i] * by, y: m[i + 1] * by, z: m[i + 2] * by });
      return (instance.definitionId === null ? [] : features.get(instance.definitionId) ?? []).flatMap(({ size: [w, h, d], center: [x, y, z], yaw }) => {
        const c = Math.cos((yaw * Math.PI) / 180), s = Math.sin((yaw * Math.PI) / 180);
        return solidOf([column(0, x), column(4, y), column(8, z)].reduce(add, { x: m[12], y: m[13], z: m[14] }),
          [add(column(0, (c * w) / 2), column(8, (-s * w) / 2)), column(4, h / 2), add(column(0, (s * d) / 2), column(8, (c * d) / 2))]) ?? [];
      });
    });
  } catch { return []; } // What cannot be composed is not drawn either.
}

export function walkSolids(scene: Pick<Scene, "objects" | "settings">): WalkSolid[] {
  const { objects } = scene, byId = new Map(objects.map((o) => [o.id, o]));
  const visible = objects.filter((o) => partVisible(objects, o, byId));
  // A window is glass, also when it reaches the floor.
  const doors = visible.filter((o) => o.kind === "opening" && openingType(o) === "door");
  return [...visible.filter((o) => !NOT_SOLID.has(o.kind)).flatMap((o) => objectSolids(o, doors)), ...nativeSolids(scene.settings)];
}

/** The nearest point of a solid's plan to somebody, and how far they are from it (negative inside). */
function nearest(s: WalkSolid, x: number, z: number) {
  const dx = x - s.x, dz = z - s.z, a = dx * s.u.x + dz * s.u.z, b = dx * s.v.x + dz * s.v.z;
  const na = Math.min(s.halfU, Math.max(-s.halfU, a)), nb = Math.min(s.halfV, Math.max(-s.halfV, b));
  const inside = na === a && nb === b;
  const rx = na * s.u.x + nb * s.v.x, rz = na * s.u.z + nb * s.v.z;
  return { away: inside ? -Math.min(s.halfU - Math.abs(a), s.halfV - Math.abs(b)) : Math.hypot(a - na, b - nb), outX: dx - rx, outZ: dz - rz, top: s.top + s.riseX * rx + s.riseZ * rz };
}
const tooSteep = (s: WalkSolid, who: Walker) => Math.hypot(s.riseX, s.riseZ) > Math.tan((who.slopeLimit * Math.PI) / 180) + EPS;
const highest = (s: WalkSolid) => s.top + Math.abs(s.riseX * s.u.x + s.riseZ * s.u.z) * s.halfU + Math.abs(s.riseX * s.v.x + s.riseZ * s.v.z) * s.halfV;

/** Standing at a place with the feet at about `y`: the height of the ground there, or what is in the way. */
function stand(x: number, y: number, z: number, list: WalkSolid[], who: Walker, from?: { x: number; z: number }): { y: number } | { by: WalkSolid } {
  let ground = 0;
  const over: WalkSolid[] = [];
  for (const s of list) {
    const at = nearest(s, x, z);
    if (at.away >= who.capsuleRadius - EPS) continue;
    if (s.low >= y + who.capsuleHeight - EPS) { over.push(s); continue; }
    const top = tooSteep(s, who) ? highest(s) : at.top;
    if (top - y > who.stepHeight + EPS) {
      // Something put on top of somebody lets them out, not further in.
      if (from) { const was = nearest(s, from.x, from.z).away; if (was < who.capsuleRadius - EPS && at.away > was + EPS) continue; }
      return { by: s };
    }
    ground = Math.max(ground, top);
  }
  const head = over.find((s) => s.low < ground + who.capsuleHeight - EPS);
  return head ? { by: head } : { y: ground };
}

/** Every height somebody can stand at over a point in plan, lowest first. */
export function levelsAt(x: number, z: number, list: WalkSolid[], who: Walker): number[] {
  const tops = list.flatMap((s) => { const at = nearest(s, x, z); return at.away < who.capsuleRadius - EPS ? [tooSteep(s, who) ? highest(s) : at.top] : []; });
  const levels = [0, ...tops].flatMap((y) => { const ground = stand(x, y, z, list, who); return "y" in ground ? [ground.y] : []; });
  return levels.sort((a, b) => a - b).filter((y, i, all) => !i || y - all[i - 1] > 1e-4);
}

/** What somebody is inside of: something put, or moved, onto them. */
export const stuckIn = (p: Vec3, list: WalkSolid[], who: Walker): WalkSolid[] => list.filter((s) => {
  const at = nearest(s, p.x, p.z);
  return at.away < who.capsuleRadius - EPS && s.low < p.y + who.capsuleHeight - EPS && (tooSteep(s, who) ? highest(s) : at.top) - p.y > who.stepHeight + EPS;
});
const WAYS = Array.from({ length: 32 }, (_, k) => ({ x: Math.cos((k * Math.PI) / 16), z: Math.sin((k * Math.PI) / 16) }));
/**
 * The nearest free place straight ahead in some direction, through nothing but
 * what somebody is stuck in: a wall only when that wall was itself put on them.
 */
export function wayOut(p: Vec3, stuck: WalkSolid[], list: WalkSolid[], who: Walker, bounds: Scene["bounds"]): { x: number; z: number } | null {
  const reach = stuck.reduce((r, s) => r + 2 * Math.hypot(s.halfU, s.halfV), 0) + 2 * who.capsuleRadius, inside = new Set(stuck);
  const close = solidsNear(p, reach, list, who), others = close.filter((s) => !inside.has(s));
  // What can be in the way at this height; the rest is stood on or passed under.
  const inTheWay = others.filter((s) => highest(s) > p.y + who.stepHeight && s.low < p.y + who.stepHeight + who.capsuleHeight);
  const at = (way: { x: number; z: number }, r: number) => ({ x: p.x + way.x * r, z: p.z + way.z * r });
  // Nobody is out of a thing before they have come as far as they are inside it.
  const past = (to: { x: number; z: number }) => Math.max(0.05, ...stuck.map((s) => who.capsuleRadius - nearest(s, to.x, to.z).away));
  const clear = (way: { x: number; z: number }, from: number) => {
    let r = from, to = at(way, r);
    while (r <= reach && "by" in stand(to.x, p.y, to.z, stuck, who)) to = at(way, (r += past(to)));
    return r;
  };
  let best: { x: number; z: number } | null = null, nearestYet = reach + EPS;
  // The rest is looked at only on the way to the nearest places, so a large thing among many is quick.
  for (const { way, r: first } of WAYS.map((way) => ({ way, r: clear(way, 0.05) })).sort((a, b) => a.r - b.r)) {
    if (first >= nearestYet) break;
    for (let r = 0.05, out = first; r < nearestYet; ) {
      const to = at(way, r);
      if (Math.abs(to.x) > bounds.width / 2 || Math.abs(to.z) > bounds.depth / 2 || "by" in stand(to.x, p.y, to.z, others, who)) break;
      if (r >= out) {
        if ("y" in stand(to.x, p.y, to.z, close, who)) { best = to; nearestYet = r; break; }
        out = clear(way, r + 0.05);
      }
      const room = inTheWay.reduce((least, s) => Math.min(least, nearest(s, to.x, to.z).away - who.capsuleRadius), Infinity);
      r = Math.min(Math.max(out, r + 0.01), r + Math.max(0.05, room));
    }
  }
  return best;
}

const within = (bounds: Scene["bounds"], p: { x: number; z: number }) => ({
  x: Math.min(bounds.width / 2, Math.max(-bounds.width / 2, p.x)), z: Math.min(bounds.depth / 2, Math.max(-bounds.depth / 2, p.z)) });

/** The highest thing under a body whose feet are at `y`, or the floor. */
export function groundUnder(p: Vec3, list: WalkSolid[], who: Walker): number {
  return list.reduce((ground, s) => {
    const at = nearest(s, p.x, p.z), top = tooSteep(s, who) ? highest(s) : at.top;
    return at.away < who.capsuleRadius - EPS && top <= p.y + EPS ? Math.max(ground, top) : ground;
  }, 0);
}
/** The lowest thing over a body's head, or Infinity. */
export function ceilingOver(p: Vec3, list: WalkSolid[], who: Walker): number {
  return list.reduce((low, s) => (s.low >= p.y + who.capsuleHeight - EPS && nearest(s, p.x, p.z).away < who.capsuleRadius - EPS ? Math.min(low, s.low) : low), Infinity);
}
/** What a move this long could meet. */
export const solidsNear = (p: Vec3, far: number, list: WalkSolid[], who: Walker) =>
  list.filter((s) => Math.hypot(s.x - p.x, s.z - p.z) <= s.halfU + s.halfV + far + who.capsuleRadius);

/** One move, sliding along what is in the way instead of stopping dead. The same `p` when nothing moved. In the `air` the feet stay at their height. */
export function walkStep(p: Vec3, move: { x: number; z: number }, list: WalkSolid[], who: Walker, bounds: Scene["bounds"], air = false): Vec3 {
  const far = Math.hypot(move.x, move.z);
  if (!far) return p;
  const close = solidsNear(p, far, list, who);
  let stuck = stuckIn(p, close, who);
  // Short enough that no wall is thin enough to be stepped over.
  const n = Math.ceil(far / Math.max(0.01, Math.min(0.05, who.capsuleRadius / 2)));
  let at = p;
  for (let i = 0; i < n; i++) {
    let dx = move.x / n, dz = move.z / n, next: Vec3 | null = null;
    // Between two things, or one and a wall, leaving one can mean going further into the other.
    if (stuck.length) {
      const out = wayOut(at, stuck, list, who, bounds), to = within(bounds, { x: at.x + dx, z: at.z + dz });
      if (out && Math.hypot(out.x - to.x, out.z - to.z) < Math.hypot(out.x - at.x, out.z - at.z) - EPS) {
        const ground = stand(to.x, at.y, to.z, close.filter((s) => !stuck.includes(s)), who);
        if ("y" in ground) next = { ...to, y: air ? p.y : ground.y };
      }
    }
    for (let tries = 0; tries < 3 && !next; tries++) {
      const to = within(bounds, { x: at.x + dx, z: at.z + dz });
      if (Math.hypot(to.x - at.x, to.z - at.z) < EPS) break;
      const ground = stand(to.x, at.y, to.z, close, who, at);
      if ("y" in ground) { next = { ...to, y: air ? p.y : ground.y }; break; }
      // What is left of the move along the face, or round the corner, that was met.
      const { outX, outZ } = nearest(ground.by, at.x, at.z), out = Math.hypot(outX, outZ);
      if (out < EPS) break;
      const into = (dx * outX + dz * outZ) / out;
      if (into >= 0) break;
      dx -= (into * outX) / out;
      dz -= (into * outZ) / out;
    }
    if (!next) break;
    at = next;
    if (stuck.length) stuck = stuckIn(at, close, who);
  }
  return at;
}

export interface WalkStart extends Vec3 { yaw: number }
/** A chosen place to stand: a point in plan, and for a saved view its eye height and what it looks at. */
export interface WalkPlace { x: number; z: number; eye?: number; toward?: { x: number; z: number } }
const facing = (from: { x: number; z: number }, to: { x: number; z: number }) => (Math.atan2(from.x - to.x, from.z - to.z) * 180) / Math.PI;
/**
 * Where a walk begins: at the start point kept with the scene; without one at
 * the start of the visitor route, looking along it;
 * without a route at the middle of the front edge, looking in. On the floor,
 * or on the deck that covers it. When something stands there, the nearest free
 * place; null when there is none. A chosen `place` takes the route's part.
 */
export function walkStart(scene: Pick<Scene, "objects" | "bounds" | "settings">, list: WalkSolid[], who: Walker, place?: WalkPlace): WalkStart | null {
  const { bounds } = scene, kept = place ? null : playStartOf(scene);
  if (kept) place = { x: kept.x, z: kept.z, eye: kept.y + who.eyeHeight, toward: { x: kept.x - Math.sin((kept.yaw * Math.PI) / 180), z: kept.z - Math.cos((kept.yaw * Math.PI) / 180) } };
  const route = place ? undefined : (() => { try { return experienceOf(scene)?.routes.find((r) => r.points.length > 1)?.points; } catch { return undefined; } })();
  const first = within(bounds, place ?? route?.[0] ?? { x: 0, z: Math.max(0, bounds.depth / 2 - 1) });
  const ahead = place?.toward ?? route?.find((q) => Math.hypot(q.x - first.x, q.z - first.z) > 0.01) ?? { x: first.x, z: first.z - 1 };
  const reach = Math.hypot(bounds.width, bounds.depth), ring = place ? 0.5 : Math.max(0.5, reach / 60);
  // Where the feet were when a view was saved from here, standing or seated: on a stair or an upper floor too.
  const feet = place?.eye === undefined ? [] : [place.eye - who.eyeHeight, place.eye - SEATED_EYE_HEIGHT_M];
  const standing = (x: number, z: number): Vec3 | null => {
    for (const y of feet) {
      const ground = stand(x, y, z, list, who);
      if ("y" in ground && Math.abs(ground.y - y) < 0.05) return { x, y: ground.y, z };
    }
    const decks = list.flatMap((s) => { const at = nearest(s, x, z); return s.deck && !tooSteep(s, who) && at.away < 0 ? [at.top] : []; });
    for (const y of [0, ...decks.sort((a, b) => a - b)]) {
      const ground = stand(x, y, z, list, who);
      if ("y" in ground) return { x, y: ground.y, z };
    }
    return null;
  };
  // Each ring is tried from straight ahead, so a block is passed rather than stood behind.
  const heading = Math.atan2(ahead.z - first.z, ahead.x - first.x);
  for (let r = 0; r <= reach; r += ring) {
    const n = r ? Math.min(48, Math.ceil((2 * Math.PI * r) / ring)) : 1;
    for (let i = 0; i < n; i++) {
      const at = { x: first.x + Math.cos(heading + (2 * Math.PI * i) / n) * r, z: first.z + Math.sin(heading + (2 * Math.PI * i) / n) * r };
      if (Math.abs(at.x) > bounds.width / 2 || Math.abs(at.z) > bounds.depth / 2) continue;
      const p = standing(at.x, at.z);
      if (p) return { ...p, yaw: facing(p, r ? { x: p.x + ahead.x - first.x, z: p.z + ahead.z - first.z } : ahead) };
    }
  }
  return null;
}
