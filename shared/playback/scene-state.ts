/**
 * What the cues that have fired do to the objects of a scene (#1224): which
 * are in sight, where they are and how bright a light is. Pure, so the view,
 * the walk's collisions and a test all read the same answer. The scene itself
 * is never changed.
 */
import type { Scene, SceneObject } from "../scene";
import { add, deg, rotate, sub, type Vec3 } from "../lens/geometry";
import type { TrackValue } from "./engine";

export interface ObjectCueState {
  visible: boolean;
  position: Vec3;
  /** Degrees, as in the scene. */
  rotation: Vec3;
  /** 0 to 1: how much of its own light a lamp gives. Absent where no cue has a say. */
  level?: number;
}

/** A rotation (degrees, X then Y then Z) turned further round the vertical. */
export function turned(r: Vec3, by: number): Vec3 {
  if (!by) return r;
  if (!r.x && !r.z) return { x: 0, y: r.y + by, z: 0 };
  const [x, y, z] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }].map((axis) => rotate(rotate(axis, r), { x: 0, y: by, z: 0 }));
  const level = Math.hypot(x.x, x.y);
  // Pointing straight up or down, the turn about X and Z are one; it is all given to Z.
  return level > 1e-9 ? { x: deg(Math.atan2(y.z, z.z)), y: deg(Math.atan2(-x.z, level)), z: deg(Math.atan2(x.y, x.x)) }
    : { x: 0, y: deg(Math.atan2(-x.z, level)), z: deg(Math.atan2(-y.x, y.y)) };
}

/**
 * The objects that a score has a say in, by ID. An object goes with what it
 * belongs to: its parent, or the bar a lamp hangs on. A lamp gives its own
 * level times its bar's.
 */
export function cueState(objects: readonly SceneObject[], values: readonly TrackValue[]): Map<string, ObjectCueState> {
  const own = new Map<string, { visible?: boolean; level?: number; move: Vec3; turn: number }>(), byId = new Map(objects.map((o) => [o.id, o]));
  for (const { target, param, value } of values) {
    if (!["object", "light", "camera"].includes(target.kind) || !byId.has(target.id) || param === "gain" || param === "level") continue;
    const at = own.get(target.id) ?? { move: { x: 0, y: 0, z: 0 }, turn: 0 };
    own.set(target.id, at);
    if (param === "visible") at.visible = value >= 0.5;
    else if (param === "intensity") at.level = Math.min(1, Math.max(0, value)) * (at.level ?? 1);
    else if (param === "turn") at.turn += value;
    else at.move = { ...at.move, [param.slice(-1)]: at.move[param.slice(-1) as "x" | "y" | "z"] + value };
  }
  const out = new Map<string, ObjectCueState>();
  if (!own.size) return out;
  const holderOf = (o: SceneObject) => o.parentId ?? (o.kind === "fixture" ? (o.params as { positionId?: string | null }).positionId ?? null : null);
  for (const o of objects) {
    let state: ObjectCueState | null = null, holder: string | null = o.id;
    const seen = new Set<string>();
    while (holder && !seen.has(holder)) {
      seen.add(holder);
      const by = byId.get(holder), change = own.get(holder);
      if (!by) break;
      if (change) {
        state ??= { visible: o.visible, position: o.position, rotation: o.rotation };
        if (change.visible !== undefined) state.visible = holder === o.id ? change.visible : state.visible && change.visible;
        if (change.level !== undefined) state.level = change.level * (state.level ?? 1);
        if (change.turn) {
          state.position = add(by.position, rotate(sub(state.position, by.position), { x: 0, y: change.turn, z: 0 }));
          state.rotation = turned(state.rotation, change.turn);
        }
        state.position = add(state.position, change.move);
      }
      holder = holderOf(by);
    }
    if (state) out.set(o.id, state);
  }
  return out;
}

/** The scene's objects as the cues have them. The same list when no cue has a say. */
export function objectsNow(objects: Scene["objects"], state: ReadonlyMap<string, ObjectCueState>): Scene["objects"] {
  return state.size ? objects.map((o) => { const s = state.get(o.id); return s ? { ...o, visible: s.visible, position: s.position, rotation: s.rotation } : o; }) : objects;
}

/** Whether something that is walked into changed: a light that fades does not move a wall. */
export function sameShapes(a: ReadonlyMap<string, ObjectCueState>, b: ReadonlyMap<string, ObjectCueState>): boolean {
  if (a.size !== b.size) return false;
  const same = (p: Vec3, q: Vec3) => p.x === q.x && p.y === q.y && p.z === q.z;
  return Array.from(a).every(([id, s]) => { const t = b.get(id); return !!t && s.visible === t.visible && same(s.position, t.position) && same(s.rotation, t.rotation); });
}
