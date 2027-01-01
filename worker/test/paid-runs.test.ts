/**
 * #360: runs of several paid requests, proposals and repeats. Charging is on,
 * with a synthetic ceiling, price and provider; nothing is sent or paid.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, requestWithBearer, resetDatabase, fundWallet, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { overrideProvider } from "../services/providers";
import { registerAdapter } from "../services/adapters";
import { priceTable, spendCeiling, studioJobs } from "../services/pricing";
import { workspaceCreditBalance } from "../services/workspace-credits";

const MICRO = 1_000_000, OBJECTS = ["deck", "second", "third"];
const row = priceTable.find((r) => r.kind === "object" && r.provider === "meshy" && r.quality === "draft")!;
const PRICE = row.credits, SHOWN = { credits: PRICE, provider: "meshy" };
let user: TestUser, sceneId: string;
const undo: (() => unknown)[] = [];
const settings = env as unknown as Record<string, string | undefined>;

const fund = (credits: number) => fundWallet(user.id, credits * MICRO);
const reserved = async () => ((await workspaceCreditBalance(env.DB, user.id))?.reserved ?? 0) / MICRO;
const jobs = async () => (await env.DB.prepare("SELECT object_id FROM generation_jobs ORDER BY created_at, rowid").all<{ object_id: string }>()).results.map((r) => r.object_id);
const count = (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");
const post = (path: string, body: object) => requestAs(user, path, json("POST", body));
const read = async (res: Response) => ({ status: res.status, body: (await res.json()) as any });
/** The database refuses the jobs of one object, as when it goes away half way. */
async function refusing(objectId: string, work: () => Promise<void>) {
  await env.DB.prepare(`CREATE TRIGGER refuse_job BEFORE INSERT ON generation_jobs WHEN NEW.object_id = '${objectId}' BEGIN SELECT RAISE(ABORT, 'synthetic'); END`).run();
  try { await work(); } finally { await env.DB.prepare("DROP TRIGGER refuse_job").run(); }
}
async function withPrice(credits: number, work: () => Promise<void>) {
  row.credits = credits;
  try { await work(); } finally { row.credits = PRICE; }
}
const generationLimit = () => vi.spyOn(env.RL_GENERATION, "limit").mockResolvedValue({ success: true });

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("paid-runs@example.test");
  sceneId = (await createScene(user)).id;
  expect((await edit(user, sceneId, OBJECTS.map((id, i) => ({ type: "add", object: primitive("platform", id, { name: id, position: { x: i * 5 - 5, y: 0.5, z: 0 } }) })))).status).toBe(200);
  await fund(1000);
  studioJobs.charge = true;
  spendCeiling.approved = { accountCredits: 1000, totalCredits: 1000, days: 30 };
  undo.push(() => { studioJobs.charge = false; spendCeiling.approved = null; });
  for (const id of ["meshy", "tripo"] as const) {
    undo.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-27", doc: id }));
    undo.push(registerAdapter({ kind: "object", provider: id, secret: id === "meshy" ? "MESHY_API_KEY" : "TRIPO_API_KEY", start: async () => { throw new Error("not sent here"); }, poll: async () => { throw new Error("not sent here"); }, cancel: async () => {} }));
  }
  settings.MESHY_API_KEY = settings.TRIPO_API_KEY = "synthetic";
  undo.push(() => { delete settings.MESHY_API_KEY; delete settings.TRIPO_API_KEY; });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined as never);
});
afterEach(() => { vi.restoreAllMocks(); while (undo.length) undo.pop()!(); });

describe("Dress all", () => {
  const dressAll = async (ids = OBJECTS, prices: object[] | undefined = ids.map(() => SHOWN)) =>
    read(await post(`/api/scenes/${sceneId}/dress-all`, { objects: ids.map((objectId) => ({ objectId, quality: "draft" })), prices }));

  it("starts nothing when the balance, or a spending limit, does not cover all of it", async () => {
    await fund(PRICE * 3 - 1);
    expect((await dressAll()).body.details.reason).toBe("insufficient");
    await fund(1000);
    for (const limit of [{ accountCredits: PRICE * 3 - 1, totalCredits: 1000 }, { accountCredits: 1000, totalCredits: PRICE * 3 - 1 }]) {
      spendCeiling.approved = { ...limit, days: 30 };
      expect(await dressAll()).toMatchObject({ status: 429, body: { details: { reason: "spend_ceiling" } } });
    }
    expect([await jobs(), await count("workspace_credit_reservations")]).toEqual([[], 0]);
  });

  it("starts nothing while a payment is disputed, or a refunded one was already spent", async () => {
    await env.DB.prepare("INSERT INTO credit_disputes (id, user_id, payment_ref, status, opened_at) VALUES ('dp_1', ?, 'pi_1', 'open', 1)").bind(user.id).run();
    expect(await dressAll()).toMatchObject({ status: 402, body: { error: expect.stringContaining("disputed"), details: { reason: "frozen" } } });
    await env.DB.prepare("UPDATE credit_disputes SET status = 'won', closed_at = 2").run();
    await fund(0);
    await env.DB.prepare("UPDATE workspace_credit_wallets SET debt_microcredits = 1").run();
    expect(await dressAll()).toMatchObject({ status: 402, body: { error: expect.stringContaining("refunded"), details: { reason: "debt" } } });
    expect([await jobs(), await count("workspace_credit_reservations")]).toEqual([[], 0]);
  });

  it("names what started and what did not when it fails half way, and pays only for the rest afterwards", async () => {
    await refusing("second", async () => {
      const { status, body } = await dressAll();
      expect(status).toBe(202);
      expect(body.jobs.map((j: any) => j.objectId)).toEqual(["deck"]);
      expect(body.notStarted).toEqual([
        { objectId: "second", objectName: "second", reason: "Something went wrong on our side." },
        { objectId: "third", objectName: "third", reason: "The run stopped before this one." },
      ]);
      expect([body.totalCredits, await reserved(), JSON.stringify(body)]).toEqual([PRICE, PRICE, expect.not.stringContaining("Nothing was sent")]);
    });
    const { body } = await dressAll();
    expect(body.jobs.map((j: any) => j.objectId)).toEqual(["second", "third"]);
    expect(body.already).toMatchObject([{ objectId: "deck", objectName: "deck", status: "queued" }]);
    expect([await jobs(), await reserved()]).toEqual([OBJECTS, PRICE * 3]);
  });

  it("gives the plain refusal when the first one already fails", async () => {
    await refusing("deck", async () => expect((await dressAll()).status).toBe(500));
    expect([await jobs(), await reserved()]).toEqual([[], 0]);
    expect((await dressAll()).body.jobs).toHaveLength(3);
  });

  it("pays once when the same run arrives four times at once, and when it is pressed again after a result", async () => {
    const all = await Promise.all([dressAll(), dressAll(), dressAll(), dressAll()]);
    expect(all.every((r) => r.status === 202 || r.status === 409)).toBe(true);
    expect([(await jobs()).sort(), await reserved()]).toEqual([[...OBJECTS].sort(), PRICE * 3]);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'succeeded'").run();
    expect((await dressAll()).body).toMatchObject({ jobs: [], notStarted: [], already: [{}, {}, {}], totalCredits: 0 });
    // A provider that may have made it, but never said so, is not paid a second time either.
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', status_reason = 'provider-outcome-unknown' WHERE object_id = 'deck'").run();
    expect((await dressAll()).body.already).toHaveLength(3);
    expect(await jobs()).toHaveLength(3);
  });

  it("still makes another size, and an object whose job failed", async () => {
    await dressAll();
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', error = 'Refused' WHERE object_id = 'deck'").run();
    await edit(user, sceneId, [{ type: "resize", id: "second", size: { width: 1, depth: 1, height: 1 } }]);
    expect((await dressAll()).body.jobs.map((j: any) => j.objectId)).toEqual(["deck", "second"]);
  });

  it("says in the estimate which requests are not made again", async () => {
    const marks = async (quality = "draft") => (await read(await post(`/api/scenes/${sceneId}/estimate`, { objects: OBJECTS.map((objectId) => ({ objectId, quality })) }))).body.objects.map((o: any) => o.already);
    await dressAll(["deck", "second"]);
    expect(await marks()).toEqual([true, true, undefined]);
    expect(await marks("final")).toEqual([undefined, undefined, undefined]);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', error = 'Refused' WHERE object_id = 'deck'").run();
    expect(await marks()).toEqual([undefined, true, undefined]);
  });

  it("starts nothing at another price or provider than the one shown, and names the current one", async () => {
    await withPrice(PRICE + 1, async () => {
      const { status, body } = await dressAll();
      expect([status, body.details]).toEqual([409, { reason: "price_changed", credits: (PRICE + 1) * 3, prices: OBJECTS.map(() => ({ ...SHOWN, credits: PRICE + 1 })) }]);
    });
    expect((await dressAll(OBJECTS, OBJECTS.map(() => ({ ...SHOWN, provider: "tripo" })))).body.details.reason).toBe("price_changed");
    expect((await dressAll(["deck"], [])).body.details.reason).toBe("price_changed");
    expect((await read(await post(`/api/scenes/${sceneId}/dress-all`, { objects: [{ objectId: "deck", quality: "draft" }] }))).body.details.reason).toBe("confirmation_required");
    expect(await count("workspace_credit_reservations")).toBe(0);
  });
});

describe("one object", () => {
  const dress = (body: object = {}) => post(`/api/scenes/${sceneId}/dress`, { objectId: "deck", quality: "draft", prices: [SHOWN], ...body });

  it("finds the earlier job after a lost answer, also once it is finished, and makes another on a new action", async () => {
    const operationId = crypto.randomUUID();
    const all = await Promise.all([dress({ operationId }), dress({ operationId }), dress({ operationId })]);
    expect(all.some((r) => r.status === 202)).toBe(true);
    expect(await jobs()).toEqual(["deck"]);
    // Reloaded, so without the id: it is still being made.
    expect((await dress()).status).toBe(202);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'succeeded'").run();
    expect((await read(await dress({ operationId }))).body.status).toBe("succeeded");
    expect([await jobs(), await reserved()]).toEqual([["deck"], PRICE]);
    expect((await post(`/api/scenes/${sceneId}/dress`, { objectId: "second", quality: "draft", prices: [SHOWN], operationId })).status).toBe(409);
    expect((await dress({ operationId: crypto.randomUUID() })).status).toBe(202);
    expect(await jobs()).toHaveLength(2);
  });

  it("regenerates once per action, and refuses a retry or a World at another price", async () => {
    const { body: job } = await read(await dress());
    const again = { prices: [SHOWN], operationId: crypto.randomUUID() };
    const made = await Promise.all([1, 2].map(() => post(`/api/jobs/${job.id}/regenerate`, again)));
    expect(made.some((r) => r.status === 202)).toBe(true);
    expect((await post(`/api/jobs/${job.id}/regenerate`, again)).status).toBe(202);
    expect(await jobs()).toHaveLength(2);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', error = 'Refused' WHERE id = ?").bind(job.id).run();
    for (const prices of [undefined, [{ ...SHOWN, credits: 1 }]]) expect((await post(`/api/jobs/${job.id}/retry`, { prices })).status).toBe(409);
    expect(await jobs()).toHaveLength(2);
    expect((await post(`/api/jobs/${job.id}/retry`, { prices: [SHOWN] })).status).toBe(202);
  });

  it("can be tried again after a try that ended before it had a job", async () => {
    const operationId = crypto.randomUUID();
    await refusing("deck", async () => expect((await dress({ operationId })).status).toBe(500));
    expect(await reserved()).toBe(0);
    expect((await dress({ operationId })).status).toBe(202);
    expect((await dress({ operationId })).status).toBe(202);
    expect([await jobs(), await reserved()]).toEqual([["deck"], PRICE]);
  });
});

describe("a World", () => {
  const WORLD = priceTable.find((r) => r.kind === "world" && r.quality === "draft")!.credits;
  beforeEach(() => {
    undo.push(overrideProvider("worldlabs", { termsStatus: "confirmed", checkedOn: "2026-12-27", doc: "worldlabs" }));
    settings.WORLDLABS_API_KEY = "synthetic";
    undo.push(() => { delete settings.WORLDLABS_API_KEY; });
  });
  const ask = async (body: object) => read(await post(`/api/scenes/${sceneId}/worlds`, { source: "text", prompt: "a city", quality: "draft", prices: [{ credits: WORLD, provider: "worldlabs" }], ...body }));

  it("is made once per action, also when it arrives three times at once, and shows the earlier job afterwards", async () => {
    const operationId = crypto.randomUUID();
    const all = await Promise.all([1, 2, 3].map(() => ask({ operationId })));
    const made = all.find((r) => r.status === 202)!.body;
    await env.DB.prepare("UPDATE generation_jobs SET status = 'succeeded'").run();
    expect(await ask({ operationId })).toMatchObject({ status: 202, body: { job: { id: made.job.id, status: "succeeded" }, world: { id: made.job.objectId } } });
    expect([(await jobs()).length, await reserved()]).toEqual([1, WORLD]);
    expect((await getScene(user, sceneId)).objects.filter((o) => o.kind === "world")).toHaveLength(1);
  });

  it("finds the equal request that still runs for the same world, but makes another one", async () => {
    const { body: { job } } = await ask({});
    const same = { worldId: job.objectId };
    expect((await ask(same)).body.job.id).toBe(job.id);
    expect([(await jobs()).length, await reserved()]).toEqual([1, WORLD]);
    expect((await ask({ ...same, prompt: "a harbour" })).body.job.id).not.toBe(job.id);
    // The world shows the harbour now, so the city is a new request.
    expect((await ask(same)).body.job.id).not.toBe(job.id);
    expect(await jobs()).toHaveLength(3);
  });
});

describe("Retry failed", () => {
  let failed: string[];
  beforeEach(async () => {
    for (const [i, objectId] of OBJECTS.entries())
      await env.DB.prepare(
        `INSERT INTO generation_jobs (id, user_id, kind, status, error, prompt, refined_prompt, provider, scene_id, object_id, quality, request_json, created_at, updated_at)
         VALUES (?1, ?2, 'object', 'failed', 'Refused', 'p', 'p', 'meshy', ?3, ?4, 'draft', ?5, ?6, ?6)`,
      ).bind(`failed-${objectId}`, user.id, sceneId, objectId, JSON.stringify({ kind: "object", provider: "meshy", quality: "draft", userId: user.id, sceneId, objectId, prompt: "p" }), `2026-12-0${i + 1}`).run();
    failed = OBJECTS.map((id) => `failed-${id}`);
  });
  const retry = async (body: object = { jobs: failed.map((id) => ({ id, price: SHOWN })) }) => read(await post(`/api/scenes/${sceneId}/jobs/retry-failed`, body));

  it("starts nothing when the whole run cannot be paid, here or together with other scenes", async () => {
    await fund(PRICE * 3 - 1);
    expect((await retry()).status).toBe(402);
    await fund(PRICE * 3);
    // The rest of the run, in another scene, counts and is compared too.
    const elsewhere = (await createScene(user)).id;
    await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, kind, status, error, prompt, refined_prompt, provider, scene_id, object_id, quality, request_json, created_at, updated_at)
       SELECT 'failed-elsewhere', user_id, kind, status, error, prompt, refined_prompt, provider, ?, object_id, quality, request_json, created_at, updated_at FROM generation_jobs WHERE id = ?`,
    ).bind(elsewhere, failed[0]).run();
    const run = (price: object) => ({ jobs: failed.map((id) => ({ id, price: SHOWN })), later: [{ id: "failed-elsewhere", price }] });
    expect((await retry(run(SHOWN))).status).toBe(402);
    await fund(PRICE * 4);
    expect((await retry(run({ ...SHOWN, provider: "tripo" }))).body.details.reason).toBe("price_changed");
    expect((await retry({})).body.details.reason).toBe("confirmation_required");
    await withPrice(PRICE + 1, async () => expect((await retry()).body.details.reason).toBe("price_changed"));
    expect(await jobs()).toHaveLength(4);
    // Checked with this scene, but only sent by a request of its own.
    expect((await retry(run(SHOWN))).body).toMatchObject({ retried: failed, skipped: [] });
    expect(await jobs()).toHaveLength(7);
  });

  it("sends only the jobs that were confirmed, and names one that needs no retry", async () => {
    const { body } = await retry({ jobs: [{ id: failed[0], price: SHOWN }, { id: "gone", price: SHOWN }] });
    expect(body).toMatchObject({ retried: [failed[0]], skipped: [{ id: "gone" }] });
    expect(await jobs()).toHaveLength(4);
  });

  it("names what did not start when it fails half way, and retries only that afterwards", async () => {
    await refusing("second", async () => {
      expect((await retry()).body).toMatchObject({
        retried: [failed[0]],
        skipped: [{ id: failed[1], reason: "Something went wrong on our side." }, { id: failed[2], reason: "The run stopped before this one." }],
      });
    });
    expect((await retry()).body.retried).toEqual([failed[1], failed[2]]);
    expect(await reserved()).toBe(PRICE * 3);
  });

  it("pays once for the same run at the same moment", async () => {
    await Promise.all([retry(), retry(), retry()]);
    expect([(await jobs()).length, await reserved()]).toEqual([6, PRICE * 3]);
  });
});

const regenerate = (id: string) => ({ tool: "regenerate", input: { id } });
const raise = { tool: "move", input: { id: "deck", position: { x: -5, y: 1, z: 0 } } };

describe("Apply", () => {
  let revision: number;
  beforeEach(async () => { revision = (await getScene(user, sceneId)).revision; });
  const apply = async (calls: object[], operationId: string = crypto.randomUUID(), more: object = {}) =>
    read(await post(`/api/scenes/${sceneId}/commands/apply`, {
      instruction: "x", calls, guard: { operationId, baseRevision: revision },
      prices: calls.filter((c) => (c as { tool: string }).tool === "regenerate").map(() => SHOWN), ...more,
    }));
  const three = OBJECTS.map(regenerate);

  it("changes and starts nothing when the whole command cannot be paid, or its price changed", async () => {
    await fund(PRICE * 3 - 1);
    expect((await apply([raise, ...three])).status).toBe(402);
    await fund(1000);
    await withPrice(PRICE + 1, async () => expect((await apply([raise, ...three])).body.details).toMatchObject({ reason: "price_changed", credits: (PRICE + 1) * 3 }));
    expect((await apply([raise, ...three], undefined, { prices: undefined })).body.details.reason).toBe("confirmation_required");
    expect([(await getScene(user, sceneId)).revision, await jobs(), await count("scene_commands")]).toEqual([revision, [], 0]);
  });

  it("names what did not start, and says the same when the answer was lost", async () => {
    const operation = crypto.randomUUID(), calls = [raise, ...three];
    await refusing("second", async () => {
      const { status, body } = await apply(calls, operation);
      expect(status).toBe(201);
      expect(body.rows.map((r: any) => [r.tool, r.objectId])).toEqual([["move", "deck"], ["regenerate", "deck"]]);
      expect(body.notStarted).toMatchObject([{ index: 2, objectId: "second" }, { index: 3, objectId: "third", reason: "The run stopped before this one." }]);
      expect(body.command.creditsCharged).toBe(PRICE);
      expect(body.summary).toContain("not started: second");
      // The page applies the rest from the revision it is told, as a command of its own.
      expect(body.restRevision).toBe((await getScene(user, sceneId)).revision);
    });
    const again = await apply(calls, operation);
    expect(again).toMatchObject({ status: 200, body: { replayed: true, jobs: [expect.any(String)], notStarted: [{ index: 2 }, { index: 3 }] } });
    expect([await jobs(), await reserved()]).toEqual([["deck"], PRICE]);
    revision = again.body.restRevision;
    expect((await apply(again.body.notStarted.map((n: any) => calls[n.index]))).status).toBe(201);
    expect([await jobs(), await reserved()]).toEqual([OBJECTS, PRICE * 3]);
  });

  it("changes and starts nothing while the earlier result of one object is unknown", async () => {
    await apply([regenerate("second")]);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', status_reason = 'provider-outcome-unknown'").run();
    revision = (await getScene(user, sceneId)).revision;
    const { status, body } = await apply([raise, ...three]);
    expect([status, body.error]).toEqual([422, expect.stringMatching(/^second: The provider outcome is unknown/)]);
    expect([(await getScene(user, sceneId)).revision, await jobs()]).toEqual([revision, ["second"]]);
    expect((await apply([raise, three[0], three[2]])).body.notStarted).toEqual([]);
  });

  it("can be sent again unchanged when nothing was done", async () => {
    const operation = crypto.randomUUID();
    await refusing("deck", async () => expect((await apply(three, operation)).status).toBe(500));
    expect(await count("scene_commands")).toBe(0);
    expect(await apply(three, operation)).toMatchObject({ status: 201, body: { notStarted: [] } });
    expect(await jobs()).toEqual(OBJECTS);
  });

  it("starts each job once when it arrives four times at once", async () => {
    const operation = crypto.randomUUID();
    const all = await Promise.all([1, 2, 3, 4].map(() => apply([raise, ...three], operation)));
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect(all.filter((r) => r.status === 409).every((r) => r.body.details.reason === "in_progress")).toBe(true);
    expect([await jobs(), await reserved()]).toEqual([OBJECTS, PRICE * 3]);
    expect((await apply([raise, ...three], operation)).body).toMatchObject({ replayed: true, notStarted: [] });
  });

  it("reports what a stopped request left, only once that is certain", async () => {
    const operation = crypto.randomUUID();
    await apply(three, operation);
    await env.DB.prepare("DELETE FROM generation_jobs WHERE object_id <> 'deck'").run();
    await env.DB.prepare("UPDATE scene_commands SET take_id = NULL").run();
    expect((await apply(three, operation)).body.details.reason).toBe("in_progress");
    await env.DB.prepare("UPDATE scene_commands SET created_at = '2026-01-01T00:00:00.000Z'").run();
    expect((await apply(three, operation)).body.notStarted).toMatchObject([{ index: 1 }, { index: 2 }]);
    expect(await jobs()).toEqual(["deck"]);
  });

  it("counts towards the limit for generation requests only when it starts paid work, and once", async () => {
    const limit = generationLimit(), operation = crypto.randomUUID();
    expect((await apply([raise])).status).toBe(201);
    expect(limit).not.toHaveBeenCalled();
    revision = (await getScene(user, sceneId)).revision;
    expect((await apply(three, operation)).status).toBe(201);
    await apply(three, operation);
    expect(limit).toHaveBeenCalledTimes(1);
    limit.mockResolvedValue({ success: false });
    revision = (await getScene(user, sceneId)).revision;
    expect((await apply([regenerate("deck")])).status).toBe(429);
    expect((await apply([{ ...raise, input: { ...raise.input, position: { x: -5, y: 2, z: 0 } } }])).status).toBe(201);
    expect(await jobs()).toEqual(OBJECTS);
  });
});

describe("a proposal of a connected app", () => {
  const token = async (allowSpending = false) =>
    ((await (await post("/api/tokens", { label: "App", clientKind: "other", allowSpending })).json()) as { token: string }).token;
  async function tool(bearer: string, name: string, args: object) {
    const res = await requestWithBearer(bearer, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
    return ((await res.json()) as any).result;
  }
  const propose = async (bearer: string, calls: object[] = [raise, ...OBJECTS.map(regenerate)]): Promise<string> =>
    (await tool(bearer, "submit_ops", { sceneId, baseRevision: (await getScene(user, sceneId)).revision, calls })).structuredContent.proposalId;
  const waiting = async () => ((await (await requestAs(user, "/api/live-links/proposals")).json()) as any).proposals as any[];
  const approve = async (id: string, prices = OBJECTS.map(() => SHOWN)) => read(await post(`/api/live-links/proposals/${id}/approve`, { prices }));

  it("stays waiting when it is refused before anything started", async () => {
    const id = await propose(await token());
    await fund(PRICE * 3 - 1);
    expect((await approve(id)).status).toBe(402);
    await fund(1000);
    await withPrice(PRICE + 1, async () => expect((await approve(id)).body.details.reason).toBe("price_changed"));
    expect((await waiting()).map((p) => p.id)).toEqual([id]);
    expect([(await getScene(user, sceneId)).objects.find((o) => o.id === "deck")!.position.y, await jobs()]).toEqual([0.5, []]);
  });

  it("is over once a part has started: only the rest waits, as a new proposal", async () => {
    const id = await propose(await token());
    let rest = "";
    await refusing("second", async () => {
      const { status, body } = await approve(id);
      expect(status).toBe(201);
      expect(body.rows.map((r: any) => r.tool)).toEqual(["move", "regenerate"]);
      expect(body.notStarted.map((n: any) => n.objectId)).toEqual(["second", "third"]);
      rest = body.restProposalId;
    });
    expect(await waiting()).toMatchObject([{ id: rest, credits: PRICE * 2, rows: [{ index: 0, objectId: "second" }, { index: 1, objectId: "third" }] }]);
    expect(await approve(id)).toMatchObject({ status: 409, body: { error: "Proposal was already applied. Started: deck. Not started: second, third." } });
    expect(await jobs()).toEqual(["deck"]);
    const done = await approve(rest, [SHOWN, SHOWN]);
    expect(done).toMatchObject({ status: 201, body: { notStarted: [], restProposalId: null } });
    expect([await jobs(), await reserved(), await waiting()]).toEqual([OBJECTS, PRICE * 3, []]);
  });

  it("counts what did not start towards the limit of a token only when the token confirms that too", async () => {
    const made = (await (await post("/api/tokens", { label: "App", clientKind: "other", allowSpending: true, spendLimitTotal: PRICE * 4 - 1 })).json()) as { id: string; token: string };
    const spent = async () => ((await (await requestAs(user, "/api/tokens")).json()) as any[]).find((t) => t.id === made.id).spentByToken;
    const id = await propose(made.token);
    await refusing("second", async () => { await tool(made.token, "apply_proposal", { proposalId: id }); });
    const [rest] = await waiting();
    expect([await spent(), rest.credits]).toEqual([PRICE, PRICE * 2]);
    expect((await tool(made.token, "apply_proposal", { proposalId: rest.id })).isError).toBeFalsy();
    expect([await spent(), await jobs()]).toEqual([PRICE * 3, OBJECTS]);
    const more = await propose(made.token, [regenerate("deck")]);
    expect((await tool(made.token, "apply_proposal", { proposalId: more })).structuredContent.details.violations.reason).toBe("token_spend_limit");
    expect([await spent(), (await jobs()).length]).toEqual([PRICE * 3, 3]);
  });

  it("stays waiting while the earlier result of one of its objects is unknown", async () => {
    const id = await propose(await token());
    await post(`/api/scenes/${sceneId}/dress`, { objectId: "second", quality: "draft", prices: [SHOWN] });
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', status_reason = 'provider-outcome-unknown'").run();
    expect(await approve(id)).toMatchObject({ status: 422, body: { error: expect.stringContaining("second: The provider outcome is unknown") } });
    expect([await jobs(), (await waiting()).map((p) => p.id)]).toEqual([["second"], [id]]);
  });

  it("still says what started when the rest cannot be saved", async () => {
    const id = await propose(await token());
    await env.DB.prepare("CREATE TRIGGER refuse_rest BEFORE INSERT ON mcp_proposals BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    await env.DB.prepare("CREATE TRIGGER refuse_link BEFORE UPDATE OF command_id ON mcp_proposals BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    try {
      await refusing("second", async () => expect(await approve(id)).toMatchObject({
        status: 201, body: { jobs: [expect.any(String)], notStarted: [{ objectId: "second" }, { objectId: "third" }], restProposalId: null },
      }));
    } finally {
      await env.DB.prepare("DROP TRIGGER refuse_rest").run();
      await env.DB.prepare("DROP TRIGGER refuse_link").run();
    }
    expect((await approve(id)).body.error).toContain("its result is not known yet");
    expect(await jobs()).toEqual(["deck"]);
  });

  it("does not wait again when its result could not be recorded", async () => {
    const id = await propose(await token());
    await env.DB.prepare("CREATE TRIGGER refuse_command BEFORE INSERT ON scene_commands BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    try { expect((await approve(id)).body.details.reason).toBe("started"); }
    finally { await env.DB.prepare("DROP TRIGGER refuse_command").run(); }
    expect([await waiting(), (await approve(id)).status]).toEqual([[], 409]);
  });

  it("runs once when it is approved four times at once, and counts once towards the limit", async () => {
    const id = await propose(await token()), limit = generationLimit();
    const all = await Promise.all([1, 2, 3, 4].map(() => approve(id)));
    expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect([await jobs(), await reserved(), limit.mock.calls.length]).toEqual([OBJECTS, PRICE * 3, 1]);
  });

  it("waits when the limit for generation requests is reached", async () => {
    const id = await propose(await token());
    generationLimit().mockResolvedValue({ success: false });
    expect((await approve(id)).status).toBe(429);
    expect([(await waiting()).length, await jobs()]).toEqual([1, []]);
  });

  it("tells an app that may spend what did not start, and never charges it another price than it was given", async () => {
    const spender = await token(true), id = await propose(spender);
    await withPrice(PRICE + 1, async () => {
      const refused = await tool(spender, "apply_proposal", { proposalId: id });
      expect([refused.isError, refused.structuredContent.details.violations.reason]).toEqual([true, "price_changed"]);
    });
    expect(await jobs()).toEqual([]);
    await refusing("third", async () => {
      const { structuredContent } = await tool(spender, "apply_proposal", { proposalId: id });
      expect(structuredContent).toMatchObject({ applied: true, cost: { credits: PRICE * 2 }, notStarted: [{ objectId: "third" }], restProposalId: expect.any(String) });
    });
    // Asked again after a lost answer: the same account, with the proposal that waits.
    expect((await tool(spender, "apply_proposal", { proposalId: id })).structuredContent).toMatchObject({
      applied: true, jobs: [expect.any(String), expect.any(String)], notStarted: [{ objectId: "third" }], restProposalId: (await waiting())[0].id,
    });
    expect(await jobs()).toEqual(["deck", "second"]);
  });
});
