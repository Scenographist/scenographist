/** The monthly statement (#1201) and the comparison with Stripe (#1199). Stripe is simulated and every amount is a fixture. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { creditPolicy } from "../services/credit-policy";
import { creditEntry, type CreditEntry } from "../services/credit-ledger";
import { parseCsv } from "../services/export/csv";
import { compareWithStripe, sweepStripeComparison } from "../services/stripe-comparison";
import { reserveWorkspaceCredits, settleWorkspaceCredits } from "../services/workspace-credits";
import { STATEMENT_ROWS } from "../services/credit-statement";
import { fundWallet, makeSuperAdmin, registerUser, requestAs, resetDatabase, sendStripeEvent, type TestUser } from "./helpers";

const M = 1_000_000, NOW = Math.floor(Date.now() / 1000), HOUR = 3600;
let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("reports@example.test"); });

describe("a monthly statement", () => {
  const add = async (at: string, entry: Partial<CreditEntry> & { microcredits: number }) => {
    const { sql, args } = creditEntry({ userId: user.id, kind: "top_up", sourceId: `s:${at}:${entry.microcredits}`, ...entry }, Date.parse(at) / 1000);
    await env.DB.prepare(sql).bind(...args).run();
  };
  const read = async (query: string, who = user) => requestAs(who, `/api/billing/credits/statement?${query}`);

  it("adds up to the ledger for its month, and to the next month's opening balance", async () => {
    await add("2026-10-31T23:59:59Z", { microcredits: 10 * M });
    await add("2026-11-01T00:00:00Z", { microcredits: 5 * M });
    await add("2026-11-30T23:59:59Z", { microcredits: -2 * M, kind: "refund" });
    await add("2026-12-01T00:00:00Z", { microcredits: 1 * M });
    const november = await (await read("month=2026-11")).json();
    expect(november).toEqual({
      month: "2026-11", ended: true, unit: "microcredits", opening: 10 * M, closing: 13 * M, work: [],
      movements: [{ kind: "top_up", count: 1, microcredits: 5 * M }, { kind: "refund", count: 1, microcredits: -2 * M }],
    });
    expect(await (await read("month=2026-12")).json()).toMatchObject({ opening: 13 * M, closing: 14 * M });
    const file = await read("month=2026-11&format=csv");
    expect([file.headers.get("Content-Type"), file.headers.get("Content-Disposition")]).toEqual(["text/csv; charset=utf-8", 'attachment; filename="scenographist-credits-2026-11.csv"']);
    expect(parseCsv(await file.text()).map((row) => [row[1], row[3], row[4]])).toEqual([
      ["Movement", "Credits", "Balance"], ["opening_balance", "", "10"], ["top_up", "5", "15"], ["refund", "-2", "13"], ["closing_balance", "", "13"],
    ]);
  });

  it("names the kind of work that was charged, and leaves out what was not", async () => {
    await add(new Date(NOW * 1000 - 1000).toISOString(), { microcredits: 10 * M });
    for (const [job, charge] of [["a", 1.5 * M], ["b", 2 * M], ["free", 0]] as const) {
      expect(await reserveWorkspaceCredits(env.DB, user.id, job, { id: "generation.image", version: "v", capMicrocredits: 2 * M })).toBe("reserved");
      await settleWorkspaceCredits(env.DB, user.id, job, `${job}:end`, charge);
    }
    const month = new Date(NOW * 1000).toISOString().slice(0, 7);
    expect(await (await read(`month=${month}`)).json()).toMatchObject({ closing: 6.5 * M, ended: false, work: [{ capability: "generation.image", count: 2, microcredits: 3.5 * M }] });
    const text = await (await read(`month=${month}&format=csv`)).text();
    expect(text).toContain("settlement,generation.image,-1.5,");
    expect(text).not.toContain("free");
  });

  it("refuses a month with too many movements, and hides a refund that took nothing", async () => {
    await add("2026-11-01T00:00:00Z", { microcredits: 5 * M });
    await add("2026-11-02T00:00:00Z", { microcredits: 0, kind: "refund", payment: { ref: "pi_x", amount: 0, currency: "eur" } });
    expect((await (await read("month=2026-11")).json() as { movements: object[] }).movements).toHaveLength(1);
    expect((await (await requestAs(user, "/api/billing/credits/history")).json() as { items: object[] }).items).toHaveLength(1);
    const fill = (count: number, name: string) => env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
      INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, actor_user_id, reason, created_at)
      SELECT ?2, 'adjustment', 1, ?3 || i, 'test', 'test', ?4 FROM n`).bind(count, user.id, name, Date.parse("2026-11-03T00:00:00Z") / 1000).run();
    await fill(STATEMENT_ROWS - 1, "a");
    expect((await read("month=2026-11")).status).toBe(200);
    await fill(1, "b");
    const refused = await read("month=2026-11");
    expect([refused.status, await refused.json()]).toEqual([413, expect.objectContaining({ details: { reason: "statement_too_long" } })]);
  });

  it("names work from the caller's own job only, when another account has a job of the same name", async () => {
    const other = await registerUser("reports-same@example.test"), month = new Date(NOW * 1000).toISOString().slice(0, 7);
    for (const [who, quote] of [[other, "generation.theirs"], [user, "generation.mine"]] as const) {
      await fundWallet(who.id, 10 * M);
      await reserveWorkspaceCredits(env.DB, who.id, "same", { id: quote, version: "v", capMicrocredits: M });
      await settleWorkspaceCredits(env.DB, who.id, "same", "same:end", M);
    }
    expect(await (await read(`month=${month}`)).json()).toMatchObject({ work: [{ capability: "generation.mine", count: 1, microcredits: M }] });
  });

  it("shows only the caller's own credits, and refuses a month that is not one", async () => {
    await add("2026-11-01T00:00:00Z", { microcredits: 5 * M });
    const other = await registerUser("reports-other@example.test");
    expect(await (await read("month=2026-11", other)).json()).toMatchObject({ opening: 0, closing: 0, movements: [] });
    for (const query of ["", "month=2026-13", "month=2026-1", "month=2099-01", "month=x"]) expect([query, (await read(query)).status]).toEqual([query, 400]);
  });
});

describe("the comparison with Stripe", () => {
  const SECRET = "sk_test_reports";
  let stripe: any[], asked: URL[], errors: ReturnType<typeof vi.spyOn>, n = 0;
  const event = (type: string, object: object, created = NOW - 5 * HOUR) => ({ id: `evt_${++n}`, object: "event", livemode: false, created, type, data: { object } });
  const topUp = (id: string, extra: object = {}) => event("checkout.session.completed", { id: `cs_${id}`, object: "checkout.session", mode: "payment", payment_status: "paid", payment_intent: id,
    customer: "cus_1", client_reference_id: user.id, amount_subtotal: 1000, amount_total: 1200, currency: "eur", metadata: { userId: user.id, packId: "ten", purpose: "credit_top_up" }, ...extra });
  const refund = (id: string, payment: string, status = "succeeded", created?: number) => event("refund.updated", { id, object: "refund", amount: 500, payment_intent: payment, status }, created);
  const arrive = async (...events: object[]) => { for (const e of events) { stripe.push(e); expect((await sendStripeEvent(e)).status).toBe(200); } };
  const compare = async (days = 2) => compareWithStripe(env.DB, SECRET, days);
  const ledger = () => env.DB.prepare("SELECT COUNT(*) AS n FROM credit_ledger").first("n");

  beforeEach(() => {
    stripe = []; asked = [];
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
    creditPolicy.topUps = { packs: [{ id: "ten", credits: 10, amount: 1000, currency: "eur", priceId: "p" }], lifetime: "never", perDay: 9, maxBalanceCredits: 999 };
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input); asked.push(url);
      expect([init?.method ?? "GET", url.pathname]).toEqual(["GET", "/v1/events"]);
      const types = url.searchParams.getAll("types[]"), from = Number(url.searchParams.get("created[gte]")), to = Number(url.searchParams.get("created[lte]"));
      const all = stripe.filter((e) => types.includes(e.type) && e.created >= from && e.created <= to);
      const start = all.findIndex((e) => e.id === url.searchParams.get("starting_after")) + 1;
      return Response.json({ data: all.slice(start, start + 2), has_more: start + 2 < all.length });
    }));
  });
  afterEach(() => { creditPolicy.topUps = null; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("reports nothing when both agree, over several pages", async () => {
    await arrive(topUp("pi_1"), topUp("pi_2"), topUp("pi_3"), refund("re_1", "pi_1"), refund("re_2", "pi_2"), refund("re_2", "pi_2", "failed"), refund("re_3", "pi_3", "failed"),
      event("charge.dispute.closed", { id: "dp_1", object: "dispute", amount: 1000, payment_intent: "pi_3", status: "lost" }));
    expect(await compare()).toMatchObject({ events: 8, complete: true, differences: [] });
    expect(asked.length).toBe(4);
  });

  it("names each kind of difference, and corrects none", async () => {
    await arrive(topUp("pi_1"), topUp("pi_2"));
    stripe.push(topUp("pi_missed"), refund("re_missed", "pi_1"));
    stripe[1].data.object.amount_total = 900;
    const { sql, args } = creditEntry({ userId: user.id, kind: "top_up", microcredits: M, sourceId: "payment:pi_invented", payment: { ref: "pi_invented", amount: 100, currency: "eur" } }, NOW - 6 * HOUR);
    await env.DB.prepare(sql).bind(...args).run();
    const before = await ledger(), report = await compare();
    expect(report.differences).toEqual([
      { check: "not-in-ledger", count: 2, sample: ["payment:pi_missed", "refund:re_missed"] },
      { check: "not-in-stripe", count: 1, sample: ["payment:pi_invented"] },
      { check: "other-amount", count: 1, sample: ["payment:pi_2"] },
    ]);
    expect(await ledger()).toBe(before);
    expect(await compare()).toEqual(report);
  });

  const dispute = (type: string, id: string, payment: string, status: string) => event(`charge.dispute.${type}`, { id, object: "dispute", amount: 1000, payment_intent: payment, status });

  it("finds a lost event that changes an earlier one: a refund sent back, a dispute opened or won", async () => {
    await arrive(topUp("pi_1"), topUp("pi_2"), topUp("pi_3"), refund("re_1", "pi_1"), dispute("created", "dp_2", "pi_2", "needs_response"));
    stripe.push(refund("re_1", "pi_1", "failed"), dispute("closed", "dp_2", "pi_2", "won"), dispute("created", "dp_3", "pi_3", "needs_response"));
    const lost = stripe.slice(-3);
    expect((await compare()).differences).toEqual([{ check: "not-in-ledger", count: 3, sample: ["dispute-closed:dp_2", "dispute-opened:dp_3", "refund-failed:re_1"] }]);
    for (const e of lost) expect((await sendStripeEvent(e)).status).toBe(200);
    expect((await compare()).differences).toEqual([]);
  });

  it("names money that gave no credits, whether or not sending the event again would help", async () => {
    // Received while nothing was sold, and received for a pack that is not in the list.
    const { topUps } = creditPolicy;
    creditPolicy.topUps = null;
    await arrive(topUp("pi_before"));
    creditPolicy.topUps = topUps;
    await arrive(topUp("pi_unknown", { metadata: { userId: user.id, packId: "gone", purpose: "credit_top_up" } }));
    expect((await compare()).differences).toEqual([{ check: "paid-without-credits", count: 2, sample: ["payment:pi_before", "payment:pi_unknown"] }]);
    expect(await ledger()).toBe(0);
  });

  it("does not report what is not a purchase of credits, what is too new, or a refund recorded earlier", async () => {
    await arrive(topUp("pi_1"));
    const early = refund("re_old", "pi_1", "succeeded", NOW - 20 * 86_400);
    expect((await sendStripeEvent(early)).status).toBe(200);
    stripe.push(refund("re_old", "pi_1"), topUp("pi_plan", { mode: "subscription" }), topUp("pi_unpaid", { payment_status: "unpaid" }), { ...topUp("pi_new"), created: NOW - 60 });
    expect((await compare()).differences).toEqual([]);
  });

  it("does not call a row invented when Stripe had more than could be read", async () => {
    await arrive(topUp("pi_1"));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [{ ...topUp("pi_plan", { mode: "subscription" }) }], has_more: true })));
    expect(await compare()).toMatchObject({ complete: false, differences: [] });
  });

  it("runs once a day, logs names and counts only, and stays off until credits are sold", async () => {
    stripe.push(topUp("pi_missed"));
    const settings = { DB: env.DB, STRIPE_SECRET_KEY: SECRET }, day = new Date(NOW * 1000).toISOString().slice(0, 10);
    const four = Date.parse(`${day}T04:00:00Z`);
    stripe[0].created = four / 1000 - 5 * HOUR;
    expect(await sweepStripeComparison(settings, four + HOUR * 1000)).toBeNull();
    await sweepStripeComparison(settings, four);
    expect(errors.mock.calls).toContainEqual(["Stripe comparison: not-in-ledger", { count: 1 }]);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(user.id);
    asked = []; creditPolicy.topUps = null;
    expect(await sweepStripeComparison(settings, four)).toBeNull();
    const admin = await makeSuperAdmin(await registerUser("reports-admin@example.test"), "108500000000000000050");
    expect((await requestAs(admin, "/api/admin/credits/stripe-comparison")).status).toBe(503);
    expect((await requestAs(admin, "/api/admin/credits/stripe-comparison?days=30")).status).toBe(400);
    expect(asked).toEqual([]);
  });
});
