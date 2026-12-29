/**
 * Generation jobs (#9). insertJobs is the only code that inserts
 * generation_jobs rows and sends their queue messages; retryJob and
 * regenerateObject build on it. The render queue (#14) and the command rail
 * (#11) call these functions.
 */
import { accountPlan, countGenerations, GENERATION_LIMITS, noRoom, requireJobs, room } from "./entitlements";
import { publishJob } from "./feed";
import type { Env } from "../env";
import { RECONCILIATION_REQUIRED, type Quality } from "../../shared/dress";
import type { GenerationMessage, GenerationRequest } from "../queue";
import type { JobState } from "../durable/GenerationJob";
import { toJob, type JobRow } from "../db/rows";
import { id, now } from "../lib/ids";
import { ApiError, notFound } from "../lib/errors";
import { requiresReconciliation } from "../lib/job-reconciliation";
import { assertProvider, assertProviderOpen, isProviderId, type ProviderId } from "./providers";
import { findAdapter, requireAdapter } from "./adapters";
import { priceFor } from "./pricing";
import { filesNamed, requireUsableFiles } from "./file-scan";
import { releaseUnwrittenJob, requireStudioPrice, reserveJobCredits, settleJobCredits } from "./job-credits";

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
  /** The stored plan that this job belongs to, and the operation that `claimStep` gave (#1214). */
  plan?: { id: string; operation: string };
}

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
  requireStudioPrice({ kind, provider, quality: q });
  return {
    kind,
    provider,
    cost: q ? priceFor(kind, provider, q).credits : null,
  };
}

export const insertJob = async (env: Env, input: JobInput) => (await insertJobs(env, [input]))[0];

/** Jobs of one account, in the order asked for. */
export async function jobsById(env: Env, userId: string, ids: string[]) {
  const { results } = await env.DB.prepare("SELECT * FROM generation_jobs WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))")
    .bind(userId, JSON.stringify(ids)).all<JobRow>();
  return results.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id)).map(toJob);
}

/**
 * Insert the jobs of one run and send their queue messages. The rows are one
 * transaction: when the plan has no room for all of them, none is written and
 * nothing is sent. All inputs are of one account.
 */
export async function insertJobs(env: Env, inputs: JobInput[]) {
  if (!inputs.length) return [];
  const time = now(), { userId } = inputs[0];
  const jobs = inputs.map((input, i) => {
    if (input.userId !== userId) throw new Error("One run belongs to one account");
    const quote = quoteJob(env, input.request);
    // The same object twice in one run gets two candidates.
    const earlier = inputs.slice(0, i).filter((o) => input.objectId && o.objectId === input.objectId && o.sceneId === input.sceneId).length;
    const candidateIndex = input.candidateIndex == null ? null : input.candidateIndex + earlier;
    const dedupeKey =
      quote.kind === "segmentation" && input.sceneId && input.objectId
        ? JSON.stringify([userId, input.sceneId, input.objectId])
        : null;
    return { input, jobId: id("job"), quality: quality(input.request), candidateIndex, dedupeKey, shown: false, ...quote };
  });
  await requireJobs(env, userId, jobs);
  for (const { input } of jobs) await requireUsableFiles(env, userId, filesNamed(input.request));
  // Every credit is reserved before the first row, so a run cannot start half paid.
  const held: typeof jobs = [];
  let written = false;
  try {
    for (const job of jobs) {
      await reserveJobCredits(env, userId, job.jobId, job);
      held.push(job);
    }
    // Another request may already have made this retry or split. That job is then
    // returned, and what was reserved for this one is released.
    const made = await writeJobs(env, userId, jobs, time);
    written = made[0].id === jobs[0].jobId;
    return made;
  } finally {
    if (!written) await releaseUnwritten(env, userId, held);
  }
}

/**
 * Release what was reserved for jobs that have no row, and take them out of the
 * scene again. A job with a row may be sent: its own ending settles it.
 */
async function releaseUnwritten(env: Env, userId: string, held: NewJob[]) {
  for (const job of held) {
    const row = await env.DB.prepare("SELECT 1 FROM generation_jobs WHERE id = ? AND user_id = ?").bind(job.jobId, userId).first()
      .catch(() => { console.error(`Credits of job ${job.jobId} are still reserved`); return true; });
    if (row) continue;
    await releaseUnwrittenJob(env, userId, job.jobId, job);
    if (job.shown) await job.input.scene?.undo().catch(() => console.error(`The scene still shows unwritten job ${job.jobId}`));
  }
}

interface NewJob {
  input: JobInput; jobId: string; kind: string; provider: string; cost: number | null;
  quality: Quality | null; candidateIndex: number | null; dedupeKey: string | null;
  /** Whether `input.scene` was written, or was about to be. */
  shown: boolean;
}

async function writeJobs(env: Env, userId: string, jobs: NewJob[], time: string) {
  const [first] = jobs;
  // Register durable recovery before INSERT, closing the insert-to-send
  // interruption window. Only a small identity is stored in the coordinator.
  for (const { jobId } of jobs) {
    const recovery = await env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId)).fetch("https://do/enqueue", {
      method: "POST",
      body: JSON.stringify({ jobId, userId }),
    });
    if (!recovery.ok) throw new ApiError(503, "Could not register queued job recovery");
  }
  const account = await accountPlan(env.DB, userId), free = room(account, GENERATION_LIMITS, jobs.length);
  for (const job of jobs) {
    if (!job.input.scene) continue;
    job.shown = true;
    await job.input.scene.write();
  }
  try {
    const [added] = await env.DB.batch([...jobs.map(({ input, jobId, kind, provider, quality, cost, candidateIndex, dedupeKey }, i) => env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, project_id, kind, mode, status, prompt, refined_prompt,
       provider, scene_id, object_id, quality, cost_credits, candidate_index, batch_id,
       request_json, created_at, updated_at, dedupe_key, retry_of${input.plan ? ", plan_id, plan_operation_id" : ""})
       SELECT ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${input.plan ? ", ?, ?" : ""}
       WHERE ${i ? "EXISTS (SELECT 1 FROM generation_jobs WHERE id = ?)" : free.sql}`,
    )
      .bind(
        jobId,
        userId,
        input.projectId ?? null,
        kind,
        input.mode ?? "3D",
        input.prompt ?? input.request.prompt,
        input.request.prompt,
        provider,
        input.sceneId ?? null,
        input.objectId ?? null,
        quality,
        cost,
        candidateIndex,
        input.batchId ?? null,
        JSON.stringify(input.request),
        time,
        time,
        dedupeKey,
        input.retryOf ?? null,
        ...(input.plan ? [input.plan.id, input.plan.operation] : []),
        ...(i ? [first.jobId] : free.args),
      )), ...countGenerations(env.DB, account, first.jobId, jobs.length)]);
    if (!added.meta.changes) throw await noRoom(env, account, GENERATION_LIMITS, jobs.length) ?? new ApiError(409, "Another request took the last one. Try again.");
  } catch (error) {
    if (jobs.length > 1) throw error;
    if (first.input.retryOf) {
      const next = await env.DB.prepare(
        "SELECT * FROM generation_jobs WHERE retry_of = ? AND user_id = ?",
      )
        .bind(first.input.retryOf, userId)
        .first<JobRow>();
      if (next) return [toJob(next)];
    }
    if (first.dedupeKey) {
      const existing = await env.DB.prepare(
        "SELECT * FROM generation_jobs WHERE dedupe_key = ? AND kind = 'segmentation' AND status IN ('queued','running') LIMIT 1",
      )
        .bind(first.dedupeKey)
        .first<JobRow>();
      if (existing) return [toJob(existing)];
    }
    throw error;
  }
  for (const { input, jobId } of jobs) {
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
  }
  await Promise.all(jobs.map((job) => publishJob(env, userId, job.jobId)));
  return jobsById(env, userId, jobs.map((job) => job.jobId));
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
export async function retryJob(env: Env, userId: string, jobId: string) {
  const old = await jobRow(env, userId, jobId);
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
  const next = await insertJob(env, {
    userId,
    request,
    projectId: old.project_id,
    sceneId: old.scene_id,
    objectId: old.object_id,
    mode: old.mode,
    prompt: old.prompt,
    batchId: old.batch_id,
    candidateIndex: old.candidate_index,
    retryOf: old.id,
    ...(old.plan_id && old.plan_operation_id ? { plan: { id: old.plan_id, operation: old.plan_operation_id } } : {}),
  });
  await env.DB.prepare(
    "UPDATE generation_jobs SET superseded_by = ?, updated_at = ? WHERE id = ? AND user_id = ?",
  )
    .bind(next.id, now(), old.id, userId)
    .run();
  return next;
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
 * Another candidate for an object, not yet started: same request with a new seed. Exported for
 * the command rail's regenerate tool (#11).
 */
export async function regeneration(
  env: Env,
  userId: string,
  sceneId: string,
  objectId: string,
  overrides: { quality?: Quality; provider?: ProviderId; prompt?: string } = {},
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
  return {
    userId,
    request: next,
    projectId: row.project_id,
    sceneId,
    objectId,
    prompt: overrides.prompt ?? row.prompt,
    candidateIndex: (results[0]?.n ?? -1) + 1,
  } satisfies JobInput;
}

export const regenerateObject = async (...args: Parameters<typeof regeneration>) => insertJob(args[0], await regeneration(...args));
