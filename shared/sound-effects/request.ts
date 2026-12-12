/**
 * Optional nonmusical ambience and effects (#393): the request boundary.
 *
 * This is a separate adapter from every existing generation path. It is off
 * by default and stays unavailable until each prerequisite is present and
 * approved: an enabling flag, an approved in-house model with a weights
 * digest, an approved data provenance record, owned capacity, and a versioned
 * quote. It never addresses a third-party synthesis service: the only target
 * it can name is an owned node from S06's registry, and it holds no URL.
 *
 * Manual sound placement does not depend on any of this and stays reachable.
 *
 * Ports (owners): model and data approvals (S11 #375/#394), owned capacity
 * (S06 #376/#381), executor (S07 #388), quote (S12 #361). Until they exist,
 * tests pass local stand-ins; nothing here forks their protocols.
 */
import { z } from "zod";

export const EFFECT_KINDS = ["ambience_loop", "one_shot"] as const;
export type EffectKind = (typeof EFFECT_KINDS)[number];

/** Duration bounds per kind, in seconds. Checked on frames at the requested rate. */
export const DURATION_BOUNDS: Record<
  EffectKind,
  { minSeconds: number; maxSeconds: number }
> = {
  ambience_loop: { minSeconds: 2, maxSeconds: 60 },
  one_shot: { minSeconds: 0.05, maxSeconds: 10 },
};

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const id = z
  .string()
  .min(1)
  .max(200)
  .refine((v) => v.trim() === v, "IDs must not be padded");

export const recipeSchema = z
  .object({
    kind: z.enum(EFFECT_KINDS),
    /** A plain description of a nonmusical sound, e.g. "light rain on canvas". */
    description: z.string().trim().min(3).max(500),
    sampleRate: z.union([z.literal(44100), z.literal(48000)]),
    durationFrames: z.number().int().min(1),
    channelLayout: z.enum(["mono", "stereo"]),
    /** Unsigned 32-bit seed, chosen once and kept across retries. */
    seed: z.number().int().min(0).max(0xffffffff),
    /** One-shot only: the tick the onset should land on (S09 time base). */
    alignTick: z.number().int().min(0).nullable(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const { minSeconds, maxSeconds } = DURATION_BOUNDS[r.kind];
    const seconds = r.durationFrames / r.sampleRate;
    if (seconds < minSeconds || seconds > maxSeconds)
      ctx.addIssue({
        code: "custom",
        path: ["durationFrames"],
        message: `${r.kind === "ambience_loop" ? "An ambience loop" : "A one-shot"} must last ${minSeconds}–${maxSeconds} s`,
      });
    if ((r.kind === "one_shot") !== (r.alignTick !== null))
      ctx.addIssue({
        code: "custom",
        path: ["alignTick"],
        message:
          "A one-shot needs an alignment tick; an ambience loop has none",
      });
  });
export type EffectRecipe = z.infer<typeof recipeSchema>;

/** An approved in-house model, as the model owner records it. */
export const modelRecordSchema = z
  .object({
    modelId: id,
    buildId: id,
    weightsSha256: sha256,
    approvalId: id,
    capabilities: z
      .object({
        kinds: z.array(z.enum(EFFECT_KINDS)).min(1),
        channelLayouts: z.array(z.enum(["mono", "stereo"])).min(1),
        sampleRates: z.array(z.number().int().positive()).min(1),
        maxSeconds: z.number().positive(),
      })
      .strict(),
  })
  .strict();
export type ModelRecord = z.infer<typeof modelRecordSchema>;

export const provenanceRecordSchema = z
  .object({
    recordId: id,
    approvalId: id,
    datasetSha256: sha256,
    approvedAt: z.string().min(1),
  })
  .strict();
export type ProvenanceRecord = z.infer<typeof provenanceRecordSchema>;

/** Owned capacity from S06. "unknown" is not zero and not available. */
export type Capacity =
  | { state: "available"; nodeIds: string[] }
  | { state: "none" }
  | { state: "unknown" };

export interface EffectsPorts {
  /** Disabled unless the owner sets it. */
  enabled: boolean;
  /** S11: the approved model for effects, or null. */
  approvedModel(): Promise<ModelRecord | null>;
  /** S11 #375: the approved data provenance record for that model, or null. */
  approvedProvenance(modelId: string): Promise<ProvenanceRecord | null>;
  /** S06: owned nodes that can run the recipe. */
  ownedCapacity(): Promise<Capacity>;
}

export type Blocker =
  | "disabled"
  | "no_approved_model"
  | "no_weights_digest"
  | "no_provenance_record"
  | "no_owned_capacity"
  | "capacity_unknown"
  | "unsupported_by_model";

export interface Availability {
  state: "available" | "unavailable";
  blockers: Blocker[];
  /** Plain-language reason, shown instead of the generate action. */
  message: string;
  /** Manual placement of supplied recordings is always reachable. */
  manual: "available";
  model: ModelRecord | null;
  nodeIds: string[];
}

const MESSAGES: Record<Blocker, string> = {
  disabled: "Generated effects are switched off.",
  no_approved_model: "No approved in-house sound model is available.",
  no_weights_digest: "The model has no recorded weights digest.",
  no_provenance_record:
    "The model's training data has no approved provenance record.",
  no_owned_capacity: "No owned sound node is free.",
  capacity_unknown: "Owned capacity is unknown, so generation is unavailable.",
  unsupported_by_model: "The approved model cannot make this recipe.",
};

/** Validates a recipe on its own: bounds, kind and alignment. No ports are called. */
export function checkRecipe(
  raw: unknown,
): { ok: true; recipe: EffectRecipe } | { ok: false; message: string } {
  const r = recipeSchema.safeParse(raw);
  return r.success
    ? { ok: true, recipe: r.data }
    : { ok: false, message: r.error.issues[0].message };
}

/** Whether the model's recorded capabilities cover the recipe. */
export function supports(model: ModelRecord, recipe: EffectRecipe): string[] {
  const c = model.capabilities;
  const gaps: string[] = [];
  if (!c.kinds.includes(recipe.kind)) gaps.push(`kind ${recipe.kind}`);
  if (!c.channelLayouts.includes(recipe.channelLayout))
    gaps.push(`channel layout ${recipe.channelLayout}`);
  if (!c.sampleRates.includes(recipe.sampleRate))
    gaps.push(`sample rate ${recipe.sampleRate}`);
  if (recipe.durationFrames / recipe.sampleRate > c.maxSeconds)
    gaps.push(`duration over ${c.maxSeconds} s`);
  return gaps;
}

/**
 * Every gate, checked in order, all reported. Ports are only consulted while
 * the adapter is enabled, so a disabled deployment makes no calls at all.
 */
export async function effectsAvailability(
  ports: EffectsPorts,
  recipe?: EffectRecipe,
): Promise<Availability> {
  const blockers: Blocker[] = [];
  let model: ModelRecord | null = null;
  let nodeIds: string[] = [];
  if (!ports.enabled) blockers.push("disabled");
  else {
    const raw = await ports.approvedModel();
    const parsed = raw ? modelRecordSchema.safeParse(raw) : null;
    if (!raw) blockers.push("no_approved_model");
    else if (!parsed?.success) blockers.push("no_weights_digest");
    else model = parsed.data;
    if (model) {
      const p = await ports.approvedProvenance(model.modelId);
      if (!p || !provenanceRecordSchema.safeParse(p).success)
        blockers.push("no_provenance_record");
      if (recipe && supports(model, recipe).length)
        blockers.push("unsupported_by_model");
    }
    const capacity = await ports.ownedCapacity();
    if (capacity.state === "unknown") blockers.push("capacity_unknown");
    else if (capacity.state === "none" || !capacity.nodeIds.length)
      blockers.push("no_owned_capacity");
    else nodeIds = [...capacity.nodeIds].sort();
  }
  return {
    state: blockers.length ? "unavailable" : "available",
    blockers,
    message: blockers.length
      ? blockers.map((b) => MESSAGES[b]).join(" ")
      : "Generated effects are available on owned nodes.",
    manual: "available",
    model,
    nodeIds,
  };
}

/**
 * The only executor target this adapter can name: an owned node ID from the
 * capacity list. There is no URL, host or provider field anywhere in a request.
 */
export function ownedTarget(
  availability: Availability,
  nodeId: string,
): { nodeId: string } {
  if (availability.state !== "available")
    throw new Error("Generated effects are unavailable");
  if (!availability.nodeIds.includes(nodeId))
    throw new Error(`Not an owned node: ${nodeId}`);
  return { nodeId };
}
