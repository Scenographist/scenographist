/**
 * Quote, confirmation, idempotent submission and completion (#393).
 *
 * - A versioned quote is read through S12's boundary (#361). When it is not
 *   available the request is blocked: owned GPU time is never assumed free.
 * - Nothing is submitted before the person confirms; cancelling a draft makes
 *   no call at all.
 * - The idempotency key is the SHA-256 of actor, project and canonical recipe.
 *   A retry after a lost response reuses it and gets the same job; a changed
 *   recipe under the same key is refused.
 * - Duplicate completions resolve to one asset reference, which stays
 *   "pending release" until S05 releases it. An interrupted job never yields
 *   an asset.
 *
 * The job port stands for S06's job API (#381) over S07's executor (#388).
 * LocalEffectJobs below is an in-memory stand-in used by tests only.
 */
import { canonicalJson, sha256Hex } from "../export/take-publication";
import { recipeSchema, type Availability, type EffectRecipe } from "./request";

export interface VersionedQuote {
  state: "quoted";
  quoteId: string;
  /** The price catalogue version the quote was made from. */
  catalogueVersion: number;
  credits: number;
  /** Estimate from the quote; actual GPU seconds come only from a node's record. */
  gpuSecondsEstimate: number | null;
  expiresAt: string;
}
export type QuoteResult =
  | VersionedQuote
  | { state: "unavailable"; reason: string };

export interface QuotePort {
  quote(input: { recipe: EffectRecipe; modelId: string }): Promise<QuoteResult>;
}

export interface Draft {
  state: "needs_confirmation";
  requestId: string;
  idempotencyKey: string;
  recipeDigest: string;
  actorId: string;
  projectId: string;
  recipe: EffectRecipe;
  nodeId: string;
  quote: VersionedQuote;
}

export async function recipeDigest(recipe: EffectRecipe) {
  return sha256Hex(canonicalJson(recipeSchema.parse(recipe)));
}

/** Request identity bound to who asked, for which project, for exactly this recipe. */
export async function requestIdentity(
  actorId: string,
  projectId: string,
  recipe: EffectRecipe,
) {
  if (!actorId.trim() || !projectId.trim())
    throw new Error("Actor and project are required");
  const digest = await recipeDigest(recipe);
  const key = await sha256Hex(
    canonicalJson({ actorId, projectId, recipe: digest, v: 1 }),
  );
  return {
    idempotencyKey: key,
    requestId: `fxr_${key.slice(0, 24)}`,
    recipeDigest: digest,
  };
}

/** Builds a draft for confirmation. Blocked when generation or pricing is unavailable. */
export async function prepareEffect(input: {
  actorId: string;
  projectId: string;
  recipe: EffectRecipe;
  availability: Availability;
  nodeId: string;
  quotes: QuotePort;
}): Promise<Draft | { state: "blocked"; reasons: string[] }> {
  const { availability } = input;
  if (availability.state !== "available" || !availability.model)
    return { state: "blocked", reasons: [availability.message] };
  if (!availability.nodeIds.includes(input.nodeId))
    return {
      state: "blocked",
      reasons: [`Not an owned node: ${input.nodeId}`],
    };
  let quote: QuoteResult;
  try {
    quote = await input.quotes.quote({
      recipe: input.recipe,
      modelId: availability.model.modelId,
    });
  } catch (e) {
    return {
      state: "blocked",
      reasons: [
        `Pricing could not be read (${e instanceof Error ? e.message : "no quote"}); nothing is submitted.`,
      ],
    };
  }
  if (!quote || typeof quote !== "object")
    return {
      state: "blocked",
      reasons: ["No quote was returned; nothing is submitted."],
    };
  if (quote.state !== "quoted")
    return {
      state: "blocked",
      reasons: [
        `Pricing is unavailable (${quote.reason}); generation is not assumed to be free.`,
      ],
    };
  if (!Number.isFinite(quote.credits) || quote.credits < 0)
    return { state: "blocked", reasons: ["The quote has no valid price."] };
  if (
    typeof quote.quoteId !== "string" ||
    !quote.quoteId.trim() ||
    !Number.isSafeInteger(quote.catalogueVersion) ||
    quote.catalogueVersion < 1
  )
    return {
      state: "blocked",
      reasons: [
        "The quote has no quote ID or catalogue version, so it cannot be settled; nothing is submitted.",
      ],
    };
  const identity = await requestIdentity(
    input.actorId,
    input.projectId,
    input.recipe,
  );
  return {
    state: "needs_confirmation",
    ...identity,
    actorId: input.actorId,
    projectId: input.projectId,
    recipe: input.recipe,
    nodeId: input.nodeId,
    quote,
  };
}

export type JobState =
  | "queued"
  | "running"
  | "interrupted"
  | "completed"
  | "failed";
export interface EffectJob {
  jobId: string;
  idempotencyKey: string;
  recipeDigest: string;
  actorId: string;
  projectId: string;
  nodeId: string;
  quoteId: string;
  state: JobState;
}

export class IdempotencyConflict extends Error {
  constructor(key: string) {
    super(
      `A different recipe was already submitted under request ${key.slice(0, 12)}`,
    );
  }
}

/** S06 job API, as this adapter uses it. Submissions with an existing key return the existing job. */
export interface EffectJobPort {
  submit(request: Omit<EffectJob, "jobId" | "state">): Promise<EffectJob>;
}

/** Submits a confirmed draft. The same key is sent on every attempt; transient failures are retried. */
export async function submitConfirmed(
  draft: Draft,
  jobs: EffectJobPort,
  attempts = 3,
): Promise<EffectJob> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await jobs.submit({
        idempotencyKey: draft.idempotencyKey,
        recipeDigest: draft.recipeDigest,
        actorId: draft.actorId,
        projectId: draft.projectId,
        nodeId: draft.nodeId,
        quoteId: draft.quote.quoteId,
      });
    } catch (e) {
      if (e instanceof IdempotencyConflict) throw e;
      last = e;
    }
  }
  throw last;
}

/**
 * The person's answer to a draft. Cancel returns without touching the job
 * port, so no job, reservation or charge can exist for a cancelled draft.
 */
export async function decide(
  draft: Draft,
  decision: "confirm" | "cancel",
  jobs: EffectJobPort,
): Promise<
  | { state: "cancelled"; requestId: string }
  | { state: "submitted"; job: EffectJob }
> {
  if (decision === "cancel")
    return { state: "cancelled", requestId: draft.requestId };
  return { state: "submitted", job: await submitConfirmed(draft, jobs) };
}

/** In-memory stand-in for S06's job API. Records every accepted job; can lose a response after accepting. */
export class LocalEffectJobs implements EffectJobPort {
  readonly jobs = new Map<string, EffectJob>();
  submissions = 0;
  private loseNext = 0;
  loseResponses(n: number) {
    this.loseNext = n;
  }
  async submit(
    request: Omit<EffectJob, "jobId" | "state">,
  ): Promise<EffectJob> {
    this.submissions += 1;
    const existing = this.jobs.get(request.idempotencyKey);
    if (existing && existing.recipeDigest !== request.recipeDigest)
      throw new IdempotencyConflict(request.idempotencyKey);
    const job = existing ?? {
      ...request,
      jobId: `fxj_${request.idempotencyKey.slice(0, 16)}`,
      state: "queued" as const,
    };
    this.jobs.set(request.idempotencyKey, job);
    if (this.loseNext > 0) {
      this.loseNext -= 1;
      throw new Error("Connection lost after the job was accepted");
    }
    return job;
  }
}

export interface Completion {
  jobId: string;
  resultSha256: string;
  gpuSeconds: number | null;
}

/** Turns completion messages into asset references, one per job however many times it completes. */
export class CompletionRecords {
  private byJob = new Map<
    string,
    { assetRef: string; resultSha256: string; state: "pending_release" }
  >();
  record(job: Pick<EffectJob, "jobId" | "state">, completion: Completion) {
    if (completion.jobId !== job.jobId)
      throw new Error("Completion is for another job");
    if (job.state !== "completed")
      return {
        state:
          job.state === "interrupted"
            ? ("interrupted" as const)
            : ("not_complete" as const),
        asset: null,
      };
    const seen = this.byJob.get(job.jobId);
    if (seen) {
      if (seen.resultSha256 !== completion.resultSha256)
        return { state: "conflicting_completion" as const, asset: null };
      return { state: "duplicate" as const, asset: seen };
    }
    const asset = {
      assetRef: `fxa_${completion.resultSha256.slice(0, 24)}`,
      resultSha256: completion.resultSha256,
      state: "pending_release" as const,
    };
    this.byJob.set(job.jobId, asset);
    return { state: "recorded" as const, asset };
  }
  get count() {
    return this.byJob.size;
  }
}

export interface Settlement {
  jobId: string;
  quoteId: string;
  credits: number;
  gpuSeconds: number | null;
}

/** Compares one settlement with a fixture field by field. Pure: it writes nothing anywhere. */
export function compareSettlement(observed: Settlement, fixture: Settlement) {
  const fields = ["jobId", "quoteId", "credits", "gpuSeconds"] as const;
  const differences = fields
    .filter((f) => observed[f] !== fixture[f])
    .map((f) => ({ field: f, observed: observed[f], fixture: fixture[f] }));
  return {
    matches: differences.length === 0,
    differences,
    gpuSeconds: observed.gpuSeconds === null ? "unknown" : "recorded",
  };
}
