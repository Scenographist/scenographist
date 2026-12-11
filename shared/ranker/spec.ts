/**
 * First specialist (#394 M3): rank editable native operations.
 *
 * Task: given a recipe, its hard constraints and a set of candidate edits
 * (each a list of native SceneOps), order the candidates so the best valid
 * edit comes first. The ranker never invents geometry: it only orders
 * candidates, and every candidate passes native validation before preview.
 *
 * Nothing here trains or calls a model. The training recipe and thresholds
 * are specified and versioned (evals/ranker/) before any training; a release
 * stays blocked until reviewer and benchmark evidence exist and compare
 * against both baselines (authored rules and the pinned Workers AI baseline).
 */
import { z } from "zod";
import { applyRecipeOps, constraintFailures, sceneOf, type Constraint, type Example, type Recipe } from "../corpus/example";
import { canonical } from "../corpus/corpus";
import type { RunnerSummary } from "../corpus/evaluate";
import { operationSchema, validateScene, type SceneOp } from "../scene";

export const RANKER_TASK = "rank-editable-operations/1" as const;
/** Operation vocabulary the ranker may score. Version it with any change to operationSchema it relies on. */
export const VOCABULARY_VERSION = "scene-ops/2026-12-11";
export const SUPPORTED_OPS = ["move", "resize", "rotate", "set material", "set notes", "reparent"] as const;

// ------------------------------------------------------------- candidate ids

async function sha256Hex(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** A candidate's id is the digest of its canonical operations, so the same edit always has the same id. */
export async function candidateId(ops: SceneOp[]) {
  return `cand-${(await sha256Hex(canonical(ops.map((o) => operationSchema.parse(o))))).slice(0, 16)}`;
}

/** Where a candidate came from. Kept through ranking, preview and correction. */
export interface CandidateSource {
  kind: "rules" | "ranker" | "geometry" | "designer";
  ref: string;
  correctedFrom?: string;
}
export interface Candidate {
  id: string;
  ops: SceneOp[];
  source?: CandidateSource | null;
}
export interface Scored extends Candidate {
  score: number;
  hardFailures: number;
  /** Other inputs that normalized to the same operations, folded into this one. */
  duplicates?: number;
}

/** The object an operation targets, if any. */
export function opTarget(op: SceneOp): string | null {
  if (op.type === "add") return op.object.id;
  return "id" in op ? (op as { id: string }).id : null;
}
/**
 * Normalize operations: parse each (fixing key order and defaults) and drop
 * an operation identical to the last one that touched the same object, since
 * repeating it changes nothing. Any other repetition is kept as written.
 */
export function normalizeOps(ops: SceneOp[]): SceneOp[] {
  const out: SceneOp[] = [], last = new Map<string, string>();
  for (const raw of ops) {
    const op = operationSchema.parse(raw);
    const target = opTarget(op), key = canonical(op);
    if (target !== null && last.get(target) === key) continue;
    if (target !== null) last.set(target, key);
    out.push(op);
  }
  return out;
}
/** Highest score first; then fewer hard failures; then candidate id. Total and deterministic. */
export function rankOrder(a: Scored, b: Scored) {
  return b.score - a.score || a.hardFailures - b.hardFailures || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// ------------------------------------------------------------------ features

/** Inputs a feature may read. Reviewer judgments are not among them. */
export type FeatureInput = Pick<Example, "constraints"> & { recipe: Recipe };
export interface Features {
  valid: 0 | 1;
  violations: number;
  constraintFailures: number;
  /** Change in failures versus the unedited recipe (negative is better). */
  failureDelta: number;
  opCount: number;
  /** Total floor distance moved, metres. */
  moved: number;
  unsupportedOps: number;
}

function failuresOf(recipe: Recipe, constraints: Constraint[]) {
  return validateScene(sceneOf(recipe)).length + constraintFailures(recipe, constraints).length;
}

/** Spatial features of one candidate. Pure; reads only the recipe, constraints and the candidate. */
export function features(input: FeatureInput, ops: SceneOp[]): Features {
  const before = failuresOf(input.recipe, input.constraints);
  const byId = new Map(input.recipe.objects.map((o) => [o.id, o]));
  const unsupportedOps = ops.filter((o) => !(SUPPORTED_OPS as readonly string[]).includes(o.type)).length;
  const moved = ops.reduce((sum, o) => {
    if (o.type !== "move" || !byId.has(o.id)) return sum;
    const p = byId.get(o.id)!.position;
    return sum + Math.hypot(o.position.x - p.x, o.position.z - p.z);
  }, 0);
  let after: Recipe | null = null;
  try {
    after = applyRecipeOps(input.recipe, ops);
  } catch {
    after = null;
  }
  if (!after) return { valid: 0, violations: 1, constraintFailures: 0, failureDelta: 1, opCount: ops.length, moved, unsupportedOps };
  const violations = validateScene(sceneOf(after)).length;
  const cf = constraintFailures(after, input.constraints).length;
  return { valid: violations === 0 ? 1 : 0, violations, constraintFailures: cf, failureDelta: violations + cf - before, opCount: ops.length, moved, unsupportedOps };
}

/** The hand-weighted reference scorer the learned ranker must beat; also the stub's default. */
export function referenceScore(f: Features) {
  if (!f.valid || f.unsupportedOps) return -1000;
  return -10 * f.constraintFailures - 2 * f.failureDelta - 0.5 * f.opCount - 0.1 * f.moved;
}

/**
 * Score and order candidates. Each is plain operations or operations with a
 * source; inputs that normalize to the same operations count once (the first
 * one's source is kept, and `duplicates` says how many were folded in).
 */
export async function rank(
  input: FeatureInput,
  candidates: (SceneOp[] | { ops: SceneOp[]; source: CandidateSource | null })[],
  score = referenceScore,
): Promise<Scored[]> {
  const byId = new Map<string, Scored>();
  for (const c of candidates) {
    const raw = Array.isArray(c) ? c : c.ops, source = Array.isArray(c) ? null : c.source;
    const normal = normalizeOps(raw);
    const ops = canonical(normal) === canonical(raw) ? raw : normal;
    const id = await candidateId(normal);
    const seen = byId.get(id);
    if (seen) {
      seen.duplicates = (seen.duplicates ?? 0) + 1;
      continue;
    }
    const f = features(input, ops);
    byId.set(id, { id, ops, source, score: score(f), hardFailures: f.violations + f.constraintFailures });
  }
  return Array.from(byId.values()).sort(rankOrder);
}

// ----------------------------------------------------------------- acoustics

/**
 * Acoustic descriptors (ambience metadata) mapped to native operations the
 * scene supports today. Only "set material" changes how a surface behaves;
 * a descriptor with no supported operation maps to null and is reported,
 * never approximated with an invented operation.
 */
export const ACOUSTIC_OPERATIONS: Record<string, { op: "set material"; material: string } | null> = {
  quiet: { op: "set material", material: "acoustic absorber" },
  hushed: { op: "set material", material: "acoustic absorber" },
  dead: { op: "set material", material: "acoustic absorber" },
  reverberant: { op: "set material", material: "hard reflective" },
  echoing: { op: "set material", material: "hard reflective" },
  // Needs a sound source and level: not a scene operation today (S10/T1).
  loud: null,
  rumbling: null,
};
export function acousticOperations(descriptors: string[], objectId: string) {
  const ops: SceneOp[] = [], unsupported: string[] = [];
  for (const d of descriptors) {
    const m = ACOUSTIC_OPERATIONS[d.toLowerCase()];
    if (m) ops.push({ type: "set material", id: objectId, material: m.material });
    else unsupported.push(d);
  }
  return { ops, unsupported };
}

// -------------------------------------------------------------------- timing

/**
 * Proposed cue timings checked against the T1 contract as published in S09's
 * PR #397: integer project ticks, at or after zero and before the score's
 * duration, with stable cue ids. A local check until shared/playback lands.
 */
export function timingProblems(cues: { id: string; ticks: number }[], durationTicks: number) {
  const problems: string[] = [], ids = new Set<string>();
  for (const c of cues) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(c.id)) problems.push(`${c.id}: not a stable cue id`);
    if (ids.has(c.id)) problems.push(`${c.id}: duplicate cue id`);
    ids.add(c.id);
    if (!Number.isSafeInteger(c.ticks)) problems.push(`${c.id}: ticks must be a whole number`);
    else if (c.ticks < 0 || c.ticks >= durationTicks) problems.push(`${c.id}: outside the score's duration`);
  }
  return problems;
}

// ---------------------------------------------------- recipe and thresholds

export const thresholdsSchema = z
  .object({
    schema: z.literal("scenographist.ranker-thresholds/v1"),
    version: z.string(),
    recordedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    task: z.literal(RANKER_TASK),
    /** Every one must hold against BOTH baselines on the same held-out set. */
    mustBeat: z.object({ coverageGain: z.number(), editSurvival: z.number(), meanCueResidualSecondsMax: z.number() }).strict(),
    hardFailuresMax: z.literal(0),
    costUsdPerBriefMax: z.number().positive(),
    blindReview: z.object({ minReviews: z.number().int().positive(), minAcceptRate: z.number().min(0).max(1) }).strict(),
  })
  .strict();
export type Thresholds = z.infer<typeof thresholdsSchema>;

export const trainingRecipeSchema = z
  .object({
    schema: z.literal("scenographist.ranker-recipe/v1"),
    task: z.literal(RANKER_TASK),
    status: z.literal("specified-not-run"),
    model: z.object({ family: z.string(), owned: z.literal(true), parameters: z.number().int().positive(), base: z.null() }).strict(),
    features: z.array(z.string()).min(1),
    vocabularyVersion: z.string(),
    data: z.object({ manifestSchema: z.literal("scenographist.corpus-manifest/v1"), manifestDigest: z.string().nullable(), split: z.literal("train"), seed: z.string() }).strict(),
    objective: z.string(),
    hyperparameters: z.record(z.string(), z.union([z.number(), z.string()])),
    thresholdsVersion: z.string(),
    thresholdsDigest: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type TrainingRecipe = z.infer<typeof trainingRecipeSchema>;

/** The recipe must name the thresholds it will be judged by, by version and digest, fixed before training. */
export async function recipeMatchesThresholds(recipe: TrainingRecipe, thresholds: Thresholds) {
  return recipe.thresholdsVersion === thresholds.version && recipe.thresholdsDigest === (await sha256Hex(canonical(thresholds)));
}

// ------------------------------------------------------------- comparisons

export type Comparison =
  | { verdict: "blocked"; reasons: string[] }
  | { verdict: "meets-thresholds" | "below-thresholds"; reasons: string[] };

/** Compare a candidate ranker's summary with both baselines. Synthetic or missing evidence blocks. */
export function compareToBaselines(candidate: RunnerSummary, rules: RunnerSummary, workersAi: RunnerSummary, t: Thresholds): Comparison {
  const blocked: string[] = [];
  for (const [name, s] of [["candidate", candidate], ["rules baseline", rules], ["Workers AI baseline", workersAi]] as const) {
    if (!s.scored || s.missing) blocked.push(`${name}: ${s.missing} of ${s.briefs} briefs not scored`);
    if (s.evidence.includes("synthetic")) blocked.push(`${name}: synthetic evidence`);
  }
  if (candidate.costUsd === "unknown") blocked.push("candidate: cost not measured");
  if (blocked.length) return { verdict: "blocked", reasons: blocked };
  const reasons: string[] = [];
  const hard = Object.values(candidate.hardFailures).reduce((a, b) => a + b, 0);
  if (hard > t.hardFailuresMax) reasons.push(`${hard} hard failures`);
  for (const [name, base] of [["rules", rules], ["Workers AI", workersAi]] as const) {
    if ((candidate.coverage ?? 0) - (base.coverage ?? 0) < t.mustBeat.coverageGain) reasons.push(`coverage gain over ${name} below ${t.mustBeat.coverageGain}`);
    if ((candidate.editSurvival ?? 0) < Math.max(t.mustBeat.editSurvival, base.editSurvival ?? 0)) reasons.push(`edit survival not above ${name}`);
  }
  if ((candidate.meanCueResidualSeconds ?? Infinity) > t.mustBeat.meanCueResidualSecondsMax) reasons.push("cue residual above threshold");
  if ((candidate.costUsd as number) / candidate.scored > t.costUsdPerBriefMax) reasons.push("cost per brief above threshold");
  return { verdict: reasons.length ? "below-thresholds" : "meets-thresholds", reasons };
}

// ---------------------------------------------------------------- blind review

export interface ReviewItem {
  briefId: string;
  /** A, B, C…: shuffled per brief, so position says nothing about the source. */
  label: string;
  recipe: Recipe;
}
/**
 * Anonymized packets: per brief, each runner's recipe under a shuffled letter.
 * The key (letter → runner) is returned separately and never goes in the packet.
 */
export async function blindPackets(results: { runner: string; briefId: string; recipe: Recipe }[], seed: string) {
  const items: ReviewItem[] = [], key: Record<string, Record<string, string>> = {};
  const briefs = Array.from(new Set(results.map((r) => r.briefId))).sort();
  for (const briefId of briefs) {
    const rows = results.filter((r) => r.briefId === briefId);
    const order = await Promise.all(rows.map(async (r) => ({ r, k: await sha256Hex(`${seed}:${briefId}:${r.runner}`) })));
    order.sort((a, b) => (a.k < b.k ? -1 : 1));
    key[briefId] = {};
    order.forEach(({ r }, i) => {
      const label = String.fromCharCode(65 + i);
      key[briefId][label] = r.runner;
      // Object ids and names can reveal a runner (rule-0, rec-0): renumber them.
      const objects = r.recipe.objects.map((o, j) => ({ ...o, id: `o${j + 1}`, parentId: null, name: o.name.replace(/^(rule|rec)-\d+$/, `Object ${j + 1}`) }));
      items.push({ briefId, label, recipe: { ...r.recipe, objects } });
    });
  }
  return { packet: { schema: "scenographist.blind-review/v1", synthetic: true, items }, key };
}

// ----------------------------------------------------------------- release gate

export interface ReleaseEvidence {
  reviews: { synthetic: boolean; judgment: "accept" | "revise" | "reject" }[];
  comparison: Comparison | null;
}
/** Never releases. At best, says the evidence is complete enough for the owner to decide. */
export function releaseGate(e: ReleaseEvidence, t: Thresholds) {
  const reasons: string[] = [];
  const real = e.reviews.filter((r) => !r.synthetic);
  if (real.length < t.blindReview.minReviews) reasons.push(`${real.length} of ${t.blindReview.minReviews} professional blind reviews`);
  else if (real.filter((r) => r.judgment === "accept").length / real.length < t.blindReview.minAcceptRate) reasons.push("accept rate below threshold");
  if (!e.comparison) reasons.push("no benchmark comparison");
  else if (e.comparison.verdict !== "meets-thresholds") reasons.push(`benchmark ${e.comparison.verdict}`);
  return reasons.length ? { state: "blocked" as const, reasons } : { state: "ready-for-owner-decision" as const, reasons };
}
