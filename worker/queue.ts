/**
 * Queue consumer for long-running generation.
 *
 * The consumer's only job is to hand the work to the provider, through the
 * adapter registered for the message's kind and provider, and then to the
 * Durable Object that polls it. Waiting for completion here would hold a
 * consumer invocation open for minutes; the DO's alarm loop is the right place
 * for that.
 */
import { accountPlan, limitOf, requireJobKind } from "./services/entitlements";
import { publishJob } from "./services/feed";
import { glbJson, glbParts } from "../shared/glb-parts";
import { notifyJob } from "./services/notifications";
import { withoutDrawing } from "../shared/drawing/document";
import type { Env } from "./env";
import type { Quality } from "../shared/dress";
import { executionRefused, HOSTED_OFF } from "./services/executionPolicy";
import { adapterConfig, adapterProblem, findAdapter, type StartInput } from "./services/adapters";
import { hostAccess } from "./lib/hostUrls";
import type { ProviderId } from "./services/providers";
import { stayingAccount } from "./db/deleted";
import { startsFromPicture } from "./services/pricing";
import { cancelJob, quoteJob, refuseQueuedJob, SCENE_GONE, showStopped } from "./services/jobs";
import { SubmissionBusy, SubmissionUnknown } from "./lib/providerHttp";
import { PROVIDER_OUTCOME_UNKNOWN } from "./lib/job-reconciliation";
import { assertJobSource } from "./services/jobSource";
import { sendRefusal, settleJobCredits } from "./services/job-credits";
import { ApiError } from "./lib/errors";
import { ownsKey } from "./lib/storage-keys";
import { filesNamed, requireUsableFiles } from "./services/file-scan";
import { handleExportMessage, type ExportMessage } from "./services/export/handler";
import { recordExportRepair } from "./services/export/dispatch";
import { recentTripoSource } from "./services/tripo";

interface Base {
  jobId: string;
  userId: string;
  prompt: string;
}
/** Whole-prompt 3D/CAD job from /api/generate or /api/iterate. */
export interface PromptMessage extends Base {
  kind?: "prompt";
  provider?: ProviderId;
  imageUrl?: string;
}
/** One scene object (#9): one message per object per run. */
export interface ObjectMessage extends Base {
  kind: "object";
  provider: ProviderId;
  quality: Quality;
  sceneId: string;
  objectId: string;
  seed?: number;
  /** R2 key of a reference image under users/{userId}/. */
  referenceKey?: string | null;
}
/** One world layer (#12). */
export interface WorldMessage extends Base {
  kind: "world";
  provider: ProviderId;
  quality: Quality;
  sceneId: string;
  objectId: string;
  request: Record<string, unknown>;
  referenceKey?: string | null;
}
/**
 * Image to blockout (#22): one reference image to a layout result (JSON in
 * output_keys). The adapter for the GPU host is Deliverable 2; until one is
 * registered the start route answers 503 and no message is sent.
 */
export interface ImageLayoutMessage extends Base {
  kind: "image_layout";
  provider: ProviderId;
  sceneId: string;
  request: { assetKey: string; scale: number };
  referenceKey: string;
  /** Set when the host has a price row (#31), so the cost is recorded. */
  quality?: Quality;
}
/**
 * Split into parts (#32): segment one object's GLB. modelKey is the GLB the
 * provider receives as an upload when it did not generate the model itself.
 */
export interface SegmentationMessage extends Base {
  kind: "segmentation";
  provider: ProviderId;
  quality: Quality;
  sceneId: string;
  objectId: string;
  request: { assetKey: string; granularity: "simple" | "balanced" | "detailed"; sourceTaskId?: string | null };
  modelKey?: string | null;
}
export type GenerationMessage =
  | PromptMessage
  | ObjectMessage
  | WorldMessage
  | ImageLayoutMessage
  | SegmentationMessage;
export type GenerationRequest = Omit<GenerationMessage, "jobId">;

/**
 * Every body on the generation queue: generation messages as above, plus the
 * handoff package messages (#20), one file per message. Export messages never
 * touch generation_jobs.
 */
export type QueueBody = GenerationMessage | ExportMessage;

export async function handleQueueBatch(
  batch: MessageBatch<QueueBody>,
  env: Env,
): Promise<void> {
  const generation: Message<GenerationMessage>[] = [];
  for (const message of batch.messages) {
    const body = message.body;
    if (body.kind === "export") {
      let outcome: "done" | "retry" | undefined, failure: unknown;
      try {
        outcome = await handleExportMessage(body, env);
      } catch (error) {
        console.error(`Export message failed for ${body.packageId}:`, error);
        failure = error ?? new Error("Export message failed");
      }
      if (outcome === "done") message.ack();
      else if (message.attempts < MAX_START_ATTEMPTS)
        // The final message waits for the file messages (5 s steps); a failed
        // attempt, usually a database fault, backs off longer.
        message.retry({ delaySeconds: (failure ? 10 : 5) * message.attempts });
      else {
        // Last attempt (#470). An acknowledgement stops redelivery, so it is
        // given only once a durable repair record exists. A finaliser that is
        // still waiting is recorded apart from work lost to a failure.
        try {
          await recordExportRepair(
            env,
            body,
            failure === undefined ? "waiting_finaliser" : "final" in body ? "lost_finaliser" : "lost_file",
            failure,
          );
          message.ack();
        } catch (error) {
          // No record could be written: leave the message unacknowledged so
          // the consumer's dead-letter queue (wrangler.toml) receives it.
          console.error(`Export repair record failed for ${body.packageId}; leaving the message to the dead-letter queue:`, error);
          message.retry({ delaySeconds: 10 * message.attempts });
        }
      }
    } else generation.push(message as Message<GenerationMessage>);
  }
  if (generation.length)
    await handleGenerationBatch(
      { ...batch, messages: generation } as MessageBatch<GenerationMessage>,
      env,
    );
}

/** Equals max_retries for the consumer in wrangler.toml; keep them together. */
export const MAX_START_ATTEMPTS = 3;
/** Provider tasks one user may have running at once when the plan sets no number; the rest stay queued. */
export const RUNNING_CAP = 4;
/** Delay before a capped message is looked at again. */
export const CAP_DELAY_SECONDS = 30;
/** Largest reference image sent inline to a provider. */
export const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;

export async function handleGenerationBatch(
  batch: MessageBatch<GenerationMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      const outcome = await startJob(message.body, env);
      if (outcome === "capped") {
        // Re-send rather than retry: waiting for capacity is not a failed
        // attempt, so it never counts toward MAX_START_ATTEMPTS.
        await env.GENERATION_QUEUE.send(message.body, { delaySeconds: CAP_DELAY_SECONDS });
      }
      // Settles only a job that ended here; a started one ends in its Durable Object.
      if (outcome === "skipped") await settleJobCredits(env, message.body.userId, message.body.jobId);
      message.ack();
    } catch (error) {
      console.error(`Failed to start job ${message.body.jobId}:`, error);

      // Give up after the configured retries rather than looping forever, and
      // record the failure so the client stops waiting on a job nothing is
      // working on.
      if (message.attempts >= MAX_START_ATTEMPTS || (error instanceof ApiError && error.status >= 400 && error.status < 500)) {
        const reason =
          error instanceof SubmissionBusy ? "The provider is busy. Try again later." : error instanceof ApiError ? error.message : "Could not start generation";
        await refuseQueuedJob(env, stoppedJob(message.body), reason);
        await settleJobCredits(env, message.body.userId, message.body.jobId);
        await publishJob(env, message.body.userId, message.body.jobId);
        await notifyJob(env, message.body.jobId);
        message.ack();
      } else {
        // A busy provider (429/5xx) gets a longer back-off than other errors.
        const busy = error instanceof ApiError && error.status === 503;
        message.retry({ delaySeconds: (busy ? 60 : 10) * message.attempts });
      }
    }
  }
}

/** Largest model sent to a provider as an upload (Tripo's /v3/files limit). */
export const MAX_MODEL_BYTES = 50 * 1024 * 1024;

/** A model file the owner holds in R2, as an upload body for the provider. */
async function modelFile(env: Env, userId: string, key: string) {
  if (!ownsKey(userId, key))
    throw new ApiError(400, "Model must belong to the job owner");
  const object = await env.BUCKET.get(key);
  if (!object) throw new ApiError(400, "Model file not found");
  if (object.size > MAX_MODEL_BYTES) throw new ApiError(400, "Models larger than 50 MB cannot be split");
  const name = key.split("/").pop() || "model.glb";
  const bytes = await object.arrayBuffer();
  try {
    if (!glbParts(glbJson(new Uint8Array(bytes))).length) throw new Error("No mesh geometry");
  } catch {
    throw new ApiError(400, "Model must be a valid self-contained GLB before splitting");
  }
  return {
    blob: new Blob([bytes], { type: object.httpMetadata?.contentType ?? "model/gltf-binary" }),
    name,
  };
}

/** Revalidate cached source IDs without rewriting persisted request history. */
async function segmentationSourceInput(env: Env, job: SegmentationMessage): Promise<Pick<StartInput, "request" | "file">> {
  if (!job.request.sourceTaskId) return {};
  const source = await recentTripoSource(env.DB, job.userId, job.request.assetKey);
  if (source === job.request.sourceTaskId) return {};
  if (job.modelKey && job.modelKey !== job.request.assetKey)
    throw new ApiError(400, "Segmentation backup must match the source asset");
  return {
    request: { ...job.request, sourceTaskId: null },
    // Older records may already carry modelKey. The existing file-loading
    // path handles those once; task-ID-only requests need their backup here.
    ...(job.modelKey ? {} : { file: await modelFile(env, job.userId, job.request.assetKey) }),
  };
}

/** Data URI for a reference image the owner uploaded, for providers that take one. */
async function referenceImage(env: Env, userId: string, key: string) {
  if (!ownsKey(userId, key))
    throw new ApiError(400, "Reference image must belong to the job owner");
  const object = await env.BUCKET.get(key);
  if (!object) throw new ApiError(400, "Reference image not found");
  if (object.size > MAX_REFERENCE_BYTES)
    throw new ApiError(400, "Reference image is larger than 10 MB");
  // A drawing's PNG also holds its strokes, erased ones too. The provider gets only the picture.
  const bytes = withoutDrawing(new Uint8Array(await object.arrayBuffer()));
  if (!bytes) throw new ApiError(400, "This drawing's file is damaged, so its picture cannot be sent. Save the drawing again.");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const type = object.httpMetadata?.contentType ?? "image/png";
  return `data:${type};base64,${btoa(binary)}`;
}

/** A claim can outlive cancellation. Record affirmative no-charge evidence
 * only on paths that either skipped dispatch or observed a provider refusal. */
async function recordUnbilledCancellation(
  env: Env, job: GenerationMessage, disposition: "before-dispatch" | "provider-refused",
) {
  await env.DB.prepare(
    `UPDATE generation_jobs SET cost_credits = NULL, cancellation_disposition = ?
     WHERE id = ? AND user_id = ? AND status = 'cancelled' AND cancellation_disposition = 'unverified'
       AND provider_job_id IS NULL AND started_at IS NULL`,
  )
    .bind(disposition, job.jobId, job.userId)
    .run();
}

/** What the scene needs to show that a job stopped. The scene update checks it against the stored job. */
const stoppedJob = (job: GenerationMessage) => ({
  jobId: job.jobId,
  userId: job.userId,
  kind: job.kind ?? "prompt",
  provider: job.provider!,
  sceneId: "sceneId" in job ? job.sceneId : null,
  objectId: "objectId" in job ? job.objectId : null,
});

export async function startJob(
  job: GenerationMessage,
  env: Env,
): Promise<"started" | "capped" | "skipped"> {
  const row = await env.DB.prepare(
    "SELECT status,cost_credits,kind,provider,scene_id,object_id,quality,request_json FROM generation_jobs WHERE id = ? AND user_id = ?",
  )
    .bind(job.jobId, job.userId)
    .first<{ status: string; cost_credits: number | null; kind: string; provider: string | null; scene_id: string | null; object_id: string | null; quality: Quality | null; request_json: string | null }>();
  // A duplicate delivery, or a job removed with its owner: nothing to start.
  if (!row || row.status !== "queued") return "skipped";
  // Its owner asked for the account to be deleted (#1116): end it here, which gives its credits back.
  if (!(await env.DB.prepare(`SELECT ${stayingAccount("?")} AS ok`).bind(job.userId).first<number>("ok"))) {
    await cancelJob(env, job.userId, job.jobId, "The account is being deleted");
    return "skipped";
  }

  if (!row.provider) throw new ApiError(400, "Stored generation request has no provider");
  // The durable recovery record can redeliver the stored request. A stale or
  // incomplete message must not choose a destination for that record.
  const kind = job.kind ?? "prompt";
  const provider = job.provider;
  if (!provider || provider !== row.provider || kind !== row.kind) return "skipped";
  // The same for what it reads and where the result goes (#1372): only the
  // stored job's own scene, object and the owner's files, before any write.
  const named = job as { sceneId?: string | null; objectId?: string | null };
  const stored = JSON.parse(row.request_json ?? "{}");
  // The scene was deleted for good while the job waited. Dropping the message
  // would leave the job queued, and the recovery alarm resending it.
  if (named.sceneId && !row.scene_id && named.sceneId === stored.sceneId) throw new ApiError(409, SCENE_GONE);
  if ((named.sceneId ?? null) !== row.scene_id || (named.objectId ?? null) !== row.object_id) return "skipped";
  const foreign = filesNamed(job).filter((key) => !ownsKey(job.userId, key));
  if (foreign.length) {
    // The stored request itself is wrong: end the job. Otherwise only the message is.
    const own = filesNamed(stored);
    if (foreign.every((key) => own.includes(key))) throw new ApiError(400, "Every file must belong to the job owner");
    return "skipped";
  }
  // Checked again here: a check can be withdrawn while the job waits.
  await requireUsableFiles(env, job.userId, filesNamed(job));

  // Decided before the cap and the retry budget, so a redelivered or
  // replayed message ends here.
  const refusal = executionRefused(env, provider)
    ? HOSTED_OFF
    : await sendRefusal(env, job.userId, job.jobId, { kind, provider, quality: row.quality, reference: startsFromPicture(row.request_json) });
  if (refusal) {
    await refuseQueuedJob(env, { jobId: job.jobId, userId: job.userId, kind, provider, sceneId: row.scene_id, objectId: row.object_id }, refusal);
    await publishJob(env, job.userId, job.jobId);
    await notifyJob(env, job.jobId);
    return "skipped";
  }

  // The plan as it is now, not as it was when the job was queued (#1273).
  const account = await accountPlan(env.DB, job.userId);
  requireJobKind(account, { kind, quality: row.quality });
  const runningCap = limitOf(account.values, "jobs.running") ?? RUNNING_CAP;

  const running = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM generation_jobs WHERE user_id = ? AND status = 'running'",
  )
    .bind(job.userId)
    .first<{ n: number }>();
  if ((running?.n ?? 0) >= runningCap) return "capped";

  const adapter = findAdapter(kind, provider);
  if (!adapter) throw new ApiError(503, `No ${kind} adapter for ${provider}`);
  if (adapterProblem(env, adapter))
    throw new ApiError(503, `${provider} generation is not configured`);
  // Recheck both owner clearance and recorded pricing at dispatch time.
  const quote = quoteJob(env, job);
  if (quote.cost !== row.cost_credits)
    throw new ApiError(
      409,
      "The recorded quote changed; request a new estimate",
    );
  await assertJobSource(env, { ...job, kind });
  const key = env[adapter.secret] as string;

  const input: StartInput = {
    jobId: job.jobId,
    userId: job.userId,
    prompt: job.prompt,
    quality: "quality" in job ? (job.quality ?? null) : null,
    seed: "seed" in job ? job.seed : undefined,
    imageUrl: "imageUrl" in job ? job.imageUrl : undefined,
    request: "request" in job ? job.request : undefined,
    ...(job.kind === "segmentation" && provider === "tripo" ? await segmentationSourceInput(env, job) : {}),
  };

  {
    // Persist a watchdog for every provider, not only the GPU host. A process
    // interrupted after a paid POST must not auto-submit a replacement.
    await env.GENERATION_JOB.get(
      env.GENERATION_JOB.idFromName(job.jobId),
    ).fetch("https://do/prepare", {
      method: "POST",
      body: JSON.stringify({
        jobId: job.jobId,
        userId: job.userId,
        kind,
        provider,
        sceneId: "sceneId" in job ? job.sceneId : null,
        objectId: "objectId" in job ? job.objectId : null,
        taskId: "",
        stage: "submitting",
        quality: input.quality,
      }),
    });
  }
  // A single D1 statement arbitrates both duplicate delivery and user capacity.
  // Separate SELECT/UPDATE operations allow concurrent consumers to overspend.
  const claimed = await env.DB.prepare(
    `UPDATE generation_jobs SET status = 'running'
    WHERE id = ? AND user_id = ? AND status = 'queued' AND ${stayingAccount("generation_jobs.user_id")}
    AND (SELECT COUNT(*) FROM generation_jobs WHERE user_id = ? AND status = 'running') < ?`,
  )
    .bind(job.jobId, job.userId, job.userId, runningCap)
    .run();
  if (!claimed.meta.changes) {
    const current = await env.DB.prepare(
      "SELECT status FROM generation_jobs WHERE id = ? AND user_id = ?",
    )
      .bind(job.jobId, job.userId)
      .first<{ status: string }>();
    return current?.status === "queued" ? "capped" : "skipped";
  }
  // Claim before buffering images/models. Duplicate messages must not each
  // allocate the same potentially 50-MiB model while racing to submit it.
  try {
    if (adapter.hostAccess) {
      // A self-hosted worker fetches the image itself through a signed URL and
      // uploads its files under the job's prefix (#31); no data URI is built.
      const imageKey = "referenceKey" in job ? job.referenceKey : null;
      if (
        !imageKey ||
        !ownsKey(job.userId, imageKey)
      )
        throw new ApiError(400, "Reference image must belong to the job owner");
      const uploadPrefix = adapter.prefix?.({
        userId: job.userId,
        jobId: job.jobId,
      });
      if (!uploadPrefix?.endsWith("/"))
        throw new ApiError(500, "Host adapter needs a folder prefix");
      input.host = await hostAccess(env.SESSION_SECRET, env.PUBLIC_ORIGIN!, {
        imageKey,
        uploadPrefix,
      });
    } else if ("referenceKey" in job && job.referenceKey)
      input.imageUrl = await referenceImage(env, job.userId, job.referenceKey);
    if ("modelKey" in job && job.modelKey)
      input.file = await modelFile(env, job.userId, job.modelKey);
    // Again after the read: a check withdrawn meanwhile still stops it.
    await requireUsableFiles(env, job.userId, filesNamed(job));
    await assertJobSource(env, { ...job, kind });
  } catch (error) {
    // Input preparation made no provider call, so retry is safe.
    await env.DB.prepare(
      "UPDATE generation_jobs SET status = 'queued' WHERE id = ? AND user_id = ? AND status = 'running' AND provider_job_id IS NULL",
    )
      .bind(job.jobId, job.userId)
      .run();
    await recordUnbilledCancellation(env, job, "before-dispatch");
    await publishJob(env, job.userId, job.jobId);
    throw error;
  }
  const stillActive = await env.DB.prepare(
    "SELECT status FROM generation_jobs WHERE id = ? AND user_id = ?",
  )
    .bind(job.jobId, job.userId)
    .first<{ status: string }>();
  if (stillActive?.status !== "running") {
    // Cancelled after the claim but before any provider call: nothing started.
    await recordUnbilledCancellation(env, job, "before-dispatch");
    return "skipped";
  }
  let task: Awaited<ReturnType<typeof adapter.start>>;
  try {
    task = await adapter.start(key, input, adapterConfig(env, adapter));
    if (
      !task ||
      typeof task.taskId !== "string" ||
      !task.taskId ||
      task.taskId.length > 500
    )
      throw new SubmissionUnknown();
  } catch (error) {
    // A lost response may follow an accepted paid operation. Retry only an
    // explicit rejection; generic network/5xx/malformed success is ambiguous.
    const unknown =
      error instanceof SubmissionUnknown ||
      !(error instanceof ApiError) ||
      (error.status >= 500 &&
        !(error instanceof SubmissionBusy) &&
        !adapter.hostAccess) ||
      (adapter.hostAccess && error instanceof ApiError && error.status === 409);
    if (unknown) {
      const failure =
        error instanceof ApiError && error.status === 409
          ? error
          : new SubmissionUnknown();
      const ended = await env.DB.prepare(
        "UPDATE generation_jobs SET status = 'failed', status_reason = ?, error = ?, finished_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'running' AND provider_job_id IS NULL",
      )
        .bind(
          PROVIDER_OUTCOME_UNKNOWN,
          failure.message,
          new Date().toISOString(),
          new Date().toISOString(),
          job.jobId,
          job.userId,
        )
        .run();
      if (ended.meta.changes) await showStopped(env, stoppedJob(job), failure.message);
      await publishJob(env, job.userId, job.jobId);
      await notifyJob(env, job.jobId);
      throw failure;
    }
    await env.DB.prepare(
      "UPDATE generation_jobs SET status = 'queued' WHERE id = ? AND user_id = ? AND status = 'running' AND provider_job_id IS NULL",
    )
      .bind(job.jobId, job.userId)
      .run();
    // The provider explicitly refused the submission: a job cancelled
    // meanwhile never started.
    await recordUnbilledCancellation(env, job, "provider-refused");
    await publishJob(env, job.userId, job.jobId);
    throw error;
  }

  const time = new Date().toISOString();
  const started = await env.DB.prepare(
    "UPDATE generation_jobs SET status = 'running', provider = ?, provider_job_id = ?, started_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status IN ('queued','running')",
  )
    .bind(provider, task.taskId, time, time, job.jobId, job.userId)
    .run();

  if (!started.meta.changes) {
    // Keep a late task ID for reconciliation. Only an explicit cancellation
    // can trigger provider cancellation after the job has stopped. Layout and
    // split cancels still record that stop as failed with error "Cancelled".
    const stopped = await env.DB.prepare(
      `UPDATE generation_jobs SET provider_job_id = ?, started_at = COALESCE(started_at, ?), updated_at = ?
       WHERE id = ? AND user_id = ? AND provider = ? AND provider_job_id IS NULL
       AND (status = 'cancelled' OR (status = 'failed' AND (error = 'Cancelled' OR status_reason = ?)))
       RETURNING status, error`,
    )
      .bind(task.taskId, time, time, job.jobId, job.userId, provider, PROVIDER_OUTCOME_UNKNOWN)
      .first<{ status: string; error: string | null }>();
    if (stopped && (stopped.status === "cancelled" || stopped.error === "Cancelled"))
      await adapter.cancel?.(key, task, adapterConfig(env, adapter)).catch(() => undefined);
    return "skipped";
  }

  // One object per job id, so a duplicate delivery cannot start a second poller.
  const stub = env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(job.jobId));
  const coordinated = await stub.fetch("https://do/start", {
    method: "POST",
    body: JSON.stringify({
      jobId: job.jobId,
      userId: job.userId,
      kind,
      provider,
      ...task,
      sceneId: "sceneId" in job ? job.sceneId : null,
      objectId: "objectId" in job ? job.objectId : null,
    }),
  });
  if (coordinated.status === 409) return "skipped";
  // After the poller has the job, so that telling the pages cannot hold it up.
  await publishJob(env, job.userId, job.jobId);
  if (!coordinated.ok)
    throw new ApiError(503, "Could not coordinate the submitted job");
  return "started";
}
