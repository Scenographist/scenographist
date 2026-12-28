import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerUser, resetDatabase } from "./helpers";
import { insertJob, retryJob } from "../services/jobs";
import { registerAdapter } from "../services/adapters";
import { overrideProvider } from "../services/providers";
import { startJob, RUNNING_CAP, type GenerationMessage, type GenerationRequest } from "../queue";
import { handleGenerationBatch } from "../queue";
import { SubmissionBusy } from "../lib/providerHttp";

let userId: string;
const restores: (() => void)[] = [];
beforeEach(async () => {
  await resetDatabase();
  userId = (await registerUser("resilience@example.test")).id;
});
afterEach(() => {
  restores
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
async function setup(
  start = vi.fn(async () => ({
    taskId: "remote",
    stage: "model",
    quality: null,
  })),
) {
  restores.push(
    registerAdapter({
      kind: "prompt",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      start,
      poll: async () => ({ status: "running", progress: 5 }),
    }),
  );
  const previous = env.TRIPO_API_KEY;
  env.TRIPO_API_KEY = "mock-only";
  restores.push(() => {
    env.TRIPO_API_KEY = previous;
  });
  const messages: GenerationMessage[] = [];
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    messages.push(body as GenerationMessage);
    return undefined as never;
  });
  await insertJob(env, {
    userId,
    request: {
      kind: "prompt",
      provider: "tripo",
      userId,
      prompt: "Authored mock",
    },
  });
  return { message: messages[0], start };
}
it("claims concurrent duplicate non-host queue deliveries before submitting", async () => {
  const entered = deferred(),
    again = deferred(),
    release = deferred();
  const start = vi.fn(async () => {
    if (start.mock.calls.length === 1) entered.resolve();
    else again.resolve();
    await release.promise;
    return { taskId: "remote", stage: "model", quality: null };
  });
  const { message } = await setup(start);
  const first = startJob(message, env);
  await entered.promise;
  const second = startJob(message, env);
  await Promise.race([second, again.promise]);
  release.resolve();
  expect((await Promise.all([first, second])).sort()).toEqual([
    "skipped",
    "started",
  ]);
  expect(start).toHaveBeenCalledTimes(1);
});
it("enforces the per-user running cap atomically across concurrent queue consumers", async () => {
  const release = deferred(),
    arrived = deferred();
  let count = 0,
    total = 0;
  const visit = () => {
    if (++count === total) arrived.resolve();
  };
  const start = vi.fn(async () => {
    visit();
    await release.promise;
    return { taskId: crypto.randomUUID(), stage: "model", quality: null };
  });
  const { message } = await setup(start);
  const messages = [message];
  for (let i = 0; i < RUNNING_CAP + 2; i++) {
    const row = await insertJob(env, {
      userId,
      request: { kind: "prompt", provider: "tripo", userId, prompt: "Mock" },
    });
    messages.push({ ...message, jobId: row.id });
  }
  total = messages.length;
  const pending = messages.map((m) =>
    startJob(m, env).then((outcome) => {
      if (outcome !== "started") visit();
      return outcome;
    }),
  );
  await arrived.promise;
  release.resolve();
  const outcomes = await Promise.all(pending);
  expect(outcomes.filter((x) => x === "started")).toHaveLength(RUNNING_CAP);
  expect(start).toHaveBeenCalledTimes(RUNNING_CAP);
});
it("rechecks a revoked provider gate after enqueue and before a paid submission", async () => {
  const { message, start } = await setup();
  restores.push(
    overrideProvider("tripo", {
      termsStatus: "blocked",
      checkedOn: "2026-12-08",
      doc: "Mock revoked terms",
    }),
  );
  await expect(startJob(message, env)).rejects.toThrow(/blocked/);
  expect(start).not.toHaveBeenCalled();
});
it("stops a deleted job before polling a provider or rearming an alarm", async () => {
  const { message } = await setup();
  await startJob(message, env);
  const poll = vi.fn(async () => ({ status: "running" as const, progress: 5 }));
  restores.push(
    registerAdapter({
      kind: "prompt",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      start: vi.fn(),
      poll,
    }),
  );
  await env.DB.prepare("DELETE FROM generation_jobs WHERE id = ?")
    .bind(message.jobId)
    .run();
  const stub = env.GENERATION_JOB.get(
    env.GENERATION_JOB.idFromName(message.jobId),
  );
  await runDurableObjectAlarm(stub);
  expect(poll).not.toHaveBeenCalled();
  expect(await (await stub.fetch("https://do/status")).json()).toEqual({
    job: null,
  });
});
it("never replays an ambiguous submission after queue redelivery", async () => {
  const start = vi.fn(async () => {
    throw new Error("lost response");
  });
  const { message } = await setup(start);
  const ack = vi.fn(),
    retry = vi.fn();
  await handleGenerationBatch(
    {
      messages: [{ body: message, attempts: 1, ack, retry }],
    } as unknown as MessageBatch<GenerationMessage>,
    env,
  );
  expect(ack).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
  expect(await startJob(message, env)).toBe("skipped");
  expect(start).toHaveBeenCalledOnce();
  expect(
    await env.DB.prepare(
      "SELECT status,error FROM generation_jobs WHERE id = ?",
    )
      .bind(message.jobId)
      .first(),
  ).toMatchObject({
    status: "failed",
    error: expect.stringMatching(/unknown/),
  });
});
it("keeps an explicit busy rejection queued and permits a later safe attempt", async () => {
  const start = vi.fn(async () => ({
    taskId: "accepted",
    stage: "model",
    quality: null,
  }));
  start.mockRejectedValueOnce(new SubmissionBusy());
  const { message } = await setup(start);
  await expect(startJob(message, env)).rejects.toBeInstanceOf(SubmissionBusy);
  expect(await startJob(message, env)).toBe("started");
  expect(start).toHaveBeenCalledTimes(2);
});
it("preserves a cancellation when a non-host output write fails late", async () => {
  const { message } = await setup();
  await startJob(message, env);
  restores.push(
    registerAdapter({
      kind: "prompt",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      start: vi.fn(),
      poll: async () => ({
        status: "succeeded",
        outputs: [{ url: "", format: "json", body: "{}" }],
      }),
    }),
  );
  vi.spyOn(env.BUCKET, "put").mockImplementation(async () => {
    await env.DB.prepare(
      "UPDATE generation_jobs SET status = 'failed',error = 'Cancelled' WHERE id = ?",
    )
      .bind(message.jobId)
      .run();
    throw new Error("Interrupted write");
  });
  await runDurableObjectAlarm(
    env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(message.jobId)),
  );
  expect(
    await env.DB.prepare(
      "SELECT status,error FROM generation_jobs WHERE id = ?",
    )
      .bind(message.jobId)
      .first(),
  ).toEqual({ status: "failed", error: "Cancelled" });
});
it("does not retry an old job that has no approved price", async () => {
  const { message } = await setup();
  await env.DB.prepare("UPDATE generation_jobs SET status = 'failed' WHERE id = ?").bind(message.jobId).run();
  await expect(retryJob(env, userId, message.jobId)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no approved price/) });
  expect(await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first<number>("n")).toBe(1);
});

it("creates only one continuation for concurrent manual retry requests", async () => {
  await setup();
  // A priced job: 3D from a prompt has no approved price and is not retried (#838).
  // It names no scene: one that is named and missing is refused as deleted (#1476).
  const message = { jobId: (await insertJob(env, {
    userId, request: { kind: "object", provider: "tripo", userId, prompt: "Authored mock", quality: "draft", objectId: "deck" } as GenerationRequest,
  })).id };
  await env.DB.prepare("DELETE FROM generation_jobs WHERE id != ?").bind(message.jobId).run();
  await env.DB.prepare(
    "UPDATE generation_jobs SET status = 'failed' WHERE id = ?",
  )
    .bind(message.jobId)
    .run();
  const attempts = await Promise.allSettled([
    retryJob(env, userId, message.jobId),
    retryJob(env, userId, message.jobId),
  ]);
  const ids = new Set(
    attempts.flatMap((result) =>
      result.status === "fulfilled" ? [result.value.id] : [],
    ),
  );
  expect(ids.size).toBe(1);
  expect(
    (
      await env.DB.prepare("SELECT id FROM generation_jobs WHERE id != ?")
        .bind(message.jobId)
        .all()
    ).results,
  ).toHaveLength(1);
});

it("does not replay a persisted interrupted poll that could have submitted a paid next stage", async () => {
  const { message } = await setup();
  await startJob(message, env);
  const poll = vi.fn(async () => ({ status: "running" as const }));
  restores.push(
    registerAdapter({
      kind: "prompt",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      start: vi.fn(),
      poll,
    }),
  );
  const stub = env.GENERATION_JOB.get(
    env.GENERATION_JOB.idFromName(message.jobId),
  );
  await runInDurableObject(stub, async (_instance, state) => {
    const job = await state.storage.get<Record<string, unknown>>("job");
    await state.storage.put("job", { ...job, pollInFlight: true });
  });
  await runDurableObjectAlarm(stub);
  expect(poll).not.toHaveBeenCalled();
  expect(
    await env.DB.prepare(
      "SELECT status,error FROM generation_jobs WHERE id = ?",
    )
      .bind(message.jobId)
      .first(),
  ).toMatchObject({
    status: "failed",
    error: expect.stringMatching(/interrupted/),
  });
});
it("recovers transient polling, ignores nonfinite progress and rechecks revoked gates", async () => {
  const { message } = await setup();
  await startJob(message, env);
  const poll = vi.fn(async () => ({
    status: "running" as const,
    progress: Number.NaN,
  }));
  poll.mockRejectedValueOnce(new Error("temporary status read failure"));
  restores.push(
    registerAdapter({
      kind: "prompt",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      start: vi.fn(),
      poll,
    }),
  );
  const stub = env.GENERATION_JOB.get(
    env.GENERATION_JOB.idFromName(message.jobId),
  );
  await runDurableObjectAlarm(stub);
  await runDurableObjectAlarm(stub);
  expect(
    await env.DB.prepare(
      "SELECT status,progress FROM generation_jobs WHERE id = ?",
    )
      .bind(message.jobId)
      .first(),
  ).toEqual({ status: "running", progress: 0 });
  restores.push(
    overrideProvider("tripo", {
      termsStatus: "blocked",
      checkedOn: "2026-12-08",
      doc: "Revoked",
    }),
  );
  await runDurableObjectAlarm(stub);
  expect(poll).toHaveBeenCalledTimes(2);
  expect(
    await env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?")
      .bind(message.jobId)
      .first(),
  ).toEqual({ status: "failed" });
});

it("cancels a known remote task when cancellation wins before coordinator start", async () => {
  const { message } = await setup();
  const cancel = vi.fn(async () => {});
  restores.push(
    registerAdapter({
      kind: "prompt",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      start: async () => ({ taskId: "remote", stage: "model", quality: null }),
      poll: async () => ({ status: "running", progress: 1 }),
      cancel,
    }),
  );
  await env.DB.prepare(
    "UPDATE generation_jobs SET status = 'failed',error = 'Cancelled',provider_job_id = 'remote' WHERE id = ?",
  )
    .bind(message.jobId)
    .run();
  const stub = env.GENERATION_JOB.get(
    env.GENERATION_JOB.idFromName(message.jobId),
  );
  const response = await stub.fetch("https://do/start", {
    method: "POST",
    body: JSON.stringify({
      jobId: message.jobId,
      userId,
      kind: "prompt",
      provider: "tripo",
      taskId: "remote",
      stage: "model",
      quality: null,
      sceneId: null,
      objectId: null,
    }),
  });
  expect(response.status).toBe(409);
  expect(cancel).toHaveBeenCalledOnce();
  expect(
    ((await (await stub.fetch("https://do/status")).json()) as { job: unknown })
      .job,
  ).toBeNull();
});
