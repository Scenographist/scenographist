/**
 * Where somebody can get to from the start (#1228). The floor is sampled, and
 * each step between two samples is taken with the walk itself (walk.ts), so
 * this says "yes" only to a way that can be walked, or in a game jumped.
 * "No way found" is not proof: a gap between loose objects that is less than
 * a body and one cell wide can lie between the samples. Doors are sampled
 * along their middle, so a narrow door is not missed. Generated models are
 * their boxes. Not an accessibility or egress check.
 */
import type { Scene, SceneObject } from "../../scene";
import { partVisible } from "../../part-tree";
import { insideZone, type ZoneShape } from "../../playback/targets";
import { isFurniture } from "../arch/plan";
import { experienceOf } from "../experience/saved";
import { nearestOnBox, openingType, rotate, type Vec3 } from "../geometry";
import { aimedAt, playerAt, playStep, REACH, STILL } from "./play";
import { levelsAt, walkerFor, walkSolids, walkStart, walkStep, type Walker, type WalkSolid, type WalkStart } from "./walk";

export interface Navigation {
  start: WalkStart;
  /** Metres between two samples. */
  cell: number;
  /** Places that can be got to, in the order they were found. */
  places: Vec3[];
  /** Those with no way back to the start, by index: a pit, or a ledge that was jumped off. */
  trapped: ReadonlySet<number>;
  /** All sampled places where somebody could stand. */
  standing: number;
}

const FINEST = 0.2, MOST_CELLS = 30_000, TILE = 2;
interface Place extends Vec3 { site: number }

export function navigate(scene: Pick<Scene, "objects" | "bounds" | "settings" | "discipline">, options: { who?: Walker; solids?: WalkSolid[]; start?: WalkStart | null } = {}): Navigation | null {
  const { bounds } = scene, who = options.who ?? walkerFor(scene), solids = options.solids ?? walkSolids(scene), start = options.start ?? walkStart(scene, solids, who);
  if (!start) return null;
  const cell = Math.max(FINEST, Math.sqrt((bounds.width * bounds.depth) / MOST_CELLS));
  // What a step or a jump from a place could meet, found once for each tile.
  const far = who.capsuleRadius + Math.max(2 * cell, who.jump ? who.jump.distance + 2 * who.capsuleRadius : 0), tiles = new Map<string, WalkSolid[]>();
  const near = (x: number, z: number, reach = 2 * cell + who.capsuleRadius) => {
    const i = Math.floor(x / TILE), j = Math.floor(z / TILE), key = `${reach === far ? "far" : ""}${i},${j}`;
    let list = tiles.get(key);
    if (!list) {
      const cx = (i + 0.5) * TILE, cz = (j + 0.5) * TILE;
      tiles.set(key, list = solids.filter((s) => Math.hypot(s.x - cx, s.z - cz) <= Math.hypot(s.halfU, s.halfV) + TILE * Math.SQRT1_2 + reach));
    }
    return list;
  };

  // Sites: a grid over the floor, the start, and three along the middle of each door.
  const nx = Math.max(1, Math.round(bounds.width / cell)), nz = Math.max(1, Math.round(bounds.depth / cell));
  const sites: { x: number; z: number; to: number[] }[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const to: number[] = [];
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && i + a >= 0 && i + a < nx && j + b >= 0 && j + b < nz) to.push((j + b) * nx + i + a);
    sites.push({ x: -bounds.width / 2 + ((i + 0.5) / nx) * bounds.width, z: -bounds.depth / 2 + ((j + 0.5) / nz) * bounds.depth, to });
  }
  const cellOf = (x: number, z: number): [number, number] => [Math.min(nx - 1, Math.max(0, Math.floor(((x + bounds.width / 2) / bounds.width) * nx))), Math.min(nz - 1, Math.max(0, Math.floor(((z + bounds.depth / 2) / bounds.depth) * nz)))];
  const around = (x: number, z: number, r: number) => {
    const [i, j] = cellOf(x, z), out: number[] = [];
    for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if (i + a >= 0 && i + a < nx && j + b >= 0 && j + b < nz) out.push((j + b) * nx + i + a);
    return out;
  };
  const extra = (x: number, z: number, linked: number[] = []) => {
    if (Math.abs(x) > bounds.width / 2 || Math.abs(z) > bounds.depth / 2) return -1;
    const id = sites.length, to = [...around(x, z, 1), ...linked.filter((l) => l >= 0)];
    sites.push({ x, z, to });
    for (const t of to) sites[t].to.push(id);
    return id;
  };
  const first = extra(start.x, start.z), byId = new Map(scene.objects.map((o) => [o.id, o]));
  for (const door of scene.objects) {
    if (!door.visible || door.kind !== "opening" || openingType(door) !== "door") continue;
    const wall = door.parentId ? byId.get(door.parentId) : undefined, through = door.size.width >= door.size.depth ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }, way = rotate(through, door.rotation);
    const flat = Math.hypot(way.x, way.z);
    if (flat < 0.5) continue;
    const out = Math.max(Math.min(door.size.width, door.size.depth), wall ? Math.min(wall.size.width, wall.size.depth) : 0) / 2 + who.capsuleRadius + 0.05;
    let last = -1;
    for (const by of [-out, 0, out]) last = extra(door.position.x + (way.x / flat) * by, door.position.z + (way.z / flat) * by, [last]);
  }

  const all: Place[] = [], at: number[][] = sites.map(({ x, z }, site) => levelsAt(x, z, near(x, z), who).map((y) => all.push({ x, y, z, site }) - 1));
  const placeAt = (site: number, y: number) => at[site].find((p) => Math.abs(all[p].y - y) < 0.02) ?? -1;
  /** Where steps from a place lead, and whether every way round it is open and level. */
  const steps = (p: number) => {
    const from = all[p], list = near(from.x, from.z), to: number[] = [];
    let edge = false;
    for (const site of sites[from.site].to) {
      const goal = sites[site], end = walkStep(from, { x: goal.x - from.x, z: goal.z - from.z }, list, who, bounds);
      const found = Math.hypot(end.x - goal.x, end.z - goal.z) < 1e-4 ? placeAt(site, end.y) : -1;
      if (found >= 0) to.push(found);
      if (found < 0 || Math.abs(all[found].y - from.y) > who.stepHeight) edge = true;
    }
    return { to, edge };
  };
  /** Where a jump at a run or a walk comes down, in sixteen directions. */
  const jumps = (p: number) => {
    const from = all[p], list = near(from.x, from.z, far), landed = new Set<number>();
    for (let k = 0; k < 16; k++) for (const fast of [true, false]) {
      let you = playStep({ ...playerAt({ ...from, yaw: k * 22.5 }) }, { ...STILL, ahead: 1, fast, jump: true }, 1 / 60, list, who, bounds);
      for (let t = 0; t < 180 && you.inAir; t++) you = playStep(you, { ...STILL, ahead: 1, fast }, 1 / 60, list, who, bounds);
      if (you.inAir) continue;
      for (const site of around(you.x, you.z, 1)) {
        const goal = sites[site], end = walkStep(you, { x: goal.x - you.x, z: goal.z - you.z }, near(you.x, you.z), who, bounds), found = placeAt(site, end.y);
        if (found >= 0 && Math.hypot(end.x - goal.x, end.z - goal.z) < 1e-4) { landed.add(found); break; }
      }
    }
    return Array.from(landed);
  };

  const begin = placeAt(first, start.y), reached: number[] = [], index = new Map<number, number>(), links: number[][] = [], edges: number[] = [];
  const add = (p: number) => { if (!index.has(p)) { index.set(p, reached.length); reached.push(p); } };
  if (begin < 0) return { start, cell, places: [{ x: start.x, y: start.y, z: start.z }], trapped: new Set(), standing: all.length };
  add(begin);
  /** Whether a place that is still wanted is near enough to jump to. */
  const inJump = (p: number, wanted: (q: number) => boolean) => {
    const from = all[p], high = who.jump!.height + 0.05, r = Math.ceil((who.jump!.distance + 2 * who.capsuleRadius) / cell);
    return around(from.x, from.z, r).some((site) => at[site].some((q) => all[q].y <= from.y + high && wanted(q)));
  };
  for (let i = 0, e = 0; i < reached.length || e < edges.length;) {
    if (i < reached.length) {
      const { to, edge } = steps(reached[i]);
      links[i] = to;
      to.forEach(add);
      if (edge && who.jump) edges.push(i);
      i++;
    } else {
      // Only once everything that can be walked to is known.
      const from = edges[e++];
      if (inJump(reached[from], (q) => !index.has(q))) { const to = jumps(reached[from]); links[from].push(...to); to.forEach(add); }
    }
  }

  // Back to the start: the same links the other way round.
  const into: number[][] = reached.map(() => []), home = new Set<number>([0]);
  links.forEach((to, i) => to.forEach((p) => into[index.get(p)!].push(i)));
  const spread = (from: number[]) => { for (const list = from; list.length;) for (const p of into[list.pop()!]) if (!home.has(p)) { home.add(p); list.push(p); } };
  spread([0]);
  if (who.jump) for (const i of edges) {
    if (home.has(i) || !inJump(reached[i], (q) => index.has(q) && home.has(index.get(q)!))) continue;
    if (jumps(reached[i]).some((p) => index.has(p) && home.has(index.get(p)!))) { home.add(i); spread([i]); }
  }
  return { start, cell, places: reached.map((p) => ({ x: all[p].x, y: all[p].y, z: all[p].z })), trapped: new Set(reached.flatMap((_, i) => (home.has(i) ? [] : [i]))), standing: all.length };
}

export type Reach = "yes" | "no way back" | "no";
const better = (found: number[], nav: Navigation): Reach => (!found.length ? "no" : found.every((i) => nav.trapped.has(i)) ? "no way back" : "yes");

/** Whether somebody can stand in a room. */
export const roomReach = (room: ZoneShape, nav: Navigation): Reach => better(nav.places.flatMap((p, i) => (insideZone(room, p) ? [i] : [])), nav);

/** Whether somebody can stand where the walk's own "What is ahead?" would name this object. */
export function objectReach(object: SceneObject, nav: Navigation, eyeHeight: number, objects: SceneObject[]): Reach {
  // Nothing further than this from the eyes can be in the way.
  const wide = Math.hypot(object.size.width, object.size.height, object.size.depth) / 2;
  const close = nav.places.map((p, i) => ({ i, eye: { x: p.x, y: p.y + eyeHeight, z: p.z }, p })).flatMap((c) => {
    if (Math.hypot(c.eye.x - object.position.x, c.eye.y - object.position.y, c.eye.z - object.position.z) > REACH + wide) return [];
    const target = nearestOnBox(c.eye, object), away = Math.hypot(target.x - c.eye.x, target.y - c.eye.y, target.z - c.eye.z);
    return away <= REACH ? [{ ...c, target, away }] : [];
  }).sort((a, b) => Number(nav.trapped.has(a.i)) - Number(nav.trapped.has(b.i)) || a.away - b.away);
  for (const { i, p, eye, target } of close) for (const to of [target, object.position]) {
    const x = to.x - eye.x, y = to.y - eye.y, z = to.z - eye.z;
    if (aimedAt({ ...p, yaw: (Math.atan2(-x, -z) * 180) / Math.PI, pitch: Math.min(85, Math.max(-85, (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI)) }, eyeHeight, objects)?.object.id === object.id)
      return nav.trapped.has(i) ? "no way back" : "yes";
  }
  return "no";
}

export interface ReachRow { id: string; name: string; reach: Reach }
export interface ReachReport { rooms: ReachRow[]; objects: ReachRow[]; cell: number }
/** Every room, and every loose thing in sight that is not a light. Null when there is nowhere to stand. */
export function reachReport(scene: Pick<Scene, "objects" | "bounds" | "settings" | "discipline">): ReachReport | null {
  const who = walkerFor(scene), nav = navigate(scene, { who });
  if (!nav) return null;
  const zones = (() => { try { return experienceOf(scene)?.zones ?? []; } catch { return []; } })();
  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  const things = scene.objects.filter((o) => !o.parentId && o.kind !== "world" && o.group !== "lights" && isFurniture(o) && partVisible(scene.objects, o, byId));
  return {
    cell: nav.cell,
    rooms: zones.map((z) => ({ id: z.id, name: z.name, reach: roomReach(z, nav) })),
    objects: things.map((o) => ({ id: o.id, name: o.name, reach: objectReach(o, nav, who.eyeHeight, scene.objects) })),
  };
}
