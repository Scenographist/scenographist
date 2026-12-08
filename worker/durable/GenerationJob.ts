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
import type { Env } from "../env";
import {
  adapterConfig,
  adapterProblem,
  contentTypes,
  findAdapter,
  type PollResult,
  type TaskState,
} from "../services/adapters";

export interface JobState extends TaskState {
  jobId: string;
  userId: string;
  kind: string;
  provider: string;
  sceneId: string | null;
  objectId: string | null;
  attempts: number;
  progress?: number;
}

const STATE_KEY = "job";

/** Backoff schedule in ms. Generation rarely finishes in under ~20s. */
const POLL_SCHEDULE = [15_000, 15_000, 20_000, 20_000, 30_000, 30_000, 45_000, 60_000];

/** Stop polling after 40 attempts (about 36 minutes on this schedule). */
const MAX_ATTEMPTS = 40;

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

    if (url.pathname === "/prepare" && request.method === "POST") {
      const job = (await request.json()) as Omit<JobState, "attempts">;
      await this.state.blockConcurrencyWhile(async () => {
        if (!await this.state.storage.get(STATE_KEY)) {
          await this.state.storage.put(STATE_KEY, { ...job, attempts: 0 });
          await this.state.storage.setAlarm(Date.now() + 5 * 60_000);
        }
      });
      return Response.json({ ok: true });
    }

    if (url.pathname === "/start" && request.method === "POST") {
      const job = (await request.json()) as Omit<JobState, "attempts">;
      await this.state.storage.put(STATE_KEY, { ...job, attempts: 0 });
      // First poll shortly after starting; nothing is ever ready immediately.
      await this.state.storage.setAlarm(Date.now() + POLL_SCHEDULE[0]);
      return Response.json({ ok: true });
    }

    // The row was already marked failed ("Cancelled") by the route.
    if (url.pathname === "/cancel" && request.method === "POST") {
      const job = await this.state.storage.get<JobState>(STATE_KEY);
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      const adapter = job ? findAdapter(job.kind, job.provider) : undefined;
      if (job?.taskId && adapter?.cancel && !adapterProblem(this.env, adapter))
        await adapter
          .cancel(this.env[adapter.secret] as string, job, adapterConfig(this.env, adapter))
          .catch((e) => console.error(`Job ${job.jobId} provider cancel failed:`, e));
      return Response.json({ ok: true });
    }

    if (url.pathname === "/status") {
      const job = await this.state.storage.get<JobState>(STATE_KEY);
      return Response.json({ job: job ?? null });
    }

    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const job = await this.state.storage.get<JobState>(STATE_KEY);
    if (!job) return;

    if (job.stage === "submitting") {
      const row = await this.env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(job.jobId).first<{ status: string }>();
      if (row && (row.status === "queued" || row.status === "running"))
        await this.fail(job, "Submission interrupted; inspect the GPU host before retrying");
      else { await this.state.storage.deleteAlarm(); await this.state.storage.deleteAll(); }
      return;
    }
    const adapter = findAdapter(job.kind, job.provider);
    const key = adapter && !adapterProblem(this.env, adapter) ? (this.env[adapter.secret] as string) : undefined;
    if (!adapter || !key) {
      await this.fail(job, "Generation is not configured for this provider");
      return;
    }

    let result: PollResult;
    try {
      result = await adapter.poll(key, job, adapterConfig(this.env, adapter));
    } catch (error) {
      // A transient provider error shouldn't kill the job; re-arm and try again
      // until the attempt budget runs out.
      console.error(`Job ${job.jobId} poll failed:`, error);
      await this.reschedule(job);
      return;
    }

    const active = await this.env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(job.jobId).first<{ status: string }>();
    if (active && active.status !== "queued" && active.status !== "running") {
      await this.state.storage.deleteAlarm();
      await this.state.storage.deleteAll();
      return;
    }
    if (result.status === "succeeded") {
      // A cancel that raced this poll: the row is no longer running.
      const row = await this.env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?")
        .bind(job.jobId)
        .first<{ status: string }>();
      if (row && row.status !== "running" && row.status !== "queued") {
        await this.state.storage.deleteAll();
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
        "UPDATE generation_jobs SET provider_job_id = ?, updated_at = ? WHERE id = ?",
      )
        .bind(job.taskId, new Date().toISOString(), job.jobId)
        .run();
    }
    const progress = Math.max(0, Math.min(99, Math.round(result.progress ?? 0)));
    if (progress !== job.progress) {
      job.progress = progress;
      await this.env.DB.prepare(
        "UPDATE generation_jobs SET progress = ?, updated_at = ? WHERE id = ?",
      )
        .bind(progress, new Date().toISOString(), job.jobId)
        .run();
      await this.notify(job, "running", progress);
    }
    await this.reschedule(job);
  }

  private async reschedule(job: JobState): Promise<void> {
    const row = await this.env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(job.jobId).first<{ status: string }>();
    if (row && row.status !== "running" && row.status !== "queued") {
      await this.state.storage.deleteAlarm(); await this.state.storage.deleteAll(); return;
    }
    const attempts = job.attempts + 1;

    if (attempts >= MAX_ATTEMPTS) {
      await this.fail(job, "Generation timed out");
      return;
    }

    await this.state.storage.put(STATE_KEY, { ...job, attempts });
    const delay = POLL_SCHEDULE[Math.min(attempts, POLL_SCHEDULE.length - 1)];
    await this.state.storage.setAlarm(Date.now() + delay);
  }

  /** Copy one provider file into R2 so it survives the provider's retention. */
  private async copy(url: string, key: string, format: string, job: JobState) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Download failed: ${response.status}`);
    // R2 needs a known length to stream; otherwise buffer the file.
    const body = response.headers.get("Content-Length")
      ? response.body
      : await response.arrayBuffer();
    const stored = await this.env.BUCKET.put(key, body, {
      httpMetadata: {
        contentType: contentTypes[format] ?? "application/octet-stream",
        cacheControl: "private, max-age=31536000, immutable",
      },
      customMetadata: { userId: job.userId, jobId: job.jobId, format },
    });
    return stored?.size ?? 0;
  }

  private async succeed(job: JobState, result: PollResult): Promise<void> {
    const adapter = findAdapter(job.kind, job.provider)!;
    const prefix =
      adapter.prefix?.({ userId: job.userId, jobId: job.jobId, objectId: job.objectId }) ??
      `users/${job.userId}/models/${job.jobId}`;
    const stored: StoredOutputs = {
      keys: [],
      byRole: {},
      primary: null,
      thumbnail: null,
      bytes: {},
    };
    try {
      for (const output of result.outputs ?? []) {
        const format = output.format.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
        const name = output.role ? `${output.role}.${format}` : format;
        const key = prefix.endsWith("/") ? `${prefix}${name}` : `${prefix}.${name}`;
        if (output.storedKey) {
          // Uploaded by a self-hosted worker through a signed URL (#31): it
          // must sit under this job's own prefix and exist.
          if (!prefix.endsWith("/") || !output.storedKey.startsWith(prefix) || output.storedKey.includes(".."))
            throw new Error(`Output ${output.storedKey} is outside the job's folder`);
          const head = await this.env.BUCKET.head(output.storedKey);
          if (!head) throw new Error(`Output ${output.storedKey} was not uploaded`);
          if (stored.keys.includes(output.storedKey)) continue;
          stored.bytes[output.storedKey] = head.size;
          stored.keys.push(output.storedKey);
          if (output.role) stored.byRole[output.role] = output.storedKey;
          continue;
        }
        if (stored.keys.includes(key)) continue;
        if (output.body !== undefined) {
          const put = await this.env.BUCKET.put(key, output.body, {
            httpMetadata: { contentType: contentTypes[format] ?? "application/octet-stream" },
            customMetadata: { userId: job.userId, jobId: job.jobId, format },
          });
          stored.bytes[key] = put?.size ?? output.body.length;
        } else stored.bytes[key] = await this.copy(output.url, key, format, job);
        stored.keys.push(key);
        stored.byRole[output.role ?? format] = key;
      }
      if (!stored.keys.length) {
        await this.fail(job, "Generation returned no files");
        return;
      }
      stored.primary = stored.byRole.layout ?? stored.byRole.glb ?? stored.byRole.splat ?? stored.keys[0];
      if (result.thumbnailUrl) {
        try {
          const thumb = prefix.endsWith("/") ? `${prefix}thumbnail.png` : `${prefix}-thumbnail.png`;
          await this.copy(result.thumbnailUrl, thumb, "png", job);
          stored.thumbnail = thumb;
        } catch (error) {
          console.error(`Job ${job.jobId} thumbnail copy failed:`, error);
        }
      }
      const time = new Date().toISOString();
      const settled = await this.env.DB.prepare(
        "UPDATE generation_jobs SET status = 'succeeded', r2_key = ?, output_keys = ?, thumbnail_key = ?, progress = 100, finished_at = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running')",
      )
        .bind(
          stored.primary,
          JSON.stringify(stored.keys),
          stored.thumbnail,
          time,
          time,
          job.jobId,
        )
        .run();
      if (!settled.meta.changes) { await this.state.storage.deleteAlarm(); await this.state.storage.deleteAll(); return; }
      await adapter.finish?.(this.env, job, stored, result);
      await this.state.storage.deleteAll();
      await this.notify(job, "succeeded", 100);
    } catch (error) {
      console.error(`Job ${job.jobId} store failed:`, error);
      await this.fail(job, "Could not store the generated files");
    }
  }

  private async fail(job: JobState, message: string): Promise<void> {
    const time = new Date().toISOString();
    const failed = await this.env.DB.prepare(
      "UPDATE generation_jobs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE id = ?" + (job.provider === "sam3d" ? " AND status IN ('queued','running')" : ""),
    )
      .bind(message, time, time, job.jobId)
      .run();
    await this.state.storage.deleteAll();
    if (job.provider === "sam3d" && !failed.meta.changes) return;
    await this.notify(job, "failed", job.progress ?? 0, message);
    const adapter = findAdapter(job.kind, job.provider);
    await adapter?.failed?.(this.env, job, message).catch((e) =>
      console.error(`Job ${job.jobId} failure hook failed:`, e),
    );
  }

  /** Tell open editors of the job's scene; never fails the job. */
  private async notify(job: JobState, status: string, progress: number, error?: string) {
    if (!job.sceneId) return;
    try {
      await this.env.SCENE_GRAPH.get(this.env.SCENE_GRAPH.idFromName(job.sceneId)).fetch(
        "https://scene/notify",
        {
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
        },
      );
    } catch (e) {
      console.error(`Job ${job.jobId} scene notify failed:`, e);
    }
  }
}
