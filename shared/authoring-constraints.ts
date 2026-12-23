import { z } from "zod";
import type { Scene, SceneViolation } from "./scene";

const id = z.string().min(1).max(100);
const minimum = z.number().positive().max(1000);
const ruleBase = { id, requirement: z.string().trim().min(1).max(160), metres: minimum };
export const authoringRules = z.array(z.discriminatedUnion("kind", [
  z.object({ ...ruleBase, kind: z.literal("minimum-centre-distance"), objects: z.tuple([id, id]) }).strict(),
  z.object({ ...ruleBase, kind: z.literal("minimum-width"), object: id }).strict(),
])).max(32).superRefine((rules, ctx) => {
  const seen = new Set<string>();
  rules.forEach((rule, index) => {
    if (seen.has(rule.id) || (rule.kind === "minimum-centre-distance" && rule.objects[0] === rule.objects[1]))
      ctx.addIssue({ code: "custom", path: [index], message: "Rule ids and the objects in a separation rule must be distinct" });
    seen.add(rule.id);
  });
});
export const AUTHORING_REQUIREMENTS = "authoring-requirements/v1";

export function assessAuthoringRules(scene: Pick<Scene, "settings" | "objects">) {
  const rules = authoringRules.safeParse(scene.settings[AUTHORING_REQUIREMENTS] ?? []);
  if (!rules.success) return { state: "invalid" as const, rules: [] };
  const objects = new Map(scene.objects.map(o => [o.id, o]));
  const assessments = rules.data.map(rule => {
    const ids = rule.kind === "minimum-width" ? [rule.object] : rule.objects;
    const [a, b] = ids.map(id => objects.get(id));
    const actual = !a ? null : rule.kind === "minimum-width" ? a.size.width
      : b ? Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y, b.position.z - a.position.z) : null;
    const status = actual === null || !Number.isFinite(actual) ? "unknown"
      : actual + 1e-7 < rule.metres ? "violated" : "satisfied";
    return { ruleId: rule.id, rule: rule.kind, requirement: rule.requirement, objectIds: ids,
      required: rule.metres, actual: status === "unknown" ? null : actual, unit: "m" as const, status };
  });
  return { state: "checked" as const, rules: assessments };
}

export function authoringViolations(scene: Scene): SceneViolation[] {
  const assessment = assessAuthoringRules(scene);
  if (assessment.state === "invalid") return [{ code: "invalid-operation", message: "Invalid authoring requirements" }];
  return assessment.rules.filter(result => result.status !== "satisfied").map(result => ({
    code: "invalid-operation", objectIds: result.objectIds,
    message: result.actual === null
      ? `${result.ruleId}: ${result.requirement} cannot be checked (missing object or dimensions)`
      : `${result.ruleId}: ${result.requirement} requires ${result.required} m; proposed ${result.actual} m`,
  }));
}
