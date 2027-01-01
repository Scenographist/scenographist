/**
 * #838: a direct request cannot start a chargeable image that nobody priced,
 * confirmed or funded. The model is a stub and the price and balance are
 * synthetic: no approved price exists, and these tests do not suggest one.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ageReservations, fundWallet, json, makeSuperAdmin, registerUser, request, requestAs, resetDatabase, type TestUser, setPlanValue } from "./helpers";
import type { JobTree } from "../../shared/schema";
import { imageJobId } from "../services/generation-authorization";
import { priceTable, spendCeiling } from "../services/pricing";
import { recoverySection } from "../services/recovery/consistency";
import { HELD_AFTER_SECONDS, settleWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";

const PRICE = 3, MICRO = 1_000_000;
const originalAi = env.AI;
let user: TestUser, projectId: string, chatId: string, aiCalls: number, image: () => Promise<unknown>, unprice: () => void;

const count = (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");
const state = async () => ({
  ai: aiCalls, messages: await count("chat_messages"), versions: await count("project_versions"),
  jobs: await count("generation_jobs"), reservations: await count("workspace_credit_reservations"),
});
const NOTHING = { ai: 0, messages: 0, versions: 0, jobs: 0, reservations: 0 };
const offer = (credits = PRICE) => {
  const row = { kind: "image", provider: "workersai", quality: "draft" as const, credits, minutes: 1 };
  priceTable.push(row);
  unprice = () => { priceTable.splice(priceTable.indexOf(row), 1); unprice = () => {}; };
};
const fund = (credits: number, id = user.id) =>
  fundWallet(id, credits * MICRO);
const balance = () => workspaceCreditBalance(env.DB, user.id);
const confirm = (credits = PRICE, operationId: string = crypto.randomUUID()) => ({ credits, operationId });
const routes = {
  message: (body = {}, as = user) => requestAs(as, `/api/chats/${chatId}/messages`, json("POST", { content: "A set", ...body })),
  generate: (body = {}, as = user) => requestAs(as, "/api/generate", json("POST", { prompt: "A set", mode: "Image", ...body })),
  iterate: (body = {}, as = user) => requestAs(as, "/api/iterate", json("POST", { projectId, basePrompt: "A set", changes: "Taller", ...body })),
};
type Name = keyof typeof routes;
const names = Object.keys(routes) as Name[];
const reason = async (res: Response) => ((await res.json()) as { details?: { reason?: string } }).details?.reason;

beforeEach(async () => {
  await resetDatabase();
  aiCalls = 0; unprice = () => {};
  spendCeiling.approved = { accountCredits: 1000, totalCredits: 1000, days: 30 };
  image = async () => ({ image: btoa("synthetic") });
  env.AI = { run: async (_model: string, input: { messages?: unknown }) => {
    aiCalls++;
    return input.messages ? { response: "refined" } : image();
  } } as unknown as typeof env.AI;
  user = await registerUser("confirm@example.test");
  projectId = ((await (await requestAs(user, "/api/projects", json("POST", { title: "Stage", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  chatId = ((await (await requestAs(user, `/api/projects/${projectId}/chats`, json("POST", { title: "Chat" }))).json()) as { id: string }).id;
  expect(await state()).toEqual(NOTHING);
});
afterEach(() => { spendCeiling.approved = null; unprice(); vi.restoreAllMocks(); env.AI = originalAi; });

describe.each(names)("%s", (name) => {
  const send = routes[name];

  it("counts one request against the rate limit once", async () => {
    const limit = vi.spyOn(env.RL_GENERATION, "limit").mockResolvedValue({ success: true });
    await send();
    expect(limit).toHaveBeenCalledTimes(1);
  });

  it("is refused with no approved price, even when confirmed and funded", async () => {
    await fund(100);
    for (const body of [{}, { confirm: confirm() }]) {
      const res = await send(body);
      expect(res.status).toBe(503);
      expect(await reason(res)).toBe("price_missing");
    }
    expect(await state()).toEqual(NOTHING);
  });

  it("is refused without a confirmation, or with another price", async () => {
    offer(); await fund(100);
    const none = await send();
    expect([none.status, await reason(none)]).toEqual([409, "confirmation_required"]);
    for (const credits of [PRICE - 1, PRICE + 1]) {
      const res = await send({ confirm: confirm(credits) });
      expect([res.status, await reason(res)]).toEqual([409, "price_changed"]);
    }
    for (const bad of [confirm(0), confirm(-3), confirm(PRICE, "short"), { credits: PRICE }, { ...confirm(), free: true }])
      expect((await send({ confirm: bad })).status).toBe(400);
    expect(await state()).toEqual(NOTHING);
  });

  it("is refused without a balance that covers it", async () => {
    offer();
    const unfunded = await send({ confirm: confirm() });
    expect([unfunded.status, await reason(unfunded)]).toEqual([402, "unfunded"]);
    await fund(PRICE - 1);
    const short = await send({ confirm: confirm() });
    expect([short.status, await reason(short)]).toEqual([402, "insufficient"]);
    expect(await state()).toEqual(NOTHING);
  });

  it("runs once and charges once for simultaneous and later repeats", async () => {
    offer(); await fund(100);
    const once = { confirm: confirm() };
    const first = await Promise.all([send(once), send(once), send(once)]);
    // A repeated message that comes a moment later may already get the saved reply (200).
    expect(first.filter((r) => r.status === (name === "message" ? 201 : 200))).toHaveLength(1);
    expect(first.filter((r) => r.status === 409 || (name === "message" && r.status === 200))).toHaveLength(2);
    const after = await state();
    expect(after).toMatchObject({ ai: 2, reservations: 1 });
    const late = await send(once);
    // A message names its operation, so the page gets the first result. The other two only say that it ended.
    if (name === "message") expect([late.status, ((await late.json()) as { replayed: boolean }).replayed]).toEqual([200, true]);
    else expect([late.status, await reason(late)]).toEqual([409, "already_finished"]);
    expect(await state()).toEqual(after);
    expect(await balance()).toEqual({ available: 97 * MICRO, reserved: 0, spent: PRICE * MICRO });
  });

  it("appears in Queue once it has ended, with what it cost, and is never offered a retry (#1080)", async () => {
    offer(); await fund(100);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const queue = async () => ((await (await requestAs(user, "/api/jobs/tree")).json()) as JobTree).scenes.flatMap((s) => s.jobs)
      .map((j) => [j.kind, j.status, j.charge.state, j.charge.credits, j.retryCost]);
    const once = { confirm: confirm() };
    await send(once); await send(once);
    expect(await queue()).toEqual([["image", "succeeded", "settled", PRICE, null]]);
    image = async () => ({}); await send({ confirm: confirm() });
    image = async () => { throw new Error("synthetic outage"); }; await send({ confirm: confirm() });
    expect((await queue()).sort()).toEqual([
      ["image", "failed", "released", 0, null], ["image", "failed", "reserved", PRICE, null], ["image", "succeeded", "settled", PRICE, null]].sort());
  });

  it("charges nothing when the model answers without an image", async () => {
    offer(); await fund(100);
    image = async () => ({});
    await send({ confirm: confirm() });
    expect(await balance()).toEqual({ available: 100 * MICRO, reserved: 0, spent: 0 });
  });

  it("keeps the credits reserved when the model call fails without an answer", async () => {
    offer(); await fund(100);
    vi.spyOn(console, "error").mockImplementation(() => {});
    image = async () => { throw new Error("synthetic outage"); };
    const once = { confirm: confirm() };
    const res = await send(once);
    expect(await res.text()).not.toContain("synthetic outage");
    const HELD = { available: 97 * MICRO, reserved: PRICE * MICRO, spent: 0 };
    expect(await balance()).toEqual(HELD);
    const again = await send(once);
    // The first message has a saved reply that says so, and gets that one again.
    if (name === "message") expect(await again.json()).toMatchObject({ replayed: true, assistantMessage: { content: expect.stringContaining("did not answer") } });
    else expect([again.status, await reason(again)]).toEqual([409, "already_submitted"]);
    expect(await balance()).toEqual(HELD);
  });

  it("is refused to a visitor, an ended session and another account, and charges nobody", async () => {
    offer(); await fund(100);
    const body = { confirm: confirm() };
    expect((await send(body, { ...user, cookie: "" })).status).toBe(401);
    const other = await registerUser("other-confirm@example.test");
    await fund(100, other.id);
    if (name !== "generate") expect((await send(body, other)).status).toBe(404);
    else expect((await routes.generate({ ...body, projectId }, other)).status).toBe(404);
    expect((await requestAs(user, "/api/logout", { method: "POST" })).status).toBe(200);
    expect((await send(body)).status).toBe(401);
    expect(await state()).toEqual(NOTHING);
  });
});

describe("the same message again after a reload, with an operation id of its own", () => {
  type Saved = { userMessage: { id: string }; assistantMessage: { id: string }; replayed: boolean };
  const say = (seen: string | null | undefined, body = {}) => routes.message({ confirm: confirm(), ...(seen === undefined ? {} : { seen }), ...body });

  it("shows the reply the page has not shown yet, and makes a new one once it has", async () => {
    offer(); await fund(100);
    const first = (await (await say(null)).json()) as Saved;
    const paid = await state();
    // Reloaded before anything was saved, or while only the message was there.
    for (const seen of [null, first.userMessage.id]) {
      const again = await say(seen);
      expect([again.status, await again.json()]).toEqual([200, { ...first, applied: null, replayed: true }]);
    }
    expect(await state()).toEqual(paid);
    // Other words, or a page that shows the reply, ask for something new.
    expect((await say(null, { content: "Another set" })).status).toBe(201);
    const wanted = await say(first.assistantMessage.id);
    expect(wanted.status).toBe(201);
    expect(((await wanted.json()) as Saved).assistantMessage.id).not.toBe(first.assistantMessage.id);
    expect((await balance())!.spent).toBe(3 * PRICE * MICRO);
  });

  it("is not sent while the first is being made, and says that its result is not known yet", async () => {
    offer(); await fund(100);
    let release!: () => void;
    const started = new Promise<void>((entered) => {
      image = () => { entered(); return new Promise((done) => { release = () => done({ image: btoa("late") }); }); };
    });
    const running = say(null);
    await started;
    const again = await say(null);
    expect([again.status, await reason(again)]).toEqual([409, "already_submitted"]);
    release();
    const first = (await (await running).json()) as Saved;
    expect(((await (await say(null)).json()) as Saved).assistantMessage.id).toBe(first.assistantMessage.id);
    expect((await balance())!.spent).toBe(PRICE * MICRO);
  });

  it("is made again when the first ended without a reply and was given back", async () => {
    offer(); await fund(100);
    await env.DB.prepare("CREATE TRIGGER fail_reply BEFORE INSERT ON chat_messages WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    const once = { confirm: confirm(), seen: null };
    try { expect((await routes.message(once)).status).toBe(500); }
    finally { await env.DB.prepare("DROP TRIGGER fail_reply").run(); }
    // The same id is over for good; a new one is a new request.
    const same = await routes.message(once);
    expect([same.status, await reason(same)]).toEqual([409, "already_finished"]);
    expect((await say(null)).status).toBe(201);
    expect((await balance())!.spent).toBe(PRICE * MICRO);
  });

  it("keeps two accounts apart that use the same id", async () => {
    offer(); await fund(100);
    const other = await registerUser("other-confirm@example.test");
    await fund(100, other.id);
    const theirs = ((await (await requestAs(other, "/api/projects", json("POST", { title: "Stage", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
    const theirChat = ((await (await requestAs(other, `/api/projects/${theirs}/chats`, json("POST", { title: "Chat" }))).json()) as { id: string }).id;
    const body = { content: "A set", confirm: confirm(), seen: null };
    expect((await routes.message(body)).status).toBe(201);
    expect((await requestAs(other, `/api/chats/${theirChat}/messages`, json("POST", body))).status).toBe(201);
  });
});

it("refuses an operation id reused for a different request, on the same route or another", async () => {
  offer(); await fund(100);
  const used = { confirm: confirm() };
  expect((await routes.generate(used)).status).toBe(200);
  const before = await state();
  for (const res of [await routes.generate({ ...used, prompt: "Another set" }), await routes.iterate(used), await routes.message(used)])
    expect([res.status, await reason(res)]).toEqual([409, "operation_reused"]);
  expect(await state()).toEqual(before);
});

it("keeps one account's operation id apart from another's", async () => {
  offer(); await fund(100);
  const other = await registerUser("other-confirm@example.test");
  await fund(100, other.id);
  const same = { confirm: confirm() };
  expect((await routes.generate(same)).status).toBe(200);
  expect((await routes.generate(same, other)).status).toBe(200);
  expect(await count("workspace_credit_reservations")).toBe(2);
});

it("cannot overspend with simultaneous different actions", async () => {
  offer(); await fund(PRICE * 2);
  const all = await Promise.all([1, 2, 3, 4].map(() => routes.generate({ confirm: confirm() })));
  expect(all.map((r) => r.status).sort()).toEqual([200, 200, 402, 402]);
  expect(await balance()).toEqual({ available: 0, reserved: 0, spent: PRICE * 2 * MICRO });
});

it("releases the credits when the picture cannot be stored or the version cannot be saved", async () => {
  offer(); await fund(100);
  const put = vi.spyOn(env.BUCKET, "put").mockRejectedValue(new Error("synthetic storage failure"));
  expect((await routes.generate({ confirm: confirm() })).status).toBe(503);
  put.mockRestore();
  await env.DB.prepare("CREATE TRIGGER fail_version BEFORE INSERT ON project_versions BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    expect((await routes.iterate({ confirm: confirm() })).status).toBe(500);
  } finally {
    await env.DB.prepare("DROP TRIGGER fail_version").run();
  }
  expect(await balance()).toEqual({ available: 100 * MICRO, reserved: 0, spent: 0 });
});

it("does not run an interrupted request again, and keeps its credits reserved", async () => {
  offer(); await fund(100);
  let release!: () => void;
  const started = new Promise<void>((entered) => {
    image = () => { entered(); return new Promise((done) => { release = () => done({ image: btoa("late") }); }); };
  });
  const once = { confirm: confirm() };
  const running = routes.generate(once);
  await started;
  const again = await routes.generate(once);
  expect([again.status, await reason(again)]).toEqual([409, "already_submitted"]);
  expect(await balance()).toEqual({ available: 97 * MICRO, reserved: PRICE * MICRO, spent: 0 });
  release();
  expect((await running).status).toBe(200);
  expect(aiCalls).toBe(2);
});

it("keeps account ledgers apart when settling", async () => {
  offer(); await fund(100);
  const other = await registerUser("other-confirm@example.test");
  const c = confirm();
  expect((await routes.generate({ confirm: c })).status).toBe(200);
  expect(await settleWorkspaceCredits(env.DB, other.id, await imageJobId(user.id, c.operationId), "x", 0)).toBe("missing");
});

it("refuses 3D from a prompt before refining it, confirmed or not", async () => {
  offer(); await fund(100);
  env.MESHY_API_KEY = "synthetic";
  try {
    for (const mode of ["3D", "CAD"]) for (const send of [routes.generate, routes.iterate]) {
      const res = await send({ mode, confirm: confirm() });
      expect([res.status, await reason(res)]).toEqual([503, "price_missing"]);
    }
  } finally { delete (env as { MESHY_API_KEY?: string }).MESHY_API_KEY; }
  expect(await state()).toEqual(NOTHING);
});

it("publishes the price only while images are offered, and rejects an unusable one", async () => {
  const listed = async (i: number) => ((await (await request("/api/capabilities", { headers: { "cf-connecting-ip": `198.51.100.${i}` } })).json()) as
    { capabilities: { id: string; state: string; credits?: number }[] }).capabilities.find((c) => c.id === "generation.image");
  expect(await listed(41)).toMatchObject({ state: "disabled", reason: "price_missing" });
  expect(await listed(42)).not.toHaveProperty("credits");
  for (const [i, bad] of [0, -1, 1.5, NaN].entries()) {
    offer(bad);
    expect((await listed(43 + i))?.state, String(bad)).toBe("disabled");
    unprice();
  }
  offer();
  expect(await listed(50)).toMatchObject({ state: "available", credits: PRICE });
});

describe("an answer of the image service that it did not run", () => {
  const says = (message: string, name = "InferenceUpstreamError") => {
    image = async () => { throw Object.assign(new Error(message), { name }); };
  };
  const recorded = () => env.DB.prepare("SELECT settled_microcredits AS settled, incurred_microcredits AS incurred FROM workspace_credit_reservations").first();
  beforeEach(async () => { offer(); await fund(100); vi.spyOn(console, "error").mockImplementation(() => {}); });

  it.each(names)("settles at zero at once and does not count towards the limit, for %s", async (name) => {
    says("3040: Capacity temporarily exceeded, please try again.");
    spendCeiling.approved = { accountCredits: PRICE, totalCredits: PRICE, days: 30 };
    const res = await routes[name]({ confirm: confirm() });
    expect(res.status).toBe(name === "message" ? 201 : 503);
    expect(await res.text()).toContain("No image was made and nothing was charged. Try again later.");
    expect([await recorded(), await balance()]).toEqual([{ settled: 0, incurred: 0 }, { available: 100 * MICRO, reserved: 0, spent: 0 }]);
    image = async () => ({ image: btoa("synthetic") });
    expect((await routes.generate({ confirm: confirm() })).status).toBe(200);
  });

  it("settles every one of many refusals that arrive together", async () => {
    says("5007: No such model or task");
    const all = await Promise.all(Array.from({ length: 6 }, () => routes.generate({ confirm: confirm() })));
    expect(all.map((r) => r.status)).toEqual(Array(6).fill(502));
    expect(await balance()).toEqual({ available: 100 * MICRO, reserved: 0, spent: 0 });
  });

  it.each([
    ["a timeout", "3007: Request timeout"], ["an abort", "3008: Request was aborted"],
    ["an unlisted code", "1031: Internal error"], ["no code", "Network connection lost."],
    ["a code further on", "Failed after 3040: Capacity"], ["a gateway's own number", "3040: Synthetic", "AiGatewayError"],
  ])("keeps the credits held after %s", async (_what, message, name?: string) => {
    says(message, name);
    expect((await routes.generate({ confirm: confirm() })).status).toBe(503);
    expect(await recorded()).toEqual({ settled: null, incurred: 0 });
  });
});

describe("the spend ceiling (#547)", () => {
  const listed = async () => ((await (await request("/api/capabilities")).json()) as
    { capabilities: { id: string; state: string; reason: string }[] }).capabilities.find((c) => c.id === "generation.image");
  const age = ageReservations;
  const DAY = 86_400;

  it.each([
    ["none is approved", null],
    ["the account part is zero", { accountCredits: 0, totalCredits: 100, days: 30 }],
    ["the total is not a number", { accountCredits: 100, totalCredits: NaN, days: 30 }],
    ["the period is negative", { accountCredits: 100, totalCredits: 100, days: -1 }],
  ])("keeps images off when %s, even priced, confirmed and funded", async (_name, approved) => {
    offer(); await fund(100);
    spendCeiling.approved = approved;
    expect(await listed()).toMatchObject({ state: "disabled", reason: "ceiling_missing" });
    for (const name of names) {
      const res = await routes[name]({ confirm: confirm() });
      expect([res.status, await reason(res)]).toEqual([503, "ceiling_missing"]);
    }
    expect(await state()).toEqual(NOTHING);
  });

  it("lets simultaneous requests from one account reach its ceiling and no further", async () => {
    offer(); await fund(100);
    spendCeiling.approved = { accountCredits: PRICE * 2 + 1, totalCredits: 1000, days: 30 };
    const all = await Promise.all([1, 2, 3, 4].map(() => routes.generate({ confirm: confirm() })));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 429, 429]);
    expect(await reason(all.find((r) => r.status === 429)!)).toBe("spend_ceiling");
    expect(await balance()).toEqual({ available: 94 * MICRO, reserved: 0, spent: PRICE * 2 * MICRO });
    expect((await state()).ai).toBe(4);
    // One account's ceiling is not another's.
    const other = await registerUser("other-confirm@example.test");
    await fund(100, other.id);
    expect((await routes.generate({ confirm: confirm() }, other)).status).toBe(200);
  });

  it("stops every account together at the total", async () => {
    offer(); await fund(100);
    spendCeiling.approved = { accountCredits: 1000, totalCredits: PRICE * 2, days: 30 };
    const other = await registerUser("other-confirm@example.test");
    await fund(100, other.id);
    const all = await Promise.all([user, other, user, other].map((who) => routes.generate({ confirm: confirm() }, who)));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 429, 429]);
  });

  it("says the balance is short before it mentions the ceiling", async () => {
    offer(); await fund(PRICE - 1);
    spendCeiling.approved = { accountCredits: 1, totalCredits: 1, days: 30 };
    const res = await routes.generate({ confirm: confirm() });
    expect([res.status, await reason(res)]).toEqual([402, "insufficient"]);
  });

  it("frees the ceiling when an admin finds the model never ran or its period ends, but never for an unknown outcome", async () => {
    offer(); await fund(100);
    spendCeiling.approved = { accountCredits: PRICE, totalCredits: 1000, days: 30 };
    const works = image;
    image = async () => { throw new Error("synthetic outage"); };
    const failed = confirm();
    await routes.generate({ confirm: failed });
    image = works;
    // The service gave no answer, so the credits still count.
    expect((await routes.generate({ confirm: confirm() })).status).toBe(429);
    const admin = await makeSuperAdmin(await registerUser("settles@example.test"), "sub-settles");
    await age(HELD_AFTER_SECONDS + 1);
    expect((await requestAs(admin, "/api/admin/credits/settle", json("POST", {
      userId: user.id, jobId: await imageJobId(user.id, failed.operationId), outcome: "not-run", evidence: "Checked the provider log",
    }))).status).toBe(200);
    expect((await routes.generate({ confirm: confirm() })).status).toBe(200);
    await age(29 * DAY);
    expect((await routes.generate({ confirm: confirm() })).status).toBe(429);
    await age(DAY + 1);
    expect((await routes.generate({ confirm: confirm() })).status).toBe(200);
    // The Worker stopped midway: nobody knows whether this was charged.
    await age(31 * DAY);
    image = async () => { throw new Error("synthetic outage"); };
    await routes.generate({ confirm: confirm() });
    image = works;
    await age(400 * DAY);
    expect((await routes.generate({ confirm: confirm() })).status).toBe(429);
  });

  it("counts one account's unknown outcomes towards everyone's limit only in their own period", async () => {
    offer(); await fund(100);
    const other = await registerUser("other-confirm@example.test");
    await fund(100, other.id);
    spendCeiling.approved = { accountCredits: PRICE, totalCredits: PRICE, days: 30 };
    const works = image;
    image = async () => { throw new Error("synthetic outage"); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await routes.generate({ confirm: confirm() });
    image = works;
    await age(29 * DAY);
    expect((await routes.generate({ confirm: confirm() }, other)).status).toBe(429);
    await age(DAY + 1);
    // Still held, and still in the way of the account it belongs to.
    expect((await routes.generate({ confirm: confirm() })).status).toBe(429);
    const all = await Promise.all([1, 2, 3].map(() => routes.generate({ confirm: confirm() }, other)));
    expect(all.map((r) => r.status).sort()).toEqual([200, 429, 429]);
    expect((await balance())!.reserved).toBe(PRICE * MICRO);
  });

  it("lets held credits without a recorded time stop only their own account, until they are settled", async () => {
    offer(); await fund(100);
    const other = await registerUser("other-confirm@example.test");
    await fund(100, other.id);
    spendCeiling.approved = { accountCredits: PRICE, totalCredits: PRICE, days: 30 };
    const works = image;
    image = async () => { throw new Error("synthetic outage"); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await routes.generate({ confirm: confirm() });
    image = works;
    // As an earlier Worker leaves it.
    await ageReservations(null);
    expect((await routes.generate({ confirm: confirm() })).status).toBe(429);
    expect((await routes.generate({ confirm: confirm() }, other)).status).toBe(200);
    // The other account's own work leaves the period. The one without a date does not get one.
    await ageReservations(31 * 86_400);
    await env.DB.prepare("UPDATE workspace_credit_reservations SET settlement_event_id = 'synthetic', settled_microcredits = 0, incurred_microcredits = cap_microcredits WHERE settlement_event_id IS NULL").run();
    expect((await routes.generate({ confirm: confirm() }, other)).status).toBe(429);
  });

  it.each(["message", "iterate"] as const)("counts an image that %s could not save, and does not charge for it", async (name) => {
    offer(); await fund(100);
    spendCeiling.approved = { accountCredits: PRICE * 2, totalCredits: 1000, days: 30 };
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The person deletes the project while the image is being made.
    const gone = projectId, goneChat = chatId;
    image = async () => { await env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(gone).run(); return { image: btoa("synthetic") }; };
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      await env.DB.prepare("INSERT OR IGNORE INTO projects (id, user_id, title, category, chat_type) VALUES (?, ?, 'S', 'stage-design', 'concept')").bind(gone, user.id).run();
      await env.DB.prepare("INSERT OR IGNORE INTO project_chats (id, project_id, user_id, title) VALUES (?, ?, ?, 'C')").bind(goneChat, gone, user.id).run();
      seen.push((await routes[name]({ confirm: confirm() })).status);
    }
    // A message says that its chat is gone; its image goes too (chat-outputs.test.ts).
    const lost = name === "message" ? 404 : 500;
    expect(seen).toEqual([lost, lost, 429]);
    expect(await balance()).toEqual({ available: 100 * MICRO, reserved: 0, spent: 0 });
  });

  it("still answers a repeat as a repeat once the ceiling is reached", async () => {
    offer(); await fund(100);
    spendCeiling.approved = { accountCredits: PRICE, totalCredits: PRICE, days: 30 };
    const once = { confirm: confirm() };
    expect((await routes.generate(once)).status).toBe(200);
    const again = await routes.generate(once);
    expect([again.status, await reason(again)]).toEqual([409, "already_finished"]);
  });
});

it("shows credits left reserved by an unknown outcome to their owner and, as a count, to an admin", async () => {
  offer(); await fund(100);
  const credits = async (who = user) => ((await (await requestAs(who, "/api/billing/credits")).json()) as { held?: { count: number; items: unknown[] } }).held;
  image = async () => { throw new Error("No answer"); };
  await routes.generate({ confirm: confirm() });
  await ageReservations(600);
  // Ten minutes: it may still be running.
  expect(await credits()).toEqual({ count: 0, items: [] });
  expect(await recoverySection(env)).toMatchObject({ status: "ok", data: { heldCredits: { count: 0, oldestAt: null } } });
  await ageReservations(30 * 86_400);
  const at = await env.DB.prepare("SELECT created_at AS at FROM workspace_credit_reservations").first<number>("at");
  const since = new Date(at! * 1000).toISOString();
  expect(await credits()).toEqual({ count: 1, items: [{ capability: "generation.image", reserved: PRICE * MICRO, since }] });
  const other = await registerUser("other-confirm@example.test");
  await fund(100, other.id);
  expect(await credits(other)).toEqual({ count: 0, items: [] });
  const report = await recoverySection(env);
  expect(report).toMatchObject({ status: "degraded", reason: "1 credit reservation(s) were never settled", data: { heldCredits: { count: 1, oldestAt: since } } });
  expect(JSON.stringify(report)).not.toContain(user.id);
  // Looking changes nothing.
  expect(await balance()).toEqual({ available: 97 * MICRO, reserved: PRICE * MICRO, spent: 0 });
});

it("counts an image once however often it is sent, and refuses the one over the daily limit with nothing charged (#1274)", async () => {
  offer(); await fund(100);
  const undecide = setPlanValue("concept", "jobs.day", 2);
  try {
    const first = confirm();
    expect((await routes.generate({ confirm: first })).status).toBe(200);
    expect((await routes.generate({ confirm: first })).status).toBe(409);
    // Two at once for the last one.
    const both = await Promise.all([routes.generate({ confirm: confirm() }), routes.generate({ confirm: confirm() })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
    const { details } = (await both.find((r) => r.status === 429)!.json()) as { details: object };
    expect(details).toMatchObject({ reason: "plan_limit", entitlement: "jobs.day", limit: 2, used: 2, resetsAt: expect.stringMatching(/T00:00:00.000Z$/) });
    expect(await balance()).toEqual({ available: (100 - 2 * PRICE) * MICRO, reserved: 0, spent: 2 * PRICE * MICRO });
    // At the limit, the press that ran says so: "nothing was started" would not be true.
    const again = await routes.generate({ confirm: first });
    expect([again.status, await reason(again)]).toEqual([409, "already_finished"]);
    expect((await env.DB.prepare("SELECT used FROM usage_counters WHERE user_id = ? ORDER BY entitlement").bind(user.id).all()).results).toEqual([{ used: 2 }, { used: 2 }]);
  } finally { undecide(); }
});

it("gives the credits back when the count cannot be written", async () => {
  offer(); await fund(100);
  await env.DB.prepare("CREATE TRIGGER refuse_count BEFORE INSERT ON usage_counters BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try { expect((await routes.generate({ confirm: confirm() })).status).toBe(500); } finally { await env.DB.prepare("DROP TRIGGER refuse_count").run(); }
  expect([await balance(), aiCalls]).toEqual([{ available: 100 * MICRO, reserved: 0, spent: 0 }, 0]);
});
