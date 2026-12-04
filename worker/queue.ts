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
import { handleExportMessage, type ExportMessage } from "./services/export/handler";

export interface GenerationMessage {
  jobId: string;
  userId: string;
  prompt: string;
  imageUrl?: string;
}

/**
 * Every body on the generation queue. A body without `kind` is a generation
 * message, exactly as before; export messages (#20) carry kind 'export'. Dress
 * (#9) owns the eventual discriminated union and adapter dispatch; this is the
 * minimal dispatch until it lands.
 */
export type QueueBody = GenerationMessage | ExportMessage;

export async function handleQueueBatch(
  batch: MessageBatch<QueueBody>,
  env: Env,
): Promise<void> {
  const generation: Message<GenerationMessage>[] = [];
  for (const message of batch.messages) {
    const body = message.body;
    if ("kind" in body && body.kind === "export") {
      try {
        const outcome = await handleExportMessage(body, env);
        // The final message waits for the file messages; when retries run out
        // the last file message settles the package itself.
        if (outcome === "retry" && message.attempts < 3)
          message.retry({ delaySeconds: 5 * message.attempts });
        else message.ack();
      } catch (error) {
        console.error(`Export message failed for ${body.packageId}:`, error);
        if (message.attempts < 3) message.retry({ delaySeconds: 10 * message.attempts });
        else message.ack();
      }
    } else generation.push(message as Message<GenerationMessage>);
  }
  if (generation.length)
    await handleGenerationBatch({ ...batch, messages: generation } as MessageBatch<GenerationMessage>, env);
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

  await env.DB.prepare(
    "UPDATE generation_jobs SET status = 'running', provider = 'meshy', provider_job_id = ?, updated_at = ? WHERE id = ?",
  )
    .bind(providerTaskId, new Date().toISOString(), job.jobId)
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
