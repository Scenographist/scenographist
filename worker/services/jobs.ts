/**
 * Generation jobs (#9). insertJob is the only code that inserts a
 * generation_jobs row and sends its queue message; retryJob and
 * regenerateObject build on it. The render queue (#14) and the command rail
 * (#11) call these functions.
 */
import { assertGeneration } from "./switches";
import { publishJob } from "./feed";
import type { Env } from "../env";
import { RECONCILIATION_REQUIRED, type GenerationJob, type Quality } from "../../shared/dress";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import type { GenerationMessage, GenerationRequest } from "../queue";
import type { JobState } from "../durable/GenerationJob";
import { toJob, type JobRow } from "../db/rows";
import { liveSession } from "../db/deleted";
import { jobId as newJobId, now } from "../lib/ids";
import { ApiError, notFound } from "../lib/errors";
import { requiresReconciliation } from "../lib/job-reconciliation";
import { assertProvider, assertProviderOpen, isProviderId, type ProviderId } from "./providers";
import { findAdapter, requireAdapter } from "./adapters";
import { priceFor, startsFromPicture } from "./pricing";
import { accountPlan, noRoom, requireJobs, room } from "./entitlements";
import { filesNamed, requireUsableFiles } from "./file-scan";
import {
  releaseUnwrittenJob, requireBalance, requireShownPrices, requireStudioPrice, reserveJobCredits, settleJobCredits,
  unusedReservation, type ShownPrice,
} from "./job-credits";

export interface JobInput {
  userId: string;
  request: GenerationRequest;
  projectId?: string | null;
  sceneId?: string | null;
  objectId?: string | null;
  mode?: string | null;
  /** The prompt as the designer wrote it; request.prompt is what is sent. */
  prompt?: string;
  batchId?: string | null;
  candidateIndex?: number | null;
  retryOf?: string;
  /**
   * What this request changes in the scene. Written only once nothing can refuse
   * the job any more, and undone when the job could not be saved after all.
   */
  scene?: { write(): Promise<void>; undo(): Promise<void> };
  /** One operation is one job: the same operation again finds its job, and is not paid twice. */
  operation?: string;
  /** What the person agreed to. Absent only for a caller that is not a person's request. */
  confirm?: Confirm;
  /** The stored plan that this job belongs to, and the operation that `claimStep` gave (#1214). */
  plan?: { id: string; operation: string };
}
export interface Confirm { prices?: ShownPrice[] }

const quality = (request: GenerationRequest): Quality | null =>
  "quality" in request ? (request as { quality: Quality }).quality : null;

/** Validate provider and secret, then the price; nothing is written on failure. */
export function quoteJob(env: Env, request: GenerationRequest) {
  const kind = request.kind ?? "prompt",
    provider = request.provider;
  if (!provider) throw new ApiError(400, "Generation requires an explicit provider");
  if (!isProviderId(provider))
    throw new ApiError(400, `Unknown provider ${provider}`);
  assertProviderOpen(provider, kind);
  assertProvider(provider, undefined, kind);
  requireAdapter(env, kind, provider);
  const q = quality(request);
  const reference = startsFromPicture(request);
  requireStudioPrice({ kind, provider, quality: q, reference });
  return {
    kind,
    provider,
    reference,
    cost: q ? priceFor(kind, provider, q, reference).credits : null,
  };
}

const findJob = (env: Env, userId: string, jobId: string) =>
  env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ? AND user_id = ?").bind(jobId, userId).first<JobRow>();

export async function insertJob(env: Env, input: JobInput): Promise<GenerationJob> {
  const jobId = input.operation
      ? `job-${(await sha256Hex(canonicalJson([input.userId, input.operation]))).slice(0, 32)}`
      : newJobId(),
    time = now();
  const earlier = input.operation ? await findJob(env, input.userId, jobId) : null;
  if (earlier) {
    if (earlier.scene_id !== (input.sceneId ?? null) || earlier.object_id !== (input.objectId ?? null) || earlier.quality !== quality(input.request))
      throw new ApiError(409, "This confirmation was already used for a different request.", { reason: "operation_reused" });
    return toJob(earlier);
  }
  const { kind, provider, reference, cost } = quoteJob(env, input.request);
  // Someone else's session and one that never was look the same.
  if (input.request.sessionId && !(await env.DB.prepare(`SELECT 1 FROM project_chats WHERE id = ? AND user_id = ? AND ${liveSession("project_chats")}`).bind(input.request.sessionId, input.userId).first()))
    throw notFound("Session not found");
  await assertGeneration(env, input.userId, provider);
  const priced = { kind, provider, quality: quality(input.request), reference };
  await requireJobs(env, input.userId, [priced]);
  await requireUsableFiles(env, input.userId, filesNamed(input.request));
  if (input.confirm && cost !== null) requireShownPrices([{ credits: cost, provider }], input.confirm.prices);
  if (!(await reserveJobCredits(env, input.userId, jobId, priced))) {
    const written = await findJob(env, input.userId, jobId);
    if (written) return toJob(written);
    // An earlier try ended before it had a job, so this one needs an id of its own.
    if (input.operation && (await unusedReservation(env, input.userId, jobId)))
      return insertJob(env, { ...input, operation: `${input.operation}+` });
    throw new ApiError(409, "The same request is already being started. It was not started again.", { reason: "in_progress" });
  }
  let written = true;
  try {
    const job = await writeJob(env, input, { jobId, time, kind, provider, cost });
    // Another request already made this retry or split; its own reservation stands.
    written = job.id === jobId;
    return job;
  } catch (error) {
    const row = await findJob(env, input.userId, jobId).catch(() => {
      throw new ApiError(503, "It could not be checked whether this started. Look at the object before you send it again.", { reason: "unconfirmed" });
    });
    // Only the answer was lost, or the same operation arrived twice at once: the job is there.
    if (row) return toJob(row);
    written = false;
    await input.scene?.undo().catch(() => console.error(`The scene still shows unwritten job ${jobId}`));
    throw error;
  } finally {
    if (!written) await releaseUnwrittenJob(env, input.userId, jobId, priced);
  }
}

/** A refusal, without a claim about the whole run: other parts of it may have started. */
export const itemReason = (error: unknown) =>
  error instanceof ApiError ? error.message.replace(/ Nothing was (sent( or charged)?|started)\.$/, "") : "Something went wrong on our side.";
/** Nobody knows whether it started, so it must not be offered again as if it had not. */
const unconfirmed = (error: unknown) => error instanceof ApiError && (error.details as { reason?: string } | undefined)?.reason === "unconfirmed";

/**
 * Start the jobs of one run in order, and stop at the first that fails. The
 * caller checked price, balance and limits for the whole run, so a failure here
 * is rare: every part that did not start is named with its reason.
 */
export async function startRun<T>(items: T[], start: (item: T) => Promise<GenerationJob>) {
  const started: { item: T; job: GenerationJob }[] = [];
  const notStarted: { item: T; reason: string; unknown?: true }[] = [];
  let error: unknown;
  for (const item of items) {
    if (error !== undefined) {
      notStarted.push({ item, reason: "The run stopped before this one." });
      continue;
    }
    try {
      started.push({ item, job: await start(item) });
    } catch (e) {
      error = e;
      notStarted.push({ item, reason: itemReason(e), ...(unconfirmed(e) ? { unknown: true as const } : {}) });
    }
  }
  /** True when the refusal alone tells the whole story. */
  const nothing = !started.length && !notStarted.some((n) => n.unknown);
  return { started, notStarted, nothing, error };
}

async function writeJob(
  env: Env,
  input: JobInput,
  { jobId, time, kind, provider, cost }: { jobId: string; time: string; kind: string; provider: string; cost: number | null },
) {
  // Register durable recovery before INSERT, closing the insert-to-send
  // interruption window. Only a small identity is stored in the coordinator.
  const recovery = await env.GENERATION_JOB.get(
    env.GENERATION_JOB.idFromName(jobId),
  ).fetch("https://do/enqueue", {
    method: "POST",
    body: JSON.stringify({ jobId, userId: input.userId }),
  });
  if (!recovery.ok)
    throw new ApiError(503, "Could not register queued job recovery");
  const dedupeKey =
    kind === "segmentation" && input.sceneId && input.objectId
      ? JSON.stringify([input.userId, input.sceneId, input.objectId])
      : null;
  const account = await accountPlan(env.DB, input.userId), free = room(account, "jobs.open");
  await input.scene?.write();
  try {
    const added = await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, project_id, kind, mode, status, prompt, refined_prompt,
       provider, scene_id, object_id, quality, cost_credits, candidate_index, batch_id,
       request_json, created_at, updated_at, dedupe_key, retry_of, session_id${input.plan ? ", plan_id, plan_operation_id" : ""})
     SELECT ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${input.plan ? ", ?, ?" : ""} WHERE ${free.sql}`,
    )
      .bind(
        jobId,
        input.userId,
        input.projectId ?? null,
        kind,
        input.mode ?? null,
        input.prompt ?? input.request.prompt,
        input.request.prompt,
        provider,
        input.sceneId ?? null,
        input.objectId ?? null,
        quality(input.request),
        cost,
        input.candidateIndex ?? null,
        input.batchId ?? null,
        JSON.stringify(input.request),
        time,
        time,
        dedupeKey,
        input.retryOf ?? null,
        input.request.sessionId ?? null,
        ...(input.plan ? [input.plan.id, input.plan.operation] : []),
        ...free.args,
      )
      .run();
    if (!added.meta.changes) throw await noRoom(env, account, "jobs.open") ?? new ApiError(409, "Another request took the last one. Try again.");
  } catch (error) {
    if (input.retryOf) {
      const next = await env.DB.prepare(
        "SELECT * FROM generation_jobs WHERE retry_of = ? AND user_id = ?",
      )
        .bind(input.retryOf, input.userId)
        .first<JobRow>();
      if (next) return toJob(next);
    }
    if (dedupeKey) {
      const existing = await env.DB.prepare(
        "SELECT * FROM generation_jobs WHERE dedupe_key = ? AND kind = 'segmentation' AND status IN ('queued','running') LIMIT 1",
      )
        .bind(dedupeKey)
        .first<JobRow>();
      if (existing) return toJob(existing);
    }
    throw error;
  }
  try {
    await env.GENERATION_QUEUE.send({
      ...input.request,
      jobId,
    } as GenerationMessage);
  } catch (error) {
    // The durable alarm owns recovery; callers retain this job identity rather
    // than creating another job after an ambiguous queue acknowledgement.
    console.error(`Queue send deferred for ${jobId}`);
  }
  await publishJob(env, input.userId, jobId);
  return getJob(env, input.userId, jobId);
}

export async function getJob(env: Env, userId: string, jobId: string) {
  const row = await env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE id = ? AND user_id = ?",
  )
    .bind(jobId, userId)
    .first<JobRow>();
  if (!row) throw notFound("Job not found");
  return toJob(row);
}

async function jobRow(env: Env, userId: string, jobId: string) {
  const row = await env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE id = ? AND user_id = ?",
  )
    .bind(jobId, userId)
    .first<JobRow>();
  if (!row) throw notFound("Job not found");
  return row;
}

export const SCENE_GONE = "The scene of this job was deleted, so it cannot run";

/**
 * A new row from the old row's request; the old row is marked superseded.
 * Other rows of the same batch are not touched and not charged again.
 */
export async function retryJob(env: Env, userId: string, jobId: string, confirm?: Confirm) {
  const old = await jobRow(env, userId, jobId);
  const next = await insertJob(env, {
    userId,
    request: retryRequest(old),
    projectId: old.project_id,
    sceneId: old.scene_id,
    objectId: old.object_id,
    mode: old.mode,
    prompt: old.prompt,
    batchId: old.batch_id,
    candidateIndex: old.candidate_index,
    retryOf: old.id,
    confirm,
    ...(old.plan_id && old.plan_operation_id ? { plan: { id: old.plan_id, operation: old.plan_operation_id } } : {}),
  });
  // The new job is there either way; without the mark, trying again finds it by retry_of.
  await env.DB.prepare(
    "UPDATE generation_jobs SET superseded_by = ?, updated_at = ? WHERE id = ? AND user_id = ?",
  )
    .bind(next.id, now(), old.id, userId)
    .run()
    .catch(() => console.error(`Job ${old.id} is not marked as retried`));
  return next;
}

/** The request a retry sends again, or a 409 with the reason why it may not. */
function retryRequest(old: JobRow): GenerationRequest {
  if (requiresReconciliation(old)) throw new ApiError(409, RECONCILIATION_REQUIRED);
  if (old.superseded_by) throw new ApiError(409, "Job was already retried");
  if (old.status === "queued" || old.status === "running")
    throw new ApiError(409, "Job is still running");
  // #159: only a failed or interrupted job is retried. A finished one would be
  // paid for twice, and the layout and split routes store a cancel as a failure.
  if (old.status === "failed" && old.error === "Cancelled")
    throw new ApiError(409, "A cancelled job cannot be retried");
  if (old.status !== "failed" && old.status !== "interrupted")
    throw new ApiError(409, `A ${old.status} job cannot be retried`);
  if (!old.request_json) throw new ApiError(409, "Job cannot be retried");
  const request = JSON.parse(old.request_json) as GenerationRequest;
  // A scene deleted for good leaves the row without its id, but the stored
  // request still names it. The result would have nowhere to go.
  if (!old.scene_id && "sceneId" in request && request.sceneId)
    throw new ApiError(409, SCENE_GONE);
  // A job from before prices were required has none to confirm (#838).
  if ((request.kind ?? "prompt") === "prompt")
    throw new ApiError(409, "This job has no approved price, so it cannot be retried. Nothing was sent or charged.");
  return request;
}

interface ConfirmedRetry { id: string; price: ShownPrice | null }
/** What the person confirmed for a run of retries. `later` holds the jobs of scenes whose own request follows: checked now, started then. */
export interface RetryRun {
  jobs?: ConfirmedRetry[];
  later?: ConfirmedRetry[];
}

/**
 * Check every job of a retry run before the first one starts: a job that may not
 * be retried is left out with its reason, and price, balance and limits must hold
 * for all the others together.
 */
export async function planRetries(env: Env, userId: string, ids: string[], run: RetryRun) {
  const ready: { id: string; price: ShownPrice | null; quote: { kind: string; provider: string; quality: Quality | null; reference: boolean } }[] = [];
  const skipped: { id: string; reason: string }[] = [];
  let refusal: ApiError | undefined;
  const shown = run.jobs && [...run.jobs, ...(run.later ?? [])];
  for (const jobId of [...ids, ...(run.later ?? []).map((j) => j.id).filter((later) => !ids.includes(later))]) {
    try {
      const request = retryRequest(await jobRow(env, userId, jobId));
      const { kind, provider, reference, cost } = quoteJob(env, request);
      await assertGeneration(env, userId, provider);
      await requireUsableFiles(env, userId, filesNamed(request));
      ready.push({ id: jobId, price: cost === null ? null : { credits: cost, provider }, quote: { kind, provider, quality: quality(request), reference } });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status !== 409 && e.status !== 422) refusal ??= e;
      skipped.push({ id: jobId, reason: itemReason(e) });
    }
  }
  const own = ready.filter((r) => ids.includes(r.id));
  if (!own.length && refusal) throw refusal;
  const paid = ready.filter((r) => r.price);
  requireShownPrices(paid.map((r) => r.price!), shown && paid.flatMap((r) => shown.find((j) => j.id === r.id)?.price ?? []));
  await requireJobs(env, userId, ready.map((r) => r.quote));
  await requireBalance(env, userId, ready.map((r) => r.quote));
  return { ready: own.map(({ id, price }) => ({ id, price })), skipped: skipped.filter((s) => ids.includes(s.id)) };
}

type StoppedJob = Pick<JobState, "jobId" | "userId" | "kind" | "provider" | "sceneId" | "objectId">;

/** A world shows its run's state in the scene; without this it stays "Generating". */
export async function showStopped(env: Env, job: StoppedJob, reason: string, taskId = "") {
  await findAdapter(job.kind, job.provider)
    ?.failed?.(env, { ...job, taskId, stage: "cancelled", quality: null, attempts: 0 }, reason)
    .catch((e) => console.error(`Scene update after job ${job.jobId} stopped failed:`, e));
}

/**
 * End a queued job that may not be sent, before any provider call. A row with
 * no recorded start keeps no quote. False when the job was no longer queued.
 */
export async function refuseQueuedJob(env: Env, job: StoppedJob, reason: string): Promise<boolean> {
  const time = now();
  const ended = await env.DB.prepare(
    `UPDATE generation_jobs SET status = 'failed', error = ?, finished_at = ?, updated_at = ?,
       cost_credits = CASE WHEN started_at IS NULL AND provider_job_id IS NULL THEN NULL ELSE cost_credits END
     WHERE id = ? AND user_id = ? AND status = 'queued'`,
  )
    .bind(reason, time, time, job.jobId, job.userId)
    .run();
  if (!ended.meta.changes) return false;
  await showStopped(env, job, reason);
  return true;
}

export const DEFAULT_CANCEL_REASON = "Cancelled by the owner";

/**
 * #159: owner-only cancel of a queued or running job. Idempotent: a cancelled
 * job answers with its current state. A finished job answers 409. The queue
 * consumer and the job's Durable Object only act on queued or running rows,
 * so a cancelled row is skipped from then on. The cancel operation records
 * pre-dispatch evidence for a queued job without a recorded start. A running
 * job keeps its quote even without a provider job ID until the consumer can
 * attest to a pre-dispatch stop or an explicit provider refusal.
 */
export async function cancelJob(
  env: Env,
  userId: string,
  jobId: string,
  reason: string = DEFAULT_CANCEL_REASON,
) {
  const row = await jobRow(env, userId, jobId);
  if (row.status === "cancelled") return toJob(row);
  if (row.status !== "queued" && row.status !== "running")
    throw new ApiError(409, `A ${row.status} job cannot be cancelled`);
  const time = now();
  const result = await env.DB.prepare(
    `UPDATE generation_jobs SET status = 'cancelled', status_reason = ?, finished_at = ?, updated_at = ?,
       cancellation_disposition = CASE WHEN status = 'queued' AND started_at IS NULL AND provider_job_id IS NULL
         THEN 'before-dispatch' ELSE 'unverified' END,
       cost_credits = CASE WHEN status = 'queued' AND started_at IS NULL AND provider_job_id IS NULL
         THEN NULL ELSE cost_credits END
     WHERE id = ? AND user_id = ? AND status IN ('queued','running')`,
  )
    .bind(reason, time, time, jobId, userId)
    .run();
  if (!result.meta.changes) {
    // The job finished, or another cancel won, between the read and the write.
    const current = await jobRow(env, userId, jobId);
    if (current.status === "cancelled") return toJob(current);
    throw new ApiError(409, `A ${current.status} job cannot be cancelled`);
  }
  // Stop the poller, the enqueue recovery and the provider task, best effort;
  // the row is already cancelled, so nothing can run or settle it again.
  await env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId))
    .fetch("https://do/cancel", { method: "POST" })
    .catch((e) => console.error(`Cancel of ${jobId} not delivered:`, e));
  if (row.provider)
    await showStopped(env, { jobId, userId, kind: row.kind, provider: row.provider, sceneId: row.scene_id, objectId: row.object_id }, reason, row.provider_job_id ?? "");
  await settleJobCredits(env, userId, jobId);
  await publishJob(env, userId, jobId);
  return getJob(env, userId, jobId);
}

/** Candidates strip size: the latest four results per object. */
export const MAX_CANDIDATES = 4;

export async function objectJobs(
  env: Env,
  userId: string,
  sceneId: string,
  objectId: string,
) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND object_id = ? AND superseded_by IS NULL ORDER BY created_at DESC, candidate_index DESC",
  )
    .bind(userId, sceneId, objectId)
    .all<JobRow>();
  return results.map(toJob);
}

/**
 * Another candidate for an object: same request with a new seed. Exported for
 * the command rail's regenerate tool (#11).
 */
export async function regenerateObject(
  env: Env,
  userId: string,
  sceneId: string,
  objectId: string,
  overrides: { quality?: Quality; provider?: ProviderId; prompt?: string } = {},
  action: Pick<JobInput, "operation" | "confirm" | "batchId"> = {},
) {
  const [latest] = await objectJobs(env, userId, sceneId, objectId);
  const row = latest ? await jobRow(env, userId, latest.id) : null;
  if (row && requiresReconciliation(row)) throw new ApiError(409, RECONCILIATION_REQUIRED);
  if (!row?.request_json)
    throw new ApiError(
      409,
      "Object has no generation to regenerate; dress it first",
    );
  const request = JSON.parse(row.request_json) as GenerationRequest & {
    seed?: number;
  };
  const next = {
    ...request,
    ...(overrides.quality ? { quality: overrides.quality } : {}),
    ...(overrides.provider ? { provider: overrides.provider } : {}),
    ...(overrides.prompt ? { prompt: overrides.prompt } : {}),
    seed: Math.floor(Math.random() * 2 ** 31),
  } as GenerationRequest;
  const { results } = await env.DB.prepare(
    "SELECT MAX(candidate_index) AS n FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND object_id = ?",
  )
    .bind(userId, sceneId, objectId)
    .all<{ n: number | null }>();
  return insertJob(env, {
    userId,
    request: next,
    projectId: row.project_id,
    sceneId,
    objectId,
    prompt: overrides.prompt ?? row.prompt,
    candidateIndex: (results[0]?.n ?? -1) + 1,
    ...action,
  });
}
