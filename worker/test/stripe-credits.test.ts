/**
 * Credits from Stripe (#1077, #1078, #1191, #1198). Every event is synthetic and
 * signed with the test secret; no Stripe account is used. The amounts are
 * fixtures, not proposed prices or allowances.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { creditAccount, creditHistory, expireCredits, reconcileCredits } from "../services/credit-ledger";
import { planMatrix } from "../../shared/plans";
import { creditPolicy } from "../services/credit-policy";
import { listPrices } from "../services/stripe";
import { reserveWorkspaceCredits, settleWorkspaceCredits } from "../services/workspace-credits";
import { json, registerUser, requestAs, resetDatabase, sendStripeEvent, type TestUser } from "./helpers";

const M = 1_000_000, NOW = Math.floor(Date.now() / 1000), MONTH = 30 * 86_400;
let user: TestUser, n = 0, errors: ReturnType<typeof vi.spyOn>;

const event = (type: string, object: object, extra: object = {}) =>
  ({ id: `evt_${++n}`, object: "event", livemode: false, created: NOW, type, data: { object }, ...extra });
const invoice = (id: string, extra: object = {}, line: object = {}) => event("invoice.paid", {
  id, object: "invoice", customer: "cus_1", status: "paid", billing_reason: "subscription_cycle", amount_paid: 2000, currency: "eur",
  payment_intent: `pi_${id}`, subscription_details: { metadata: { userId: user.id } },
  lines: { data: [{ price: { lookup_key: "studio" }, period: { end: NOW + MONTH }, ...line }] }, ...extra,
});
const paid = (extra: object = {}, type = "checkout.session.completed") => event(type, {
  id: "cs_1", object: "checkout.session", mode: "payment", payment_status: "paid", payment_intent: "pi_top", customer: "cus_1",
  client_reference_id: user.id, amount_subtotal: 1000, amount_total: 1000, currency: "eur", metadata: { userId: user.id, packId: "ten", purpose: "credit_top_up" }, ...extra,
});
const refund = (id: string, amount: number, extra: object = {}) =>
  event("refund.updated", { id, object: "refund", amount, payment_intent: "pi_top", status: "succeeded", ...extra });
const dispute = (status: string, extra: object = {}) =>
  event(status === "won" || status === "lost" ? "charge.dispute.closed" : "charge.dispute.created", { id: "dp_1", object: "dispute", amount: 1000, payment_intent: "pi_top", status, ...extra });
const send = async (body: object) => (await sendStripeEvent(body)).status;
const account = () => creditAccount(env.DB, user.id);
const rows = async () => (await creditHistory(env.DB, user.id)).items.map((i) => [i.kind, i.microcredits / M]).reverse();
const link = (customer: string | null, id = user.id) => env.DB.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ?").bind(customer, id).run();
const spend = async (credits: number) => {
  const job = `job-${++n}`;
  expect(await reserveWorkspaceCredits(env.DB, user.id, job, { id: "q", version: "v", capMicrocredits: credits * M })).toBe("reserved");
  await settleWorkspaceCredits(env.DB, user.id, job, `${job}:end`, credits * M);
};
const logged = () => errors.mock.calls.map((call: unknown[]) => String(call[0]));

const monthly = (studio: number | null, production: number | null) => {
  planMatrix.studio["credits.monthly"] = studio; planMatrix.production["credits.monthly"] = production;
};

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("stripe-credits@example.test");
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  creditPolicy.monthly = { lifetime: "period" };
  monthly(100, 400);
  creditPolicy.topUps = {
    packs: [{ id: "ten", credits: 10, amount: 1000, currency: "eur", priceId: "price_ten" }, { id: "old", credits: 5, amount: 400, currency: "eur", priceId: "price_old", retired: true }],
    lifetime: "never", perDay: 2, maxBalanceCredits: 25,
  };
});
afterEach(async () => {
  creditPolicy.monthly = null; creditPolicy.topUps = null; monthly(null, null);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  expect((await reconcileCredits(env.DB)).differences).toEqual([]);
});

describe("a plan's monthly credits", () => {
  it("come once per paid invoice and last for its month, however often it is sent", async () => {
    await link("cus_1");
    const first = invoice("in_1");
    expect(await Promise.all([send(first), send(first), send({ ...first, id: "evt_other" })])).toEqual([200, 200, 200]);
    expect(await account()).toMatchObject({ available: 100 * M, lots: [{ origin: "monthly_grant", remaining: 100 * M, expiresAt: new Date((NOW + MONTH) * 1000).toISOString() }] });
    expect(await rows()).toEqual([["monthly_grant", 100]]);
    expect(await send(invoice("in_2"))).toBe(200);
    expect((await account())!.available).toBe(200 * M);
  });

  it("are not granted until the owner approves an amount", async () => {
    creditPolicy.monthly = null;
    expect(await send(invoice("in_1"))).toBe(200);
    creditPolicy.monthly = { lifetime: "period" };
    monthly(null, 400);
    expect(await send(invoice("in_2"))).toBe(200);
    expect(await account()).toBeNull();
  });

  it.each([
    ["a trial at zero", { amount_paid: 0 }, {}, []],
    ["a change of plan in mid-month", { billing_reason: "subscription_update" }, {}, []],
    ["another product", {}, { price: { lookup_key: "sticker" } }, ["Stripe credits: a paid subscription invoice names no known plan"]],
    ["only a proration line", {}, { proration: true }, ["Stripe credits: a paid subscription invoice names no known plan"]],
    ["no end of the month", {}, { period: {} }, ["Stripe credits: the approved monthly credits are not usable"]],
    ["an unpaid invoice", { status: "open" }, {}, ["Stripe credits: a paid invoice could not be read"]],
  ])("bring nothing for %s", async (_, extra, line, log) => {
    expect(await send(invoice("in_1", extra, line))).toBe(200);
    expect([await account(), logged()]).toEqual([null, log]);
  });

  it("follow the plan of each invoice: an upgrade and a downgrade count from the next renewal", async () => {
    await link("cus_1");
    await send(invoice("in_1", { billing_reason: "subscription_create" }));
    await send(invoice("in_up", { billing_reason: "subscription_update" }, { price: { lookup_key: "production" } }));
    await send(invoice("in_2", {}, { price: { lookup_key: "production" } }));
    await send(invoice("in_3"));
    expect(await rows()).toEqual([["monthly_grant", 100], ["monthly_grant", 400], ["monthly_grant", 100]]);
  });

  it("arrive before the account is linked, and only to the account our checkout named", async () => {
    // Stripe can send the invoice before the checkout event that links the customer.
    expect(await send(invoice("in_1"))).toBe(200);
    expect((await account())!.available).toBe(100 * M);
    const other = await registerUser("other-stripe@example.test");
    await link("cus_other", other.id);
    // A payment by someone else's customer, naming this account.
    expect(await send(invoice("in_2", { customer: "cus_other" }))).toBe(503);
    await link("cus_mine");
    expect(await send(invoice("in_3", { customer: "cus_1" }))).toBe(503);
    expect(await send(invoice("in_4", { customer: "cus_nobody", subscription_details: null }))).toBe(503);
    expect([(await account())!.available, await creditAccount(env.DB, other.id)]).toEqual([100 * M, null]);
    expect(new Set(logged())).toEqual(new Set(["Stripe credits: a paid invoice belongs to no account"]));
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/example\.test|cus_/);
  });

  /** As API versions since March 2025 send it (stripe-node 23.4 types): no price object, no payment. */
  const current = (id: string) => invoice(id, { payment_intent: undefined, subscription_details: undefined, parent: { type: "subscription_details", subscription_details: { metadata: { userId: user.id } } } },
    { price: undefined, pricing: { type: "price_details", price_details: { price: "price_studio", product: "prod_1" } }, parent: { subscription_item_details: { proration: false } } });
  const stripe = (answers: Record<string, unknown>) => vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const found = answers[String(url).replace("https://api.stripe.com/v1", "")];
    return found ? Response.json(found) : Response.json({}, { status: 500 });
  }));
  const PRICE = "/prices/price_studio", PAYMENT = (id: string) => `/invoices/${id}?expand[]=payments`;

  it("read the current invoice shape, and give the credits back with that payment", async () => {
    await link("cus_1");
    stripe({ [PRICE]: { lookup_key: "studio" }, [PAYMENT("in_1")]: { payments: { data: [{ status: "canceled", payment: { payment_intent: "pi_no" } }, { status: "paid", payment: { type: "payment_intent", payment_intent: "pi_now" } }] } } });
    expect(await send(current("in_1"))).toBe(200);
    expect((await account())!.available).toBe(100 * M);
    expect(await send(refund("re_1", 2000, { payment_intent: "pi_now" }))).toBe(200);
    expect(await rows()).toEqual([["monthly_grant", 100], ["refund", -100]]);
  });

  it("wait for the retry when Stripe cannot say which plan or payment it was", async () => {
    await link("cus_1");
    stripe({ [PAYMENT("in_1")]: { payments: { data: [] } } });
    const first = current("in_1");
    expect(await send(first)).toBe(502);
    stripe({ [PRICE]: { lookup_key: "studio" } });
    expect(await send(first)).toBe(502);
    expect(await send(invoice("in_2", {}, { price: undefined }))).toBe(503);
    expect(await account()).toBeNull();
    stripe({ [PRICE]: { lookup_key: "studio" }, [PAYMENT("in_1")]: { payments: { data: [] } } });
    expect(await send(first)).toBe(200);
    expect((await account())!.available).toBe(100 * M);
  });

  it("are rolled back with the receipt when the write fails, and arrive on the retry", async () => {
    const body = invoice("in_1");
    await env.DB.prepare("CREATE TRIGGER credit_probe BEFORE INSERT ON credit_lots BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END").run();
    expect(await send(body)).toBe(500);
    await env.DB.prepare("DROP TRIGGER credit_probe").run();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM stripe_events").first("n")).toBe(0);
    expect(await send(body)).toBe(200);
    expect(await rows()).toEqual([["monthly_grant", 100]]);
  });
});

describe("buying credits", () => {
  const buy = (body: object = {}) => requestAs(user, "/api/billing/credits/top-up", json("POST", { packId: "ten", operationId: "top-up-operation-1", ...body }));
  const offers = async () => (await requestAs(user, "/api/billing/credits/top-ups")).json();

  it("is not offered until the owner approves prices, and then lists what is still sold", async () => {
    expect(await offers()).toEqual({ offered: true, reason: "ok", expiresAfterDays: null, packs: [{ id: "ten", credits: 10, amount: 1000, currency: "eur" }] });
    creditPolicy.topUps = null;
    expect(await offers()).toEqual({ offered: false, reason: "price_missing", expiresAfterDays: null, packs: [] });
    const stripe = vi.fn(); vi.stubGlobal("fetch", stripe);
    expect((await buy()).status).toBe(503);
    expect(stripe).not.toHaveBeenCalled();
  });

  it("starts one payment for a repeated press, names the account from the session, and grants nothing itself", async () => {
    const calls: { key: string | null; body: URLSearchParams }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/customers")) return Response.json({ id: "cus_1" });
      calls.push({ key: new Headers(init.headers).get("Idempotency-Key"), body: new URLSearchParams(String(init.body)) });
      return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/1" });
    }));
    expect((await buy()).status).toBe(200); expect((await buy()).status).toBe(200);
    expect(new Set(calls.map((c) => c.key)).size).toBe(1);
    expect(Object.fromEntries(calls[0].body)).toMatchObject({ mode: "payment", "line_items[0][price]": "price_ten", client_reference_id: user.id, "metadata[userId]": user.id, "metadata[packId]": "ten" });
    expect(await account()).toBeNull();
    expect((await buy({ userId: "someone-else" })).status).toBe(400);
    expect((await buy({ packId: "old" })).status).toBe(400);
    expect((await buy({ credits: 1000 })).status).toBe(400);
  });

  it("stops at the approved count and balance, and while a payment is disputed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/1" })));
    const reason = async () => ((await (await buy()).json()) as { details: { reason: string } }).details.reason;
    await send(paid());
    creditPolicy.topUps!.maxBalanceCredits = 19;
    expect(await reason()).toBe("max_balance");
    creditPolicy.topUps!.maxBalanceCredits = 100;
    expect((await buy()).status).toBe(200);
    await send(paid({ payment_intent: "pi_two" }));
    expect(await reason()).toBe("top_up_count");
    creditPolicy.topUps!.perDay = 9;
    await send(dispute("needs_response"));
    expect(await reason()).toBe("frozen");
  });

  it("grants a payment once, links a new customer, and never undoes the plan", async () => {
    await env.DB.prepare("UPDATE users SET subscription_tier = 'studio', subscription_status = 'active' WHERE id = ?").bind(user.id).run();
    expect(await Promise.all([send(paid()), send(paid()), send(paid({}, "checkout.session.async_payment_succeeded"))])).toEqual([200, 200, 200]);
    expect(await rows()).toEqual([["top_up", 10]]);
    expect(await env.DB.prepare("SELECT stripe_customer_id AS c, subscription_tier AS t FROM users WHERE id = ?").bind(user.id).first()).toEqual({ c: "cus_1", t: "studio" });
  });

  it("waits for a delayed payment, and grants nothing if it fails", async () => {
    await send(paid({ payment_status: "unpaid" }));
    await send(paid({ payment_status: "unpaid" }, "checkout.session.async_payment_failed"));
    expect(await account()).toBeNull();
    await send(paid({}, "checkout.session.async_payment_succeeded"));
    expect(await rows()).toEqual([["top_up", 10]]);
  });

  it.each([
    ["another amount", { amount_subtotal: 1 }], ["another currency", { currency: "usd" }], ["no payment", { payment_intent: null }],
    ["no total", { amount_total: null }], ["a total of zero", { amount_total: 0 }],
    ["an unknown amount of credits", { metadata: { userId: "USER", packId: "million", purpose: "credit_top_up" } }],
    ["two different accounts", { client_reference_id: "someone-else" }],
  ])("grants nothing for %s, and says so in the log", async (_, extra) => {
    const fixed = JSON.parse(JSON.stringify(extra).replace("USER", user.id)) as object;
    expect(await send(paid(fixed))).toBe(200);
    expect(await account()).toBeNull();
    expect(logged()).toHaveLength(1);
  });

  it("grants nothing for another customer, and ignores a payment that is not a top-up", async () => {
    await link("cus_mine");
    await send(paid());
    expect(logged()).toEqual(["Stripe credits: a paid top-up belongs to no account, or to another customer"]);
    await send(paid({ metadata: {} }));
    expect([await account(), logged().length]).toEqual([null, 1]);
  });

  it("comes back to a page that names the purchase, also for an account Stripe does not know yet", async () => {
    const bodies: URLSearchParams[] = [], customers: URLSearchParams[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = new URLSearchParams(String(init.body));
      if (url.endsWith("/customers")) { customers.push(body); return Response.json({ id: "cus_1" }); }
      bodies.push(body);
      return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/1" });
    }));
    expect((await buy()).status).toBe(200);
    expect(bodies[0].get("success_url")).toMatch(/\/settings\?purchase=\{CHECKOUT_SESSION_ID\}$/);
    expect(bodies[0].get("cancel_url")).toMatch(/\/settings\?purchase=cancelled$/);
    await buy({ operationId: "top-up-operation-2" });
    expect(bodies.map((body) => body.get("customer"))).toEqual(["cus_1", "cus_1"]);
    expect(customers.map((body) => Object.fromEntries(body))).toEqual([{ "metadata[userId]": user.id, email: user.email }]);
  });

  it.each(["one after the other", "at the same moment"])("credits both payments of a new buyer who opened two tabs %s", async (how) => {
    // Like Stripe: a new customer per request, and one per payment page that names none.
    const pages: string[] = []; let made = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/customers")) return Response.json({ id: `cus_new_${++made}` });
      pages.push(new URLSearchParams(String(init.body)).get("customer") ?? `cus_new_${++made}`);
      return Response.json({ id: "cs_1", url: "https://checkout.stripe.com/c/pay/1" });
    }));
    const tabs = [() => buy({ operationId: "top-up-operation-1" }), () => buy({ operationId: "top-up-operation-2" })];
    const answers = how === "at the same moment" ? await Promise.all(tabs.map((tab) => tab())) : [await tabs[0](), await tabs[1]()];
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect(await Promise.all(pages.map((customer, i) => send(paid({ customer, payment_intent: `pi_tab_${i}` }))))).toEqual([200, 200]);
    expect(await rows()).toEqual([["top_up", 10], ["top_up", 10]]);
    expect(logged()).toEqual([]);
  });

  it("opens no payment page when the customer record cannot be made", async () => {
    const stripe = vi.fn(async (_url: string) => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", stripe);
    expect((await buy()).status).toBe(502);
    expect(stripe.mock.calls.map(([url]) => url)).toEqual(["https://api.stripe.com/v1/customers"]);
    expect(await env.DB.prepare("SELECT stripe_customer_id AS c FROM users WHERE id = ?").bind(user.id).first("c")).toBeNull();
  });

  it("is not offered with a key that the purchase would refuse", async () => {
    const original = env.STRIPE_SECRET_KEY;
    try {
      env.STRIPE_SECRET_KEY = "sk_live_synthetic";
      expect(await offers()).toEqual({ offered: false, reason: "setting_missing", expiresAfterDays: null, packs: [] });
      expect((await buy()).status).toBe(503);
    } finally { env.STRIPE_SECRET_KEY = original; }
  });

  it("still honours a payment for an amount that is no longer sold", async () => {
    await send(paid({ amount_subtotal: 400, amount_total: 400, metadata: { userId: user.id, packId: "old", purpose: "credit_top_up" } }));
    expect(await rows()).toEqual([["top_up", 5]]);
  });
});

describe("how one purchase stands", () => {
  const ID = "cs_test_a1B2c3";
  const ask = (as = user, id = ID) => requestAs(as, `/api/billing/credits/purchases/${id}`);
  /** Stripe's answer for the purchase, with the payment as our read asks for it. */
  const page = (extra: object = {}) => ({
    id: ID, mode: "payment", status: "complete", payment_status: "paid", payment_intent: { id: "pi_top", status: "succeeded" }, customer: "cus_1",
    client_reference_id: user.id, metadata: { userId: user.id, packId: "ten", purpose: "credit_top_up" }, ...extra,
  });
  const stripe = (answer: () => Response | Promise<Response>) => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => answer());
    vi.stubGlobal("fetch", fetched);
    return fetched;
  };
  const state = async (extra?: object) => { stripe(() => Response.json(page(extra))); return (await ask()).json(); };

  it("says added only once the ledger has the credits, and asking adds nothing", async () => {
    expect(await state()).toEqual({ state: "confirming", paid: true });
    expect(await state()).toEqual({ state: "confirming", paid: true });
    expect(await account()).toBeNull();
    await send(paid());
    const fetched = stripe(() => Response.json(page()));
    const answers = await Promise.all([ask(), ask()]);
    for (const res of answers) {
      expect([res.status, res.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
      expect(await res.json()).toEqual({ state: "added", microcredits: 10 * M });
    }
    expect(fetched.mock.calls.map(([url, init]) => [url, init?.method])).toEqual(Array(2).fill([`https://api.stripe.com/v1/checkout/sessions/${ID}?expand[]=payment_intent`, "GET"]));
    expect(await rows()).toEqual([["top_up", 10]]);
    // What is sold now does not matter for a purchase already made.
    creditPolicy.topUps = null;
    expect(await state()).toEqual({ state: "added", microcredits: 10 * M });
  });

  it.each([
    ["left open", { status: "open", payment_status: "unpaid", payment_intent: null }, { state: "not_paid" }],
    ["left until it expired", { status: "expired", payment_status: "unpaid", payment_intent: null }, { state: "not_paid" }],
    ["paid by a slow method", { payment_status: "unpaid", payment_intent: { id: "pi_top", status: "processing" } }, { state: "confirming", paid: false }],
    ["paid by a slow method that then failed", { payment_status: "unpaid", payment_intent: { id: "pi_top", status: "requires_payment_method" } }, { state: "failed" }],
    ["cancelled after it was finished", { payment_status: "unpaid", payment_intent: { id: "pi_top", status: "canceled" } }, { state: "failed" }],
  ])("knows a purchase that was %s", async (_, extra, expected) => {
    expect(await state(extra)).toEqual(expected);
  });

  it("is told to nobody else, and says no more than for an id that does not exist", async () => {
    await send(paid());
    const other = await registerUser("other-buyer@example.test");
    stripe(() => Response.json(page()));
    const theirs = await ask(other), refused = await theirs.json() as { error: string };
    stripe(() => Response.json({ error: { type: "invalid_request_error", code: "resource_missing", message: `No such checkout.session: ${ID}` } }, { status: 404 }));
    const none = await ask(), missing = await none.json() as { error: string };
    expect([theirs.status, none.status, refused.error, missing.error]).toEqual([404, 404, "Not found", "Not found"]);
    // Another kind of checkout of this account is not a purchase of credits.
    stripe(() => Response.json(page({ mode: "subscription", metadata: { userId: user.id } })));
    expect((await ask()).status).toBe(404);
    expect(logged()).toEqual([]);
  });

  it("sends Stripe nothing that is not shaped like its id", async () => {
    const fetched = stripe(() => Response.json(page()));
    for (const id of ["cs_1", "pi_top", "cs_test_", "cs_test_a%2F..%2Fcustomers", "cs_test_a%3Fexpand", "%7BCHECKOUT_SESSION_ID%7D", `cs_test_${"a".repeat(201)}`])
      expect((await ask(user, id)).status, id).toBe(404);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("says that it cannot tell when Stripe cannot be read, and never logs the id", async () => {
    stripe(() => { throw new Error("no network"); });
    expect((await ask()).status).toBe(504);
    stripe(() => Response.json({ error: { type: "api_error", message: ID } }, { status: 500 }));
    expect((await ask()).status).toBe(502);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(ID);
    const original = env.STRIPE_SECRET_KEY;
    try { env.STRIPE_SECRET_KEY = undefined; expect((await ask()).status).toBe(503); } finally { env.STRIPE_SECRET_KEY = original; }
  });
});

describe("refunds and disputes", () => {
  it("takes back what the money bought, once per refund, and adds up exactly over partial refunds", async () => {
    creditPolicy.topUps!.packs[0].credits = 1;
    await send(paid());
    const third = [refund("re_1", 333), refund("re_2", 333), refund("re_3", 334)];
    await Promise.all([...third, ...third.map((e) => ({ ...e, id: `${e.id}-again` }))].map(send));
    expect(await account()).toMatchObject({ available: 0, debt: 0 });
    const { results } = await env.DB.prepare("SELECT SUM(microcredits) AS total, COUNT(*) AS n FROM credit_ledger WHERE kind = 'refund'").all();
    expect(results).toEqual([{ total: -M, n: 3 }]);
  });

  it("takes the same share of the credits as of the money when tax was charged", async () => {
    // 10.00 and 2.00 tax. Half the money back is half the credits, and the rest of it is the rest.
    await send(paid({ amount_total: 1200 }));
    await send(refund("re_1", 600));
    expect((await account())!.available).toBe(5 * M);
    await send(refund("re_2", 599));
    expect((await account())!.available).toBeGreaterThan(0);
    await send(refund("re_3", 1));
    expect(await account()).toMatchObject({ available: 0, debt: 0 });
  });

  it("records what was already spent as debt", async () => {
    await send(paid()); await spend(7);
    await send(refund("re_1", 1000));
    expect(await account()).toMatchObject({ available: 0, debt: 7 * M });
    await send(paid({ payment_intent: "pi_two" }));
    expect(await account()).toMatchObject({ available: 3 * M, debt: 0 });
  });

  it("leaves more reserved than is left when reserved credits are refunded", async () => {
    await send(paid());
    expect(await reserveWorkspaceCredits(env.DB, user.id, "job-open", { id: "q", version: "v", capMicrocredits: 10 * M })).toBe("reserved");
    await send(refund("re_1", 1000));
    // Settings words this state from these figures (client/src/components/billing/token-balance.tsx).
    expect(await account()).toMatchObject({ available: 0, reserved: 10 * M, debt: 0, lots: [] });
  });

  it("records a refund and a lost dispute of an account that was deleted meanwhile", async () => {
    await send(paid()); await spend(4);
    await env.DB.prepare("DELETE FROM sessions").run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
    expect(await send(refund("re_1", 500))).toBe(200);
    expect(await send(dispute("lost", { amount: 500 }))).toBe(200);
    expect(await rows()).toEqual([["top_up", 10], ["settlement", -4], ["refund", -5], ["dispute_lost", -5]]);
    expect(await account()).toMatchObject({ available: 0, debt: 4 * M });
  });

  it("does not take expired credits back a second time", async () => {
    await link("cus_1");
    await send(invoice("in_1", {}, { period: { end: NOW - 1 } }));
    expect((await account())!.available).toBe(0);
    await send(refund("re_1", 2000, { payment_intent: "pi_in_1" }));
    expect(await account()).toMatchObject({ available: 0, debt: 0 });
    expect(await rows()).toEqual([["monthly_grant", 100], ["expiry", -100], ["refund", 0]]);
  });

  it("does not take credits again that expired after a failed refund gave them back", async () => {
    await link("cus_1");
    const end = NOW + 3600, of = { payment_intent: "pi_in_1" };
    await send(invoice("in_1", {}, { period: { end } }));
    await send(refund("re_1", 2000, of)); await send(refund("re_1", 2000, { ...of, status: "failed" }));
    expect((await account())!.available).toBe(100 * M);
    await expireCredits(env.DB, null, end + 1).run();
    await send(invoice("in_2", {}, { period: { end: end + 30 * 86_400 } }));
    await send(refund("re_2", 2000, of));
    expect(await account()).toMatchObject({ available: 100 * M, debt: 0 });
    expect((await rows()).at(-1)).toEqual(["refund", 0]);
  });

  it("waits for a pending refund, and gives the credits back when the bank rejects one", async () => {
    await send(paid());
    await send(refund("re_1", 1000, { status: "pending" }));
    expect((await account())!.available).toBe(10 * M);
    await send(refund("re_1", 1000));
    expect((await account())!.available).toBe(0);
    const failed = refund("re_1", 1000, { status: "failed" });
    await send(failed); await send({ ...failed, id: "evt_failed_again" });
    expect((await account())!.available).toBe(10 * M);
    // A second attempt takes them again.
    await send(refund("re_2", 1000));
    expect(await account()).toMatchObject({ available: 0, debt: 0 });
  });

  it("changes nothing when the bank's rejection comes before the refund itself", async () => {
    await send(paid());
    await send(refund("re_1", 1000, { status: "failed" }));
    expect((await account())!.available).toBe(10 * M);
    await send(refund("re_1", 1000));
    expect(await account()).toMatchObject({ available: 10 * M, debt: 0 });
    // The money can still be returned by another refund, once.
    await send(refund("re_2", 1000));
    expect(await account()).toMatchObject({ available: 0, debt: 0 });
  });

  it("asks Stripe to send a refund again when its payment has not arrived, but not for ever", async () => {
    const early = refund("re_1", 1000);
    expect(await send(early)).toBe(503);
    await send(paid());
    expect(await send(early)).toBe(200);
    expect((await account())!.available).toBe(0);
    expect(await send(refund("re_9", 1000, { payment_intent: "pi_unknown" }))).toBe(503);
    expect(await send({ ...refund("re_9", 1000, { payment_intent: "pi_unknown" }), created: NOW - 2 * 86_400 })).toBe(200);
    creditPolicy.monthly = null; creditPolicy.topUps = null;
    expect(await send(refund("re_9", 1000, { payment_intent: "pi_unknown" }))).toBe(200);
  });

  it.each([["won", 10, 0], ["lost", 0, 1]] as const)("stops paid work during a dispute; %s decides it", async (outcome, available, taken) => {
    await send(paid());
    await send(dispute("needs_response"));
    expect(await reserveWorkspaceCredits(env.DB, user.id, "during", { id: "q", version: "v", capMicrocredits: M })).toBe("frozen");
    await send(dispute(outcome)); await send(dispute(outcome));
    // A late first event does not reopen it.
    await send(dispute("needs_response"));
    expect(await account()).toMatchObject({ frozen: false, available: available * M, debt: 0 });
    expect((await rows()).filter(([kind]) => kind === "dispute_lost")).toHaveLength(taken);
  });

  it.each([["prevented", "charge.dispute.closed"], ["prevented", "charge.dispute.updated"], ["a_new_status", "charge.dispute.closed"], ["warning_closed", "charge.dispute.closed"]])(
    "does not leave the account stopped when a dispute ends as %s (%s)", async (status, type) => {
      await send(paid());
      await send(dispute("needs_response"));
      expect((await account())!.frozen).toBe(true);
      await send({ ...dispute(status), type }); await send(dispute("needs_response"));
      expect(await account()).toMatchObject({ frozen: false, available: 10 * M, debt: 0 });
      expect(logged()).toContain("Stripe credits: a payment dispute ended without a decision; check whether the money was returned");
      // The buyer got the money back: its refund takes the credits, once.
      await send(refund("re_1", 1000));
      expect(await account()).toMatchObject({ available: 0, debt: 0 });
    });

  it("understands a decision that arrives before the dispute, and ignores a bank's question", async () => {
    await send(paid());
    await send(dispute("warning_needs_response", { id: "dp_question" }));
    expect((await account())!.frozen).toBe(false);
    await send(dispute("lost")); await send(dispute("needs_response"));
    expect(await account()).toMatchObject({ frozen: false, available: 0 });
  });

  it("does not take the same money twice when a refunded payment is also lost in a dispute", async () => {
    await send(paid());
    await send(refund("re_1", 1000)); await send(dispute("lost"));
    expect(await account()).toMatchObject({ available: 0, debt: 0 });
  });
});

describe("the Stripe client", () => {
  it("refuses an event from the other Stripe mode, whichever way round", async () => {
    expect(await send({ ...paid(), livemode: true })).toBe(400);
    const live = { ...env, STRIPE_SECRET_KEY: "sk_live_synthetic" };
    const original = env.STRIPE_SECRET_KEY;
    try {
      env.STRIPE_SECRET_KEY = live.STRIPE_SECRET_KEY;
      expect(await send(paid())).toBe(400);
      expect(await send({ ...paid(), livemode: true })).toBe(200);
      for (const key of [undefined, "", "pk_live_x"]) {
        env.STRIPE_SECRET_KEY = key;
        expect(await send({ ...paid({ payment_intent: "pi_other" }), livemode: true })).toBe(503);
      }
    } finally { env.STRIPE_SECRET_KEY = original; }
    expect(await send({ ...paid(), livemode: undefined })).toBe(400);
    expect(app).toBeDefined();
  });

  it("retries a read once, and says when Stripe does not answer", async () => {
    const down = vi.fn(async () => { throw new DOMException("timeout", "TimeoutError"); });
    vi.stubGlobal("fetch", down);
    await expect(listPrices("sk_test")).rejects.toMatchObject({ status: 504 });
    expect(down).toHaveBeenCalledTimes(2);
    let calls = 0;
    vi.stubGlobal("fetch", async () => (++calls === 1 ? new Response("", { status: 500 }) : Response.json({ data: [] })));
    expect(await listPrices("sk_test")).toEqual({ data: [] });
    vi.stubGlobal("fetch", async () => Response.json({ error: { type: "invalid_request_error", code: "resource_missing", message: "No such customer: cus_private" } }, { status: 400 }));
    await expect(listPrices("sk_test")).rejects.toMatchObject({ status: 502 });
    expect(errors.mock.calls.at(-1)).toEqual(["Stripe request failed", { status: 400, type: "invalid_request_error", code: "resource_missing" }]);
  });

  it("reads every page of prices", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const after = new URL(url).searchParams.get("starting_after");
      return Response.json(after ? { data: [{ id: "price_101" }], has_more: false } : { data: Array.from({ length: 100 }, (_, i) => ({ id: `price_${i + 1}` })), has_more: true });
    });
    expect((await listPrices("sk_test")).data).toHaveLength(101);
  });

  it("refuses a price list that it cannot read to its end", async () => {
    const page = (data: object[]) => async () => Response.json({ data, has_more: true });
    let n = 0;
    for (const [answer, reads] of [
      [page([]), 1],
      [page([{ id: "price_1" }, {}]), 1],
      [page([{ id: "price_same" }]), 2],
      [async () => Response.json({ data: [{ id: `price_${n++}` }], has_more: true }), 10],
    ] as const) {
      const stripe = vi.fn(answer);
      vi.stubGlobal("fetch", stripe);
      await expect(listPrices("sk_test")).rejects.toMatchObject({ status: 502 });
      expect(stripe).toHaveBeenCalledTimes(reads);
    }
  });
});
