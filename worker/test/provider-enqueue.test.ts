import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { registerUser, resetDatabase } from "./helpers";
import { insertJob } from "../services/jobs";
import { registerAdapter, type TaskState } from "../services/adapters";
import { startJob, type GenerationMessage } from "../queue";
let userId: string;
let restore: () => void;
let messages: GenerationMessage[];
let start: Mock<() => Promise<TaskState>>;
const request = () => ({
  kind: "prompt" as const,
  provider: "tripo" as const,
  userId,
  prompt: "Local mock only",
});
const stub = (jobId: string) =>
  env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId));
beforeEach(async () => {
  await resetDatabase();
  userId = (await registerUser("enqueue@example.test")).id;
  messages = [];
  env.TRIPO_API_KEY = "mock";
  start = vi.fn(async () => ({
    taskId: "remote",
    stage: "model",
    quality: null,
  }));
  restore = registerAdapter({
    kind: "prompt",
    provider: "tripo",
    secret: "TRIPO_API_KEY",
    start,
    poll: async () => ({ status: "running", progress: 0 }),
  });
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    messages.push(body as GenerationMessage);
    return undefined as never;
  });
});
afterEach(() => {
  restore();
  delete env.TRIPO_API_KEY;
  vi.restoreAllMocks();
});
it("recovers a queued row after enqueue interruption and submits duplicate deliveries only once", async () => {
  const job = await insertJob(env, { userId, request: request() });
  const original = messages[0];
  messages = [];
  expect(await runDurableObjectAlarm(stub(job.id))).toBe(true);
  expect(messages).toEqual([original]);
  await Promise.all([startJob(original, env), startJob(messages[0], env)]);
  expect(start).toHaveBeenCalledOnce();
});
it("retains a durable queued job after the immediate Queue send fails", async () => {
  vi.mocked(env.GENERATION_QUEUE.send).mockRejectedValueOnce(
    new Error("Interrupted queue acknowledgement"),
  );
  const job = await insertJob(env, { userId, request: request() });
  expect(job.status).toBe("queued");
  expect(start).not.toHaveBeenCalled();
  expect(await runDurableObjectAlarm(stub(job.id))).toBe(true);
  expect(messages).toHaveLength(1);
  await startJob(messages[0], env);
  expect(start).toHaveBeenCalledOnce();
});
it("claims duplicate deliveries before reading the same large reference input again", async () => {
  const job = await insertJob(env, { userId, request: request() });
  const referenceKey = `users/${userId}/reference.png`;
  await env.BUCKET.put(referenceKey, new Uint8Array([1, 2, 3]));
  const originalGet = env.BUCKET.get.bind(env.BUCKET);
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((resolve) => (entered = resolve)),
    wait = new Promise<void>((resolve) => (release = resolve));
  let reads = 0;
  const get = vi
    .spyOn(env.BUCKET, "get")
    .mockImplementation(async (...args) => {
      const result = await originalGet(...args);
      if (++reads === 1) {
        entered();
        await wait;
      } else release();
      return result;
    });
  const message = { ...messages[0], jobId: job.id, referenceKey };
  const first = startJob(message, env);
  await ready;
  const second = startJob(message, env).then((result) => {
    release();
    return result;
  });
  await Promise.all([first, second]);
  expect(get).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledOnce();
});
it("bounds abandoned pre-insert registrations without retaining full requests", async () => {
  const jobId = crypto.randomUUID();
  expect(
    (
      await stub(jobId).fetch("https://do/enqueue", {
        method: "POST",
        body: JSON.stringify({ jobId, userId }),
      })
    ).status,
  ).toBe(200);
  await runInDurableObject(stub(jobId), async (_instance, state) => {
    expect(await state.storage.get("enqueue")).toEqual({
      jobId,
      userId,
      attempts: 0,
      missing: 0,
    });
  });
  for (let i = 0; i < 5; i++)
    expect(await runDurableObjectAlarm(stub(jobId))).toBe(true);
  expect(await runDurableObjectAlarm(stub(jobId))).toBe(false);
  expect(messages).toHaveLength(0);
  expect(start).not.toHaveBeenCalled();
});
it("stops enqueue recovery for cancelled or deleted rows", async () => {
  for (const deleted of [false, true]) {
    const job = await insertJob(env, { userId, request: request() });
    await env.DB.prepare(
      deleted
        ? "DELETE FROM generation_jobs WHERE id = ?"
        : "UPDATE generation_jobs SET status = 'failed', error = 'Cancelled' WHERE id = ?",
    )
      .bind(job.id)
      .run();
    const count = messages.length;
    await runDurableObjectAlarm(stub(job.id));
    expect(messages).toHaveLength(count);
  }
  expect(start).not.toHaveBeenCalled();
});
it("retains a next alarm across repeated Queue errors and ends a bounded recovery budget", async () => {
  const job = await insertJob(env, { userId, request: request() });
  vi.mocked(env.GENERATION_QUEUE.send).mockRejectedValue(
    new Error("Queue unavailable"),
  );
  for (let i = 0; i < 7; i++)
    expect(await runDurableObjectAlarm(stub(job.id))).toBe(true);
  await runInDurableObject(stub(job.id), async (_instance, state) => {
    const pending = await state.storage.get<Record<string, unknown>>("enqueue");
    await state.storage.put("enqueue", { ...pending, attempts: 240 });
  });
  await runDurableObjectAlarm(stub(job.id));
  expect(
    await env.DB.prepare(
      "SELECT status,error FROM generation_jobs WHERE id = ?",
    )
      .bind(job.id)
      .first(),
  ).toMatchObject({
    status: "failed",
    error: expect.stringMatching(/recovery budget/),
  });
  expect(await runDurableObjectAlarm(stub(job.id))).toBe(false);
  expect(start).not.toHaveBeenCalled();
});
it("does not requeue an unknown running submission", async () => {
  const job = await insertJob(env, { userId, request: request() });
  start.mockRejectedValue(new Error("Lost paid response"));
  await expect(startJob(messages[0], env)).rejects.toThrow(/unknown/);
  const count = messages.length;
  await runDurableObjectAlarm(stub(job.id));
  expect(messages).toHaveLength(count);
  expect(start).toHaveBeenCalledOnce();
});
it("releases a claim after local input preparation fails without calling the provider", async () => {
  const job = await insertJob(env, { userId, request: request() });
  const referenceKey = `users/${userId}/missing.png`;
  const message = { ...messages[0], referenceKey };
  await expect(startJob(message, env)).rejects.toThrow(/not found/);
  expect(start).not.toHaveBeenCalled();
  expect(
    await env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?")
      .bind(job.id)
      .first(),
  ).toEqual({ status: "queued" });
  await env.BUCKET.put(referenceKey, new Uint8Array([1]));
  expect(await startJob(message, env)).toBe("started");
  expect(start).toHaveBeenCalledOnce();
});
it("does not submit when cancellation wins during reference buffering", async () => {
  const job = await insertJob(env, { userId, request: request() });
  const referenceKey = `users/${userId}/reference.png`;
  await env.BUCKET.put(referenceKey, new Uint8Array([1]));
  const originalGet = env.BUCKET.get.bind(env.BUCKET);
  vi.spyOn(env.BUCKET, "get").mockImplementation(async (...args) => {
    await env.DB.prepare(
      "UPDATE generation_jobs SET status = 'failed',error = 'Cancelled' WHERE id = ?",
    )
      .bind(job.id)
      .run();
    return originalGet(...args);
  });
  const message = { ...messages[0], referenceKey };
  expect(await startJob(message, env)).toBe("skipped");
  expect(start).not.toHaveBeenCalled();
});

it("refuses implicit and mismatched destinations with legacy credentials present", async () => {
  const savedKey = env.MESHY_API_KEY;
  env.MESHY_API_KEY = "synthetic-legacy-key";
  const meshyStart = vi.fn(async () => ({ taskId: "unexpected", stage: "model", quality: null }));
  const restoreMeshy = registerAdapter({
    kind: "prompt",
    provider: "meshy",
    secret: "MESHY_API_KEY",
    start: meshyStart,
    poll: async () => ({ status: "running", progress: 0 }),
  });
  try {
    await expect(insertJob(env, { userId, request: { ...request(), provider: undefined } }))
      .rejects.toThrow("Generation requires an explicit provider");
    expect(messages).toHaveLength(0);
    const job = await insertJob(env, { userId, request: request() });
    const [message] = messages;
    expect(await startJob({ ...request(), provider: undefined, jobId: job.id }, env)).toBe("skipped");
    expect(await startJob({ ...request(), provider: "meshy", jobId: job.id }, env)).toBe("skipped");
    expect(meshyStart).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(await startJob(message, env)).toBe("started");
    expect(start).toHaveBeenCalledOnce();
  } finally {
    env.MESHY_API_KEY = savedKey;
    restoreMeshy();
  }
});

it("does not reconstruct a missing stored provider during durable enqueue recovery", async () => {
  const job = await insertJob(env, { userId, request: request() });
  await env.DB.prepare("UPDATE generation_jobs SET request_json = ? WHERE id = ?")
    .bind(JSON.stringify({ ...request(), provider: undefined }), job.id).run();
  messages = [];
  expect(await runDurableObjectAlarm(stub(job.id))).toBe(true);
  expect(messages).toHaveLength(0);
  expect(start).not.toHaveBeenCalled();
  expect(await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = ?")
    .bind(job.id).first()).toMatchObject({ status: "failed", error: "Stored generation request is invalid" });
});
