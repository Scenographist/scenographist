/**
 * #360, #547: a Studio job's credits from reservation to settlement. Runs with
 * charging on, a synthetic ceiling and synthetic providers; nothing is paid.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { pricePictures } from "./fixtures/picture-prices";
import { ageReservations, fundWallet, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { providerGlb } from "./fixtures/provider-assets";
import worker from "../index";
import { registerAdapter, type PollResult, type ProviderAdapter } from "../services/adapters";
import { evaluateCapabilities } from "../services/capabilities";
import { jobEvidence, NO_RESERVATION, sweepJobCredits } from "../services/job-credits";
import { cancelJob, insertJob, retryJob, SCENE_GONE } from "../services/jobs";
import { spendCeiling, studioJobs } from "../services/pricing";
import { revokeProjectFile } from "../services/file-scan";
import { overrideProvider } from "../services/providers";
import { recoveryReport } from "../services/recovery/consistency";
import { workspaceCreditBalance } from "../services/workspace-credits";
import { handleGenerationBatch, startJob, type GenerationMessage, type GenerationRequest } from "../queue";
import { ApiError } from "../lib/errors";
import { userRoot } from "../lib/storage-keys";
import { SubmissionUnknown } from "../lib/providerHttp";

const PRICE = 5_000_000, FUNDED = 20_000_000, HOUR = 3_600_000;
let user: TestUser, other: TestUser, sceneId: string, sent: GenerationMessage[];
const undo: (() => unknown)[] = [];
const started = { taskId: "remote", stage: "model", quality: "draft" as const };
const start = vi.fn(async () => started);
const poll = vi.fn<() => Promise<PollResult>>();
const settings = env as unknown as Record<string, string | undefined>;
const done: PollResult = { status: "succeeded", outputs: [{ url: "https://cdn.test/a.glb", format: "glb" }] };

const stub = (id: string) => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id));
const alarm = (id: string) => runDurableObjectAlarm(stub(id));
const balance = (who = user) => workspaceCreditBalance(env.DB, who.id);
const HELD = { available: FUNDED - PRICE, reserved: PRICE, spent: 0 };
const FREE = { available: FUNDED, reserved: 0, spent: 0 };
const PAID = { available: FUNDED - PRICE, reserved: 0, spent: PRICE };
const incurred = (id: string) => env.DB.prepare("SELECT incurred_microcredits AS n FROM workspace_credit_reservations WHERE job_id = ?").bind(id).first<number>("n");
const reservations = async () => (await env.DB.prepare("SELECT count(*) AS n FROM workspace_credit_reservations").first<number>("n"))!;
const jobs = async () => (await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first<number>("n"))!;
const fund = (who: TestUser, amount = FUNDED) =>
  fundWallet(who.id, amount);
const request = (): GenerationRequest =>
  ({ kind: "object", provider: "tripo", quality: "draft", userId: user.id, sceneId, objectId: "deck", prompt: "Synthetic" }) as GenerationRequest;
const insert = () => insertJob(env, { userId: user.id, sceneId, objectId: "deck", request: request() });
async function deliver(body = sent[0], attempts = 1) {
  const outcome: string[] = [];
  await handleGenerationBatch({ messages: [{ id: body.jobId, timestamp: new Date(), body, attempts,
    ack: () => outcome.push("ack"), retry: () => outcome.push("retry") }] } as unknown as MessageBatch<GenerationMessage>, env);
  return outcome;
}
async function running() {
  const job = await insert();
  expect(await deliver()).toEqual(["ack"]);
  expect(await balance()).toEqual(HELD);
  return job;
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("job-credits@example.test");
  other = await registerUser("job-credits-other@example.test");
  sceneId = (await createScene(user)).id;
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  await fund(user); await fund(other);
  sent = [];
  start.mockReset().mockResolvedValue(started);
  poll.mockReset().mockResolvedValue({ status: "running", progress: 5 });
  studioJobs.charge = true;
  spendCeiling.approved = { accountCredits: 100, totalCredits: 100, days: 30 };
  undo.push(() => { studioJobs.charge = false; spendCeiling.approved = null; });
  undo.push(overrideProvider("tripo", { termsStatus: "confirmed", checkedOn: "2026-12-25", doc: "tripo" }));
  undo.push(registerAdapter({ kind: "object", provider: "tripo", secret: "TRIPO_API_KEY", start, poll, cancel: async () => {} }));
  settings.TRIPO_API_KEY = "synthetic";
  undo.push(() => { delete settings.TRIPO_API_KEY; });
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as GenerationMessage); return undefined as never; });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const glb = providerGlb();
    return new Response(glb, { headers: { "Content-Length": String(glb.length) } });
  });
});
afterEach(() => { vi.restoreAllMocks(); while (undo.length) undo.pop()!(); });

it("reserves before the job exists, and charges once when the result is stored", async () => {
  const job = await insert();
  expect(await balance()).toEqual(HELD);
  expect(await Promise.all([deliver(), deliver()])).toEqual([["ack"], ["ack"]]);
  expect(start).toHaveBeenCalledTimes(1);
  poll.mockResolvedValue(done);
  await alarm(job.id);
  expect(await balance()).toEqual(PAID);
  // Late alarms, replayed messages, a cancel and the sweep change nothing.
  await alarm(job.id); await deliver();
  await expect(cancelJob(env, user.id, job.id)).rejects.toMatchObject({ status: 409 });
  await sweepJobCredits(env, Date.now() + HOUR);
  expect([await balance(), await incurred(job.id), await reservations()]).toEqual([PAID, PRICE, 1]);
});

describe("when the database goes away while the result is put in the scene", () => {
  /** The first delivery loses the database; `later` is what every further one does. */
  async function interrupted(later: () => Promise<void>) {
    let away: { mockRestore(): void } | undefined;
    const finish = vi.fn<NonNullable<ProviderAdapter["finish"]>>(later).mockImplementationOnce(async () => {
      away = vi.spyOn(env.DB, "prepare").mockImplementation(() => { throw new Error("D1 is away"); });
      throw new Error("D1 is away");
    });
    undo.push(registerAdapter({ kind: "object", provider: "tripo", secret: "TRIPO_API_KEY", start, poll, finish, cancel: async () => {} }));
    const job = await running();
    poll.mockResolvedValue(done);
    await alarm(job.id).catch(() => undefined);
    away!.mockRestore();
    return { job, finish, status: () => env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(job.id).first<string>("status") };
  }

  it("does not charge before the result has arrived, then delivers it and charges once", async () => {
    const { job, finish, status } = await interrupted(async () => {});
    expect(await status()).toBe("succeeded");
    // The sweep comes first, a day later. It arms the job's alarm and charges nothing.
    expect(await sweepJobCredits(env, Date.now() + 24 * HOUR)).toEqual({ checked: 1, settled: 0 });
    expect(await balance()).toEqual(HELD);
    expect(await alarm(job.id)).toBe(true);
    // The second delivery gets the same files.
    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish.mock.calls[1][2]).toEqual(finish.mock.calls[0][2]);
    expect([await status(), await balance()]).toEqual(["succeeded", PAID]);
    await sweepJobCredits(env, Date.now() + 24 * HOUR);
    expect([await balance(), poll.mock.calls.length]).toEqual([PAID, 1]);
  });

  it("charges nothing when the result can no longer be delivered", async () => {
    const { job, status } = await interrupted(async () => { throw new Error("Synthetic refusal"); });
    await sweepJobCredits(env, Date.now() + HOUR);
    await alarm(job.id);
    expect([await status(), await balance(), await incurred(job.id)]).toEqual(["failed", FREE, PRICE]);
  });

  it("delivers and charges once when the row was saved but the answer was lost", async () => {
    const finish = vi.fn<NonNullable<ProviderAdapter["finish"]>>(async () => {});
    undo.push(registerAdapter({ kind: "object", provider: "tripo", secret: "TRIPO_API_KEY", start, poll, finish, cancel: async () => {} }));
    const job = await running();
    poll.mockResolvedValue(done);
    const prepare = env.DB.prepare.bind(env.DB);
    let lost = false;
    const answers = vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      if (lost || !sql.includes("SET status = 'succeeded'")) return statement;
      lost = true;
      const bind = statement.bind.bind(statement);
      statement.bind = (...values: unknown[]) => {
        const bound = bind(...values), run = bound.run.bind(bound);
        bound.run = (async () => { await run(); throw new Error("The answer was lost"); }) as typeof bound.run;
        return bound;
      };
      return statement;
    });
    await alarm(job.id);
    answers.mockRestore();
    expect([lost, finish.mock.calls.length]).toEqual([true, 0]);
    // Saved but not delivered: a sweep a day later charges nothing yet.
    await sweepJobCredits(env, Date.now() + 24 * HOUR);
    expect(await balance()).toEqual(HELD);
    await alarm(job.id);
    expect([finish.mock.calls.length, await balance()]).toEqual([1, PAID]);
    const row = await env.DB.prepare("SELECT status, r2_key FROM generation_jobs WHERE id = ?").bind(job.id).first<{ status: string; r2_key: string }>();
    expect(row!.status).toBe("succeeded");
    expect(await env.BUCKET.head(row!.r2_key)).not.toBeNull();
    await sweepJobCredits(env, Date.now() + 24 * HOUR); await alarm(job.id);
    expect([finish.mock.calls.length, await balance()]).toEqual([1, PAID]);
  });

  it("keeps the credits reserved while the job itself does not answer", async () => {
    const { job } = await interrupted(async () => {});
    vi.spyOn(env.GENERATION_JOB, "get").mockImplementationOnce(() => ({ fetch: async () => { throw new Error("no answer"); } }) as never);
    expect(await sweepJobCredits(env, Date.now() + HOUR)).toEqual({ checked: 1, settled: 0 });
    expect(await balance()).toEqual(HELD);
    // The next sweep reaches it, and the job finishes.
    await sweepJobCredits(env, Date.now() + HOUR);
    await alarm(job.id);
    expect(await balance()).toEqual(PAID);
  });
});

it("keeps a finished job succeeded when an earlier release left it without a delivery record", async () => {
  const job = await running();
  const held = await runInDurableObject(stub(job.id), (_i, state) => state.storage.get("job"));
  // Interrupted after the row was written: the job is still held, in the older shape.
  await env.DB.prepare("CREATE TRIGGER refuse_settle BEFORE UPDATE ON workspace_credit_reservations BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    poll.mockResolvedValue(done);
    await alarm(job.id);
  } finally { await env.DB.prepare("DROP TRIGGER refuse_settle").run(); }
  const row = () => env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ?").bind(job.id).first();
  const before = await row();
  expect([before?.status, await balance()]).toEqual(["succeeded", HELD]);
  await runInDurableObject(stub(job.id), async (_i, state) => { await state.storage.put("job", held); await state.storage.setAlarm(Date.now() + HOUR); });
  expect(await alarm(job.id)).toBe(true);
  expect([await row(), await balance(), poll.mock.calls.length]).toEqual([before, PAID, 1]);
  expect(await runInDurableObject(stub(job.id), async (_i, state) => [...(await state.storage.list()).keys()])).toEqual([]);
  expect(await alarm(job.id)).toBe(false);
});

it("refuses with nothing written: unfunded, too little, over a ceiling, or no ceiling approved", async () => {
  await fund(user, PRICE - 1);
  await expect(insert()).rejects.toMatchObject({ status: 402, details: { reason: "insufficient" } });
  await env.DB.prepare("DELETE FROM workspace_credit_wallets WHERE user_id = ?").bind(user.id).run();
  await expect(insert()).rejects.toMatchObject({ status: 402, details: { reason: "unfunded" } });
  await fund(user);
  spendCeiling.approved = { accountCredits: 4, totalCredits: 100, days: 30 };
  await expect(insert()).rejects.toMatchObject({ status: 429, details: { reason: "spend_ceiling" } });
  spendCeiling.approved = null;
  await expect(insert()).rejects.toMatchObject({ status: 503, details: { reason: "ceiling_missing" } });
  expect(evaluateCapabilities(env).capabilities.find((c) => c.id === "generation.object.tripo")).toMatchObject({ state: "disabled", reason: "ceiling_missing" });
  expect([await jobs(), await reservations(), sent.length]).toEqual([0, 0, 0]);
});

it("never reserves more than the balance for requests at the same moment", async () => {
  await fund(user, PRICE * 2);
  const all = await Promise.allSettled(Array.from({ length: 5 }, insert));
  expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(2);
  expect([await balance(), await jobs(), sent.length]).toEqual([{ available: 0, reserved: PRICE * 2, spent: 0 }, 2, 2]);
});

it("refuses a whole run before its first job when the balance cannot cover it", async () => {
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "second", { position: { x: 5, y: 0.5, z: 0 } }) }])).status).toBe(200);
  await fund(user, PRICE * 2 - 1);
  const run = () => requestAs(user, `/api/scenes/${sceneId}/dress-all`, json("POST", { objects: ["deck", "second"].map((objectId) => ({ objectId, quality: "draft", provider: "tripo" })), prices: Array(2).fill({ credits: 5, provider: "tripo" }) }));
  expect((await run()).status).toBe(402);
  expect([await jobs(), await reservations()]).toEqual([0, 0]);
  await fund(user, PRICE * 2);
  expect((await run()).status).toBe(202);
  expect(await reservations()).toBe(2);
});

it("gives back the credits of the job of a run that cannot be saved, names it, and starts only that one the next time", async () => {
  await edit(user, sceneId, [{ type: "add", object: primitive("platform", "second", { position: { x: 5, y: 0.5, z: 0 } }) }]);
  const run = async () => {
    const res = await requestAs(user, `/api/scenes/${sceneId}/dress-all`, json("POST", { objects: ["deck", "second"].map((objectId) => ({ objectId, quality: "draft", provider: "tripo" })), prices: Array(2).fill({ credits: 5, provider: "tripo" }) }));
    const body = (await res.json()) as { jobs: { objectId: string }[]; already: unknown[]; notStarted: { objectId: string }[] };
    return [res.status, body.jobs.map((j) => j.objectId), body.already.length, body.notStarted.map((n) => n.objectId)];
  };
  await env.DB.prepare("CREATE TRIGGER refuse_second BEFORE INSERT ON generation_jobs WHEN NEW.object_id = 'second' BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try { expect(await run()).toEqual([202, ["deck"], 0, ["second"]]); } finally { await env.DB.prepare("DROP TRIGGER refuse_second").run(); }
  expect([await balance(), await jobs(), sent.length]).toEqual([HELD, 1, 1]);
  expect(await run()).toEqual([202, ["second"], 1, []]);
  expect([await balance(), await jobs(), sent.length]).toEqual([{ available: FUNDED - 2 * PRICE, reserved: 2 * PRICE, spent: 0 }, 2, 2]);
});

it("returns the credits when the row cannot be written, and when a second retry finds the first", async () => {
  await env.DB.prepare("CREATE TRIGGER refuse_job BEFORE INSERT ON generation_jobs BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try { await expect(insert()).rejects.toThrow(); } finally { await env.DB.prepare("DROP TRIGGER refuse_job").run(); }
  expect(await balance()).toEqual(FREE);
  const job = await running();
  poll.mockResolvedValue({ status: "failed", error: "Synthetic refusal" });
  await alarm(job.id);
  const [a, b] = await Promise.all([retryJob(env, user.id, job.id), retryJob(env, user.id, job.id)].map((p) => p.catch((e) => e)));
  const made = [a, b].filter((r) => !(r instanceof Error)).map((r) => r.id);
  expect(new Set(made).size).toBe(1);
  expect(await balance()).toEqual(HELD);
});

it.each<[string, () => unknown, object, number]>([
  ["the provider refuses it", () => start.mockRejectedValue(new ApiError(400, "Synthetic refusal")), FREE, 0],
  ["the message arrives after hosted work is switched off", () => { settings.EXECUTION_POLICY = "first-party-only"; undo.push(() => { delete settings.EXECUTION_POLICY; }); }, FREE, 0],
  ["the provider never answers the submission", () => start.mockRejectedValue(new SubmissionUnknown()), HELD, 0],
])("when %s before it runs", async (_, change, expected, cost) => {
  const job = await insert();
  change();
  await deliver(sent[0], 3); await deliver(sent[0], 3);
  await sweepJobCredits(env, Date.now() + HOUR);
  expect([await balance(), await incurred(job.id)]).toEqual([expected, cost]);
});

it("charges nothing when the provider says it failed or the files cannot be stored, but counts it as spent", async () => {
  const failed = await running();
  poll.mockResolvedValue({ status: "failed", error: "Synthetic refusal" });
  await alarm(failed.id);
  expect([await balance(), await incurred(failed.id)]).toEqual([FREE, PRICE]);
  sent = [];
  const lost = await running();
  poll.mockResolvedValue(done);
  vi.mocked(globalThis.fetch).mockRejectedValue(new Error("synthetic"));
  await alarm(lost.id);
  expect([await balance(), await incurred(lost.id)]).toEqual([FREE, PRICE]);
});

it("returns the credits of a job cancelled before it is sent, once, even when cancelled twice at once", async () => {
  const job = await insert();
  await Promise.all([cancelJob(env, user.id, job.id), cancelJob(env, user.id, job.id)]);
  expect(await balance()).toEqual(FREE);
  await deliver();
  expect([start.mock.calls.length, await balance()]).toEqual([0, FREE]);
});

it("returns the credits when the provider refuses a submission cancelled in flight", async () => {
  const job = await insert();
  start.mockImplementation(async () => { await cancelJob(env, user.id, job.id); throw new ApiError(400, "Synthetic refusal"); });
  await deliver();
  expect(await balance()).toEqual(FREE);
});

it("holds the credits of a job cancelled after the provider accepted it, whatever arrives later", async () => {
  const job = await running();
  // The result is ready, and the cancel wins while it is being fetched.
  poll.mockImplementation(async () => { await cancelJob(env, user.id, job.id); return done; });
  await alarm(job.id); await alarm(job.id); await deliver();
  await sweepJobCredits(env, Date.now() + 1000 * HOUR);
  expect(await balance()).toEqual(HELD);
  expect(await env.DB.prepare("SELECT status, r2_key FROM generation_jobs WHERE id = ?").bind(job.id).first()).toEqual({ status: "cancelled", r2_key: null });
});

it("holds the credits when the last check has no answer, until an admin settles them once", async () => {
  const job = await running();
  const admin = await makeSuperAdmin(await registerUser("job-credits-admin@example.test"), "sub-admin");
  const settle = () => requestAs(admin, "/api/admin/credits/settle", json("POST", { userId: user.id, jobId: job.id, outcome: "made-not-delivered", evidence: "Checked the provider log" }));
  await ageReservations(7200);
  // Still running after two hours: not held, and not for an admin to settle.
  expect((await recoveryReport(env)).heldCredits.count).toBe(0);
  expect((await settle()).status).toBe(409);
  await runInDurableObject(stub(job.id), async (_i, state) => {
    await state.storage.put("job", { ...(await state.storage.get<object>("job")), attempts: 39 });
  });
  await alarm(job.id);
  await sweepJobCredits(env, Date.now() + 1000 * HOUR);
  expect([await balance(), (await recoveryReport(env)).heldCredits.count]).toEqual([HELD, 1]);
  const answers = await Promise.all([settle(), settle()]);
  expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
  expect([await balance(), await incurred(job.id)]).toEqual([FREE, PRICE]);
});

it("settles what an interrupted settlement left, from the hourly sweep, and only once", async () => {
  const job = await running();
  await env.DB.prepare("CREATE TRIGGER refuse_settle BEFORE UPDATE ON workspace_credit_reservations BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    poll.mockResolvedValue(done);
    await alarm(job.id);
  } finally { await env.DB.prepare("DROP TRIGGER refuse_settle").run(); }
  expect(await env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(job.id).first("status")).toBe("succeeded");
  expect(await balance()).toEqual(HELD);
  // Too soon: a job that just finished may still fail while its result is placed.
  expect(await sweepJobCredits(env)).toEqual({ checked: 0, settled: 0 });
  const waits: Promise<unknown>[] = [];
  worker.scheduled({ scheduledTime: Date.now() + HOUR } as ScheduledController, env as never, { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext);
  await Promise.all([...waits, sweepJobCredits(env, Date.now() + HOUR)]);
  expect(await balance()).toEqual(PAID);
});

it("does not send a job that has no open reservation", async () => {
  studioJobs.charge = false;
  await insert();
  studioJobs.charge = true;
  expect(await deliver()).toEqual(["ack"]);
  expect(start).not.toHaveBeenCalled();
  expect(await env.DB.prepare("SELECT status, error, cost_credits FROM generation_jobs").first()).toEqual({ status: "failed", error: NO_RESERVATION, cost_credits: null });
});

it("ends a queued job whose scene was deleted for good, and gives its credits back once", async () => {
  const { id } = await insert();
  expect(await balance()).toEqual(HELD);
  await env.DB.prepare("DELETE FROM scenes WHERE id = ?").bind(sceneId).run();
  for (let i = 0; i < 2; i++) await deliver();
  expect(start).not.toHaveBeenCalled();
  expect(await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = ?").bind(id).first()).toEqual({ status: "failed", error: SCENE_GONE });
  expect([await balance(), await incurred(id)]).toEqual([FREE, 0]);
});

it("leaves a job finished by an earlier version as it is", async () => {
  // That version reserved nothing.
  studioJobs.charge = false;
  const job = await insert();
  expect(await deliver()).toEqual(["ack"]);
  studioJobs.charge = true;
  await env.DB.prepare("UPDATE generation_jobs SET status = 'succeeded', finished_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").bind(job.id).run();
  await alarm(job.id);
  expect(await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = ?").bind(job.id).first()).toEqual({ status: "succeeded", error: null });
  expect(await (await stub(job.id).fetch("https://job/status")).json()).toEqual({ job: null });
  expect(await balance()).toEqual(FREE);
});

it("never sends work without a price, even when it was queued before prices were required", async () => {
  const send = vi.fn(async () => started);
  undo.push(registerAdapter({ kind: "prompt", provider: "tripo", secret: "TRIPO_API_KEY", start: send, poll, cancel: async () => {} }));
  const old = { userId: user.id, prompt: "Synthetic", provider: "tripo" as const };
  studioJobs.charge = false;
  const job = await insertJob(env, { userId: user.id, request: old });
  studioJobs.charge = true;
  for (let attempt = 1; attempt <= 3; attempt++) await deliver(sent[0], attempt);
  expect(send).not.toHaveBeenCalled();
  expect(await env.DB.prepare("SELECT status, provider_job_id FROM generation_jobs WHERE id = ?").bind(job.id).first()).toEqual({ status: "failed", provider_job_id: null });
  await expect(insertJob(env, { userId: user.id, request: old })).rejects.toMatchObject({ status: 503, details: { reason: "price_missing" } });
  expect([await balance(), await jobs()]).toEqual([FREE, 1]);
});

it("keeps accounts apart: the same job id elsewhere is another reservation", async () => {
  const job = await insert();
  await env.DB.prepare("INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, created_at) VALUES (?, ?, 'generation.object.tripo', '5:draft', ?, 1)")
    .bind(other.id, job.id, PRICE).run();
  await expect(cancelJob(env, other.id, job.id)).rejects.toMatchObject({ status: 404 });
  await cancelJob(env, user.id, job.id);
  await sweepJobCredits(env, Date.now() + HOUR);
  expect([await balance(), await balance(other)]).toEqual([FREE, HELD]);
});

it("reads only what a row proves", () => {
  const row = { status: "failed", status_reason: null, error: "x", provider_job_id: null, started_at: null, finished_at: "t", cancellation_disposition: null, cap_microcredits: PRICE };
  const kind = (change: object) => jobEvidence({ ...row, ...change }).kind;
  expect(kind({})).toBe("failed-before-start");
  expect(kind({ provider_job_id: "remote" })).toBe("ended-without-result");
  expect(kind({ status: "succeeded", provider_job_id: "remote" })).toBe("accepted");
  expect(kind({ status: "cancelled", cancellation_disposition: "before-dispatch" })).toBe("cancelled-before-start");
  for (const unclear of [
    { finished_at: null }, { started_at: "t" }, { error: "Cancelled" }, { status_reason: "provider-outcome-unknown" },
    { error: "Generation timed out", provider_job_id: "remote" }, { status: "succeeded" }, { status: "interrupted" }, { status: "blocked" },
    { status: "cancelled", cancellation_disposition: "unverified" }, { status: "cancelled" }, { status: "running" },
  ]) expect([unclear, kind(unclear)]).toEqual([unclear, "usage-pending"]);
});

describe("what an admin sees of a job, and when it can be settled", () => {
  const MINUTE = 60_000;
  let admin: TestUser;
  beforeEach(async () => { admin = await makeSuperAdmin(await registerUser("job-waits-admin@example.test"), "sub-waits"); });
  /** Reserved two hours ago; the job's last change was `ago` before now. */
  const age = async (id: string, ago: number) => {
    await ageReservations(7200);
    await env.DB.prepare("UPDATE generation_jobs SET updated_at = ? WHERE id = ?").bind(new Date(Date.now() - ago).toISOString(), id).run();
  };
  const item = async () => ((await (await requestAs(admin, "/api/admin/credits/held")).json()) as { items: Record<string, unknown>[] }).items[0];
  const settle = async (id: string, outcome = "not-run") => {
    const res = await requestAs(admin, "/api/admin/credits/settle", json("POST", { userId: user.id, jobId: id, outcome, evidence: "Checked the provider log" }));
    return { status: res.status, body: (await res.json()) as { error?: string; details?: { reason: string; until: string | null } } };
  };
  async function unsettled(work: () => Promise<unknown>) {
    await env.DB.prepare("CREATE TRIGGER refuse_settle BEFORE UPDATE OF settlement_event_id ON workspace_credit_reservations BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    vi.spyOn(console, "error").mockImplementation(() => {});
    try { await work(); } finally { await env.DB.prepare("DROP TRIGGER refuse_settle").run(); }
  }

  it.each([["delivered", done, PAID], ["ended without a result", { status: "failed", error: "Synthetic" } as PollResult, FREE]])(
    "leaves a job that %s to the sweep for a day", async (_how, result, end) => {
      const job = await running();
      poll.mockResolvedValue(result);
      await unsettled(() => alarm(job.id));
      await age(job.id, HOUR);
      const waits = { reason: "ending", until: expect.any(String) };
      expect(await item()).toMatchObject({ jobId: job.id, provider: "tripo", providerJobId: "remote", startedAt: expect.any(String), endedAt: expect.any(String), waits });
      expect(await settle(job.id)).toMatchObject({ status: 409, body: { error: expect.stringContaining("still settled by itself"), details: waits } });
      expect(Math.round((Date.parse((await settle(job.id)).body.details!.until!) - Date.now()) / HOUR)).toBe(23);
      // The admin and the sweep at the same moment: only the sweep settles.
      const [answer] = await Promise.all([settle(job.id), sweepJobCredits(env, Date.now() + HOUR)]);
      expect([answer.status, await balance()]).toEqual([409, end]);
    });

  it("can be settled after that day, when the sweep did not manage it", async () => {
    const job = await running();
    poll.mockResolvedValue(done);
    await unsettled(() => alarm(job.id));
    await age(job.id, 25 * HOUR);
    expect([(await item()).waits, (await settle(job.id, "delivered")).status, await balance()]).toEqual([null, 200, PAID]);
  });

  it("gives a cancel while it was being sent time to learn whether it was", async () => {
    const job = await insert();
    start.mockImplementationOnce(async () => {
      await cancelJob(env, user.id, job.id);
      await age(job.id, MINUTE);
      expect(await item()).toMatchObject({ providerJobId: null, status: "cancelled", waits: { reason: "ending", until: expect.any(String) } });
      expect((await settle(job.id, "made-not-delivered")).status).toBe(409);
      throw new ApiError(422, "Synthetic refusal");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await deliver();
    expect(await balance()).toEqual(FREE);
  });

  it("can be settled at once when the outcome is unknown, and says when the job does not answer", async () => {
    const job = await running();
    poll.mockRejectedValue(new SubmissionUnknown());
    await alarm(job.id);
    await age(job.id, MINUTE);
    expect(await item()).toMatchObject({ status: "failed", waits: null });
    expect((await settle(job.id)).status).toBe(200);

    const second = await running2();
    poll.mockResolvedValue(done);
    await unsettled(() => alarm(second.id));
    await age(second.id, 25 * HOUR);
    const get = vi.spyOn(env.GENERATION_JOB, "get").mockImplementation(() => ({ fetch: async () => { throw new Error("away"); } }) as never);
    expect((await item()).waits).toEqual({ reason: "unanswered", until: null });
    expect((await settle(second.id)).status).toBe(409);
    get.mockRestore();
    expect((await settle(second.id, "delivered")).status).toBe(200);
  });
  const running2 = async () => { const job = await insert(); await deliver(sent.at(-1)); return job; };
});

it("never gives two accounts the same job id, also when they start at the same moment", async () => {
  // The first group alone used to be the id.
  let n = 0;
  const random = vi.spyOn(crypto, "randomUUID").mockImplementation(() => `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  const theirs = await createScene(other).then((s) => s.id);
  const [mine, foreign] = await Promise.all([insert(), insertJob(env, { userId: other.id, sceneId: theirs, objectId: "deck", request: { ...request(), userId: other.id, sceneId: theirs } as GenerationRequest })]);
  random.mockRestore();
  expect(mine.id).not.toBe(foreign.id);
  expect([await balance(), await balance(other), await jobs()]).toEqual([HELD, HELD, 2]);
  await stub(mine.id).fetch("https://do/cancel", { method: "POST" });
  expect(await env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(foreign.id).first("status")).toBe("queued");
});

it("holds no credits for a job that names a withdrawn file", async () => {
  // Work that starts from a picture has a price of its own.
  onTestFinished(pricePictures());
  const project = (await env.DB.prepare("SELECT project_id FROM scenes WHERE id = ?").bind(sceneId).first<string>("project_id"))!, digest = "a".repeat(64);
  await env.DB.prepare(`INSERT INTO project_media_versions (project_id, tenant_id, source_id, revision, digest, byte_length, policy_version, verifier, media_type, state, attempts, created_at, updated_at)
    VALUES (?, ?, 'project-file:synthetic:image/png', ?, ?, 3, 'v', 'synthetic', 'image/png', 'released', 1, 1, 1)`).bind(project, user.id, digest, digest).run();
  const named = { ...request(), referenceKey: `${userRoot(user.id)}projects/${project}/files/${digest}` } as GenerationRequest;
  await revokeProjectFile(env, user.id, project, digest);
  await expect(insertJob(env, { userId: user.id, sceneId, objectId: "deck", request: named })).rejects.toMatchObject({ status: 422, details: { reason: "file_rejected" } });
  expect([await reservations(), await jobs(), await balance()]).toEqual([0, 0, FREE]);
});
