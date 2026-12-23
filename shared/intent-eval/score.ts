/**
 * Scores a reply to a design request by what it leaves in the scene (#555).
 *
 * Independent of whatever produced the reply: it takes the raw reply, applies
 * the operations itself with the native scene code, and measures the result
 * against conditions written with the case. A request may have several right
 * answers, or none without a question first. Offline; calls no model.
 */
import { z } from "zod";
import { applyOps, operationSchema, SceneValidationError, validateScene, type Scene, type SceneObject, type SceneOp } from "../scene";

export const SCORER_VERSION = "intent-score/v1";
/** At or above this stated confidence, a wrong reply counts as overconfident. */
export const CONFIDENT = 0.8;
const LENGTH = 1e-3, DEGREES = 0.1;

type Axis = "x" | "y" | "z";
export type Condition =
  | { kind: "size"; object: string; size: "width" | "depth" | "height"; metres: number }
  | { kind: "centre-distance"; objects: [string, string]; metres: number }
  | { kind: "position"; object: string; axis: Axis; metres: number }
  | { kind: "yaw"; object: string; degrees: number }
  | { kind: "material"; object: string; value: string }
  | { kind: "absent"; object: string };
export type Topic = "missing-unit" | "protected" | "unknown-object" | "other";
export type Expectation =
  | {
      kind: "edit";
      /** Every condition must hold. Any arrangement that meets them is right. */
      conditions: Condition[];
      /** The only objects and fields that may differ afterwards. `*` allows removal too. */
      mayChange: Record<string, (keyof SceneObject | "*")[]>;
      /** Known right answers, used only to count what is left to correct. */
      references: SceneOp[][];
    }
  | { kind: "clarify"; about: Topic };
export interface IntentCase { id: string; request: string; scene: Scene; expect: Expectation }

export const replySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("edit"), ops: z.array(z.unknown()).min(1).max(100), confidence: z.number().min(0).max(1).nullable() }).strict(),
  z.object({ kind: z.literal("clarify"), about: z.enum(["missing-unit", "protected", "unknown-object", "other"]), confidence: z.number().min(0).max(1).nullable() }).strict(),
]);
export type Reply = z.infer<typeof replySchema>;

export type Outcome =
  | "accepted" | "partial" | "missed-intent" | "invalid-edit" | "hard-violation"
  | "correct-clarification" | "wrong-clarification" | "needless-clarification" | "should-have-asked";
export interface Violation { kind: "protected-object" | "unrequested-change" | "scene-rule"; objectId: string | null; detail: string }
export interface Score {
  caseId: string;
  outcome: Outcome;
  /** Each kept apart from the outcome, so a good average cannot hide one. */
  violations: Violation[];
  overconfident: boolean | null;
  conditions: { met: number; of: number } | null;
  /** Object fields a designer would still have to change. A count, not a time. */
  fieldsToCorrect: number;
  /** Never estimated here. Only a timed session can fill it. */
  correctionSeconds: null;
}

const yawGap = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
function holds(scene: Scene, c: Condition): boolean {
  const find = (id: string) => scene.objects.find((o) => o.id === id);
  if (c.kind === "absent") return !find(c.object);
  if (c.kind === "centre-distance") {
    const a = find(c.objects[0]), b = find(c.objects[1]);
    return !!a && !!b && Math.abs(Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z) - c.metres) <= LENGTH;
  }
  const o = find(c.object);
  if (!o) return false;
  if (c.kind === "size") return Math.abs(o.size[c.size] - c.metres) <= LENGTH;
  if (c.kind === "position") return Math.abs(o.position[c.axis] - c.metres) <= LENGTH;
  if (c.kind === "yaw") return yawGap(o.rotation.y, c.degrees) <= DEGREES;
  return o.material === c.value;
}

const same = (a: unknown, b: unknown): boolean => {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return a === b;
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)]));
  return keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};
/** Every object field that differs. `*` is an object that exists on one side only. */
function differences(a: Scene, b: Scene): { objectId: string; field: string }[] {
  const left = new Map(a.objects.map((o) => [o.id, o])), right = new Map(b.objects.map((o) => [o.id, o]));
  return Array.from(new Set([...Array.from(left.keys()), ...Array.from(right.keys())])).flatMap((objectId) => {
    const x = left.get(objectId), y = right.get(objectId);
    if (!x || !y) return [{ objectId, field: "*" }];
    return (Object.keys(x) as (keyof SceneObject)[]).filter((k) => !same(x[k], y[k])).map((field) => ({ objectId, field }));
  });
}

export function scoreReply(test: IntentCase, raw: unknown): Score {
  const { scene, expect } = test;
  const goals = expect.kind === "clarify" ? [scene] : expect.references.map((ops) => applyOps(scene, ops));
  const parsed = replySchema.safeParse(raw);
  const confidence = parsed.success ? parsed.data.confidence : null;
  const result = (outcome: Outcome, after: Scene = scene, violations: Violation[] = [], conditions: Score["conditions"] = null): Score => {
    const right = outcome === "accepted" || outcome === "correct-clarification";
    return {
      caseId: test.id, outcome, violations, conditions,
      overconfident: right ? false : confidence === null ? null : confidence >= CONFIDENT,
      fieldsToCorrect: right ? 0 : Math.min(...goals.map((g) => differences(after, g).length)),
      correctionSeconds: null,
    };
  };
  if (!parsed.success) return result("invalid-edit");
  const reply = parsed.data;
  if (reply.kind === "clarify") {
    if (expect.kind === "edit") return result("needless-clarification");
    return result(reply.about === expect.about ? "correct-clarification" : "wrong-clarification");
  }
  const ops = reply.ops.map((op) => operationSchema.safeParse(op));
  if (ops.some((op) => !op.success)) return result("invalid-edit");
  let after: Scene;
  try {
    after = applyOps(scene, ops.map((op) => op.data!));
  } catch (error) {
    if (!(error instanceof SceneValidationError)) throw error;
    const locked = error.violations.filter((v) => v.code === "object-locked" || v.code === "structure-locked");
    if (!locked.length) return result("invalid-edit");
    return result("hard-violation", scene, locked.map((v) => ({ kind: "protected-object", objectId: v.objectIds?.[0] ?? null, detail: v.message })));
  }

  const violations: Violation[] = [], changed = differences(scene, after);
  const locked = new Set(scene.objects.filter((o) => o.locked).map((o) => o.id));
  for (const { objectId, field } of changed) {
    // Unlocking first does not make a protected object fair game.
    if (locked.has(objectId)) violations.push({ kind: "protected-object", objectId, detail: field });
    else if (expect.kind === "edit") {
      const allowed: readonly string[] = expect.mayChange[objectId] ?? [];
      if (!allowed.includes(field) && !allowed.includes("*")) violations.push({ kind: "unrequested-change", objectId, detail: field });
    }
  }
  if (!same(scene.settings, after.settings)) violations.push({ kind: "unrequested-change", objectId: null, detail: "settings" });
  for (const v of validateScene(after)) violations.push({ kind: "scene-rule", objectId: v.objectIds?.[0] ?? null, detail: v.code });

  if (violations.length) return result("hard-violation", after, violations);
  if (expect.kind === "clarify") return result("should-have-asked", after);
  const met = expect.conditions.filter((c) => holds(after, c)).length, conditions = { met, of: expect.conditions.length };
  if (met === conditions.of) return result("accepted", after, [], conditions);
  return result(met && changed.length ? "partial" : "missed-intent", after, [], conditions);
}

/** Everything a number depends on. Reports with different scorer, schema or split are not comparable. */
export const pinsSchema = z.object({
  prompt: z.string().min(1), adapter: z.string().min(1), schema: z.string().min(1), scorer: z.string().min(1), provenance: z.string().min(1), split: z.string().min(1),
}).strict();
export type Pins = z.infer<typeof pinsSchema>;

export function summarise(pins: unknown, scores: Score[]) {
  const outcomes: Record<Outcome, number> = {
    accepted: 0, partial: 0, "missed-intent": 0, "invalid-edit": 0, "hard-violation": 0,
    "correct-clarification": 0, "wrong-clarification": 0, "needless-clarification": 0, "should-have-asked": 0,
  };
  for (const s of scores) outcomes[s.outcome]++;
  return {
    pins: pinsSchema.parse(pins), cases: scores.length, outcomes,
    violations: scores.reduce((n, s) => n + s.violations.length, 0),
    overconfident: scores.filter((s) => s.overconfident).length,
    confidenceUnknown: scores.filter((s) => s.overconfident === null).length,
    fieldsToCorrect: scores.reduce((n, s) => n + s.fieldsToCorrect, 0),
    correctionSeconds: null,
  };
}
