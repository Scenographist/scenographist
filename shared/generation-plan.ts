/**
 * One plan for everything a request asks for (#1213, #1214): ordered steps that
 * share a scene revision, a style and a master seed, so an image, a model and a
 * sound of one request agree. Pure rules: nothing here quotes, sends or stores.
 */
import { z } from "zod";
import { canonicalJson, sha256Hex } from "./export/take-publication";

export const PLAN_CONTRACT = "scenographist.generation-plan/v1";
/** In the order they are made. A step depends only on earlier families. */
export const FAMILIES = ["layout", "scene", "model3d", "environment", "lighting", "still", "video", "audio", "delivery"] as const;
export type Family = (typeof FAMILIES)[number];

/** supplied: the person said it. suggested: read from their scene. assumed: a default. unresolved: nobody has said. */
export const SLOT_SOURCES = ["supplied", "suggested", "assumed", "unresolved"] as const;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const stepId = z.string().regex(/^[a-z0-9-]{1,40}$/);
const seed = z.number().int().min(0).max(0x7fffffff);
const slot = z
  .object({ name: z.string().regex(/^[a-z-]{1,40}$/), value: z.union([z.string().max(2000), z.number().finite()]).nullable(), source: z.enum(SLOT_SOURCES) })
  .strict()
  .refine((s) => (s.value === null) === (s.source === "unresolved"), "Only an unresolved value is empty");
export type Slot = z.infer<typeof slot>;

const step = z
  .object({
    id: stepId,
    family: z.enum(FAMILIES),
    dependsOn: z.array(stepId).max(20),
    slots: z.array(slot).max(20),
    seed,
    /** Digests of the files of earlier steps this step was given. Empty until they exist; never changed after. */
    inputs: z.array(z.object({ step: stepId, sha256: digest }).strict()).max(100),
  })
  .strict();
export type PlanStep = z.infer<typeof step>;

export const planSchema = z
  .object({
    contract: z.literal(PLAN_CONTRACT),
    /** Of the request, so that the plan does not repeat its text. */
    requestDigest: digest,
    scene: z.object({ id: z.string().min(1).max(100), revision: z.number().int().nonnegative() }).strict().nullable(),
    /** The same for every step. */
    style: z.object({ words: z.array(z.string().min(1).max(40)).max(20) }).strict(),
    masterSeed: seed,
    steps: z.array(step).min(1).max(20),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const wrong = (message: string) => ctx.addIssue({ code: "custom", message });
    const seen = new Map<string, PlanStep>();
    for (const s of plan.steps) {
      if (seen.has(s.id)) wrong(`Step ${s.id} is listed twice`);
      for (const on of s.dependsOn) {
        const earlier = seen.get(on);
        if (!earlier) wrong(`Step ${s.id} depends on ${on}, which does not come before it`);
        else if (FAMILIES.indexOf(earlier.family) >= FAMILIES.indexOf(s.family)) wrong(`Step ${s.id} cannot be made from ${on}`);
      }
      for (const input of s.inputs) if (!s.dependsOn.includes(input.step)) wrong(`Step ${s.id} uses a file of ${input.step} without depending on it`);
      if (new Set(s.slots.map((x) => x.name)).size !== s.slots.length) wrong(`Step ${s.id} has a value twice`);
      seen.set(s.id, s);
    }
  });
export type GenerationPlan = z.infer<typeof planSchema>;

/** A step's own seed. The same master seed and step always give the same one. */
export async function stepSeed(masterSeed: number, id: string): Promise<number> {
  return parseInt((await sha256Hex(`${PLAN_CONTRACT}\n${masterSeed}\n${id}`)).slice(0, 8), 16) & 0x7fffffff;
}

export const unresolved = (s: Pick<PlanStep, "slots">): string[] => s.slots.filter((x) => x.source === "unresolved").map((x) => x.name);
/** Whether a step may be priced: everything is known, and so is everything it is made from. */
export function quotable(plan: GenerationPlan, id: string): boolean {
  const s = plan.steps.find((x) => x.id === id);
  return !!s && !unresolved(s).length && s.dependsOn.every((on) => quotable(plan, on));
}

/** Names the plan: its request, scene, style, seeds and steps. */
export const planDigest = (plan: GenerationPlan): Promise<string> => sha256Hex(canonicalJson(plan));
