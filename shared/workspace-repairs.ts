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
import { assessAuthoringRules, authoringRules, authoringViolations, AUTHORING_REQUIREMENTS } from "./authoring-constraints";
import { diagnose, type Problem, type Rule } from "./constraint-diagnosis";
import { resized, restingHeight } from "./resize";
import { boxesOverlap, mayCollide, objectBox, outsideBounds, takesBounds, validateScene, type Scene, type SceneObject, type SceneOp, type SceneViolation } from "./scene";
import { spatialMetres } from "./spatial-intent";
import { EIGHTH_M, inFeet, writeFeet, writeLength } from "./spatial-meaning";
import { offsetMeaning, workspacePlan, type WorkspaceAction } from "./workspace-edit";

/**
 * `op` is the change itself, so the plan can draw it. Apply plans the action again.
 * `after` is the new value; for a move in a direction it is the distance as it was asked for.
 */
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
  | { state: "inconclusive" };

/** One value that was checked, the request first, and what every requirement says at it (#556). */
export interface TriedValue {
  /** In the terms of the request, as `after` is above. */
  value: number;
  passes: boolean;
  /** With the rule's id, the objects it is about, and what it needs and gets in metres. */
  rules: ReturnType<typeof assessAuthoringRules>["rules"];
  /** What the scene's other checks refuse. */
  other: string[];
}

const BUDGET = 4_000;
/** Objects passed on one side before giving up. */
const PASSES = 100;
const LIMIT = 10_000_000_000;
const um = (metres: number) => Math.round(metres * 1e6);

type Target = { before: number; after: number; field: "x" | "y" | "z" | "width" | "depth" | "along"; min: number; max: number; write: (after: number) => number;
  /** A height is searched as the centre it gives, `base + height / 2`, because the base stays where it is. */
  base?: number;
  /** The plan reports a distance between centres; the search uses the distance as asked, such as a gap. This is the difference. */
  shift?: number;
  /** The object as it would be at this value, in metres. */
  place: (after: number) => SceneObject };

/** The one number this action changes, its allowed range in micrometres, and how to say a new result in the action's own terms. */
function targetOf(scene: Scene, action: WorkspaceAction): Target | null {
  const o = scene.objects.find(x => x.id === action.target), metres = spatialMetres(action.quantity);
  if (!o || metres === null) return null;
  const bounded = takesBounds(o.kind), { bounds } = scene;
  if (action.kind === "offset") {
    const plan = offsetMeaning(scene, action);
    if (plan.state === "clarify") return null;
    // Every distance puts the object somewhere on one straight line.
    const { from, to, world } = plan.meaning, line = world!, start = scene.objects.find(x => x.id === action.anchor)?.position ?? from;
    const along = (p: typeof from) => (p.x - start.x) * line.x + (p.y - start.y) * line.y + (p.z - start.z) * line.z;
    const shift = along(to) - metres;
    const place = (value: number): SceneObject => ({ ...o, position: { x: to.x + (value - metres) * line.x, y: to.y + (value - metres) * line.y, z: to.z + (value - metres) * line.z } });
    let min = action.measure === "clear-gap" ? 0 : 1, max = LIMIT;
    if (bounded) {
      const box = objectBox(place(metres)), low = { x: -bounds.width / 2, y: 0, z: -bounds.depth / 2 }, high = { x: bounds.width / 2, y: bounds.height, z: bounds.depth / 2 };
      for (const k of ["x", "y", "z"] as const) {
        if (Math.abs(line[k]) < 1e-9) {
          // The line never comes inside on this axis.
          if (box.min[k] < low[k] - 1e-6 || box.max[k] > high[k] + 1e-6) max = -1;
          continue;
        }
        const ends = [(low[k] - box.min[k]) / line[k], (high[k] - box.max[k]) / line[k]];
        // Turned round for a line that runs the other way. An object too big for the venue keeps its first end above its second.
        if (line[k] < 0) ends.reverse();
        min = Math.max(min, Math.ceil((metres + ends[0]) * 1e6 - 1e-3));
        max = Math.min(max, Math.floor((metres + ends[1]) * 1e6 + 1e-3));
      }
    }
    return { before: along(from) - shift, after: metres, field: "along", min, max, write: after => after, shift, place };
  }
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

/** `tried` receives each value that was put through the whole guard. A value that the search proved wrong is not in it. */
export function workspaceHelp(scene: Scene, action: WorkspaceAction, tried: TriedValue[] = []): WorkspaceHelp | null {
  const plan = workspacePlan(scene, action);
  if (plan.state !== "blocked") return null;
  if (plan.violations.some(v => v.code === "object-locked" || v.code === "structure-locked")) return { state: "locked" };
  const target = targetOf(scene, action);
  if (!target) return null;
  const { before, after: requested, field, min, max, base, place, shift = 0 } = target;
  const placed = (value: number) => base === undefined ? value : base + value / 2;

  const parsed = authoringRules.safeParse(scene.settings[AUTHORING_REQUIREMENTS] ?? []);
  if (!parsed.success) return { state: "unknown", requirements: [] };
  const unmeasured = assessAuthoringRules(scene).rules.filter(r => r.status === "unknown");
  if (unmeasured.length) return { state: "unknown", requirements: unmeasured.map(r => r.requirement) };
  if (min > max) return { state: "no-room" };
  const o = scene.objects.find(x => x.id === action.target)!;
  // The requirements measure centres. An upright object's rises by half of a new height and stays for
  // a new width or depth. A tilted object's rises at another rate, but still along one straight line.
  const rise = action.kind === "resize" ? restingHeight(o, { ...o.size, [action.axis]: before + 1 }) - o.position.y : 0;
  const onLine = field === "along" || action.kind === "resize" && Math.abs(rise - (action.axis === "height" ? 0.5 : 0)) > 1e-6;

  // The closest allowed value to the request, which is the request itself when it is inside the boundary.
  const start = Math.min(max, Math.max(min, um(requested)));
  const rules = parsed.data.map((r): Rule => {
    const base = { id: r.id, requirement: r.requirement, min: Math.ceil(r.metres * 1e6 - 1e-3), max: null };
    return r.kind === "minimum-width" ? { ...base, kind: "size", object: r.object, size: "width" } : { ...base, kind: "centre-distance", objects: r.objects };
  });
  const search = (from: number, to: number, asked: number) => {
    // On any other straight line, the requirements are treated below like objects in the way.
    if (!rules.length || onLine) return { state: "feasible" as const, value: asked };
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
  type Obstacle = (typeof siblings)[number] | { rule: string } | null;
  // Two centres are too close over one unbroken stretch of a line, and a width is too small up to one value.
  const spacing = onLine ? parsed.data.map(r => ({ rule: r.id })) : [];
  const sceneAt = (placedAt: SceneObject): Scene => ({ ...scene, objects: scene.objects.map(x => x.id === o.id ? placedAt : x) });
  const falls = (rule: string, placedAt: SceneObject) => assessAuthoringRules(sceneAt(placedAt)).rules.some(r => r.ruleId === rule && r.status !== "satisfied");
  const hits = (obstacle: Obstacle, value: number) => {
    const at = place(value / 1e6);
    if (obstacle && "rule" in obstacle) return falls(obstacle.rule, at);
    const box = objectBox(at);
    return obstacle ? boxesOverlap(box, obstacle.box) : boundary && outsideBounds(box, scene.bounds);
  };
  const judge = (value: number, violations: SceneViolation[]) => {
    const at = sceneAt(place(value)), byRule = new Set(authoringViolations(at).map(v => v.message));
    tried.push({ value, passes: !violations.length, rules: assessAuthoringRules(at).rules, other: Array.from(new Set(violations.map(v => v.message).filter(m => !byRule.has(m)))) });
  };
  judge(requested, plan.violations);
  const inTheWay = new Set<string>(), unmet = new Set<string>();
  /** The first value from `value` towards `limit` that nothing is in the way of, or null when there is none. */
  const clear = (value: number, limit: number): number | null => {
    for (;;) {
      const blocking = ([null, ...siblings, ...spacing] as Obstacle[]).filter(x => hits(x, value));
      if (!blocking.length) return value;
      let next = value;
      for (const obstacle of blocking) {
        if (obstacle) "rule" in obstacle ? unmet.add(obstacle.rule) : inTheWay.add(obstacle.name);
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

  // A request in feet is answered in feet. Its steps count from where the number as written is zero,
  // so a distance or a change comes out whole. `write` only shifts the value and may turn it round.
  const feet = inFeet(action.quantity), eighth = um(EIGHTH_M), zero = um(-target.write(0) * (target.write(1) - target.write(0)));
  const alternatives: WorkspaceAlternative[] = [], refused = new Set<string>();
  let keepsCurrent = false, undecided = false, empty = 0;
  for (const [from, to, outward] of [[min, start, Math.floor], [start, max, Math.ceil]] as const) {
    const hit = closest(from, to, outward === Math.floor);
    if (hit.state === "inconclusive") undecided = true;
    if (hit.state === "infeasible") empty++;
    if (hit.state !== "feasible") continue;
    // A whole millimetre, or eighth of an inch, is easier to build to. The exact value is the fallback.
    const millimetre = outward(hit.value / 1000) * 1000;
    for (const [value, write] of [
      ...(feet ? [[outward((hit.value - zero) / eighth) * eighth + zero, writeFeet] as const] : []),
      [millimetre, writeLength] as const, [hit.value, writeLength] as const,
    ]) {
      if (value < from || value > to) continue;
      const after = value / 1e6;
      if (Math.abs(after - before) <= 1e-6) {
        // It counts only if it passes itself, and a finer value may still be closer to the request.
        const now = validateScene(scene);
        if (!tried.some(t => Math.abs(t.value - before) <= 1e-6)) judge(before, now);
        if (now.length) now.forEach(v => refused.add(v.message)); else keepsCurrent = true;
        continue;
      }
      const next: WorkspaceAction = { ...action, quantity: { ...action.quantity, text: write(target.write(after), action.quantity.locale), evidence: "checked-alternative" } };
      const checked = workspacePlan(scene, next);
      if (checked.state === "ready" && Math.abs(checked.after - shift - after) < 1e-6) {
        if (!alternatives.some(a => Math.abs(a.after + shift - checked.after) < 1e-6)) {
          alternatives.push({ action: next, after: checked.after - shift, op: checked.op });
          judge(after, []);
        }
        break;
      }
      if (checked.state === "blocked") {
        checked.violations.forEach(v => refused.add(v.message));
        judge(after, checked.violations);
      }
    }
  }
  if (alternatives.length)
    return { state: "alternatives", requested, alternatives: alternatives.sort((a, b) => Math.abs(a.after - requested) - Math.abs(b.after - requested)) };
  if (keepsCurrent) return { state: "keep-current", current: before };
  if (refused.size) return { state: "other-checks", messages: Array.from(refused) };
  if (undecided) return { state: "inconclusive" };
  const named = (ids: Iterable<string>) => Array.from(ids, id => parsed.data.find(r => r.id === id)!.requirement);
  if (inTheWay.size) return { state: "in-the-way", objects: Array.from(inTheWay), requirements: named(unmet) };
  // With both sides proved empty, and no object and no requirement in the way, only the boundary is left.
  if (empty === 2 && !unmet.size) return { state: "no-room" };
  if (onLine) return empty === 2 ? { state: "conflict", requested, requirements: named(unmet) } : { state: "inconclusive" };
  const whole = search(min, max, start);
  if (whole.state !== "infeasible") return { state: "inconclusive" };
  return { state: "conflict", requested, requirements: named(whole.conflict) };
}
