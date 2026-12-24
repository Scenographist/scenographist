/**
 * What to offer when a Studio edit proposal is blocked (#556). Only the value the
 * designer asked to change may move; nothing locked moves and no requirement is relaxed.
 *
 * `diagnose` finds the closest value on each side of the request, inside the scene
 * boundary. Each is then planned again by `workspacePlan`, the guard that runs at
 * Apply, and anything that guard refuses is not offered.
 */
import { assessAuthoringRules, authoringRules, AUTHORING_REQUIREMENTS } from "./authoring-constraints";
import { diagnose, type Problem, type Rule } from "./constraint-diagnosis";
import { objectBox, takesBounds, type Scene, type SceneOp } from "./scene";
import { spatialMetres } from "./spatial-intent";
import { writeLength } from "./spatial-meaning";
import { workspacePlan, type WorkspaceAction } from "./workspace-edit";

/** `op` is the change itself, so the plan can draw it. Apply plans the action again. */
export interface WorkspaceAlternative { action: WorkspaceAction; after: number; op: SceneOp }
export type WorkspaceHelp =
  | { state: "alternatives"; requested: number; alternatives: WorkspaceAlternative[] }
  /** Proved: no allowed value of this dimension meets these requirements. */
  | { state: "conflict"; requested: number; requirements: string[] }
  /** The object can't be inside the scene boundary at any value of this dimension. */
  | { state: "no-room" }
  /** The current value is the closest one that passes. */
  | { state: "keep-current"; current: number }
  /** The requirements can be met, but the closest values fail these other scene checks. */
  | { state: "other-checks"; messages: string[] }
  | { state: "locked" }
  /** A requirement can't be measured, or is malformed. */
  | { state: "unknown"; requirements: string[] }
  | { state: "inconclusive" };

const BUDGET = 4_000;
const LIMIT = 10_000_000_000;
const um = (metres: number) => Math.round(metres * 1e6);

type Target = { before: number; after: number; field: "x" | "y" | "z" | "width" | "depth"; min: number; max: number; write: (after: number) => number;
  /** A height is searched as the centre it gives, `base + height / 2`, because the base stays where it is. */
  base?: number };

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
    if (action.axis === "height") {
      const base = o.position.y - before / 2;
      // Below the floor, no height helps.
      const room = base < -1e-9 ? 0 : bounds.height - base;
      return { before, after, field: "y", base: um(base), min: 1, max: bounded && !turned ? Math.floor(room * 1e6 + 1e-3) : LIMIT, write };
    }
    const room = action.axis === "width" ? bounds.width / 2 - Math.abs(o.position.x) : bounds.depth / 2 - Math.abs(o.position.z);
    return { before, after, field: action.axis, min: 1, max: bounded && !turned ? Math.floor(2 * room * 1e6 + 1e-3) : LIMIT, write };
  }
  const axis = action.kind === "position" ? action.axis : "x";
  const before = o.position[axis], box = objectBox(o);
  const low = axis === "y" ? 0 : -(axis === "x" ? bounds.width : bounds.depth) / 2;
  const high = axis === "y" ? bounds.height : -low;
  let min = bounded ? Math.ceil((low + before - box.min[axis]) * 1e6 - 1e-3) : -LIMIT;
  let max = bounded ? Math.floor((high + before - box.max[axis]) * 1e6 + 1e-3) : LIMIT;
  if (action.kind === "position") return { before, after: metres, field: axis, min, max, write: after => after };
  const reference = scene.objects.find(x => x.id === action.reference && x.id !== o.id);
  if (!reference || !action.observer) return null;
  // Facing +Z puts the observer's right along -X. The result stays on the side that was asked for.
  const side = (action.observer === "facing-positive-z" ? -1 : 1) * (action.direction === "right" ? 1 : -1);
  const from = reference.position.x;
  if (side > 0) min = Math.max(min, um(from) + 1); else max = Math.min(max, um(from) - 1);
  return { before, after: from + side * metres, field: "x", min, max, write: after => side * (after - from) };
}

export function workspaceHelp(scene: Scene, action: WorkspaceAction): WorkspaceHelp | null {
  const plan = workspacePlan(scene, action);
  if (plan.state !== "blocked") return null;
  if (plan.violations.some(v => v.code === "object-locked" || v.code === "structure-locked")) return { state: "locked" };
  const target = targetOf(scene, action);
  if (!target) return null;
  const { before, after: requested, field, min, max, base } = target;
  const placed = (value: number) => base === undefined ? value : base + value / 2;

  const parsed = authoringRules.safeParse(scene.settings[AUTHORING_REQUIREMENTS] ?? []);
  if (!parsed.success) return { state: "unknown", requirements: [] };
  const unmeasured = assessAuthoringRules(scene).rules.filter(r => r.status === "unknown");
  if (unmeasured.length) return { state: "unknown", requirements: unmeasured.map(r => r.requirement) };
  if (min > max) return { state: "no-room" };

  // The closest allowed value to the request, which is the request itself when it is inside the boundary.
  const start = Math.min(max, Math.max(min, um(requested)));
  const rules = parsed.data.map((r): Rule => {
    const base = { id: r.id, requirement: r.requirement, min: Math.ceil(r.metres * 1e6 - 1e-3), max: null };
    return r.kind === "minimum-width" ? { ...base, kind: "size", object: r.object, size: "width" } : { ...base, kind: "centre-distance", objects: r.objects };
  });
  const search = (from: number, to: number) => {
    if (!rules.length) return { state: "feasible" as const, value: start };
    const low = Math.ceil(placed(from)), high = Math.floor(placed(to));
    if (low > high) return { state: "inconclusive" as const };
    const near = Math.min(high, Math.max(low, Math.round(placed(start))));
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

  const alternatives: WorkspaceAlternative[] = [], refused = new Set<string>();
  let keepsCurrent = false, undecided = false;
  for (const [from, to, outward] of [[min, start, Math.floor], [start, max, Math.ceil]] as const) {
    const hit = search(from, to);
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
  const whole = search(min, max);
  if (whole.state !== "infeasible") return { state: "inconclusive" };
  return { state: "conflict", requested, requirements: whole.conflict.map(id => parsed.data.find(r => r.id === id)!.requirement) };
}
