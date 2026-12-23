import { z } from "zod";
import { spatialMetres, spatialQuantity } from "./spatial-intent";
import { applyOps, validateScene, SceneValidationError, type Scene, type SceneOp } from "./scene";
import { assessAuthoringRules } from "./authoring-constraints";

const target = z.string().min(1).max(100);
const quantity = spatialQuantity;
export const workspaceAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("resize"), target, axis: z.enum(["width", "depth", "height"]),
    mode: z.enum(["absolute", "delta"]), quantity }).strict(),
  z.object({ kind: z.literal("position"), target, axis: z.enum(["x", "y", "z"]), quantity }).strict(),
  z.object({ kind: z.literal("relative"), target, reference: target, direction: z.enum(["left", "right"]),
    observer: z.enum(["facing-positive-z", "facing-negative-z"]).nullable(), quantity }).strict(),
]);
export type WorkspaceAction = z.infer<typeof workspaceAction>;
export const WORKSPACE_ADAPTER = "offline-designer-actions/v1";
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

export function workspacePlan(scene: Scene, action: WorkspaceAction) {
  const clarify = (reason: string) => ({ state: "clarify" as const, reason });
  const target = scene.objects.find(object => object.id === action.target);
  if (!target) return clarify("Choose an object in this scene");
  const metres = spatialMetres(action.quantity);
  if (metres === null) return clarify("Enter a supported quantity with explicit units");
  if (action.quantity.evidence === "reference-estimate")
    return clarify("Confirm the dimension in the inspector before proposing this edit");
  let op: SceneOp;
  let inverse: SceneOp;
  let before: number;
  let after: number;
  if (action.kind === "resize") {
    before = target.size[action.axis];
    after = action.mode === "delta" ? before + metres : metres;
    if (after <= 0) return clarify("The resulting size must be positive");
    op = { type: "resize", id: target.id, size: { ...target.size, [action.axis]: after } };
    inverse = { type: "resize", id: target.id, size: target.size };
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
  let next: Scene;
  try {
    next = applyOps(scene, [op]);
  } catch (error) {
    if (error instanceof SceneValidationError)
      return { state: "blocked" as const, violations: error.violations, checks: assessAuthoringRules(scene) };
    throw error;
  }
  const violations = validateScene(next);
  const checks = assessAuthoringRules(next);
  if (violations.length) return { state: "blocked" as const, violations, checks };
  return { state: "ready" as const, op, inverse, before, after, metres, checks };
}
