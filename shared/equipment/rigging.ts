/**
 * Truss lattice, hoist lines and cable runs (#1151). Lengths and angles only,
 * for planning. No load, strength or electrical figure is worked out here:
 * whether to give any is an owner decision (#1190).
 */
import { add, deg, dot, length, rotate, sub, unrotate, type Vec3 } from "../lens/geometry";
import type { Scene, SceneObject } from "../scene";
import { paramsOf, type CableParams, type TrussParams } from "./schema";

export const PLANNING_ONLY = "For planning only. Not a rigging, structural or electrical check.";
type Box = Pick<SceneObject, "position" | "rotation" | "size">;
export type Segment = [Vec3, Vec3];

/** Tube radius: 25 mm, or less on a very small section. */
export const tubeRadius = (size: SceneObject["size"]) => Math.min(0.025, Math.min(size.width, size.depth, size.height) / 6);
const MOST_BAYS = 200;
/** Centre lines of the tubes, in the object's own frame. Every tube stays inside the object's size. */
export function trussTubes(size: SceneObject["size"], p: { type: TrussParams["type"] | "straight"; section: TrussParams["section"] }): Segment[] {
  const r = tubeRadius(size), hx = size.width / 2 - r, hy = size.height / 2 - r, hz = size.depth / 2 - r;
  if (p.type === "corner") {
    const c = (i: number): Vec3 => ({ x: i & 1 ? hx : -hx, y: i & 2 ? hy : -hy, z: i & 4 ? hz : -hz });
    return Array.from({ length: 8 }, (_, i) => i).flatMap((i) => [1, 2, 4].filter((b) => !(i & b)).map((b): Segment => [c(i), c(i | b)]));
  }
  // `along` runs down the length; (a, b) are the two directions of the section.
  const tower = p.type === "tower", half = tower ? hy : hx, ha = tower ? hx : hy, hb = hz;
  const at = (t: number, [a, b]: readonly [number, number]): Vec3 => (tower ? { x: a * ha, y: t, z: b * hb } : { x: t, y: a * ha, z: b * hb });
  const chords: [number, number][] = p.section === "square" ? [[1, -1], [1, 1], [-1, 1], [-1, -1]] : p.section === "triangle" ? [[1, -1], [1, 1], [-1, 0]] : [[1, 0], [-1, 0]];
  const faces = chords.length === 2 ? [[0, 1]] : chords.map((_, i) => [i, (i + 1) % chords.length]);
  const bays = Math.max(1, Math.min(MOST_BAYS, Math.round(half / Math.max(ha, chords.length === 2 ? 0 : hb))));
  const out: Segment[] = chords.map((c) => [at(-half, c), at(half, c)]);
  for (const [i, j] of faces) {
    for (const end of [-half, half]) out.push([at(end, chords[i]), at(end, chords[j])]);
    for (let n = 0; n < bays; n++) { const t0 = -half + (2 * half * n) / bays, t1 = -half + (2 * half * (n + 1)) / bays, [u, v] = n % 2 ? [j, i] : [i, j]; out.push([at(t0, chords[u]), at(t1, chords[v])]); }
  }
  return out;
}

/** The nearest place on or in an object's box. */
export function nearestOn(o: Box, p: Vec3): Vec3 {
  const v = unrotate(sub(p, o.position), o.rotation), h = { x: o.size.width / 2, y: o.size.height / 2, z: o.size.depth / 2 };
  const held = (k: "x" | "y" | "z") => Math.max(-h[k], Math.min(h[k], v[k]));
  return add(o.position, rotate({ x: held("x"), y: held("y"), z: held("z") }, o.rotation));
}
export interface HoistLines {
  hook: Vec3;
  legs: { pointId: string; top: Vec3; length: number; /** Lean from straight up, degrees. */ lean: number }[];
  /** Widest angle between two legs, degrees; null with fewer than two. */
  spread: number | null;
  load: { objectId: string; at: Vec3; length: number; /** Sideways distance of the pick from under the hook. */ aside: number } | null;
  /** IDs it names that are not there. */
  missing: string[];
}
export function hoistLines(scene: Pick<Scene, "objects">, hoist: SceneObject): HoistLines | null {
  const p = paramsOf(hoist, "hoist");
  if (!p) return null;
  const byId = new Map(scene.objects.map((o) => [o.id, o])), hook = hoist.position;
  const legs = p.pointIds.flatMap((id) => {
    const o = byId.get(id);
    if (!o || o.kind !== "rigging_point") return [];
    const d = sub(o.position, hook), l = length(d);
    return [{ pointId: id, top: o.position, length: l, lean: l < 1e-9 ? 0 : deg(Math.acos(Math.max(-1, Math.min(1, d.y / l)))) }];
  });
  let spread: number | null = null;
  for (const a of legs) for (const b of legs) if (a !== b && a.length > 1e-9 && b.length > 1e-9)
    spread = Math.max(spread ?? 0, deg(Math.acos(Math.max(-1, Math.min(1, dot(sub(a.top, hook), sub(b.top, hook)) / (a.length * b.length))))));
  const target = p.loadId === null ? undefined : byId.get(p.loadId), at = target && nearestOn(target, hook);
  return {
    hook, legs, spread,
    load: target && at ? { objectId: target.id, at, length: length(sub(at, hook)), aside: Math.hypot(at.x - hook.x, at.z - hook.z) } : null,
    missing: [...p.pointIds.filter((id) => byId.get(id)?.kind !== "rigging_point"), ...(p.loadId !== null && !target ? [p.loadId] : [])],
  };
}

export interface CableRun {
  id: string; name: string; type: CableParams["type"];
  fromId: string | null; toId: string | null; from: string | null; to: string | null;
  /** Null until both ends are there. */
  path: Vec3[] | null; drawn: number | null; length: number | null; allowance: number;
  problems: string[];
}
/** Where a cable goes: end, down or up to its level, past its own position when bent there, and the same to the other end. */
export function cablePath(a: Vec3, b: Vec3, level: number | null, bend: Vec3 | null): Vec3[] {
  const via = bend ? [level === null ? bend : { ...bend, y: level }] : [];
  const all = level === null ? [a, ...via, b] : [a, { ...a, y: level }, ...via, { ...b, y: level }, b];
  return all.filter((p, i) => i === 0 || length(sub(p, all[i - 1])) > 1e-9);
}
/** Every visible cable, in scene order, with what is wrong with its connections. */
export function cableRuns(scene: Pick<Scene, "objects">): CableRun[] {
  const byId = new Map(scene.objects.map((o) => [o.id, o])), group = new Map<string, string>(), powered = new Map<string, number>();
  const root = (id: string): string => { let r = id; while (group.get(r) !== undefined && group.get(r) !== r) r = group.get(r)!; return r; };
  const runs = scene.objects.flatMap((o): CableRun[] => {
    const p = paramsOf(o, "cable");
    if (!p || !o.visible) return [];
    const end = (id: string | null) => { const e = id === null ? undefined : byId.get(id); return e && e.kind !== "cable" ? e : undefined; };
    const a = end(p.fromId), b = end(p.toId), problems: string[] = [];
    if (!a) problems.push(p.fromId === null ? "No start chosen" : "Its start is no longer in the scene");
    if (!b) problems.push(p.toId === null ? "No end chosen" : "Its end is no longer in the scene");
    if (a && a === b) problems.push("Starts and ends at the same object");
    const path = a && b && a !== b ? cablePath(a.position, b.position, p.level, p.bend ? o.position : null) : null;
    if (path && p.type === "power") {
      const [x, y] = [root(a!.id), root(b!.id)];
      if (x === y) problems.push("Closes a loop of power cables"); else group.set(x, y);
      powered.set(a!.id, (powered.get(a!.id) ?? 0) + 1);
      const outlets = paramsOf(a!, "distribution")?.outlets ?? null, used = powered.get(a!.id)!;
      if (outlets !== null && used > outlets) problems.push(`${a!.name} has ${outlets} outlet${outlets === 1 ? "" : "s"} and this is cable ${used} from it`);
    }
    const drawn = path && path.slice(1).reduce((s, q, i) => s + length(sub(q, path[i])), 0);
    return [{ id: o.id, name: o.name, type: p.type, fromId: p.fromId, toId: p.toId, from: a?.name ?? null, to: b?.name ?? null, path, drawn, length: drawn === null ? null : drawn + p.allowance, allowance: p.allowance, problems }];
  });
  return runs;
}
export interface CableTotal { type: CableParams["type"]; count: number; length: number; unmeasured: number }
export function cableTotals(runs: CableRun[]): CableTotal[] {
  const out = new Map<string, CableTotal>();
  for (const r of runs) {
    const t = out.get(r.type) ?? { type: r.type, count: 0, length: 0, unmeasured: 0 };
    t.count++;
    if (r.length === null) t.unmeasured++; else t.length += r.length;
    out.set(r.type, t);
  }
  return Array.from(out.values()).sort((a, b) => (a.type < b.type ? -1 : 1));
}
