/**
 * Per-job coordinator for 3D generation.
 *
 * A 3D task takes minutes, which is far longer than a request or a queue
 * consumer invocation should live. This object owns the polling loop instead:
 * an alarm re-arms itself with backoff until the provider reports a terminal
 * state, then writes the finished model to R2 and marks the job in D1.
 *
 * One object per job (named by job id), so two pollers for the same job cannot
 * run concurrently.
 */
import type { Env } from "../env";
import { getTextTo3DTask, getImageTo3DTask, type MeshyTask } from "../services/meshy";

interface JobState {
  jobId: string;
  userId: string;
  providerTaskId: string;
  kind: "text" | "image";
  attempts: number;
}

const STATE_KEY = "job";

/** Backoff schedule in ms. Generation rarely finishes in under ~20s. */
const POLL_SCHEDULE = [15_000, 15_000, 20_000, 20_000, 30_000, 30_000, 45_000, 60_000];

/** Stop polling after roughly 20 minutes rather than alarming forever. */
const MAX_ATTEMPTS = 40;

export class GenerationJob implements DurableObject {
  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/start" && request.method === "POST") {
      const job = (await request.json()) as Omit<JobState, "attempts">;
      await this.state.storage.put(STATE_KEY, { ...job, attempts: 0 });
      // First poll shortly after starting; nothing is ever ready immediately.
      await this.state.storage.setAlarm(Date.now() + POLL_SCHEDULE[0]);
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

    const apiKey = this.env.MESHY_API_KEY;
    if (!apiKey) {
      await this.fail(job, "3D generation is not configured");
      return;
    }

    let task: MeshyTask;
    try {
      task =
        job.kind === "text"
          ? await getTextTo3DTask(apiKey, job.providerTaskId)
          : await getImageTo3DTask(apiKey, job.providerTaskId);
    } catch (error) {
      // A transient provider error shouldn't kill the job; re-arm and try again
      // until the attempt budget runs out.
      console.error(`Job ${job.jobId} poll failed:`, error);
      await this.reschedule(job);
      return;
    }

    if (task.status === "SUCCEEDED") {
      await this.succeed(job, task);
      return;
    }

    if (task.status === "FAILED" || task.status === "CANCELED") {
      await this.fail(job, task.task_error?.message ?? "3D generation failed");
      return;
    }

    await this.reschedule(job);
  }

  private async reschedule(job: JobState): Promise<void> {
    const attempts = job.attempts + 1;

    if (attempts >= MAX_ATTEMPTS) {
      await this.fail(job, "3D generation timed out");
      return;
    }

    await this.state.storage.put(STATE_KEY, { ...job, attempts });
    const delay = POLL_SCHEDULE[Math.min(attempts, POLL_SCHEDULE.length - 1)];
    await this.state.storage.setAlarm(Date.now() + delay);
  }

  /** Copy the finished model into R2 so it survives the provider's retention. */
  private async succeed(job: JobState, task: MeshyTask): Promise<void> {
    const modelUrl = task.model_urls?.glb ?? task.model_urls?.obj;
    if (!modelUrl) {
      await this.fail(job, "3D generation returned no model");
      return;
    }

    try {
      const response = await fetch(modelUrl);
      if (!response.ok) throw new Error(`Model download failed: ${response.status}`);

      const key = `users/${job.userId}/models/${job.jobId}.glb`;
      await this.env.BUCKET.put(key, response.body, {
        httpMetadata: {
          contentType: "model/gltf-binary",
          cacheControl: "public, max-age=31536000, immutable",
        },
        customMetadata: { userId: job.userId, jobId: job.jobId },
      });

      await this.env.DB.prepare(
        "UPDATE generation_jobs SET status = 'succeeded', r2_key = ?, updated_at = ? WHERE id = ?",
      )
        .bind(key, new Date().toISOString(), job.jobId)
        .run();

      await this.state.storage.deleteAll();
    } catch (error) {
      console.error(`Job ${job.jobId} store failed:`, error);
      await this.fail(job, "Could not store the generated model");
    }
  }

  private async fail(job: JobState, message: string): Promise<void> {
    await this.env.DB.prepare(
      "UPDATE generation_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
    )
      .bind(message, new Date().toISOString(), job.jobId)
      .run();
    await this.state.storage.deleteAll();
  }
}
