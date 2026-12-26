/**
 * What to offer when a Studio edit proposal is blocked (#556). Only the value the
 * designer asked to change may move; nothing locked moves and no requirement is relaxed.
 *
 * `diagnose` finds the closest value on each side of the request, inside the scene
 * boundary. If another object is in the way there, the search goes on past it: a box
 * that moves or grows along one line overlaps another, or leaves the boundary, over
 * one unbroken range of values. So a side with nothing left to try is proved empty.
 * Each value is then planned again by `workspacePlan`, the guard that runs at Apply,
 * and anything that guard refuses is not offered.
 */
import { assessAuthoringRules, authoringRules, AUTHORING_REQUIREMENTS } from "./authoring-constraints";
import { diagnose, type Problem, type Rule } from "./constraint-diagnosis";
import { resized, restingHeight } from "./resize";
import { boxesOverlap, mayCollide, objectBox, outsideBounds, takesBounds, type Scene, type SceneObject, type SceneOp } from "./scene";
import { spatialMetres } from "./spatial-intent";
import { writeLength } from "./spatial-meaning";
import { workspacePlan, type WorkspaceAction } from "./workspace-edit";

/** `op` is the change itself, so the plan can draw it. Apply plans the action again. */
export interface WorkspaceAlternative { action: WorkspaceAction; after: number; op: SceneOp }
export type WorkspaceHelp =
  | { state: "alternatives"; requested: number; alternatives: WorkspaceAlternative[] }
  /** Proved: no allowed value of this dimension meets these requirements. */
  | { state: "conflict"; requested: number; requirements: string[] }
  /** Proved: at every value of this dimension these objects are in the way, or a requirement or the boundary refuses it. */
  | { state: "in-the-way"; objects: string[]; requirements: string[] }
  /** The object can't be inside the scene boundary at any value of this dimension. */
  | { state: "no-room" }
  /** The current value is the closest one that passes. */
  | { state: "keep-current"; current: number }
  /** The requirements can be met, but the closest values fail these other scene checks. Values beyond them were not tried. */
  | { state: "other-checks"; messages: string[] }
  | { state: "locked" }
  /** A requirement can't be measured, or is malformed. */
  | { state: "unknown"; requirements: string[] }
  /** The search ran out before it could answer. */
  | { state: "inconclusive" }
  /** This kind of change moves along more than one axis, so no other value was tried. */
  | { state: "not-searched" };

const BUDGET = 4_000;
/** Objects passed on one side before giving up. */
const PASSES = 100;
const LIMIT = 10_000_000_000;
const um = (metres: number) => Math.round(metres * 1e6);

type Target = { before: number; after: number; field: "x" | "y" | "z" | "width" | "depth"; min: number; max: number; write: (after: number) => number;
  /** A height is searched as the centre it gives, `base + height / 2`, because the base stays where it is. */
  base?: number;
  /** The object as it would be at this value, in metres. */
  place: (after: number) => SceneObject };

/** The one number this action changes, its allowed range in micrometres, and how to say a new result in the action's own terms. */
function targetOf(scene: Scene, action: WorkspaceAction): Target | null {
  // A move in a direction can change two axes at once, so no single number can be searched.
  if (action.kind === "offset") return null;
  const o = scene.objects.find(x => x.id === action.target), metres = spatialMetres(action.quantity);
  if (!o || metres === null) return null;
  const bounded = takesBounds(o.kind), { bounds } = scene;
  if (action.kind === "resize") {
    const before = o.size[action.axis], delta = action.mode === "delta";
    const turned = Object.values(o.rotation).some(r => r % 360 !== 0);
    const after = delta ? before + metres : metres, write = (value: number) => delta ? value - before : value;
    const { axis } = action;
    const place = (value: number): SceneObject => resized(o, { ...o.size, [axis]: value });
    if (action.axis === "height") {
      const base = o.position.y - before / 2;
      // Below the floor, no height helps.
      const room = base < -1e-9 ? 0 : bounds.height - base;
      return { before, after, field: "y", base: um(base), min: 1, max: bounded && !turned ? Math.floor(room * 1e6 + 1e-3) : LIMIT, write, place };
    }
    const room = action.axis === "width" ? bounds.width / 2 - Math.abs(o.position.x) : bounds.depth / 2 - Math.abs(o.position.z);
    return { before, after, field: action.axis, min: 1, max: bounded && !turned ? Math.floor(2 * room * 1e6 + 1e-3) : LIMIT, write, place };
  }
  const axis = action.kind === "position" ? action.axis : "x";
  const before = o.position[axis], box = objectBox(o);
  const place = (value: number): SceneObject => ({ ...o, position: { ...o.position, [axis]: value } });
  const low = axis === "y" ? 0 : -(axis === "x" ? bounds.width : bounds.depth) / 2;
  const high = axis === "y" ? bounds.height : -low;
  let min = bounded ? Math.ceil((low + before - box.min[axis]) * 1e6 - 1e-3) : -LIMIT;
  let max = bounded ? Math.floor((high + before - box.max[axis]) * 1e6 + 1e-3) : LIMIT;
  if (action.kind === "position") return { before, after: metres, field: axis, min, max, write: after => after, place };
  const reference = scene.objects.find(x => x.id === action.reference && x.id !== o.id);
  if (!reference || !action.observer) return null;
  // Facing +Z puts the observer's right along -X. The result stays on the side that was asked for.
  const side = (action.observer === "facing-positive-z" ? -1 : 1) * (action.direction === "right" ? 1 : -1);
  const from = reference.position.x;
  if (side > 0) min = Math.max(min, um(from) + 1); else max = Math.min(max, um(from) - 1);
  return { before, after: from + side * metres, field: "x", min, max, write: after => side * (after - from), place };
}

export function workspaceHelp(scene: Scene, action: WorkspaceAction): WorkspaceHelp | null {
  const plan = workspacePlan(scene, action);
  if (plan.state !== "blocked") return null;
  if (plan.violations.some(v => v.code === "object-locked" || v.code === "structure-locked")) return { state: "locked" };
  if (action.kind === "offset") return { state: "not-searched" };
  const target = targetOf(scene, action);
  if (!target) return null;
  const { before, after: requested, field, min, max, base, place } = target;
  const placed = (value: number) => base === undefined ? value : base + value / 2;

  const parsed = authoringRules.safeParse(scene.settings[AUTHORING_REQUIREMENTS] ?? []);
  if (!parsed.success) return { state: "unknown", requirements: [] };
  const unmeasured = assessAuthoringRules(scene).rules.filter(r => r.status === "unknown");
  if (unmeasured.length) return { state: "unknown", requirements: unmeasured.map(r => r.requirement) };
  if (min > max) return { state: "no-room" };
  const o = scene.objects.find(x => x.id === action.target)!;
  if (action.kind === "resize" && parsed.data.length) {
    // The requirements measure centres. An upright object's rises by half of a new height and
    // stays for a new width or depth; a tilted object's moves at another rate.
    const rise = restingHeight(o, { ...o.size, [action.axis]: before + 1 }) - o.position.y;
    if (Math.abs(rise - (action.axis === "height" ? 0.5 : 0)) > 1e-6) return { state: "not-searched" };
  }

  // The closest allowed value to the request, which is the request itself when it is inside the boundary.
  const start = Math.min(max, Math.max(min, um(requested)));
  const rules = parsed.data.map((r): Rule => {
    const base = { id: r.id, requirement: r.requirement, min: Math.ceil(r.metres * 1e6 - 1e-3), max: null };
    return r.kind === "minimum-width" ? { ...base, kind: "size", object: r.object, size: "width" } : { ...base, kind: "centre-distance", objects: r.objects };
  });
  const search = (from: number, to: number, asked: number) => {
    if (!rules.length) return { state: "feasible" as const, value: asked };
    const low = Math.ceil(placed(from)), high = Math.floor(placed(to));
    if (low > high) return { state: "inconclusive" as const };
    const near = Math.min(high, Math.max(low, Math.round(placed(asked))));
    const problem: Problem = {
      rules, freedoms: [{ object: action.target, field, min: low, max: high }],
      objects: scene.objects.map(o => ({ id: o.id, locked: false, values: {
        x: um(o.position.x), y: um(o.position.y), z: um(o.position.z), width: um(o.size.width), height: um(o.size.height), depth: um(o.size.depth),
        ...(o.id === action.target ? { [field]: near } : {}),
      } })),
    };
    const result = diagnose(problem, BUDGET);
    const found = result.state === "feasible" ? result.repairs[0]?.changes[0].to ?? near : near;
    return result.state === "feasible" ? { state: result.state, value: base === undefined ? found : Math.min(to, Math.max(from, 2 * (found - base))) }
      : result.state === "infeasible" ? { state: result.state, conflict: result.conflict } : { state: "inconclusive" as const };
  };

  // Everything that can be in the way: the boundary (null) and the objects the scene checks this one against.
  const boundary = takesBounds(o.kind);
  const siblings = scene.objects.filter(x => x.id !== o.id && mayCollide(o, x)).map(x => ({ name: x.name, box: objectBox(x) }));
  type Obstacle = (typeof siblings)[number] | null;
  const hits = (obstacle: Obstacle, value: number) => {
    const box = objectBox(place(value / 1e6));
    return obstacle ? boxesOverlap(box, obstacle.box) : boundary && outsideBounds(box, scene.bounds);
  };
  const inTheWay = new Set<string>(), unmet = new Set<string>();
  /** The first value from `value` towards `limit` that nothing is in the way of, or null when there is none. */
  const clear = (value: number, limit: number): number | null => {
    for (;;) {
      const blocking = ([null, ...siblings] as Obstacle[]).filter(x => hits(x, value));
      if (!blocking.length) return value;
      let next = value;
      for (const obstacle of blocking) {
        if (obstacle) inTheWay.add(obstacle.name);
        if (hits(obstacle, limit)) return null;
        // It is in the way at `inside` and not at `outside`, and there is one edge between them.
        let inside = value, outside = limit;
        while (Math.abs(outside - inside) > 1) {
          const middle = Math.floor((inside + outside) / 2);
          if (hits(obstacle, middle)) inside = middle; else outside = middle;
        }
        if (Math.abs(outside - value) > Math.abs(next - value)) next = outside;
      }
      value = next;
    }
  };
  /** The closest value on one side that meets the requirements with nothing in the way. */
  const closest = (from: number, to: number, down: boolean) => {
    let asked = start;
    for (let pass = 0; pass < PASSES; pass++) {
      const hit = down ? search(from, asked, asked) : search(asked, to, asked);
      if (hit.state === "infeasible") hit.conflict.forEach(id => unmet.add(id));
      if (hit.state !== "feasible") return hit;
      const free = clear(hit.value, down ? from : to);
      if (free === null) return { state: "infeasible" as const, conflict: [] };
      if (free === hit.value) return hit;
      asked = free;
    }
    return { state: "inconclusive" as const };
  };

  const alternatives: WorkspaceAlternative[] = [], refused = new Set<string>();
  let keepsCurrent = false, undecided = false;
  for (const [from, to, outward] of [[min, start, Math.floor], [start, max, Math.ceil]] as const) {
    const hit = closest(from, to, outward === Math.floor);
    if (hit.state === "inconclusive") undecided = true;
    if (hit.state !== "feasible") continue;
    // A whole millimetre is easier to build to. The exact value is the fallback.
    for (const value of [outward(hit.value / 1000) * 1000, hit.value]) {
      if (value < from || value > to) continue;
      const after = value / 1e6;
      if (Math.abs(after - before) <= 1e-6) { keepsCurrent = true; break; }
      const next: WorkspaceAction = { ...action, quantity: { ...action.quantity, text: writeLength(target.write(after), action.quantity.locale), evidence: "checked-alternative" } };
      const checked = workspacePlan(scene, next);
      if (checked.state === "ready" && Math.abs(checked.after - after) < 1e-6) {
        if (!alternatives.some(a => Math.abs(a.after - checked.after) < 1e-6)) alternatives.push({ action: next, after: checked.after, op: checked.op });
        break;
      }
      if (checked.state === "blocked") checked.violations.forEach(v => refused.add(v.message));
    }
  }
  if (alternatives.length)
    return { state: "alternatives", requested, alternatives: alternatives.sort((a, b) => Math.abs(a.after - requested) - Math.abs(b.after - requested)) };
  if (keepsCurrent) return { state: "keep-current", current: before };
  if (refused.size) return { state: "other-checks", messages: Array.from(refused) };
  if (undecided) return { state: "inconclusive" };
  const named = (ids: Iterable<string>) => Array.from(ids, id => parsed.data.find(r => r.id === id)!.requirement);
  if (inTheWay.size) return { state: "in-the-way", objects: Array.from(inTheWay), requirements: named(unmet) };
  const whole = search(min, max, start);
  if (whole.state !== "infeasible") return { state: "inconclusive" };
  return { state: "conflict", requested, requirements: named(whole.conflict) };
}
