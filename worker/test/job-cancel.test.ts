// #159: owner-only, idempotent cancel of a queued or running generation job,
// the queue consumer skipping cancelled work, no credits for work that never
// started, and the blocked/interrupted/cancelled statuses with reasons.
import { env, runDurableObjectAlarm } from "cloudflare:test";
import app from "../index";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { registerUser, requestAs, resetDatabase, json, type TestUser } from "./helpers";
import { ensureDressColumns, insertJobRow } from "./fixtures/dress-columns";
import { insertJob, retryJob } from "../services/jobs";
import { registerAdapter, type TaskState } from "../services/adapters";
import { handleGenerationBatch, startJob, type GenerationMessage } from "../queue";
import type { GenerationJob } from "../../shared/dress";
import type { JobDetail, JobTree } from "../../shared/schema";
import { ApiError } from "../lib/errors";
import { reconcileWorkspaceJob, reserveWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";

let owner: TestUser, other: TestUser;
const cancel = (user: TestUser, id: string, body?: unknown) =>
  requestAs(user, `/api/jobs/${id}/cancel`, body === undefined ? { method: "POST" } : json("POST", body));
const row = (id: string) =>
  env.DB.prepare("SELECT status, status_reason, cost_credits, finished_at FROM generation_jobs WHERE id = ?")
    .bind(id)
    .first<{ status: string; status_reason: string | null; cost_credits: number | null; finished_at: string | null }>();

beforeEach(async () => {
  await resetDatabase();
  await ensureDressColumns();
  owner = await registerUser("cancel-owner@example.test");
  other = await registerUser("cancel-other@example.test");
  // The issue's fixture: one queued, one running, one succeeded job.
  await insertJobRow({ id: "j-queued", userId: owner.id, status: "queued", cost: 20, request: { prompt: "chair" } });
  await insertJobRow({ id: "j-running", userId: owner.id, status: "running", cost: 30, providerJobId: "remote-1", startedAt: new Date().toISOString() });
  await insertJobRow({ id: "j-done", userId: owner.id, status: "succeeded", cost: 20 });
});

describe("cancel route", () => {
  it("cancels a queued job with a reason, releases its quote, and a second cancel returns the same state", async () => {
    const first = await cancel(owner, "j-queued", { reason: "No longer needed" });
    expect(first.status).toBe(200);
    const job = (await first.json()) as GenerationJob;
    expect(job).toMatchObject({ id: "j-queued", status: "cancelled", reason: "No longer needed", costCredits: null });
    const stored = await row("j-queued");
    expect(stored).toMatchObject({ status: "cancelled", status_reason: "No longer needed", cost_credits: null });
    expect(stored!.finished_at).toBeTruthy();
    const second = await cancel(owner, "j-queued");
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(job);
    expect(await row("j-queued")).toEqual(stored);
  });
  it("is rate limited by RL_GENERATION and leaves the job untouched when refused", async () => {
    const refused = { limit: async () => ({ success: false }) };
    const res = await app.fetch(
      new Request("https://example.com/api/jobs/j-queued/cancel", {
        method: "POST",
        headers: { Cookie: owner.cookie, "cf-connecting-ip": "198.51.100.41" },
      }),
      { ...env, RL_GENERATION: refused } as typeof env,
    );
    expect(res.status).toBe(429);
    expect(await row("j-queued")).toMatchObject({ status: "queued", cost_credits: 20 });
  });
  it("uses a default reason when none is given", async () => {
    const res = await cancel(owner, "j-queued");
    expect(((await res.json()) as GenerationJob).reason).toBe("Cancelled by the owner");
  });
  it("keeps the recorded quote of a running job a provider already accepted", async () => {
    const res = await cancel(owner, "j-running");
    expect(res.status).toBe(200);
    expect(await row("j-running")).toMatchObject({ status: "cancelled", cost_credits: 30 });
  });
  it("answers 404 to another user for every job, and leaves the jobs unchanged", async () => {
    const before = await Promise.all(["j-queued", "j-running", "j-done"].map(row));
    for (const id of ["j-queued", "j-running", "j-done"]) expect((await cancel(other, id)).status).toBe(404);
    expect(await Promise.all(["j-queued", "j-running", "j-done"].map(row))).toEqual(before);
  });
  it("refuses a succeeded or failed job with 409", async () => {
    await insertJobRow({ id: "j-failed", userId: owner.id, status: "failed", error: "boom" });
    expect((await cancel(owner, "j-done")).status).toBe(409);
    expect((await cancel(owner, "j-failed")).status).toBe(409);
    expect((await row("j-done"))!.status).toBe("succeeded");
    expect((await row("j-failed"))!.status).toBe("failed");
  });
  it("rejects an unknown body field and an over-long reason", async () => {
    expect((await cancel(owner, "j-queued", { force: true })).status).toBe(400);
    expect((await cancel(owner, "j-queued", { reason: "x".repeat(201) })).status).toBe(400);
    expect((await row("j-queued"))!.status).toBe("queued");
  });
});

describe("stopped statuses in the queue", () => {
  it("filters by the new statuses and shows reasons only on them; only interrupted is retry-priced", async () => {
    await insertJobRow({ id: "j-blocked", userId: owner.id, status: "blocked", sceneId: null });
    await insertJobRow({ id: "j-interrupted", userId: owner.id, status: "interrupted" });
    await env.DB.prepare("UPDATE generation_jobs SET status_reason = 'Provider disabled' WHERE id = 'j-blocked'").run();
    await env.DB.prepare("UPDATE generation_jobs SET status_reason = 'Worker restarted' WHERE id = 'j-interrupted'").run();
    await cancel(owner, "j-queued");
    const tree = async (q = "") => (await (await requestAs(owner, `/api/jobs/tree${q}`)).json()) as JobTree;
    const jobs = (await tree()).scenes.flatMap((s) => s.jobs);
    const by = (id: string) => jobs.find((j) => j.id === id)!;
    expect(by("j-blocked")).toMatchObject({ status: "blocked", reason: "Provider disabled" });
    expect(by("j-interrupted").reason).toBe("Worker restarted");
    expect(by("j-queued")).toMatchObject({ status: "cancelled", reason: "Cancelled by the owner" });
    expect("reason" in by("j-done")).toBe(false);
    for (const status of ["blocked", "interrupted", "cancelled"])
      expect((await tree(`?status=${status}`)).scenes.flatMap((s) => s.jobs.map((j) => j.status))).toEqual([status]);
    const detail = (await (await requestAs(owner, "/api/generate/jobs/j-queued/detail")).json()) as JobDetail;
    expect(detail.timeline.find((t) => t.label === "Cancelled")?.detail).toBe("Cancelled by the owner");
    const flat = (await (await requestAs(owner, "/api/generate/jobs")).json()) as { id: string; reason?: string | null }[];
    expect(flat.find((r) => r.id === "j-blocked")?.reason).toBe("Provider disabled");
    expect("reason" in flat.find((r) => r.id === "j-done")!).toBe(false);
  });
  it("retries an interrupted job but refuses blocked and cancelled ones", async () => {
    await insertJobRow({ id: "j-blocked", userId: owner.id, status: "blocked" });
    await cancel(owner, "j-queued");
    await expect(retryJob(env, owner.id, "j-blocked")).rejects.toMatchObject({ status: 409 });
    await expect(retryJob(env, owner.id, "j-queued")).rejects.toMatchObject({ status: 409 });
    expect((await requestAs(owner, "/api/jobs/j-queued/retry", { method: "POST" })).status).toBe(409);
  });
});

describe("queue consumer", () => {
  let start: Mock<() => Promise<TaskState>>;
  let restore: () => void;
  let messages: GenerationMessage[];
  beforeEach(() => {
    messages = [];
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
      messages.push(body as GenerationMessage);
      return undefined as never;
    });
  });
  afterEach(() => {
    restore();
    delete env.TRIPO_API_KEY;
    vi.restoreAllMocks();
  });
  it("skips a cancelled job: no provider call, no re-send, and enqueue recovery does not revive it", async () => {
    const job = await insertJob(env, { userId: owner.id, request: { kind: "prompt", provider: "tripo", userId: owner.id, prompt: "mock" } });
    const message = messages[0];
    messages = [];
    expect((await cancel(owner, job.id)).status).toBe(200);
    expect(await startJob(message, env)).toBe("skipped");
    const ack = vi.fn(),
      retry = vi.fn();
    await handleGenerationBatch({ queue: "q", messages: [{ id: "m", timestamp: new Date(), body: message, attempts: 1, ack, retry }], retryAll: vi.fn(), ackAll: vi.fn() } as unknown as MessageBatch<GenerationMessage>, env);
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    // The cancel cleared the job's coordinator, so no alarm re-enqueues it.
    await runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(job.id)));
    expect(messages).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    expect(await row(job.id)).toMatchObject({ status: "cancelled", cost_credits: null });
  });
  const quote = 25;
  const reservation = { id: "cancel-quote", version: "fixture-v1", capMicrocredits: 25_000_000 };
  const fundAndReserve = async (jobId: string) => {
    await env.DB.prepare("INSERT INTO workspace_credit_wallets VALUES (?, ?)").bind(owner.id, reservation.capMicrocredits).run();
    expect(await reserveWorkspaceCredits(env.DB, owner.id, jobId, reservation)).toBe("reserved");
  };
  const tryRelease = async (jobId: string, finishedAt?: string | null) => {
    const finished = finishedAt ?? (await row(jobId))?.finished_at;
    if (!finished) throw new Error("Cancellation timestamp missing");
    return reconcileWorkspaceJob(env.DB, owner.id, jobId, `cancel-${jobId}`, reservation, {
      kind: "cancelled-before-start", finishedAt: finished,
    });
  };
  it("keeps the quote and records the provider task when cancel lands while the paid submission is in flight", async () => {
    let release!: (task: TaskState) => void;
    let entered!: () => void;
    const inStart = new Promise<void>((r) => (entered = r));
    start.mockImplementation(async () => {
      // A priced job: give the claimed row a recorded quote (unpriced prompt
      // jobs pass the dispatch quote check only with NULL).
      await env.DB.prepare("UPDATE generation_jobs SET cost_credits = ? WHERE status = 'running' AND provider_job_id IS NULL").bind(quote).run();
      entered();
      return new Promise<TaskState>((r) => (release = r));
    });
    const providerCancel = vi.fn(async () => undefined);
    restore();
    restore = registerAdapter({ kind: "prompt", provider: "tripo", secret: "TRIPO_API_KEY", start, cancel: providerCancel, poll: async () => ({ status: "running", progress: 0 }) });
    const job = await insertJob(env, { userId: owner.id, request: { kind: "prompt", provider: "tripo", userId: owner.id, prompt: "mock" } });
    await fundAndReserve(job.id);
    const running = startJob(messages[0], env);
    await inStart;
    try {
      expect((await cancel(owner, job.id)).status).toBe(200);
      expect(await row(job.id)).toMatchObject({ status: "cancelled", cost_credits: quote });
      expect(await tryRelease(job.id)).toBe("stale-evidence");
    } finally {
      release({ taskId: "remote-late", stage: "model", quality: null });
    }
    expect(await running).toBe("skipped");
    const stored = await env.DB.prepare("SELECT status, provider_job_id, cost_credits FROM generation_jobs WHERE id = ?").bind(job.id).first();
    expect(stored).toEqual({ status: "cancelled", provider_job_id: "remote-late", cost_credits: quote });
    expect(providerCancel).toHaveBeenCalledOnce();
    expect(await tryRelease(job.id)).toBe("stale-evidence");
    expect(await workspaceCreditBalance(env.DB, owner.id)).toEqual({ available: 0, reserved: reservation.capMicrocredits, spent: 0 });
  });
  it("releases the quote when the provider explicitly refuses a submission cancelled in flight", async () => {
    let reject!: (e: unknown) => void;
    let entered!: () => void;
    const inStart = new Promise<void>((r) => (entered = r));
    start.mockImplementation(async () => {
      // A priced job: give the claimed row a recorded quote (unpriced prompt
      // jobs pass the dispatch quote check only with NULL).
      await env.DB.prepare("UPDATE generation_jobs SET cost_credits = ? WHERE status = 'running' AND provider_job_id IS NULL").bind(quote).run();
      entered();
      return new Promise<TaskState>((_, r) => (reject = r));
    });
    const job = await insertJob(env, { userId: owner.id, request: { kind: "prompt", provider: "tripo", userId: owner.id, prompt: "mock" } });
    await fundAndReserve(job.id);
    const running = startJob(messages[0], env);
    const refused = expect(running).rejects.toMatchObject({ status: 400 });
    await inStart;
    try {
      expect((await cancel(owner, job.id)).status).toBe(200);
      expect(await tryRelease(job.id)).toBe("stale-evidence");
    } finally {
      reject(new ApiError(400, "Prompt refused"));
    }
    await refused;
    const stored = await env.DB.prepare("SELECT status, provider_job_id, cost_credits FROM generation_jobs WHERE id = ?").bind(job.id).first();
    expect(stored).toEqual({ status: "cancelled", provider_job_id: null, cost_credits: null });
    expect(await tryRelease(job.id)).toBe("settled");
    expect(await tryRelease(job.id)).toBe("unchanged");
    expect(await workspaceCreditBalance(env.DB, owner.id)).toEqual({ available: reservation.capMicrocredits, reserved: 0, spent: 0 });
  });

  it("releases after the consumer confirms cancellation during local preparation", async () => {
    const job = await insertJob(env, { userId: owner.id, request: { kind: "prompt", provider: "tripo", userId: owner.id, prompt: "mock" } });
    await fundAndReserve(job.id);
    const referenceKey = `users/${owner.id}/local-reference.png`;
    await env.BUCKET.put(referenceKey, new Uint8Array([1, 2, 3]));
    let entered!: () => void;
    let resume!: () => void;
    const reading = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { resume = resolve; });
    const get = env.BUCKET.get.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "get").mockImplementation(async (...args) => {
      if (args[0] === referenceKey) {
        entered();
        await wait;
      }
      return get(...args);
    });
    const message = { ...messages[0], referenceKey };
    const running = startJob(message, env);
    await reading;
    try {
      expect((await cancel(owner, job.id)).status).toBe(200);
      expect(await tryRelease(job.id)).toBe("stale-evidence");
    } finally {
      resume();
    }
    expect(await running).toBe("skipped");
    expect(start).not.toHaveBeenCalled();
    expect(await tryRelease(job.id)).toBe("settled");
    expect(await workspaceCreditBalance(env.DB, owner.id)).toEqual({ available: reservation.capMicrocredits, reserved: 0, spent: 0 });
  });
});
