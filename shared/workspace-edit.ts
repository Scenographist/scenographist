import { z } from "zod";
import { lengthQuestion, spatialMetres, spatialQuantity } from "./spatial-intent";
import { directions, observers, resolveMeaning, type Question } from "./spatial-meaning";
import { applyOps, validateScene, SceneValidationError, type Scene, type SceneOp } from "./scene";
import { assessAuthoringRules } from "./authoring-constraints";
import { resized } from "./resize";

const target = z.string().min(1).max(100);
const quantity = spatialQuantity;
export const workspaceAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("resize"), target, axis: z.enum(["width", "depth", "height"]),
    mode: z.enum(["absolute", "delta"]), quantity }).strict(),
  z.object({ kind: z.literal("position"), target, axis: z.enum(["x", "y", "z"]), quantity }).strict(),
  z.object({ kind: z.literal("relative"), target, reference: target, direction: z.enum(["left", "right"]),
    observer: z.enum(["facing-positive-z", "facing-negative-z"]).nullable(), quantity }).strict(),
  // Any direction `spatial-meaning.ts` knows (#554), from an object or from where the target is now.
  z.object({ kind: z.literal("offset"), target, anchor: target.nullable(), direction: z.enum(directions),
    observer: z.enum(observers).nullable(), measure: z.enum(["centres", "clear-gap"]).nullable(), quantity }).strict(),
]);
export type WorkspaceAction = z.infer<typeof workspaceAction>;
export const WORKSPACE_ADAPTER = "offline-designer-actions/v2";
/** What to ask when a direction can be read two ways or not at all. */
const directionQuestions: Partial<Record<Question, string>> = {
  "unknown-object": "Choose an object in this scene to measure from",
  "anchor-is-subject": "Choose a different object to measure from",
  "unknown-observer": "Choose whose left, right, front or back to use",
  "ambiguous-direction": "In front and behind depend on where the viewer stands. Use upstage or downstage, or the object's own side",
  "negative-distance": "Enter a positive distance and choose the opposite direction instead",
  "unknown-measure": "Choose whether the distance is between centres or the clear gap",
  "tilted-object": "That object is tilted, so its own sides are not level. Use the audience, the performer, upstage or downstage",
  "gap-needs-straight-axis": "That object is turned, so a clear gap can't be measured in this direction. Measure between centres",
};
export const WORKSPACE_VALIDATOR = "workspace-scene-guard/v1";

export const workspacePreviewInput = z.object({
  baseRevision: z.number().int().nonnegative(),
  action: workspaceAction,
}).strict();
export const workspaceApproval = z.object({
  id: z.string().uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  quotedCredits: z.literal(0),
}).strict();

/** Where a move in a direction ends, or the question to ask first. */
export function offsetMeaning(scene: Scene, action: Extract<WorkspaceAction, { kind: "offset" }>) {
  const { target, quantity: { text, locale }, anchor, direction, observer, measure } = action;
  return resolveMeaning(scene, { kind: "offset", original: { text, locale }, subject: target, basis: "stated", plusMinus: null,
    distance: { text, locale }, direction, observer, anchor, measure });
}

export function workspacePlan(scene: Scene, action: WorkspaceAction) {
  const clarify = (reason: string) => ({ state: "clarify" as const, reason });
  const target = scene.objects.find(object => object.id === action.target);
  if (!target) return clarify("Choose an object in this scene");
  const metres = spatialMetres(action.quantity);
  if (metres === null) return clarify(lengthQuestion(action.quantity)!);
  if (action.quantity.evidence === "reference-estimate")
    return clarify("Confirm the dimension in the inspector before proposing this edit");
  let op: SceneOp;
  let inverse: SceneOp;
  /** A position is the centre of the box, so a new height also moves it to keep the base where it is. */
  let base: { move: SceneOp; undo: SceneOp } | null = null;
  let before: number;
  let after: number;
  if (action.kind === "offset") {
    const { anchor } = action, meaning = offsetMeaning(scene, action);
    if (meaning.state === "clarify")
      return clarify(directionQuestions[meaning.questions[0].about] ?? "Check the direction and distance");
    if (metres === 0 && anchor === null) return clarify("Enter a distance greater than zero");
    // Both numbers are distances in the chosen direction, from the anchor or from where the target is now.
    const { from, to, world } = meaning.meaning, start = scene.objects.find(object => object.id === anchor)?.position ?? from;
    const along = (p: typeof from) => (p.x - start.x) * world!.x + (p.y - start.y) * world!.y + (p.z - start.z) * world!.z;
    before = along(from);
    after = along(to);
    op = { type: "move", id: target.id, position: to };
    inverse = { type: "move", id: target.id, position: target.position };
  } else if (action.kind === "resize") {
    before = target.size[action.axis];
    after = action.mode === "delta" ? before + metres : metres;
    if (after <= 0) return clarify("The resulting size must be positive");
    op = { type: "resize", id: target.id, size: { ...target.size, [action.axis]: after } };
    inverse = { type: "resize", id: target.id, size: target.size };
    const { position } = resized(target, op.size);
    if (position.y !== target.position.y) base = {
      move: { type: "move", id: target.id, position },
      undo: { type: "move", id: target.id, position: target.position },
    };
  } else {
    inverse = { type: "move", id: target.id, position: target.position };
    if (action.kind === "position") {
      before = target.position[action.axis];
      after = metres;
      op = { type: "move", id: target.id, position: { ...target.position, [action.axis]: after } };
    } else {
      const reference = scene.objects.find(object => object.id === action.reference && object.id !== target.id);
      if (!reference) return clarify("Choose a separate reference object in this scene");
      if (!action.observer) return clarify("Choose whose left or right to use");
      if (metres <= 0) return clarify("Enter a positive distance from the reference");
      // Right-handed, Y-up world. Facing +Z puts screen right along -X.
      const right = action.observer === "facing-positive-z" ? -1 : 1;
      before = target.position.x;
      after = reference.position.x + metres * right * (action.direction === "right" ? 1 : -1);
      op = { type: "move", id: target.id, position: { ...target.position, x: after } };
    }
  }
  if (Math.abs(before - after) <= 1e-9) return clarify("The value already matches the current scene");
  /** Saved together, as one step. */
  const ops = base ? [op, base.move] : [op];
  let next: Scene;
  try {
    next = applyOps(scene, ops);
  } catch (error) {
    if (error instanceof SceneValidationError)
      return { state: "blocked" as const, op, violations: error.violations, checks: assessAuthoringRules(scene) };
    throw error;
  }
  const violations = validateScene(next);
  const checks = assessAuthoringRules(next);
  if (violations.length) return { state: "blocked" as const, op, violations, checks };
  return { state: "ready" as const, op, ops, inverse: base ? [inverse, base.undo] : [inverse], before, after, metres, checks };
}
