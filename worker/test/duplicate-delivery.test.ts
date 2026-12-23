/**
 * #131: a queue message delivered more than once never starts a second
 * provider task. Concurrent duplicates are covered in provider-enqueue.test.ts;
 * these cover a duplicate inside one batch and redelivery after the job has
 * already moved on (running, finished, failed, or stopped by #159: cancelled,
 * blocked, interrupted). Local mock adapter only.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { insertJob } from "../services/jobs";
import { registerAdapter, type TaskState } from "../services/adapters";
import { handleGenerationBatch, startJob, type GenerationMessage } from "../queue";

let userId: string;
let owner: TestUser;
let restore: () => void;
let sent: GenerationMessage[];
let start: Mock<() => Promise<TaskState>>;

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("duplicate@example.test");
  userId = owner.id;
  sent = [];
  env.TRIPO_API_KEY = "mock";
  start = vi.fn(async () => ({ taskId: "remote", stage: "model", quality: null }));
  restore = registerAdapter({
    kind: "prompt",
    provider: "tripo",
    secret: "TRIPO_API_KEY",
    start,
    poll: async () => ({ status: "running", progress: 0 }),
  });
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
});
afterEach(() => {
  restore();
  delete env.TRIPO_API_KEY;
  vi.restoreAllMocks();
});

const queued = async () => {
  const job = await insertJob(env, {
    userId,
    request: { kind: "prompt", provider: "tripo", userId, prompt: "Synthetic duplicate drill" },
  });
  return { job, message: sent[0] };
};

/** One delivery per body, as the Queues runtime hands them to the consumer. */
async function deliver(bodies: GenerationMessage[], attempts = 1) {
  const outcomes: string[] = [];
  await handleGenerationBatch(
    {
      queue: "test",
      messages: bodies.map((body, i) => ({
        id: `delivery-${i}`,
        timestamp: new Date(),
        body,
        attempts,
        ack: () => outcomes.push("ack"),
        retry: () => outcomes.push("retry"),
      })),
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<GenerationMessage>,
    env,
  );
  return outcomes;
}

const status = async (id: string) =>
  (await env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(id).first<{ status: string }>())?.status;

it("starts one provider task for the same message delivered twice in one batch", async () => {
  const { job, message } = await queued();
  expect(await deliver([message, structuredClone(message)])).toEqual(["ack", "ack"]);
  expect(start).toHaveBeenCalledOnce();
  expect(await status(job.id)).toBe("running");
});

it("does not start a second task when a message is redelivered after its job started", async () => {
  const { job, message } = await queued();
  await deliver([message]);
  // At-least-once delivery: the consumer's ack was lost and Queues retries.
  expect(await deliver([message], 2)).toEqual(["ack"]);
  expect(start).toHaveBeenCalledOnce();
  expect(await status(job.id)).toBe("running");
});

it.each(["succeeded", "failed"])("skips a redelivery once the job has %s", async (final) => {
  const { job, message } = await queued();
  await env.DB.prepare("UPDATE generation_jobs SET status = ? WHERE id = ?").bind(final, job.id).run();
  expect(await startJob(message, env)).toBe("skipped");
  expect(await deliver([message], 3)).toEqual(["ack"]);
  expect(start).not.toHaveBeenCalled();
  expect(await status(job.id)).toBe(final);
});

// #159 stopped statuses: a message still in the queue (or redelivered) for a
// job that was stopped must not start the paid provider task.
it.each(["cancelled", "blocked", "interrupted"])("skips a delivery once the job is %s", async (stopped) => {
  const { job, message } = await queued();
  await env.DB.prepare("UPDATE generation_jobs SET status = ? WHERE id = ?").bind(stopped, job.id).run();
  expect(await startJob(message, env)).toBe("skipped");
  expect(await deliver([message, structuredClone(message)], 2)).toEqual(["ack", "ack"]);
  expect(start).not.toHaveBeenCalled();
  expect(await status(job.id)).toBe(stopped);
});

it("does not start a task when the owner cancelled through the API before the message arrived", async () => {
  const { job, message } = await queued();
  const res = await requestAs(owner, `/api/jobs/${job.id}/cancel`, { method: "POST" });
  expect(res.status).toBeLessThan(300);
  expect(await status(job.id)).toBe("cancelled");
  // First delivery, then an at-least-once redelivery of the same message.
  expect(await deliver([message])).toEqual(["ack"]);
  expect(await deliver([message], 2)).toEqual(["ack"]);
  expect(start).not.toHaveBeenCalled();
  expect(await status(job.id)).toBe("cancelled");
});

it("does not start a task for a message whose owner and job were removed", async () => {
  const { job, message } = await queued();
  await env.DB.prepare("DELETE FROM generation_jobs WHERE id = ?").bind(job.id).run();
  expect(await deliver([message])).toEqual(["ack"]);
  expect(start).not.toHaveBeenCalled();
});
