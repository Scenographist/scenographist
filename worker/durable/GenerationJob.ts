/**
 * Per-job coordinator for long-running generation.
 *
 * A provider task takes minutes, which is far longer than a request or a queue
 * consumer invocation should live. This object owns the polling loop instead:
 * an alarm re-arms itself with backoff and polls through the adapter for the
 * job's kind and provider until a terminal state, then copies every returned
 * file to R2 under its real format and marks the job in D1. It tells the
 * scene's Durable Object about progress, success and failure so open editors
 * update; GET /api/generate/jobs/:id stays the polling fallback.
 *
 * One object per job (named by job id), so two pollers for the same job cannot
 * run concurrently.
 */
import { publishChange } from "../services/feed";
import type { Env } from "../env";
import { notifyJob } from "../services/notifications";
import type { GenerationMessage } from "../queue";
import { SubmissionUnknown } from "../lib/providerHttp";
import {
  ACCEPTED_NOT_CLEARED,
  ACCEPTED_NOT_CONFIGURED,
  PROCESSING_INTERRUPTED,
  PROCESSING_TIMED_OUT,
  PROVIDER_OUTCOME_UNKNOWN,
  requiresReconciliation,
  SUBMISSION_INTERRUPTED,
} from "../lib/job-reconciliation";
import { assertProvider } from "../services/providers";
import { executionRefused, HOSTED_OFF_RUNNING } from "../services/executionPolicy";
import { priceFor, startsFromPicture } from "../services/pricing";
import { copyProviderAsset } from "../lib/providerAsset";
import { assertJobSource } from "../services/jobSource";
import {
  canReturnCredits,
  returnJobCredits,
  returnTime,
  sendRefusal,
  settleJobCredits,
  type FailedPlacing,
} from "../services/job-credits";
import { refuseQueuedJob } from "../services/jobs";
import { ResultUnwanted, SceneRemoved, SceneUnavailable } from "../services/scene";
import { ApiError } from "../lib/errors";
import { liveJob } from "../db/deleted";
import { userRoot } from "../lib/storage-keys";
import {
  abandonExportPackage,
  recoverExportPackage,
  type RecoveryOutcome,
} from "../services/export/dispatch";
import {
  adapterConfig,
  adapterProblem,
  contentTypes,
  findAdapter,
  type PollResult,
  type TaskState,
} from "../services/adapters";

export interface JobState extends TaskState, FailedPlacing {
  jobId: string;
  userId: string;
  kind: string;
  provider: string;
  sceneId: string | null;
  objectId: string | null;
  attempts: number;
  progress?: number;
  pollInFlight?: boolean;
  /**
   * Written before the row says "succeeded" and gone once the result is in the
   * scene. An interruption in between is finished from here, and the job is not
   * charged while it is set (services/job-credits.ts).
   */
  finishing?: Delivery;
  /** Failed tries to deliver the result. At MAX_REDELIVERIES the person was told. */
  redeliveries?: number;
  /** The last try was made. The next alarm returns the credits, unless that try did arrive. */
  returning?: boolean;
}
interface Delivery {
  stored: StoredOutputs;
  result: PollResult;
  /** When the result was ready. A later edit in the scene is the person's own and is kept. */
  at?: string;
}

const STATE_KEY = "job";
const ENQUEUE_KEY = "enqueue";
interface PendingEnqueue {
  jobId: string;
  userId: string;
  attempts: number;
  missing: number;
}
const ENQUEUE_DELAY = 60_000;
/** Export dispatch and repair recovery (#469); objects named export:{packageId}. */
const EXPORT_KEY = "export";
interface PendingExport {
  packageId: string;
  attempts: number;
  missing: number;
}
export const MAX_ENQUEUE_ATTEMPTS = 240;
/**
 * Files this job has written, or is about to, that no saved row points to yet
 * (#547). Kept until the job succeeds or the files are removed, so a cancel or
 * a crash during the copy cannot leave them behind.
 */
const UNADMITTED_KEY = "unadmitted";
interface UnadmittedOutputs {
  jobId: string;
  userId: string;
  keys: string[];
  attempts: number;
}

/** Backoff schedule in ms. Generation rarely finishes in under ~20s. */
const POLL_SCHEDULE = [
  15_000, 15_000, 20_000, 20_000, 30_000, 30_000, 45_000, 60_000,
];

/** Stop polling after 40 attempts (about 36 minutes on this schedule). */
const MAX_ATTEMPTS = 40;
/** Tries to deliver a finished result, one ENQUEUE_DELAY apart. */
const MAX_REDELIVERIES = 5;
/** Between looks at a scene in Recently deleted, which can be restored for 30 days. */
const DELETED_SCENE_DELAY = 60 * 60_000;
const NOT_PLACED = "This was made, but it could not be put in the scene.";
const RETURNED = "This was made, but it could not be put in the scene for 7 days. It was removed, and its credits were returned.";

export interface StoredOutputs {
  /** Every stored key, in the order the provider returned the files. */
  keys: string[];
  /** Keys by role or format: glb, obj, splat, collider ... */
  byRole: Record<string, string>;
  primary: string | null;
  thumbnail: string | null;
  bytes: Record<string, number>;
}

export class GenerationJob implements DurableObject {
  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/enqueue" && request.method === "POST") {
      const pending = (await request.json()) as Pick<
        PendingEnqueue,
        "jobId" | "userId"
      >;
      if (!pending.jobId || !pending.userId)
        return new Response("Invalid identity", { status: 400 });
      // Only local storage inside the concurrency block. No request body or
      // credentials are persisted here; the immutable request lives in D1.
      await this.state.blockConcurrencyWhile(async () => {
        if (
          !(await this.state.storage.get(STATE_KEY)) &&
          !(await this.state.storage.get(ENQUEUE_KEY))
        ) {
          await this.state.storage.put(ENQUEUE_KEY, {
            ...pending,
            attempts: 0,
            missing: 0,
          });
          await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
        }
      });
      return Response.json({ ok: true });
    }
    if (url.pathname === "/export-recover" && request.method === "POST") {
      const { packageId } = (await request.json()) as { packageId?: string };
      if (!packageId) return new Response("Invalid identity", { status: 400 });
      // Only the package id is stored; the file list and cursor live in D1.
      await this.state.blockConcurrencyWhile(async () => {
        if (!(await this.state.storage.get(EXPORT_KEY)))
          await this.state.storage.put(EXPORT_KEY, {
            packageId,
            attempts: 0,
            missing: 0,
          });
        if ((await this.state.storage.getAlarm()) === null)
          await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
      });
      return Response.json({ ok: true });
    }
    if (url.pathname === "/prepare" && request.method === "POST") {
      const job = (await request.json()) as Omit<JobState, "attempts">;
      const row = await this.env.DB.prepare(
        "SELECT status FROM generation_jobs WHERE id = ? AND user_id = ?",
      )
        .bind(job.jobId, job.userId)
        .first<{ status: string }>();
      await this.state.blockConcurrencyWhile(async () => {
        const current = await this.state.storage.get<JobState>(STATE_KEY);
        if (
          row?.status === "queued" &&
          (!current || current.stage === "submitting")
        ) {
          await this.state.storage.put(STATE_KEY, { ...job, attempts: 0 });
          await this.state.storage.setAlarm(Date.now() + 5 * 60_000);
        }
      });
      return Response.json({ ok: true });
    }

    if (url.pathname === "/start" && request.method === "POST") {
      const job = (await request.json()) as Omit<JobState, "attempts">;
      const active = async () => {
        const row = await this.env.DB.prepare(
          "SELECT status FROM generation_jobs WHERE id = ? AND user_id = ?",
        )
          .bind(job.jobId, job.userId)
          .first<{ status: string }>();
        return row?.status === "running";
      };
      if (await active()) {
        await this.state.storage.put(STATE_KEY, { ...job, attempts: 0 });
        await this.state.storage.setAlarm(Date.now() + POLL_SCHEDULE[0]);
        if (await active()) return Response.json({ ok: true });
      }
      // Cancel can win after the queue stored the remote id but before /start.
      await this.stopRemote(job);
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      return Response.json({ ok: false }, { status: 409 });
    }

    // The route already updated the row: the image-layout and parts routes mark
    // it failed ("Cancelled"); POST /api/jobs/:id/cancel (#159) marks it
    // cancelled with a status_reason.
    if (url.pathname === "/cancel" && request.method === "POST") {
      const job = await this.state.storage.get<JobState>(STATE_KEY);
      await this.endJob();
      if (job) {
        if (!job.taskId) {
          const row = await this.env.DB.prepare(
            "SELECT provider_job_id FROM generation_jobs WHERE id = ? AND user_id = ?",
          )
            .bind(job.jobId, job.userId)
            .first<{ provider_job_id: string | null }>();
          job.taskId = row?.provider_job_id ?? "";
        }
        await this.stopRemote(job);
      }
      return Response.json({ ok: true });
    }

    // Asked before a finished job is charged. True while its result may not be
    // in the scene yet; then the alarm that finishes it is armed again.
    if (url.pathname === "/undelivered" && request.method === "POST") {
      const undelivered = !!(await this.state.storage.get(STATE_KEY));
      if (undelivered && (await this.state.storage.getAlarm()) === null)
        await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
      return Response.json({ undelivered });
    }

    if (url.pathname === "/status") {
      const job = await this.state.storage.get<JobState>(STATE_KEY);
      const unadmitted = await this.state.storage.get<UnadmittedOutputs>(UNADMITTED_KEY);
      return Response.json({ job: job ?? null, ...(unadmitted ? { unadmitted: unadmitted.keys } : {}) });
    }

    return new Response("Not found", { status: 404 });
  }

  /**
   * The platform tries a failed alarm again only a few times, for minutes. A
   * longer database outage would then leave the job queued or running for good,
   * so while this object still holds work it arms the next alarm itself.
   */
  async alarm(): Promise<void> {
    try {
      await this.advance();
    } catch (error) {
      const { storage } = this.state;
      const held = await storage.get([STATE_KEY, ENQUEUE_KEY, UNADMITTED_KEY]);
      if (!held.size) throw error;
      console.error(`Job recovery deferred: ${error instanceof Error ? error.name : "unknown"}`);
      if ((await storage.getAlarm()) === null) await storage.setAlarm(Date.now() + ENQUEUE_DELAY);
    }
  }

  private async advance(): Promise<void> {
    const pendingExport =
      await this.state.storage.get<PendingExport>(EXPORT_KEY);
    if (pendingExport) return this.recoverExport(pendingExport);
    const job = await this.state.storage.get<JobState>(STATE_KEY);
    if (!job) {
      if (await this.state.storage.get(UNADMITTED_KEY)) return this.discardUnadmitted();
      const pending = await this.state.storage.get<PendingEnqueue>(ENQUEUE_KEY);
      if (pending) await this.recoverEnqueue(pending);
      return;
    }

    const live = await this.env.DB.prepare(
      "SELECT status,cost_credits,request_json FROM generation_jobs WHERE id = ? AND user_id = ?",
    )
      .bind(job.jobId, job.userId)
      .first<{ status: string; cost_credits: number | null; request_json: string | null }>();
    if (live?.status === "succeeded") return this.finishDelivery(job);
    if (!live || (live.status !== "queued" && live.status !== "running")) {
      await this.stopRemote(job);
      await this.endJob();
      return;
    }
    if (job.stage === "submitting") {
      const row = await this.env.DB.prepare(
        "SELECT status FROM generation_jobs WHERE id = ?",
      )
        .bind(job.jobId)
        .first<{ status: string }>();
      if (row?.status === "running")
        await this.fail(
          job,
          SUBMISSION_INTERRUPTED,
          { reconciliation: true },
        );
      else
        await this.recoverEnqueue(
          (await this.state.storage.get<PendingEnqueue>(ENQUEUE_KEY)) ?? {
            jobId: job.jobId,
            userId: job.userId,
            attempts: 0,
            missing: 0,
          },
        );
      return;
    }
    if (job.pollInFlight) {
      await this.fail(
        job,
        PROCESSING_INTERRUPTED,
        { reconciliation: true },
      );
      return;
    }
    let unwanted: string | null = null;
    try {
      await assertJobSource(this.env, job);
    } catch (error) {
      // The scene did not answer: nothing is known about the source.
      if (!(error instanceof ApiError && error.status === 409)) return this.reschedule(job);
      if (job.kind !== "world") {
        await this.stopRemote(job);
        await this.fail(job, error.message, { reconciliation: true });
        return;
      }
      // Asking for a World never starts paid work, so its final answer is still
      // awaited. The credits are then settled instead of held.
      unwanted = error.message;
    }
    try {
      assertProvider(job.provider);
      if (
        job.quality &&
        priceFor(job.kind, job.provider, job.quality, startsFromPicture(live.request_json)).credits !==
          live.cost_credits
      )
        throw new Error("Recorded quote changed");
    } catch {
      await this.fail(
        job,
        ACCEPTED_NOT_CLEARED,
        { reconciliation: true },
      );
      return;
    }
    const adapter = findAdapter(job.kind, job.provider);
    const key =
      adapter && !adapterProblem(this.env, adapter)
        ? (this.env[adapter.secret] as string)
        : undefined;
    if (!adapter || !key) {
      await this.fail(job, executionRefused(this.env, job.provider)
        ? HOSTED_OFF_RUNNING
        : ACCEPTED_NOT_CONFIGURED, { reconciliation: true });
      return;
    }

    let result: PollResult;
    try {
      // A poll can submit a paid refinement/segmentation stage. A crash after
      // that POST has an unknown outcome, so persist before entering adapters.
      await this.state.storage.put(STATE_KEY, { ...job, pollInFlight: true });
      job.pollInFlight = false;
      result = await adapter.poll(key, job, adapterConfig(this.env, adapter));
    } catch (error) {
      if (error instanceof SubmissionUnknown) {
        await this.fail(job, error.message, { reconciliation: true });
        return;
      }
      // A transient provider error shouldn't kill the job; re-arm and try again
      // until the attempt budget runs out.
      console.error(`Job ${job.jobId} poll failed:`, error);
      await this.reschedule(job);
      return;
    }

    const active = await this.env.DB.prepare(
      "SELECT status, error FROM generation_jobs WHERE id = ?",
    )
      .bind(job.jobId)
      .first<{ status: string; error: string | null }>();
    if (
      !active ||
      (active.status !== "queued" && active.status !== "running")
    ) {
      // Cancelled while the provider was starting its next paid stage: keep
      // that stage's identity on the row and ask the provider to stop it.
      if (result.next && (active?.status === "cancelled" || active?.error === "Cancelled")) {
        await this.env.DB.prepare("UPDATE generation_jobs SET provider_job_id = ? WHERE id = ? AND user_id = ?")
          .bind(result.next.taskId, job.jobId, job.userId)
          .run();
        await this.stopRemote({ ...job, ...result.next });
      }
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      return;
    }
    if (result.status === "succeeded") {
      // A cancel that raced this poll: the row is no longer running.
      const row = await this.env.DB.prepare(
        "SELECT status FROM generation_jobs WHERE id = ?",
      )
        .bind(job.jobId)
        .first<{ status: string }>();
      if (!row || (row.status !== "running" && row.status !== "queued")) {
        await this.state.storage.deleteAll();
        return;
      }
      // Made for a World that was removed or replaced: not kept, and not charged.
      if (unwanted) {
        await this.fail(job, unwanted);
        return;
      }
      await this.succeed(job, result);
      return;
    }
    if (result.status === "failed") {
      await this.fail(job, result.error ?? "Generation failed");
      return;
    }
    if (result.next) {
      job.taskId = result.next.taskId;
      job.stage = result.next.stage;
      await this.env.DB.prepare(
        "UPDATE generation_jobs SET provider_job_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
      )
        .bind(job.taskId, new Date().toISOString(), job.jobId, job.userId)
        .run();
    }
    const progress =
      typeof result.progress === "number" && Number.isFinite(result.progress)
        ? Math.max(0, Math.min(99, Math.round(result.progress)))
        : 0;
    if (progress !== job.progress) {
      job.progress = progress;
      await this.env.DB.prepare(
        "UPDATE generation_jobs SET progress = ?, updated_at = ? WHERE id = ? AND user_id = ?",
      )
        .bind(progress, new Date().toISOString(), job.jobId, job.userId)
        .run();
      await this.notify(job, "running", progress);
    }
    await this.reschedule(job);
  }

  /** Re-enqueue only work that D1 says has never been submitted. A duplicate
   * Queue delivery is safe because startJob owns the atomic dispatch claim. */
  /**
   * Resume an export package's dispatch and repairs (#469, #470). Re-arms
   * until the package needs nothing more; a spent budget ends the package in
   * one terminal state instead of leaving it queued for ever.
   */
  private async recoverExport(pending: PendingExport) {
    const forget = async () => {
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
    };
    const again = async () => {
      await this.state.storage.put(EXPORT_KEY, pending);
      await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
    };
    let outcome: RecoveryOutcome;
    try {
      outcome = await recoverExportPackage(this.env, pending.packageId);
    } catch (error) {
      // The database was unavailable: neither done nor missing.
      console.error(`Export recovery deferred for ${pending.packageId}`);
      outcome = "pending";
    }
    if (outcome === "done") return forget();
    if (outcome === "missing") {
      // Registration happens before INSERT; bound abandoned registrations.
      if (++pending.missing >= 5) return forget();
      return again();
    }
    // Waiting on a queue that may only be slow is not counted: recovery
    // applies its own stall budget, measured from the last file to change.
    if (outcome === "waiting") return again();
    if (++pending.attempts > MAX_ENQUEUE_ATTEMPTS) {
      try {
        await abandonExportPackage(this.env, pending.packageId);
      } catch {
        return again();
      }
      return forget();
    }
    return again();
  }

  private async recoverEnqueue(pending: PendingEnqueue) {
    const row = await this.env.DB.prepare(
      "SELECT status,request_json,kind,provider,scene_id,object_id,quality FROM generation_jobs WHERE id = ? AND user_id = ?",
    )
      .bind(pending.jobId, pending.userId)
      .first<{
        status: string;
        request_json: string | null;
        kind: string;
        provider: string;
        scene_id: string | null;
        object_id: string | null;
        quality: JobState["quality"];
      }>();
    if (!row) {
      // Registration happens before INSERT. Bound abandoned registrations;
      // do not mistake the normal insertion window for a deleted job.
      if (++pending.missing >= 5) {
        await this.state.storage.deleteAlarm();
        await this.state.storage.deleteAll();
        return;
      }
      await this.state.storage.put(ENQUEUE_KEY, pending);
      await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
      return;
    }
    if (row.status !== "queued") {
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      return;
    }
    const context: JobState = {
      ...pending,
      kind: row.kind,
      provider: row.provider,
      sceneId: row.scene_id,
      objectId: row.object_id,
      quality: row.quality,
      taskId: "",
      stage: "submitting",
    };
    const refusal = await sendRefusal(this.env, pending.userId, pending.jobId, { ...row, reference: startsFromPicture(row.request_json) });
    if (refusal) {
      const ended = await refuseQueuedJob(this.env, context, refusal);
      await this.endJob();
      if (ended) await this.notify(context, "failed", 0, refusal);
      await settleJobCredits(this.env, pending.userId, pending.jobId);
      return;
    }
    if (++pending.attempts > MAX_ENQUEUE_ATTEMPTS) {
      await this.fail(
        context,
        "Job could not be dispatched within the recovery budget",
      );
      return;
    }
    let message: GenerationMessage;
    try {
      const input = JSON.parse(
        row.request_json ?? "null",
      ) as GenerationMessage | null;
      if (
        !input ||
        input.userId !== pending.userId ||
        (input.kind ?? "prompt") !== row.kind ||
        !input.provider ||
        input.provider !== row.provider
      )
        throw new Error();
      message = { ...input, jobId: pending.jobId };
    } catch {
      await this.fail(context, "Stored generation request is invalid");
      return;
    }
    await this.state.storage.put(ENQUEUE_KEY, pending);
    // Arm before sending: interruption or a lost Queue acknowledgement cannot
    // strand the row. This never makes a provider request itself.
    await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
    try {
      await this.env.GENERATION_QUEUE.send(message);
    } catch {
      console.error(`Job ${pending.jobId} enqueue recovery deferred`);
    }
  }

  private async stopRemote(job: Omit<JobState,"attempts">) {
    const adapter = findAdapter(job.kind, job.provider);
    if (!job.taskId || !adapter?.cancel || adapterProblem(this.env, adapter)) return;
    const row = await this.env.DB.prepare(
      "SELECT status,status_reason,error FROM generation_jobs WHERE id = ? AND user_id = ?",
    ).bind(job.jobId, job.userId).first<{ status: string; status_reason: string | null; error: string | null }>();
    if (row && requiresReconciliation(row)) return;
    await adapter.cancel(this.env[adapter.secret] as string, job, adapterConfig(this.env, adapter))
      .catch(() => console.error(`Job ${job.jobId} provider cancellation failed`));
  }

  private async reschedule(job: JobState): Promise<void> {
    const row = await this.env.DB.prepare(
      "SELECT status FROM generation_jobs WHERE id = ?",
    )
      .bind(job.jobId)
      .first<{ status: string }>();
    if (!row || (row.status !== "running" && row.status !== "queued")) {
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      return;
    }
    const attempts = job.attempts + 1;

    if (attempts >= MAX_ATTEMPTS) {
      await this.fail(job, PROCESSING_TIMED_OUT, { reconciliation: true });
      return;
    }

    await this.state.storage.put(STATE_KEY, { ...job, attempts });
    const delay = POLL_SCHEDULE[Math.min(attempts, POLL_SCHEDULE.length - 1)];
    await this.state.storage.setAlarm(Date.now() + delay);
  }

  /** Copy one provider file into R2 so it survives the provider's retention. */
  private async copy(url: string, key: string, format: string, job: JobState, options:{signal?:AbortSignal;maxBytes?:number}={}) {
    return copyProviderAsset(
      this.env,
      url,
      key,
      format,
      { userId: job.userId, jobId: job.jobId, format },
      contentTypes[format] ?? "application/octet-stream",
      options,
    );
  }

  /** Forget the job but keep any owed file removal, with an alarm to do it. */
  private async endJob(): Promise<void> {
    const owed = await this.state.storage.get<UnadmittedOutputs>(UNADMITTED_KEY);
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    if (!owed) return;
    await this.state.storage.put(UNADMITTED_KEY, owed);
    await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
  }

  /** Remove files the job's row never accepted. Deleting twice is harmless. */
  private async discardUnadmitted(): Promise<void> {
    const owed = await this.state.storage.get<UnadmittedOutputs>(UNADMITTED_KEY);
    if (!owed) return;
    try {
      const row = await this.env.DB.prepare(
        "SELECT status, r2_key, output_keys, thumbnail_key FROM generation_jobs WHERE id = ? AND user_id = ?",
      )
        .bind(owed.jobId, owed.userId)
        .first<{ status: string; r2_key: string | null; output_keys: string | null; thumbnail_key: string | null }>();
      if (row?.status === "queued" || row?.status === "running")
        throw new Error("The job has not ended");
      const admitted = new Set<string | null>([
        row?.r2_key ?? null,
        row?.thumbnail_key ?? null,
        ...(JSON.parse(row?.output_keys ?? "[]") as string[]),
      ]);
      const late = owed.keys.filter((key) => !admitted.has(key));
      if (late.length) await this.env.BUCKET.delete(late);
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
    } catch (error) {
      const attempts = owed.attempts + 1;
      await this.state.storage.put(UNADMITTED_KEY, { ...owed, attempts });
      if (attempts < MAX_ENQUEUE_ATTEMPTS)
        await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
      // The record stays readable on /status once the budget is spent.
      console.error(`Job ${owed.jobId} late file removal ${attempts < MAX_ENQUEUE_ATTEMPTS ? "deferred" : "stopped"}`);
    }
  }

  private async succeed(job: JobState, result: PollResult): Promise<void> {
    const adapter = findAdapter(job.kind, job.provider)!;
    const prefix =
      adapter.prefix?.({
        userId: job.userId,
        jobId: job.jobId,
        objectId: job.objectId,
      }) ?? `${userRoot(job.userId)}models/${job.jobId}`;
    const stored: StoredOutputs = {
      keys: [],
      byRole: {},
      primary: null,
      thumbnail: null,
      bytes: {},
    };
    // Recorded before each write, so an interruption still knows the file.
    const unadmitted: string[] = [];
    const claim = async (key: string) => {
      unadmitted.push(key);
      await this.state.storage.put(UNADMITTED_KEY, {
        jobId: job.jobId, userId: job.userId, keys: unadmitted, attempts: 0,
      } satisfies UnadmittedOutputs);
    };
    const signal=AbortSignal.timeout(120_000);
    const remaining=()=>256*1024*1024-Object.values(stored.bytes).reduce((sum,n)=>sum+n,0);
    try {
      if (!result.outputs?.length || result.outputs.length > 32)
        throw new Error("Invalid provider output count");
      for (const output of result.outputs ?? []) {
        const format =
          output.format.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
        const name = output.role ? `${output.role}.${format}` : format;
        const key = prefix.endsWith("/")
          ? `${prefix}${name}`
          : `${prefix}.${name}`;
        if (output.storedKey) {
          // Uploaded by a self-hosted worker through a signed URL (#31): it
          // must sit under this job's own prefix and exist.
          if (
            !prefix.endsWith("/") ||
            !output.storedKey.startsWith(prefix) ||
            output.storedKey.includes("..")
          )
            throw new Error(
              `Output ${output.storedKey} is outside the job's folder`,
            );
          const head = await this.env.BUCKET.head(output.storedKey);
          if (!head)
            throw new Error(`Output ${output.storedKey} was not uploaded`);
          if (
            head.customMetadata?.source !== "host" ||
            head.customMetadata.userId !== job.userId ||
            head.customMetadata.jobId !== job.jobId
          )
            throw new Error(
              "Output was not uploaded under this host job grant",
            );
          if (stored.keys.includes(output.storedKey)) continue;
          await claim(output.storedKey);
          if(head.size>remaining())throw new Error("Provider job output exceeds budget");
          stored.bytes[output.storedKey] = head.size;
          stored.keys.push(output.storedKey);
          if (output.role) stored.byRole[output.role] = output.storedKey;
          continue;
        }
        if (stored.keys.includes(key)) continue;
        await claim(key);
        if (output.body !== undefined) {
          if (
            typeof output.body !== "string" ||
            new TextEncoder().encode(output.body).length > Math.min(1024 * 1024,remaining())
          )
            throw new Error("Inline provider output exceeds budget");
          const put = await this.env.BUCKET.put(key, output.body, {
            httpMetadata: {
              contentType: contentTypes[format] ?? "application/octet-stream",
            },
            customMetadata: { userId: job.userId, jobId: job.jobId, format },
          });
          stored.bytes[key] = put?.size ?? output.body.length;
        } else
          stored.bytes[key] = await this.copy(output.url, key, format, job,{signal,maxBytes:remaining()});
        stored.keys.push(key);
        stored.byRole[output.role ?? format] = key;
        if (
          Object.values(stored.bytes).reduce((sum, n) => sum + n, 0) >
          256 * 1024 * 1024
        )
          throw new Error("Provider job output exceeds budget");
      }
      if (!stored.keys.length) {
        await this.fail(job, "Generation returned no files");
        return;
      }
      stored.primary =
        stored.byRole.layout ??
        stored.byRole.glb ??
        stored.byRole.splat ??
        stored.keys[0];
      if (result.thumbnailUrl) {
        try {
          const thumb = prefix.endsWith("/")
            ? `${prefix}thumbnail.png`
            : `${prefix}-thumbnail.png`;
          await claim(thumb);
          await this.copy(result.thumbnailUrl, thumb, "png", job,{signal,maxBytes:Math.min(8*1024*1024,remaining())});
          stored.thumbnail = thumb;
        } catch (error) {
          console.error(`Job ${job.jobId} thumbnail copy failed`);
        }
      }
      // Outputs are left out: they can be large, and their files are stored now.
      const time = new Date().toISOString();
      job.finishing = { stored, result: { status: result.status, meta: result.meta }, at: time };
      await this.state.storage.put(STATE_KEY, { ...job, pollInFlight: true });
      const settled = await this.env.DB.prepare(
        "UPDATE generation_jobs SET status = 'succeeded', r2_key = ?, output_keys = ?, thumbnail_key = ?, progress = 100, finished_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status IN ('queued','running')",
      )
        .bind(
          stored.primary,
          JSON.stringify(stored.keys),
          stored.thumbnail,
          time,
          time,
          job.jobId,
          job.userId,
        )
        .run();
      if (!settled.meta.changes) {
        // A cancel or another ending won. The result is not published, so
        // nothing may keep its files.
        await this.discardUnadmitted();
        return;
      }
    } catch (error) {
      console.error(`Job ${job.jobId} store failed`);
      if (await this.fail(job, "Could not store the generated files")) await this.discardUnadmitted();
      return;
    }
    await this.finishDelivery(job, true);
  }

  /**
   * The row says "succeeded"; put the result in the scene, then charge. After an
   * interruption this runs again, and a result that had arrived is left as it is.
   * A scene that does not answer means another try, and one in Recently deleted
   * is waited for until it is restored or gone. A result that cannot be
   * placed fails the job, and its files go: nobody pays for it or keeps it. But
   * once the person was told, the job and its files stay as they were told, until
   * a week of failed tries has passed and the credits go back.
   *
   * A release before `finishing` existed can leave a job without it. That job
   * did succeed, so it is never failed here: a kind with nothing to deliver is
   * over, and any other is delivered from its stored files.
   */
  private async finishDelivery(job: JobState, first = false): Promise<void> {
    const adapter = findAdapter(job.kind, job.provider);
    const told = job.redeliveries === MAX_REDELIVERIES;
    if (job.returning) {
      if (await this.returnUnplaced(job)) return;
      // It arrived after all, its scene was deleted, or an admin settled it.
      job.returning = false;
    }
    try {
      let delivery = job.finishing ?? null;
      if (!first && adapter?.finish)
        delivery = !delivery ? await this.earlierDelivery(job) : (await this.arrived(job, delivery.stored.primary)) ? null : delivery;
      if (delivery) await adapter?.finish?.(this.env, job, delivery.stored, delivery.result);
      if (told) await this.setNotPlaced(job, null);
    } catch (error) {
      console.error(`Job ${job.jobId} delivery failed`);
      await this.countFailedPlacing(job);
      if (!told && error instanceof SceneRemoved && (await this.sceneExists(job))) {
        await this.state.storage.setAlarm(Date.now() + DELETED_SCENE_DELAY);
        return;
      }
      if (!job.finishing || told || error instanceof SceneUnavailable) return this.redeliverLater(job);
      // With the database away this throws too. The job is kept, and is tried again.
      const reason = error instanceof ResultUnwanted ? error.message : "Could not store the generated files";
      if (await this.fail(job, reason, { settledHere: true })) await this.discardUnadmitted();
      return;
    }
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    await notifyJob(this.env, job.jobId);
    await this.notify(job, "succeeded", 100);
    await settleJobCredits(this.env, job.userId, job.jobId, { delivered: true });
  }

  /**
   * Whether the scene, its history or a take already names the file. It was
   * delivered then, and doing it again would overwrite what the person changed or
   * undid since. Asked of the database, which also knows a scene in Recently deleted.
   */
  private async arrived(job: JobState, key: string | null): Promise<boolean> {
    if (!job.sceneId || !job.objectId || !key) return false;
    return !!(await this.env.DB.prepare(
      `SELECT 1 FROM scenes s WHERE s.id = ?1 AND s.user_id = ?2 AND (instr(s.graph, ?3)
         OR EXISTS (SELECT 1 FROM scene_operations o WHERE o.scene_id = s.id AND instr(o.entry, ?3))
         OR EXISTS (SELECT 1 FROM takes t WHERE t.scene_id = s.id AND instr(t.snapshot, ?3)))`,
    )
      .bind(job.sceneId, job.userId, JSON.stringify(key))
      .first());
  }

  /** True for a scene in Recently deleted too, until it is deleted for good. */
  private async sceneExists(job: JobState): Promise<boolean> {
    return !!(await this.env.DB.prepare("SELECT 1 FROM scenes WHERE id = ? AND user_id = ?").bind(job.sceneId, job.userId).first());
  }

  /** What an earlier release stored but did not record as undelivered. Null when it was delivered. */
  private async earlierDelivery(job: JobState): Promise<Delivery | null> {
    if (!job.sceneId || !job.objectId) return null;
    const row = await this.env.DB.prepare(
      "SELECT g.r2_key, g.output_keys, g.thumbnail_key FROM generation_jobs g JOIN scenes s ON s.id = g.scene_id AND s.user_id = g.user_id WHERE g.id = ? AND g.user_id = ?",
    )
      .bind(job.jobId, job.userId)
      .first<{ r2_key: string | null; output_keys: string; thumbnail_key: string | null }>();
    if (!row) throw new ResultUnwanted("The scene was removed before this was finished");
    if (!row.r2_key || (await this.arrived(job, row.r2_key))) return null;
    const stored: StoredOutputs = { keys: JSON.parse(row.output_keys), byRole: {}, primary: row.r2_key, thumbnail: row.thumbnail_key, bytes: {} };
    for (const key of stored.keys) {
      const file = await this.env.BUCKET.head(key);
      if (!file) throw new Error("A stored file is missing");
      stored.bytes[key] = file.size;
      // succeed() names files {role or format}.{format}, some behind the job's id.
      stored.byRole[key.split("/").pop()!.replace(`${job.jobId}.`, "").split(".")[0]] = key;
    }
    // No meta: the provider's own scale and ground height were not stored.
    return { stored, result: { status: "succeeded" } };
  }

  /** Time the scene spends in Recently deleted is not counted: it can still be restored. */
  private async countFailedPlacing(job: JobState): Promise<void> {
    const row = await this.env.DB.prepare(`SELECT ${liveJob("g")} AS live FROM generation_jobs g WHERE g.id = ? AND g.user_id = ?`)
      .bind(job.jobId, job.userId)
      .first<{ live: number }>()
      .catch(() => null);
    // The database did not answer, so where the scene is is not known.
    if (!row) return;
    const time = Date.now();
    if (!row.live) job.waitingSince ??= time;
    else {
      if (job.notPlacedSince !== undefined && job.waitingSince !== undefined) job.notPlacedSince += time - job.waitingSince;
      job.waitingSince = undefined;
      job.notPlacedSince ??= time;
    }
    await this.state.storage.put(STATE_KEY, job);
  }

  /** Give the credits back and remove the files. False when that may not be done any more. */
  private async returnUnplaced(job: JobState): Promise<boolean> {
    try {
      const row = await this.env.DB.prepare("SELECT r2_key, output_keys, thumbnail_key FROM generation_jobs WHERE id = ? AND user_id = ?")
        .bind(job.jobId, job.userId)
        .first<{ r2_key: string | null; output_keys: string; thumbnail_key: string | null }>();
      if (!row) return false;
      // Kept before the row forgets them, so an interruption still removes them.
      // Files the row still names are never removed.
      const keys = [row.r2_key, row.thumbnail_key, ...(JSON.parse(row.output_keys) as string[])].filter((key): key is string => !!key);
      const owed = await this.state.storage.get<UnadmittedOutputs>(UNADMITTED_KEY);
      await this.state.storage.put(UNADMITTED_KEY, {
        jobId: job.jobId, userId: job.userId, keys: [...new Set([...(owed?.keys ?? []), ...keys])], attempts: 0,
      } satisfies UnadmittedOutputs);
      if (!(await returnJobCredits(this.env, job.userId, job.jobId, RETURNED))) return false;
    } catch {
      // The answer may be lost. The next alarm finds the job failed, or asks again.
      console.error(`Return of the credits of job ${job.jobId} deferred`);
      await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
      return true;
    }
    console.error(`Job ${job.jobId} could not be put in the scene for 7 days; its credits were returned`);
    await this.endJob();
    await notifyJob(this.env, job.jobId);
    await this.notify(job, "failed", 100, RETURNED);
    await findAdapter(job.kind, job.provider)
      ?.failed?.(this.env, job, RETURNED)
      .catch(() => console.error(`Job ${job.jobId} scene update failed`));
    await this.discardUnadmitted();
    return true;
  }

  /**
   * Try again, or keep the record (readable on /status) and say why on the row,
   * which stays succeeded. The credit sweep arms the alarm again each hour, so
   * a later try can still deliver; the person is told once. After a week of
   * failed tries the credits go back, one ENQUEUE_DELAY after the last try, so
   * that a write whose answer was lost has arrived or never will.
   */
  private async redeliverLater(job: JobState): Promise<void> {
    const redeliveries = (job.redeliveries ?? 0) + 1;
    if (redeliveries > MAX_REDELIVERIES) {
      const at = returnTime(job);
      if (at === null || Date.now() < at || !(await canReturnCredits(this.env, job.userId, job.jobId))) return;
      await this.state.storage.put(STATE_KEY, { ...job, returning: true });
      await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
      return;
    }
    // Giving up without the reason on the row would read as delivered.
    const told = redeliveries === MAX_REDELIVERIES && await this.setNotPlaced(job, NOT_PLACED).then(() => true, () => false);
    if (!told) {
      await this.state.storage.put(STATE_KEY, { ...job, redeliveries: Math.min(redeliveries, MAX_REDELIVERIES - 1) });
      await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
      return;
    }
    console.error(`Job ${job.jobId} succeeded, but its result is not in the scene; its files are kept`);
    // A world would show as generating for ever.
    await findAdapter(job.kind, job.provider)
      ?.failed?.(this.env, job, NOT_PLACED)
      .catch(() => console.error(`Job ${job.jobId} scene update failed`));
    await this.notify(job, "succeeded", 100, NOT_PLACED);
    await this.state.storage.put(STATE_KEY, { ...job, redeliveries });
  }

  /** Why a succeeded job is not in the scene, or null once it is. */
  private async setNotPlaced(job: JobState, error: string | null) {
    await this.env.DB.prepare(
      "UPDATE generation_jobs SET error = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'succeeded'",
    )
      .bind(error, new Date().toISOString(), job.jobId, job.userId)
      .run();
  }

  /** Returns false when the job turned out to have succeeded, and is kept to finish its delivery. */
  private async fail(
    job: JobState,
    message: string,
    { settledHere = false, reconciliation = false } = {},
  ): Promise<boolean> {
    const time = new Date().toISOString();
    // A job that is not charged leaves no file to take.
    const failed = await this.env.DB.prepare(
      "UPDATE generation_jobs SET status = 'failed', status_reason = ?, error = ?, finished_at = ?, updated_at = ?, r2_key = NULL, output_keys = '[]', thumbnail_key = NULL WHERE id = ? AND user_id = ? AND status IN " +
        (settledHere
          ? "('queued','running','succeeded')"
          : "('queued','running')"),
    )
      .bind(reconciliation ? PROVIDER_OUTCOME_UNKNOWN : null, message, time, time, job.jobId, job.userId)
      .run();
    if (!failed.meta.changes && job.finishing) {
      // The row may have been saved as "succeeded" with the answer lost. The
      // alarm then finishes the delivery; forgetting it would charge for nothing.
      const row = await this.env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ? AND user_id = ?")
        .bind(job.jobId, job.userId)
        .first<{ status: string }>();
      if (row?.status === "succeeded") {
        await this.state.storage.setAlarm(Date.now() + ENQUEUE_DELAY);
        return false;
      }
    }
    await this.endJob();
    if (!failed.meta.changes) return true;
    await notifyJob(this.env, job.jobId);
    await this.notify(job, "failed", job.progress ?? 0, message);
    const adapter = findAdapter(job.kind, job.provider);
    await adapter
      ?.failed?.(this.env, job, message)
      .catch((e) => console.error(`Job ${job.jobId} failure hook failed:`, e));
    await settleJobCredits(this.env, job.userId, job.jobId);
    return true;
  }

  /** Tell the owner's open pages and the editors of the job's scene; never fails the job. */
  private async notify(
    job: JobState,
    status: string,
    progress: number,
    error?: string,
  ) {
    await publishChange(this.env, job.userId, { topic: "job", id: job.jobId, status, progress, sceneId: job.sceneId });
    if (!job.sceneId) return;
    try {
      await this.env.SCENE_GRAPH.get(
        this.env.SCENE_GRAPH.idFromName(job.sceneId),
      ).fetch("https://scene/notify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Scene-Id": job.sceneId,
          "X-User-Id": job.userId,
        },
        body: JSON.stringify({
          type: "job",
          jobId: job.jobId,
          objectId: job.objectId,
          kind: job.kind,
          status,
          progress,
          ...(error ? { error } : {}),
        }),
      });
    } catch (e) {
      console.error(`Job ${job.jobId} scene notify failed:`, e);
    }
  }
}
