/** When a plan renews or ends, read from Stripe. Synthetic subscriptions only; every other outbound call fails the test. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const NOW = Math.floor(Date.now() / 1000), END = NOW + 20 * 86_400, CUSTOMER = "cus_synthetic_plan";
const NOTHING = { renewsAt: null, endsAt: null, amount: null, currency: null };
const iso = (at: number) => new Date(at * 1000).toISOString();
const price = { id: "price_1", lookup_key: "studio", product: "prod_1", unit_amount: 1234, currency: "eur", recurring: { interval: "month", interval_count: 1 } };
const item = { quantity: 1, current_period_end: END, price };
const subscription = (extra: object = {}) => ({
  id: "sub_1", customer: CUSTOMER, status: "active", created: NOW - 86_400, cancel_at: null, cancel_at_period_end: false, schedule: null,
  pause_collection: null, discounts: [], automatic_tax: { enabled: false }, items: { data: [item] },
  default_payment_method: { card: { last4: "4242" } }, ...extra,
});

let user: TestUser, stripe: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;
const listed = (...data: object[]) => { stripe.mockImplementation(async () => Response.json({ data, has_more: false })); };
const account = (tier: string, customer: string | null) =>
  env.DB.prepare("UPDATE users SET subscription_tier = ?, subscription_status = 'active', stripe_customer_id = ? WHERE id = ?").bind(tier, customer, user.id).run();
const ask = async (as = user) => {
  const res = await requestAs(as, "/api/billing/plan");
  expect([res.status, res.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
  return res.json();
};

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("plan-renewal@example.test");
  await account("studio", CUSTOMER);
  vi.spyOn(console, "error").mockImplementation(() => {});
  stripe = vi.fn<(url: string) => Promise<Response>>();
  vi.stubGlobal("fetch", stripe);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("says when the plan renews and its price, and nothing about the card", async () => {
  listed(subscription());
  expect(await ask()).toEqual({ renewsAt: iso(END), endsAt: null, amount: 1234, currency: "eur" });
  expect(stripe.mock.calls.map(([url]) => url)).toEqual([`https://api.stripe.com/v1/subscriptions?customer=${CUSTOMER}&status=all&limit=100`]);
});

it("reads the older answer too, where the subscription holds the date", async () => {
  listed(subscription({ current_period_end: END, items: { data: [{ price }] } }));
  expect(await ask()).toEqual({ renewsAt: iso(END), endsAt: null, amount: 1234, currency: "eur" });
});

it.each([
  ["at the end of the month", { cancel_at_period_end: true }, END],
  ["on a set day before then", { cancel_at: END - 86_400 }, END - 86_400],
  ["on the day the month ends", { cancel_at: END }, END],
])("says that it ends, and does not renew, when it is cancelled %s", async (_, extra, at) => {
  listed(subscription(extra));
  expect(await ask()).toEqual({ ...NOTHING, endsAt: iso(at) });
});

it("says that it renews first when it ends after this month, without an amount for a month that can be short", async () => {
  listed(subscription({ cancel_at: END + 340 * 86_400 }));
  expect(await ask()).toEqual({ ...NOTHING, renewsAt: iso(END), endsAt: iso(END + 340 * 86_400) });
});

it.each([
  ["a discount", { discounts: ["di_1"] }], ["tax", { automatic_tax: { enabled: true } }],
  ["two seats", { items: { data: [{ ...item, quantity: 2 }] } }], ["a second item", { items: { data: [item, item] } }],
  ["a yearly price", { items: { data: [{ ...item, price: { ...price, recurring: { interval: "year" } } }] } }],
])("gives the date without an amount for %s", async (_, extra) => {
  listed(subscription(extra));
  expect(await ask()).toEqual({ ...NOTHING, renewsAt: iso(END) });
});

it.each([
  ["a planned change", { schedule: "sub_sched_1" }], ["a pause", { pause_collection: { behavior: "void" } }],
  ["an end when the month is not known", { cancel_at: END, items: { data: [{ price }] } }],
  ["a later end while payment is paused", { cancel_at: END + 86_400, pause_collection: { behavior: "void" } }],
  ["a date that has passed", { items: { data: [{ ...item, current_period_end: NOW - 60 }] } }],
  ["no date", { items: { data: [{ price }] } }], ["no items", { items: { data: [] } }],
  ["another plan than the one recorded", { items: { data: [{ ...item, price: { ...price, lookup_key: "production" } }] } }],
  ["a subscription that has ended", { status: "canceled" }], ["another customer's subscription", { customer: "cus_other" }],
])("gives no date for %s", async (_, extra) => {
  listed(subscription(extra));
  expect(await ask()).toEqual(NOTHING);
});

it("uses the subscription that is paid, not one that has ended", async () => {
  listed(subscription({ id: "sub_old", status: "canceled", created: NOW, items: { data: [{ ...item, current_period_end: END + 5 }] } }), subscription());
  expect(await ask()).toMatchObject({ renewsAt: iso(END) });
});

it("gives no date when Stripe cannot be read", async () => {
  stripe.mockImplementation(async () => { throw new Error("no network"); });
  expect(await ask()).toEqual(NOTHING);
  stripe.mockImplementation(async () => new Response("", { status: 500 }));
  expect(await ask()).toEqual(NOTHING);
  listed();
  expect(await ask()).toEqual(NOTHING);
});

it("does not ask Stripe for the free plan, without a customer record or without a key", async () => {
  await account("concept", CUSTOMER);
  expect(await ask()).toEqual(NOTHING);
  await account("studio", null);
  expect(await ask()).toEqual(NOTHING);
  await account("studio", CUSTOMER);
  // Another account asks about itself only.
  expect(await ask(await registerUser("plan-other@example.test"))).toEqual(NOTHING);
  const original = env.STRIPE_SECRET_KEY;
  try { env.STRIPE_SECRET_KEY = undefined; expect(await ask()).toEqual(NOTHING); } finally { env.STRIPE_SECRET_KEY = original; }
  expect(stripe).not.toHaveBeenCalled();
});
