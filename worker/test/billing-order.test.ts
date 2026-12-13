/**
 * #472: webhook delivery order, events before account linking, replay.
 * Locally signed synthetic livemode:false events. The Stripe client's outbound
 * fetch is stubbed; any request other than a subscription read fails the test.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerUser, request, resetDatabase } from "./helpers";

const T = 1_800_000_100;
const CUSTOMER = "cus_synthetic_order";
const SUBSCRIPTION = "sub_synthetic_order";

type Authoritative = { status: string; lookupKey: string; customer?: string } | "unavailable";
let authoritative: Authoritative;
let outbound: Array<{ method: string; url: string }>;

beforeEach(async () => {
  await resetDatabase();
  authoritative = "unavailable";
  outbound = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    outbound.push({ method, url });
    if (method !== "GET" || url !== `https://api.stripe.com/v1/subscriptions/${SUBSCRIPTION}`) {
      throw new Error(`unexpected outbound call: ${method} ${url}`);
    }
    if (authoritative === "unavailable") return new Response("synthetic outage", { status: 500 });
    return Response.json({
      id: SUBSCRIPTION,
      object: "subscription",
      livemode: false,
      customer: authoritative.customer ?? CUSTOMER,
      status: authoritative.status,
      items: { data: [{ price: { id: "price_synthetic", lookup_key: authoritative.lookupKey, product: "prod_synthetic" } }] },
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
}
function subscriptionEvent(id: string, type: "updated" | "deleted", options: EventOptions = {}) {
  const { created = T, userId, lookupKey = "studio", status = "active", customer = CUSTOMER } = options;
  const object: Record<string, unknown> = {
    id: SUBSCRIPTION,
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
    // Only the second, tying delivery reads the subscription back.
    expect(outbound).toEqual([{ method: "GET", url: `https://api.stripe.com/v1/subscriptions/${SUBSCRIPTION}` }]);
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
