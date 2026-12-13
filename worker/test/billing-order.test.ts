/**
 * #472: webhook delivery order, events before account linking, replay.
 * Locally signed synthetic livemode:false events. The Stripe client's outbound
 * fetch is stubbed; any request other than a read of one customer's
 * subscriptions fails the test.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerUser, request, resetDatabase } from "./helpers";

const T = 1_800_000_100;
const CUSTOMER = "cus_synthetic_order";
const SUBSCRIPTION = "sub_synthetic_order";

const READ = `https://api.stripe.com/v1/subscriptions?customer=${CUSTOMER}&status=all&limit=100`;

interface Synthetic {
  id?: string;
  status: string;
  lookupKey: string;
  customer?: string;
  created?: number;
}
/** What the stubbed Stripe reports for the customer: one subscription or several. */
let authoritative: Synthetic | Synthetic[] | "unavailable";
let hasMore: boolean;
let outbound: Array<{ method: string; url: string }>;

beforeEach(async () => {
  await resetDatabase();
  authoritative = "unavailable";
  hasMore = false;
  outbound = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    outbound.push({ method, url });
    if (method !== "GET" || url !== READ) throw new Error(`unexpected outbound call: ${method} ${url}`);
    if (authoritative === "unavailable") return new Response("synthetic outage", { status: 500 });
    const subscriptions = Array.isArray(authoritative) ? authoritative : [authoritative];
    return Response.json({
      object: "list",
      has_more: hasMore,
      data: subscriptions.map((subscription) => ({
        id: subscription.id ?? SUBSCRIPTION,
        object: "subscription",
        livemode: false,
        customer: subscription.customer ?? CUSTOMER,
        created: subscription.created ?? T - 100,
        status: subscription.status,
        items: { data: [{ price: { id: "price_synthetic", lookup_key: subscription.lookupKey, product: "prod_synthetic" } }] },
      })),
    });
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.exec("DROP TRIGGER IF EXISTS order_write_probe; DROP TABLE IF EXISTS order_write_count");
});

interface EventOptions {
  created?: number | null;
  userId?: string;
  lookupKey?: string;
  status?: string;
  customer?: string;
  subscription?: string;
}
function subscriptionEvent(id: string, type: "updated" | "deleted", options: EventOptions = {}) {
  const { created = T, userId, lookupKey = "studio", status = "active", customer = CUSTOMER, subscription = SUBSCRIPTION } = options;
  const object: Record<string, unknown> = {
    id: subscription,
    object: "subscription",
    livemode: false,
    customer,
    status: type === "deleted" ? "canceled" : status,
    metadata: userId ? { userId } : {},
    items: { data: [{ price: { lookup_key: lookupKey } }] },
  };
  return JSON.stringify({
    id,
    object: "event",
    livemode: false,
    ...(created === null ? {} : { created }),
    type: `customer.subscription.${type}`,
    data: { object },
  });
}
function checkoutEvent(id: string, userId: string, customer = CUSTOMER) {
  return JSON.stringify({
    id,
    object: "event",
    livemode: false,
    created: T + 5,
    type: "checkout.session.completed",
    data: { object: { id: "cs_synthetic_order", object: "checkout.session", customer, subscription: SUBSCRIPTION, metadata: { userId } } },
  });
}
async function send(body: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("whsec_test_secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  const signature = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const response = await request("/api/stripe/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${timestamp},v1=${signature}` },
    body,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
async function plan(userId: string) {
  return (await env.DB.prepare(
    "SELECT subscription_tier AS tier, subscription_status AS status, subscription_event_at AS at, stripe_customer_id AS customer FROM users WHERE id = ?",
  ).bind(userId).first<{ tier: string; status: string | null; at: number | null; customer: string | null }>())!;
}
async function count(table: "stripe_events" | "stripe_pending_events") {
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
}
async function probeAccountWrites() {
  await env.DB.exec(`CREATE TABLE order_write_count (n INTEGER NOT NULL); INSERT INTO order_write_count VALUES (0);
    CREATE TRIGGER order_write_probe AFTER UPDATE OF subscription_tier, subscription_status, stripe_customer_id ON users BEGIN UPDATE order_write_count SET n = n + 1; END`);
  return async () => (await env.DB.prepare("SELECT n FROM order_write_count").first<{ n: number }>())!.n;
}
const ok = { status: 200, body: { received: true } };
const duplicate = { status: 200, body: { received: true, duplicate: true } };

describe("equal-timestamp update and delete (#472)", () => {
  const orders = [
    ["update then delete", ["updated", "deleted"]],
    ["delete then update", ["deleted", "updated"]],
  ] as const;

  it.each(orders)("%s ends on the plan Stripe reports as cancelled", async (_name, order) => {
    const user = await registerUser("order-cancelled@example.test");
    authoritative = { status: "canceled", lookupKey: "studio" };
    for (const type of order) expect(await send(subscriptionEvent(`evt_${type}`, type, { userId: user.id }))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "concept", status: "canceled", at: T, customer: CUSTOMER });
    // Only the second, tying delivery reads the customer's subscriptions back.
    expect(outbound).toEqual([{ method: "GET", url: READ }]);
  });

  it.each(orders)("%s ends on the plan Stripe reports as still active", async (_name, order) => {
    // The tie is settled by the subscription's state, not by "a delete wins".
    const user = await registerUser("order-active@example.test");
    authoritative = { status: "active", lookupKey: "studio" };
    for (const type of order) expect(await send(subscriptionEvent(`evt_${type}`, type, { userId: user.id }))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(outbound).toHaveLength(1);
  });

  it("does not settle a tie when the subscription cannot be read; the retried event then applies once", async () => {
    const user = await registerUser("order-outage@example.test");
    expect(await send(subscriptionEvent("evt_updated", "updated", { userId: user.id }))).toEqual(ok);
    const before = await plan(user.id);
    const deleted = subscriptionEvent("evt_deleted", "deleted", { userId: user.id });

    expect((await send(deleted)).status).toBe(502);
    expect(await plan(user.id)).toEqual(before);
    expect(await count("stripe_events")).toBe(1);

    authoritative = { status: "canceled", lookupKey: "studio" };
    expect(await send(deleted)).toEqual(ok);
    expect(await plan(user.id)).toMatchObject({ tier: "concept", status: "canceled" });
    expect(await count("stripe_events")).toBe(2);
  });

  it.each([
    ["update(new) then delete(old)", ["updated", "deleted"]],
    ["delete(old) then update(new)", ["deleted", "updated"]],
  ] as const)("%s for two subscriptions of one customer ends on the paying one", async (_name, order) => {
    const user = await registerUser("order-two-subscriptions@example.test");
    // Listed in both directions: the answer must not depend on list order either.
    const reported: Synthetic[] = [
      { id: "sub_synthetic_old", status: "canceled", lookupKey: "production", created: T - 50 },
      { id: "sub_synthetic_new", status: "active", lookupKey: "studio", created: T },
    ];
    authoritative = order[0] === "updated" ? reported : [...reported].reverse();
    for (const type of order) {
      const subscription = type === "deleted" ? "sub_synthetic_old" : "sub_synthetic_new";
      expect(await send(subscriptionEvent(`evt_${type}`, type, { userId: user.id, subscription }))).toEqual(ok);
    }
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(outbound).toEqual([{ method: "GET", url: READ }]);
  });

  it.each([
    ["update(new) then delete(old)", ["updated", "deleted"]],
    ["delete(old) then update(new)", ["deleted", "updated"]],
  ] as const)("control: %s ends free when neither subscription is paying; the newer one gives the status", async (_name, order) => {
    const user = await registerUser("order-two-unpaid@example.test");
    authoritative = [
      { id: "sub_synthetic_old", status: "canceled", lookupKey: "production", created: T - 50 },
      { id: "sub_synthetic_new", status: "past_due", lookupKey: "studio", created: T },
    ];
    for (const type of order) {
      const subscription = type === "deleted" ? "sub_synthetic_old" : "sub_synthetic_new";
      expect(await send(subscriptionEvent(`evt_${type}`, type, { userId: user.id, subscription }))).toEqual(ok);
    }
    expect(await plan(user.id)).toEqual({ tier: "concept", status: "past_due", at: T, customer: CUSTOMER });
  });

  it.each([
    ["no subscriptions", [], false],
    ["more subscriptions than one page", [{ status: "active", lookupKey: "production" }], true],
  ] as const)("does not settle a tie when Stripe reports %s", async (_name, reported, more) => {
    const user = await registerUser("order-unusable@example.test");
    expect(await send(subscriptionEvent("evt_updated", "updated", { userId: user.id }))).toEqual(ok);
    authoritative = [...reported];
    hasMore = more;
    expect((await send(subscriptionEvent("evt_deleted", "deleted", { userId: user.id }))).status).toBe(502);
    expect(await plan(user.id)).toMatchObject({ tier: "studio", status: "active" });
    expect(await count("stripe_events")).toBe(1);
  });

  it("does not put a customer id that is not shaped like one into a Stripe URL", async () => {
    const user = await registerUser("order-shape@example.test");
    const customer = "cus_synthetic/../../charges?x=1";
    expect(await send(subscriptionEvent("evt_updated", "updated", { userId: user.id, customer }))).toEqual(ok);
    expect((await send(subscriptionEvent("evt_deleted", "deleted", { userId: user.id, customer }))).status).toBe(400);
    expect(await plan(user.id)).toMatchObject({ tier: "studio", status: "active" });
    expect(await count("stripe_events")).toBe(1);
    expect(outbound).toEqual([]);
  });

  it("refuses a subscription that belongs to another customer", async () => {
    const user = await registerUser("order-foreign@example.test");
    expect(await send(subscriptionEvent("evt_updated", "updated", { userId: user.id }))).toEqual(ok);
    authoritative = { status: "active", lookupKey: "production", customer: "cus_synthetic_other" };
    expect((await send(subscriptionEvent("evt_deleted", "deleted", { userId: user.id }))).status).toBe(502);
    expect(await plan(user.id)).toMatchObject({ tier: "studio", status: "active" });
  });

  it("control: strictly newer and strictly older events are ordered without reading Stripe", async () => {
    const user = await registerUser("order-control@example.test");
    expect(await send(subscriptionEvent("evt_first", "updated", { userId: user.id }))).toEqual(ok);
    expect(await send(subscriptionEvent("evt_newer", "updated", { userId: user.id, created: T + 1, lookupKey: "production" }))).toEqual(ok);
    expect(await send(subscriptionEvent("evt_older", "deleted", { userId: user.id, created: T - 1 }))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "production", status: "active", at: T + 1, customer: CUSTOMER });
    expect(outbound).toEqual([]);
  });

  it("control: a second event with the same timestamp and the same plan needs no read and changes nothing", async () => {
    const user = await registerUser("order-same@example.test");
    expect(await send(subscriptionEvent("evt_created", "updated", { userId: user.id }))).toEqual(ok);
    const writes = await probeAccountWrites();
    expect(await send(subscriptionEvent("evt_updated", "updated", { userId: user.id }))).toEqual(ok);
    expect(await writes()).toBe(0);
    expect(outbound).toEqual([]);
  });

  it("an undated event against a dated account is reconciled, not applied on arrival", async () => {
    const user = await registerUser("order-undated@example.test");
    expect(await send(subscriptionEvent("evt_updated", "updated", { userId: user.id }))).toEqual(ok);
    authoritative = { status: "active", lookupKey: "studio" };
    expect(await send(subscriptionEvent("evt_undated", "deleted", { userId: user.id, created: null }))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(outbound).toHaveLength(1);
  });

  it("a replayed tie-breaking event has no second effect and no second read", async () => {
    const user = await registerUser("order-replay@example.test");
    authoritative = { status: "canceled", lookupKey: "studio" };
    const updated = subscriptionEvent("evt_updated", "updated", { userId: user.id });
    const deleted = subscriptionEvent("evt_deleted", "deleted", { userId: user.id });
    expect(await send(updated)).toEqual(ok);
    expect(await send(deleted)).toEqual(ok);
    const settled = await plan(user.id);
    const writes = await probeAccountWrites();

    // Stripe now reports something else; a replay must not pick it up.
    authoritative = { status: "active", lookupKey: "production" };
    expect(await send(deleted)).toEqual(duplicate);
    expect(await send(updated)).toEqual(duplicate);
    expect(await plan(user.id)).toEqual(settled);
    expect(await writes()).toBe(0);
    expect(await count("stripe_events")).toBe(2);
    expect(outbound).toHaveLength(1);
  });
});

describe("an event that arrives before the account is linked (#472)", () => {
  it("stays pending, survives its own replay, and is applied once when checkout links the account", async () => {
    const user = await registerUser("early-link@example.test");
    const early = subscriptionEvent("evt_early", "updated");
    const writes = await probeAccountWrites();

    expect(await send(early)).toEqual({ status: 200, body: { received: true, pending: true } });
    expect(await send(early)).toEqual(duplicate);
    expect(await plan(user.id)).toEqual({ tier: "concept", status: null, at: null, customer: null });
    expect(await count("stripe_pending_events")).toBe(1);
    expect(await writes()).toBe(0);

    const checkout = checkoutEvent("evt_checkout", user.id);
    expect(await send(checkout)).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(await count("stripe_pending_events")).toBe(0);
    expect(await writes()).toBe(1);

    expect(await send(early)).toEqual(duplicate);
    expect(await send(checkout)).toEqual(duplicate);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(await writes()).toBe(1);
    expect(await count("stripe_events")).toBe(2);
    expect(outbound).toEqual([]);
  });

  it("is applied when a later subscription event carrying the user id links the account, unless that event is newer", async () => {
    const user = await registerUser("early-metadata@example.test");
    expect((await send(subscriptionEvent("evt_early", "updated", { lookupKey: "production" }))).body).toEqual({ received: true, pending: true });
    // Older than the pending event: it links the customer, the pending plan wins.
    expect(await send(subscriptionEvent("evt_linking", "updated", { userId: user.id, created: T - 1 }))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "production", status: "active", at: T, customer: CUSTOMER });
    expect(await count("stripe_pending_events")).toBe(0);

    const other = await registerUser("early-metadata-newer@example.test");
    const customer = "cus_synthetic_newer";
    expect((await send(subscriptionEvent("evt_early_2", "updated", { customer, lookupKey: "production" }))).body).toEqual({ received: true, pending: true });
    expect(await send(subscriptionEvent("evt_linking_2", "updated", { userId: other.id, customer, created: T + 1 }))).toEqual(ok);
    expect(await plan(other.id)).toEqual({ tier: "studio", status: "active", at: T + 1, customer });
    expect(await count("stripe_pending_events")).toBe(0);
    expect(outbound).toEqual([]);
  });

  it.each([
    ["update then delete", ["updated", "deleted"]],
    ["delete then update", ["deleted", "updated"]],
  ] as const)("pending %s with equal timestamps converge when linked", async (_name, order) => {
    const user = await registerUser("early-tie@example.test");
    for (const type of order) expect((await send(subscriptionEvent(`evt_${type}`, type))).body).toEqual({ received: true, pending: true });
    expect(await count("stripe_pending_events")).toBe(2);
    expect(outbound).toEqual([]);

    authoritative = { status: "canceled", lookupKey: "studio" };
    expect(await send(checkoutEvent("evt_checkout", user.id))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "concept", status: "canceled", at: T, customer: CUSTOMER });
    expect(await count("stripe_pending_events")).toBe(0);
    expect(outbound).toHaveLength(1);
  });

  it("control: linking one customer leaves another customer's pending event alone", async () => {
    const user = await registerUser("early-other@example.test");
    expect((await send(subscriptionEvent("evt_foreign", "updated", { customer: "cus_synthetic_unrelated", lookupKey: "production" }))).body).toEqual({ received: true, pending: true });
    expect(await send(checkoutEvent("evt_checkout", user.id))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "concept", status: null, at: null, customer: CUSTOMER });
    const left = await env.DB.prepare("SELECT event_id, customer_id FROM stripe_pending_events").all();
    expect(left.results).toEqual([{ event_id: "evt_foreign", customer_id: "cus_synthetic_unrelated" }]);
  });

  it("an event delivered after linking is applied directly and leaves nothing pending", async () => {
    const user = await registerUser("late-link@example.test");
    expect(await send(checkoutEvent("evt_checkout", user.id))).toEqual(ok);
    expect(await send(subscriptionEvent("evt_after", "updated"))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(await count("stripe_pending_events")).toBe(0);
  });

  it("a pending event is not stranded when the account is linked between planning and commit", async () => {
    const user = await registerUser("early-race@example.test");
    const batch = env.DB.batch.bind(env.DB);
    let raced = false;
    vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
      if (!raced) {
        raced = true;
        // The early event has been planned as pending; checkout commits first.
        await env.DB.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ?").bind(CUSTOMER, user.id).run();
      }
      return batch(statements);
    });
    expect(await send(subscriptionEvent("evt_early", "updated"))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(await count("stripe_pending_events")).toBe(0);
    expect(await count("stripe_events")).toBe(1);
  });
});

describe("the account is changed by another delivery between planning and commit (#472)", () => {
  /**
   * Run `interfere` just before each of the webhook's first `times` commits and
   * count those commits. Telemetry also batches, so a webhook commit is the
   * batch that follows the preparation of an event receipt.
   */
  function raceBeforeCommit(times: number, interfere: (call: number) => Promise<unknown>) {
    const prepare = env.DB.prepare.bind(env.DB);
    const batch = env.DB.batch.bind(env.DB);
    const commits = { count: 0 };
    let receiptPrepared = false;
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.includes("INTO stripe_events")) receiptPrepared = true;
      return prepare(sql);
    });
    vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
      if (receiptPrepared) {
        receiptPrepared = false;
        commits.count += 1;
        if (commits.count <= times) await interfere(commits.count);
      }
      return batch(statements);
    });
    return commits;
  }

  it("re-plans against the changed account row instead of overwriting a newer plan", async () => {
    const user = await registerUser("lock-row@example.test");
    // Planned against a never-dated account, the event would set studio at T.
    const commits = raceBeforeCommit(1, () =>
      env.DB.prepare("UPDATE users SET stripe_customer_id = ?, subscription_tier = 'production', subscription_status = 'active', subscription_event_at = ? WHERE id = ?")
        .bind(CUSTOMER, T + 10, user.id)
        .run(),
    );
    expect(await send(subscriptionEvent("evt_raced", "updated", { userId: user.id }))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "production", status: "active", at: T + 10, customer: CUSTOMER });
    expect(commits.count).toBe(2);
    expect(await count("stripe_events")).toBe(1);
    expect(outbound).toEqual([]);
  });

  it("re-plans when an event became pending for the customer being linked, so it is not stranded", async () => {
    const user = await registerUser("lock-pending@example.test");
    // Checkout was planned with nothing pending; an early event then lands.
    const commits = raceBeforeCommit(1, () =>
      env.DB.prepare(
        "INSERT INTO stripe_pending_events (event_id, customer_id, subscription_id, created, tier, status, received_at) VALUES ('evt_landed', ?, ?, ?, 'studio', 'active', ?)",
      )
        .bind(CUSTOMER, SUBSCRIPTION, T, new Date().toISOString())
        .run(),
    );
    expect(await send(checkoutEvent("evt_checkout", user.id))).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(await count("stripe_pending_events")).toBe(0);
    expect(commits.count).toBe(2);
  });

  it("answers 503 without a receipt after four lost races, and the retried event then applies once", async () => {
    const user = await registerUser("lock-exhausted@example.test");
    const commits = raceBeforeCommit(4, (call) =>
      env.DB.prepare("UPDATE users SET subscription_tier = 'production', subscription_status = 'active', subscription_event_at = ? WHERE id = ?")
        .bind(T - 100 + call, user.id)
        .run(),
    );
    const event = subscriptionEvent("evt_contended", "updated", { userId: user.id });
    expect((await send(event)).status).toBe(503);
    expect(commits.count).toBe(4);
    expect(await count("stripe_events")).toBe(0);
    expect(await plan(user.id)).toEqual({ tier: "production", status: "active", at: T - 96, customer: null });

    expect(await send(event)).toEqual(ok);
    expect(await plan(user.id)).toEqual({ tier: "studio", status: "active", at: T, customer: CUSTOMER });
    expect(await count("stripe_events")).toBe(1);
    expect(await send(event)).toEqual(duplicate);
  });

  it("reads Stripe once for a delivery that is planned twice", async () => {
    const user = await registerUser("lock-one-read@example.test");
    expect(await send(subscriptionEvent("evt_updated", "updated", { userId: user.id }))).toEqual(ok);
    authoritative = { status: "canceled", lookupKey: "studio" };
    // Still a tie after the race, so the second plan needs the answer again.
    const commits = raceBeforeCommit(1, () =>
      env.DB.prepare("UPDATE users SET subscription_tier = 'production' WHERE id = ?").bind(user.id).run(),
    );
    expect(await send(subscriptionEvent("evt_deleted", "deleted", { userId: user.id }))).toEqual(ok);
    expect(commits.count).toBe(2);
    expect(await plan(user.id)).toEqual({ tier: "concept", status: "canceled", at: T, customer: CUSTOMER });
    expect(outbound).toEqual([{ method: "GET", url: READ }]);
  });
});
