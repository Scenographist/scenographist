/**
 * #360, #547: a Studio job's credits from reservation to settlement. Runs with
 * charging on, a synthetic ceiling and synthetic providers; nothing is paid.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobDetail, JobTree } from "../../shared/schema";
import { TEST_ORIGIN, ageReservations, fundWallet, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { providerGlb } from "./fixtures/provider-assets";
import worker, { createApp } from "../index";
import { registerAdapter, type PollResult, type ProviderAdapter } from "../services/adapters";
import { evaluateCapabilities } from "../services/capabilities";
import { confirmedRun, jobEvidence, sweepJobCredits } from "../services/job-credits";
import { cancelJob, insertJob, jobsById, retryJob } from "../services/jobs";
import { priceTable, spendCeiling, studioJobs } from "../services/pricing";
import { overrideProvider } from "../services/providers";
import { recoveryReport } from "../services/recovery/consistency";
import { workspaceCreditBalance } from "../services/workspace-credits";
import { handleGenerationBatch, startJob, type GenerationMessage, type GenerationRequest } from "../queue";
import { createProposal } from "../services/mcp/proposals";
import { COMMAND_MODEL, defaultCommandModel } from "../services/sceneCommands";
import { assistanceModel, overrideAssistanceModel, overrideRuntimePolicy, workersAiAllowedPolicy } from "../services/assistanceModels";
import { ApiError } from "../lib/errors";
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
/** A new press at the price shown. */
const confirm = (credits = PRICE / 1_000_000) => ({ credits, operationId: crypto.randomUUID() });
const insert = (agreed: ReturnType<typeof confirm> | undefined = confirm()) =>
  confirmedRun(env, user.id, agreed, { deck: true }, [{ kind: "object", provider: "tripo", quality: "draft" }],
    (run) => insertJob(env, { userId: user.id, sceneId, objectId: "deck", run, request: request() }), async (ids) => (await jobsById(env, user.id, ids))[0]);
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
  const all = await Promise.allSettled(Array.from({ length: 5 }, () => insert()));
  expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(2);
  expect([await balance(), await jobs(), sent.length]).toEqual([{ available: 0, reserved: PRICE * 2, spent: 0 }, 2, 2]);
});

it("refuses a whole run before its first job when the balance cannot cover it", async () => {
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "second", { position: { x: 5, y: 0.5, z: 0 } }) }])).status).toBe(200);
  await fund(user, PRICE * 2 - 1);
  const run = () => requestAs(user, `/api/scenes/${sceneId}/dress-all`, json("POST", { objects: ["deck", "second"].map((objectId) => ({ objectId, quality: "draft", provider: "tripo" })), confirm: confirm(10) }));
  expect((await run()).status).toBe(402);
  expect([await jobs(), await reservations()]).toEqual([0, 0]);
  await fund(user, PRICE * 2);
  expect((await run()).status).toBe(202);
  expect(await reservations()).toBe(2);
});

it("returns the credits when the row cannot be written, and when a second retry finds the first", async () => {
  await env.DB.prepare("CREATE TRIGGER refuse_job BEFORE INSERT ON generation_jobs BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try { await expect(insert()).rejects.toThrow(); } finally { await env.DB.prepare("DROP TRIGGER refuse_job").run(); }
  expect(await balance()).toEqual(FREE);
  const job = await running();
  poll.mockResolvedValue({ status: "failed", error: "Synthetic refusal" });
  await alarm(job.id);
  const [a, b] = await Promise.all([retryJob(env, user.id, job.id, confirm()), retryJob(env, user.id, job.id, confirm())].map((p) => p.catch((e) => e)));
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

describe("one confirmed press (#1196)", () => {
  const post = (path: string, body: object) => requestAs(user, path, json("POST", body));
  const dress = (body: object) => post(`/api/scenes/${sceneId}/dress`, { objectId: "deck", quality: "draft", provider: "tripo", ...body });
  const reason = async (r: Response) => [r.status, ((await r.json()) as { details?: { reason?: string } }).details?.reason];

  it("starts one job and one reservation, however often and however close together it is sent", async () => {
    const agreed = confirm();
    const first = (await (await dress({ confirm: agreed })).json()) as { id: string };
    expect(((await (await dress({ confirm: agreed })).json()) as { id: string }).id).toBe(first.id);
    const twice = confirm();
    const both = await Promise.all([dress({ confirm: twice }), dress({ confirm: twice })]);
    const ids = await Promise.all(both.filter((r) => r.status === 202).map(async (r) => ((await r.json()) as { id: string }).id));
    expect([ids.length >= 1, new Set(ids).size]).toEqual([true, 1]);
    expect([await jobs(), await reservations(), sent.length]).toEqual([2, 2, 2]);
  });

  it("refuses without a price, at another price, or for another request, with nothing written", async () => {
    expect(await reason(await dress({}))).toEqual([409, "confirmation_required"]);
    expect(await reason(await dress({ confirm: confirm(4) }))).toEqual([409, "price_changed"]);
    expect([await jobs(), await reservations()]).toEqual([0, 0]);
    const agreed = confirm();
    await dress({ confirm: agreed });
    expect(await reason(await dress({ confirm: agreed, prompt: "Something else" }))).toEqual([409, "operation_reused"]);
    await expect(insertJob(env, { userId: user.id, sceneId, objectId: "deck", request: request() })).rejects.toMatchObject({ status: 409, details: { reason: "confirmation_required" } });
    expect(await jobs()).toBe(1);
  });

  it("does not let one account use another's operation id", async () => {
    const agreed = confirm();
    await insert(agreed);
    const elsewhere = (await createScene(other)).id;
    await edit(other, elsewhere, [{ type: "add", object: primitive("platform", "deck") }]);
    expect((await requestAs(other, `/api/scenes/${elsewhere}/dress`, json("POST", { objectId: "deck", quality: "draft", provider: "tripo", confirm: agreed }))).status).toBe(202);
    expect([await jobs(), await reservations()]).toEqual([2, 2]);
  });

  it("starts no job of a run when one of them cannot be saved, and gives everything back", async () => {
    await edit(user, sceneId, [{ type: "add", object: primitive("platform", "second", { position: { x: 5, y: 0.5, z: 0 } }) }]);
    await env.DB.prepare("CREATE TRIGGER refuse_second BEFORE INSERT ON generation_jobs WHEN NEW.object_id = 'second' BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    const body = { objects: ["deck", "second"].map((objectId) => ({ objectId, quality: "draft", provider: "tripo" })), confirm: confirm(10) };
    try { expect((await post(`/api/scenes/${sceneId}/dress-all`, body)).status).toBe(500); } finally { await env.DB.prepare("DROP TRIGGER refuse_second").run(); }
    expect([await balance(), await jobs(), sent.length]).toEqual([{ available: FUNDED, reserved: 0, spent: 0 }, 0, 0]);
    // The same press is closed; a new one starts both.
    expect(await reason(await post(`/api/scenes/${sceneId}/dress-all`, body))).toEqual([409, "already_finished"]);
    expect((await post(`/api/scenes/${sceneId}/dress-all`, { ...body, confirm: confirm(10) })).status).toBe(202);
    expect([await jobs(), sent.length]).toEqual([2, 2]);
  });

  it("answers a repeat with the whole run while the first is still sending it", async () => {
    await edit(user, sceneId, [{ type: "add", object: primitive("platform", "second", { position: { x: 5, y: 0.5, z: 0 } }) }]);
    const body = { objects: ["deck", "second"].map((objectId) => ({ objectId, quality: "draft", provider: "tripo" })), confirm: confirm(10) };
    const send = () => post(`/api/scenes/${sceneId}/dress-all`, body);
    // The first queue send is held. Both rows were written together before it.
    let reached!: () => void, go!: () => void;
    const at = new Promise<void>((r) => { reached = r; }), held = new Promise<void>((r) => { go = r; });
    vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (m) => { sent.push(m as GenerationMessage); if (sent.length === 1) { reached(); await held; } return undefined as never; });
    const first = send();
    await at;
    const early = (await (await send()).json()) as { jobs: unknown[] };
    expect([early.jobs.length, await jobs()]).toEqual([2, 2]);
    go();
    expect((await first).status).toBe(202);
    const again = (await (await send()).json()) as { jobs: unknown[]; totalCredits: number };
    expect([again.jobs.length, again.totalCredits, await jobs()]).toEqual([2, 10, 2]);
  });

  it("covers retry and regenerate, and a repeated retry returns the job it made", async () => {
    const job = await running();
    poll.mockResolvedValue({ status: "failed", error: "Synthetic refusal" });
    await alarm(job.id);
    expect(await reason(await post(`/api/jobs/${job.id}/retry`, {}))).toEqual([409, "confirmation_required"]);
    const agreed = confirm();
    const next = (await (await post(`/api/jobs/${job.id}/retry`, { confirm: agreed })).json()) as { id: string };
    expect(((await (await post(`/api/jobs/${job.id}/retry`, { confirm: agreed })).json()) as { id: string }).id).toBe(next.id);
    expect((await post(`/api/jobs/${job.id}/retry`, { confirm: confirm() })).status).toBe(409);
    expect(await reason(await post(`/api/jobs/${next.id}/regenerate`, {}))).toEqual([409, "confirmation_required"]);
    expect((await post(`/api/jobs/${next.id}/regenerate`, { confirm: confirm() })).status).toBe(202);
    expect(await jobs()).toBe(3);
  });

  it("covers a command that regenerates: no scene change without the credits, and one charge (#1079)", async () => {
    const calls = [{ tool: "move", input: { id: "deck", position: { x: 1, y: 0.5, z: 0 } } }, { tool: "regenerate", input: { id: "deck", quality: "draft" } }];
    // The deck's provider is the one that made it before.
    studioJobs.charge = false; await insert(); studioJobs.charge = true;
    const revision = async () => (await env.DB.prepare("SELECT revision FROM scenes WHERE id = ?").bind(sceneId).first<number>("revision"))!;
    const before = await revision(), operationId = crypto.randomUUID();
    const apply = (guard: object) => post(`/api/scenes/${sceneId}/commands/apply`, { instruction: "Move and remake the deck", calls, guard: { operationId, baseRevision: before, ...guard } });
    expect(await reason(await apply({}))).toEqual([409, "confirmation_required"]);
    await fund(user, PRICE - 1);
    expect(await reason(await apply({ credits: 5 }))).toEqual([402, "insufficient"]);
    expect([await revision(), await jobs()]).toEqual([before, 1]);
    await fund(user);
    // It starts a job, so it has the limit of every other way to start one; a move alone has not.
    const limit = vi.spyOn(env.RL_GENERATION, "limit").mockResolvedValue({ success: false });
    expect([(await apply({ credits: 5 })).status, await jobs(), await revision()]).toEqual([429, 1, before]);
    limit.mockRestore();
    const done = await apply({ credits: 5 });
    expect(done.status).toBeLessThan(300);
    expect((await apply({ credits: 5 })).status).toBeLessThan(300);
    expect([await jobs(), await balance()]).toEqual([2, HELD]);
  });

  it("shows in Queue what each job was charged (#1080)", async () => {
    const charge = async (id: string) => {
      const tree = (await (await requestAs(user, "/api/jobs/tree")).json()) as JobTree;
      const detail = (await (await requestAs(user, `/api/generate/jobs/${id}/detail`)).json()) as JobDetail;
      const child = tree.scenes.flatMap((s) => s.jobs).find((j) => j.id === id)!;
      expect(detail.charge).toEqual(child.charge);
      return child.charge;
    };
    const paid = await running();
    expect(await charge(paid.id)).toEqual({ state: "reserved", credits: 5, reason: null });
    poll.mockResolvedValue(done); await alarm(paid.id);
    expect(await charge(paid.id)).toEqual({ state: "settled", credits: 5, reason: null });
    // The job keeps its estimate; what was charged is what the settlement says.
    await env.DB.prepare("UPDATE generation_jobs SET cost_credits = 99 WHERE id = ?").bind(paid.id).run();
    expect(await charge(paid.id)).toEqual({ state: "settled", credits: 5, reason: null });
    const stopped = await insert(); await cancelJob(env, user.id, stopped.id);
    expect(await charge(stopped.id)).toEqual({ state: "released", credits: 0, reason: "Stopped before it was made. Not charged." });
    studioJobs.charge = false; const free = await insert(); studioJobs.charge = true;
    expect(await charge(free.id)).toEqual({ state: "none", credits: null, reason: null });
  });
});

describe("a breakdown (#1079)", () => {
  const good = { header: { period: "", mood: "", palette: [], performerCount: 0 }, missing: [],
    rows: [{ element: "Oak table", type: "set", quantity: 1, size: { width: 2, depth: 1, height: 0.8 }, material: "oak", sourcePhrase: "long oak table" }] };
  const post = async (path: string, body: object, model: () => Promise<unknown>) => {
    const headers = { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: user.cookie };
    return createApp(async () => { calls++; return model(); }).fetch(new Request(`${TEST_ORIGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) }), env);
  };
  const run = (model: () => Promise<unknown>, extra: object = { confirm: confirm(1) }) =>
    post("/api/breakdowns", { projectId, brief: "A small stage kitchen with one long oak table in the centre.", discipline: "stage", ...extra }, model);
  let calls = 0, projectId = "";
  beforeEach(async () => {
    calls = 0;
    projectId = ((await (await requestAs(user, "/api/projects", json("POST", { title: "Set", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  });
  const stored = () => env.DB.prepare("SELECT count(*) AS n FROM breakdowns").first<number>("n");
  const all = () => env.DB.prepare("SELECT settled_microcredits AS settled, incurred_microcredits AS incurred FROM workspace_credit_reservations").all().then((r) => r.results);

  it("is refused before the model without credits", async () => {
    await fund(user, 0);
    const r = await run(async () => good);
    expect([r.status, calls]).toEqual([402, 0]);
    expect((await r.json()) as object).toMatchObject({ details: { credits: 1 } });
  });
  it("is charged once when it succeeds", async () => {
    expect((await run(async () => good)).status).toBe(201);
    expect([await all(), await balance()]).toEqual([[{ settled: 1_000_000, incurred: 1_000_000 }], { available: FUNDED - 1_000_000, reserved: 0, spent: 1_000_000 }]);
  });
  it("is not charged for an unusable answer, but that counts as spent", async () => {
    expect((await run(async () => ({ nonsense: true }))).status).toBe(502);
    expect(await all()).toEqual([{ settled: 0, incurred: 1_000_000 }]);
  });
  it("stays reserved when the model gave no answer", async () => {
    expect((await run(async () => { throw new Error("synthetic outage"); })).status).toBe(503);
    expect(await all()).toEqual([{ settled: null, incurred: 0 }]);
  });
  it("does not run while no price is approved, charged or not", async () => {
    studioJobs.approved = false;
    try {
      for (studioJobs.charge of [true, false]) {
        const r = await run(async () => good);
        expect([r.status, ((await r.json()) as { details: { reason: string } }).details.reason]).toEqual([503, "price_missing"]);
      }
    } finally { studioJobs.approved = true; }
    expect([calls, await stored(), await all()]).toEqual([0, 0, []]);
  });
  it.each([["no confirmed price", {}, "confirmation_required"], ["another price", { confirm: confirm(2) }, "price_changed"]])(
    "does not run with %s", async (_, extra, reason) => {
      const r = await run(async () => good, extra);
      expect([r.status, await r.json()]).toMatchObject([409, { details: { reason, credits: 1 } }]);
      expect([calls, await stored(), await all()]).toEqual([0, 0, []]);
    });
  it("runs once for one press, however often it is sent", async () => {
    const press = { confirm: confirm(1) };
    const both = await Promise.all([run(async () => good, press), run(async () => good, press)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const ids = await Promise.all(both.map(async (r) => ((await r.json()) as { id: string }).id));
    expect([ids[0] === ids[1], calls, await stored()]).toEqual([true, 1, 1]);
    const other = await run(async () => good, { ...press, brief: "Another brief: one tall steel door on the left of the stage." });
    expect([other.status, await other.json()]).toMatchObject([409, { details: { reason: "operation_reused" } }]);
    expect([calls, await balance()]).toEqual([1, { available: FUNDED - 1_000_000, reserved: 0, spent: 1_000_000 }]);
  });
  it("gives a repeated press its first result after the price changed", async () => {
    const press = { confirm: confirm(1) };
    const first = (await (await run(async () => good, press)).json()) as { id: string };
    const row = priceTable.find((r) => r.kind === "breakdown" && r.credits === 1)!;
    row.credits = 2;
    try {
      const again = await run(async () => good, press);
      expect([again.status, ((await again.json()) as { id: string }).id, calls]).toEqual([200, first.id, 1]);
      const other = await run(async () => good, { confirm: confirm(1) });
      expect([other.status, await other.json()]).toMatchObject([409, { details: { reason: "price_changed", credits: 2 } }]);
    } finally { row.credits = 1; }
  });
  it("needs a new confirmation for a retry, which counts once too", async () => {
    await run(async () => ({ nonsense: true }));
    const id = (await env.DB.prepare("SELECT id FROM breakdowns").first<string>("id"))!;
    const retry = (body: object, answer: unknown = { nonsense: true }) => post(`/api/breakdowns/${id}/retry`, body, async () => answer);
    expect((await retry({})).status).toBe(409);
    const press = { confirm: confirm(1) };
    expect((await retry(press)).status).toBe(502);
    const row = () => env.DB.prepare("SELECT status, error, updated_at FROM breakdowns WHERE id = ?").bind(id).first();
    const before = await row();
    const again = await retry(press, good);
    expect([again.status, await again.json(), calls]).toMatchObject([409, { details: { reason: "already_finished" } }, 2]);
    // The repeat did not touch the breakdown either.
    expect(await row()).toEqual(before);
    expect((await retry({ confirm: confirm(1) }, good)).status).toBe(200);
    expect([calls, await balance()]).toEqual([3, { available: FUNDED - 1_000_000, reserved: 0, spent: 1_000_000 }]);
  });
  it("says that a retry is still open while the model has not answered", async () => {
    await run(async () => ({ nonsense: true }));
    const id = (await env.DB.prepare("SELECT id FROM breakdowns").first<string>("id"))!, press = { confirm: confirm(1) };
    const retry = (model: () => Promise<unknown>) => post(`/api/breakdowns/${id}/retry`, press, model);
    expect((await retry(async () => { throw new TypeError("connection lost"); })).status).toBeGreaterThanOrEqual(500);
    // No answer: the call may have been made, so its credits stay reserved.
    expect(await balance()).toMatchObject({ reserved: 1_000_000 });
    const again = await retry(async () => good);
    expect([again.status, await again.json()]).toMatchObject([409, { details: { reason: "already_submitted" } }]);
  });
});

describe("work a connected app proposed", () => {
  // A first draft is made at Meshy, for all the credits this account has.
  const held = { available: 0, reserved: FUNDED, spent: 0 };
  beforeEach(() => { settings.MESHY_API_KEY = "synthetic"; undo.push(() => { delete settings.MESHY_API_KEY; }); });
  const propose = async () => {
    await env.DB.prepare("INSERT INTO api_tokens (id, user_id, label, client_kind, token_hash) VALUES ('tok', ?, 'App', 'other', 'hash')").bind(user.id).run();
    const { revision } = (await (await requestAs(user, `/api/scenes/${sceneId}`)).json()) as { revision: number };
    return createProposal(env, {
      userId: user.id, sceneId, tokenId: "tok", clientKind: "other", revision,
      calls: [{ tool: "move", input: { id: "deck", position: { x: 1, y: 1, z: 1 } } }, { tool: "regenerate", input: { id: "deck", quality: "draft" } }] as never,
      rows: [{ credits: 0 }, { credits: 20 }] as never,
    });
  };
  const approve = (id: string) => requestAs(user, `/api/live-links/proposals/${id}/approve`, json("POST", {}));

  it("is charged at the price it was approved at", async () => {
    const { id } = await propose();
    expect((await approve(id)).status).toBe(201);
    expect([await jobs(), await balance()]).toEqual([1, held]);
  });
  it("is refused when the price has changed since", async () => {
    const { id } = await propose();
    await env.DB.prepare("UPDATE mcp_proposals SET rows = '[{\"credits\":0},{\"credits\":1}]' WHERE id = ?").bind(id).run();
    const r = await approve(id);
    expect([r.status, await r.json()]).toMatchObject([409, { details: { reason: "price_changed" } }]);
    expect([await jobs(), await balance()]).toEqual([0, FREE]);
  });
  it.each([["after its job started", "takes", 1], ["between the edit and its job", "scene_commands", 0]])(
    "starts one job when the first try broke %s", async (_, table, started) => {
      const { id } = await propose();
      await env.DB.exec(`CREATE TRIGGER break_it BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
      try { expect((await approve(id)).status).toBe(500); } finally { await env.DB.exec("DROP TRIGGER break_it"); }
      expect(await jobs()).toBe(started);
      // Someone else's edit in between does not make it new work.
      await edit(user, sceneId, [{ type: "add", object: primitive("platform", "later") }]);
      const again = await approve(id);
      expect([again.status, await jobs()]).toEqual([201, 1]);
      expect((await approve(id)).status).toBe(409);
      expect(await env.DB.prepare("SELECT id FROM scene_commands").all().then((r) => r.results)).toEqual([{ id: `cmd-${id}` }]);
      expect(await balance()).toEqual(held);
      // The move was made once.
      expect((await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first<number>("n"))).toBe(1);
    });
  it("can be approved after tries that started nothing, however many there were", async () => {
    const { id } = await propose();
    await env.DB.exec("CREATE TRIGGER break_it BEFORE INSERT ON scene_commands BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
    try { for (let i = 0; i < 3; i++) expect((await approve(id)).status).toBe(500); } finally { await env.DB.exec("DROP TRIGGER break_it"); }
    expect([await jobs(), await balance()]).toEqual([0, FREE]);
    // Two people press at once: one of them starts it.
    expect((await Promise.all([approve(id), approve(id)])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect([await jobs(), await balance()]).toEqual([1, held]);
  });
});

it("never sends a written command to a model while it has no price", async () => {
  const restore = overrideRuntimePolicy(workersAiAllowedPolicy);
  const allow = overrideAssistanceModel({ ...assistanceModel(COMMAND_MODEL)!, status: "available", retiredOn: null });
  const run = vi.fn();
  try {
    await expect(defaultCommandModel({ ...env, AI: { run } } as unknown as typeof env, {} as never)).rejects.toMatchObject({ details: { reason: "price_missing" } });
  } finally { allow(); restore(); }
  expect(run).not.toHaveBeenCalled();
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
