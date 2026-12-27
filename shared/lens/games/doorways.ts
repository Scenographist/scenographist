/**
 * Doors cut the walls they belong to (#377, #562). A door is an opening whose
 * type is "door" and whose parent is a visible wall box. It cuts the wall's
 * whole thickness, so a player can walk through and the exported wall shows
 * the hole. A window stays solid to a player, who should not pass through
 * glass, but `openingCuts` cuts it too, for everything that is only looked at
 * or measured (#543).
 */
import { objectBox, type SceneObject } from "../../scene";
import { openingType, rotate, type Vec3 } from "../geometry";

/** A rectangle on a wall's face, in the wall's own frame, metres from its centre. */
export interface FaceRect { s0: number; s1: number; y0: number; y1: number }
export interface WallCut {
  /** The wall's long axis on plan; the other one is its thickness. */
  along: "x" | "z";
  /** Edges of the grid the holes make on the face, and which cells are still wall. */
  s: number[];
  y: number[];
  solid: boolean[][];
}
const EPS = 1e-6;
/** More separate pieces than this, and the wall is written whole and its openings are named as not cut. */
export const MAX_WALL_PIECES = 10_000;
const axes: Vec3[] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const isOpening = (o: SceneObject) => o.visible && o.kind === "opening";
const isDoor = (o: SceneObject) => isOpening(o) && openingType(o) === "door";

/** The door on the wall's face, or null when it is turned out of the wall or misses it. */
function hole(wall: SceneObject, door: SceneObject, along: "x" | "z"): FaceRect | null {
  const w = axes.map((a) => rotate(a, wall.rotation)), d = axes.map((a) => rotate(a, door.rotation));
  const turn = w.map((a) => d.map((b) => Math.abs(dot(a, b))));
  if (turn.some((row) => row.some((n) => n > EPS && n < 1 - EPS))) return null;
  const size = [door.size.width / 2, door.size.height / 2, door.size.depth / 2];
  const half = turn.map((row) => row.reduce((sum, n, i) => sum + Math.round(n) * size[i], 0));
  const offset = { x: door.position.x - wall.position.x, y: door.position.y - wall.position.y, z: door.position.z - wall.position.z };
  const at = w.map((a) => dot(a, offset));
  const [s, t] = along === "x" ? [0, 2] : [2, 0];
  const length = along === "x" ? wall.size.width : wall.size.depth, thickness = along === "x" ? wall.size.depth : wall.size.width;
  if (Math.abs(at[t]) >= half[t] + thickness / 2 - EPS) return null;
  // A window that stops inside the wall is a niche, not a hole.
  if (!isDoor(door) && Math.abs(at[t]) > half[t] - thickness / 2 + EPS) return null;
  const rect = {
    s0: Math.max(-length / 2, at[s] - half[s]), s1: Math.min(length / 2, at[s] + half[s]),
    y0: Math.max(-wall.size.height / 2, at[1] - half[1]), y1: Math.min(wall.size.height / 2, at[1] + half[1]),
  };
  return rect.s1 - rect.s0 > EPS && rect.y1 - rect.y0 > EPS ? rect : null;
}
const edges = (limit: number, values: number[]) =>
  [-limit, ...values, limit].sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > EPS);

/** Every cut wall by ID, and which wall each cutting door belongs to. */
export const doorCuts = (objects: SceneObject[]) => cutsOf(objects, isDoor);
/** The same, with windows cut as well as doors: the wall as it looks and measures. */
export const openingCuts = (objects: SceneObject[]) => cutsOf(objects, isOpening);
export type OpeningCuts = ReturnType<typeof cutsOf>;

function cutsOf(objects: SceneObject[], cuts: (o: SceneObject) => boolean) {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const holes = new Map<string, { door: string; rect: FaceRect }[]>();
  for (const door of objects.filter(cuts)) {
    const wall = door.parentId ? byId.get(door.parentId) : undefined;
    if (!wall?.visible || wall.kind !== "wall" || wall.asset) continue;
    const rect = hole(wall, door, wall.size.width >= wall.size.depth ? "x" : "z");
    if (rect) holes.set(wall.id, [...(holes.get(wall.id) ?? []), { door: door.id, rect }]);
  }
  const walls = new Map<string, WallCut>(), doors = new Map<string, string>();
  holes.forEach((list, id) => {
    const wall = byId.get(id)!, along = wall.size.width >= wall.size.depth ? "x" as const : "z" as const;
    const s = edges((along === "x" ? wall.size.width : wall.size.depth) / 2, list.flatMap(({ rect }) => [rect.s0, rect.s1]));
    const y = edges(wall.size.height / 2, list.flatMap(({ rect }) => [rect.y0, rect.y1]));
    const solid = s.slice(1).map(() => y.slice(1).map(() => true));
    const inside = (edge: number[], from: number, to: number) => edge.slice(1).flatMap((b, i) => { const c = (edge[i] + b) / 2; return c > from && c < to ? [i] : []; });
    for (const { rect: r } of list) {
      const rows = inside(y, r.y0, r.y1);
      for (const i of inside(s, r.s0, r.s1)) for (const j of rows) solid[i][j] = false;
    }
    const cut: WallCut = { along, s, y, solid }, pieces = wallPieces(cut).length;
    // A door as large as its wall leaves nothing to build; keep the wall and report it.
    if (!pieces || pieces > MAX_WALL_PIECES) return;
    walls.set(id, cut);
    for (const { door } of list) doors.set(door, id);
  });
  return { walls, doors };
}

/** The wall that is left, as few boxes as the holes allow: full-height piers, then what is over and under a door. */
export function wallPieces({ s, y, solid }: WallCut): FaceRect[] {
  const out: FaceRect[] = [];
  for (let i = 0; i < solid.length; ) {
    let end = i + 1;
    while (end < solid.length && solid[end].every((v, j) => v === solid[i][j])) end++;
    for (let j = 0; j < solid[i].length; ) {
      if (!solid[i][j]) { j++; continue; }
      const from = j;
      while (j < solid[i].length && solid[i][j]) j++;
      out.push({ s0: s[i], s1: s[end], y0: y[from], y1: y[j] });
    }
    i = end;
  }
  return out;
}

/** Windows that cut the wall that is looked at while a player is still stopped there, each with its wall. */
export function closedWindows(objects: SceneObject[]): Map<string, string> {
  const byId = new Map(objects.map((o) => [o.id, o])), open = doorCuts(objects), closed = new Map<string, string>();
  openingCuts(objects).doors.forEach((wallId, id) => {
    if (open.doors.has(id)) return;
    const cut = open.walls.get(wallId), wall = byId.get(wallId)!;
    const r = cut && hole(wall, byId.get(id)!, cut.along);
    // A window that lies wholly in a door's hole is open there too.
    if (!cut || !r || wallPieces(cut).some((p) => Math.min(p.s1, r.s1) - Math.max(p.s0, r.s0) > EPS && Math.min(p.y1, r.y1) - Math.max(p.y0, r.y0) > EPS)) closed.set(id, wallId);
  });
  return closed;
}

/** Doors that stand in a visible wall and do not cut it, so a player is stopped. */
export const blockedDoors = (objects: SceneObject[]) => uncut(objects, isDoor);
/** Openings of either type that stand in a visible wall and do not cut it, so the wall is written whole there. */
export const uncutOpenings = (objects: SceneObject[]) => uncut(objects, isOpening);

function uncut(objects: SceneObject[], among: (o: SceneObject) => boolean): SceneObject[] {
  const { doors } = cutsOf(objects, among);
  const walls = objects.filter((o) => o.visible && o.kind === "wall").map((o) => objectBox(o));
  return objects.filter((o) => {
    if (!among(o) || doors.has(o.id)) return false;
    const b = objectBox(o);
    return walls.some((w) => (["x", "y", "z"] as const).every((k) => Math.min(b.max[k], w.max[k]) - Math.max(b.min[k], w.min[k]) > EPS));
  });
}
