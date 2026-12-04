/**
 * Queue consumer for 3D generation.
 *
 * The consumer's only job is to hand the work to the provider and then to the
 * Durable Object that polls it. Waiting for completion here would hold a
 * consumer invocation open for minutes; the DO's alarm loop is the right place
 * for that.
 */
import type { Env } from "./env";
import { createTextTo3DTask, createImageTo3DTask } from "./services/meshy";
import type { ProviderId } from "./services/providers";

export interface GenerationMessage {
  jobId: string;
  userId: string;
  prompt: string;
  imageUrl?: string;
}

export async function handleGenerationBatch(
  batch: MessageBatch<GenerationMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await startJob(message.body, env);
      message.ack();
    } catch (error) {
      console.error(`Failed to start job ${message.body.jobId}:`, error);

      // Give up after the configured retries rather than looping forever, and
      // record the failure so the client stops waiting on a job nothing is
      // working on.
      if (message.attempts >= 3) {
        await env.DB.prepare(
          "UPDATE generation_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
        )
          .bind("Could not start 3D generation", new Date().toISOString(), message.body.jobId)
          .run();
        message.ack();
      } else {
        message.retry({ delaySeconds: 10 * message.attempts });
      }
    }
  }
}

async function startJob(job: GenerationMessage, env: Env): Promise<void> {
  const apiKey = env.MESHY_API_KEY;
  if (!apiKey) throw new Error("MESHY_API_KEY is not configured");

  const kind = job.imageUrl ? "image" : "text";
  const providerTaskId = job.imageUrl
    ? await createImageTo3DTask(apiKey, { imageUrl: job.imageUrl })
    : await createTextTo3DTask(apiKey, { prompt: job.prompt });

  const provider: ProviderId = "meshy";
  await env.DB.prepare(
    "UPDATE generation_jobs SET status = 'running', provider = ?, provider_job_id = ?, updated_at = ? WHERE id = ?",
  )
    .bind(provider, providerTaskId, new Date().toISOString(), job.jobId)
    .run();

  // One object per job id, so a duplicate delivery cannot start a second poller.
  const stub = env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(job.jobId));
  await stub.fetch("https://do/start", {
    method: "POST",
    body: JSON.stringify({
      jobId: job.jobId,
      userId: job.userId,
      providerTaskId,
      kind,
    }),
  });
}
