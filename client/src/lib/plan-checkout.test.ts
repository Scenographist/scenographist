import { afterEach, expect, it, vi } from "vitest";
import {
  CHECKOUT_PENDING_TTL_MS,
  PLAN_INTENT_TTL_MS,
  clearCheckoutPending,
  currentTier,
  isCheckoutPending,
  markCheckoutPending,
  peekPlanIntent,
  planAction,
  planActionMessage,
  planIntentFromSearch,
  planPriceText,
  priceForTier,
  rememberPlanIntent,
  isBillingUnavailable,
  runPlanAction,
  takePlanIntent,
  type StripeProduct,
} from "./plan-checkout";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

const price = (id: string, over: Partial<StripeProduct["prices"][number]> = {}): StripeProduct["prices"][number] => ({
  id,
  unit_amount: 4900,
  currency: "usd",
  recurring: { interval: "month" },
  active: true,
  lookup_key: null,
  ...over,
});
const product = (tier: string, prices: StripeProduct["prices"], over: Partial<StripeProduct> = {}): StripeProduct => ({
  id: `prod_${tier}`,
  name: `${tier} plan`,
  description: null,
  active: true,
  metadata: { tier },
  prices,
  ...over,
});
const catalogue: StripeProduct[] = [
  product("concept", [price("price_concept", { unit_amount: 0, lookup_key: "concept" })]),
  // A product named "Production" but tagged studio must not be taken for Production.
  product("studio", [price("price_studio_year", { recurring: { interval: "year" }, lookup_key: "studio_year" }), price("price_studio", { lookup_key: "studio" })], { name: "Production-grade Studio" }),
  product("production", [price("price_old", { active: false }), price("price_metered", { recurring: { interval: "month", usage_type: "metered" } }), price("price_production", { unit_amount: 9900, lookup_key: "production" })]),
];

it("matches each plan by metadata tier and its flat monthly price only", () => {
  expect(priceForTier(catalogue, "studio")?.id).toBe("price_studio");
  expect(priceForTier(catalogue, "production")?.id).toBe("price_production");
  expect(priceForTier(catalogue, "concept")?.unit_amount).toBe(0);
  // The webhook assigns the plan from the lookup key: a price without the
  // tier's key would take payment and leave the buyer on the free tier.
  expect(priceForTier([product("studio", [price("price_unkeyed")])], "studio")).toBeNull();
  expect(priceForTier([product("studio", [price("price_mislabelled", { lookup_key: "production" })])], "studio")).toBeNull();
  expect(priceForTier([product("studio", [price("p", { recurring: { interval: "month", interval_count: 3 }, lookup_key: "studio" })])], "studio")).toBeNull();
  expect(priceForTier([product("studio", [price("p", { lookup_key: "studio" })], { active: false })], "studio")).toBeNull();
  expect(priceForTier([], "studio")).toBeNull();
});

it("finds the one price for sale whatever else carries the plan's tag, in any order", () => {
  const sold = product("studio", [price("price_sold", { lookup_key: "studio" })], { id: "prod_new" });
  const others = [
    product("studio", [price("price_legacy", { lookup_key: "legacy" })], { id: "prod_legacy" }),
    product("studio", [], { id: "prod_empty" }),
    product("studio", [price("price_retired", { lookup_key: "studio" })], { id: "prod_retired", active: false }),
  ];
  const free = { subscriptionTier: "concept", stripeCustomerId: null };
  for (let at = 0; at <= others.length; at++) {
    const listed = [...others.slice(0, at), sold, ...others.slice(at)];
    for (const products of [listed, [...listed].reverse()]) {
      expect(planAction(free, "studio", products)).toEqual({ kind: "checkout", priceId: "price_sold" });
      expect(planPriceText(products, "studio")).toBe(planPriceText([sold], "studio"));
    }
  }
  expect(priceForTier(others, "studio")).toBeNull();
});

it("sells nothing when two prices claim the same plan", () => {
  const cheap = product("studio", [price("price_a", { unit_amount: 100, lookup_key: "studio" })], { id: "prod_a" });
  const dear = product("studio", [price("price_b", { unit_amount: 9900, lookup_key: "studio" })], { id: "prod_b" });
  for (const products of [[cheap, dear], [dear, cheap], [product("studio", [...cheap.prices, ...dear.prices])]]) {
    expect(planAction({ subscriptionTier: "concept" }, "studio", products)).toEqual({ kind: "unavailable" });
    expect(planPriceText(products, "studio")).toBeNull();
  }
  // A price on a second Concept product is a listed price: the plan is not shown as free.
  const empty = product("concept", [], { id: "prod_empty" });
  expect(planPriceText([empty], "concept")).toBe("Free");
  expect(planPriceText([empty, product("concept", [price("price_paid")])], "concept")).toBeNull();
});

it("reads the stored plan and treats anything unknown as the free tier", () => {
  expect(currentTier({ subscriptionTier: "studio" })).toBe("studio");
  expect(currentTier({ subscriptionTier: "enterprise" })).toBe("concept");
  expect(currentTier(null)).toBe("concept");
});

it("checks out free users, sends paid subscribers to the billing portal and never sells the current plan", () => {
  const free = { subscriptionTier: "concept", stripeCustomerId: null };
  expect(planAction(free, "studio", catalogue)).toEqual({ kind: "checkout", priceId: "price_studio" });
  // Priced in Stripe, and still not on sale: neither checkout nor a portal switch.
  expect(planAction(free, "production", catalogue)).toEqual({ kind: "closed" });
  expect(planAction(free, "concept", catalogue)).toEqual({ kind: "current" });
  expect(planAction(free, "studio", [])).toEqual({ kind: "unavailable" });
  const studio = { subscriptionTier: "studio", stripeCustomerId: "cus_1" };
  // A second subscription would bill twice; plan changes go through the portal.
  expect(planAction({ ...studio, subscriptionTier: "production" }, "studio", catalogue)).toEqual({ kind: "portal" });
  expect(planAction(studio, "production", catalogue)).toEqual({ kind: "closed" });
  expect(planAction({ ...studio, subscriptionTier: "production" }, "production", catalogue)).toEqual({ kind: "current" });
  expect(planAction(studio, "concept", catalogue)).toEqual({ kind: "portal" });
  expect(planAction(studio, "studio", catalogue)).toEqual({ kind: "current" });
  expect(planActionMessage({ kind: "current" }, "Studio")).toMatch(/already on the Studio plan/);
  expect(planActionMessage({ kind: "unavailable" }, "Studio")).toMatch(/no price/);
  expect(planActionMessage({ kind: "portal" }, "Studio")).toBeNull();
});

it("sends a free-recorded user with a live subscription to the portal, never a second checkout", () => {
  for (const status of ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"])
    expect(planAction({ subscriptionTier: "concept", stripeCustomerId: "cus_1", subscriptionStatus: status }, "studio", catalogue)).toEqual({ kind: "portal" });
  // A cancelled subscription may subscribe again.
  for (const status of ["canceled", "incomplete_expired", null])
    expect(planAction({ subscriptionTier: "concept", stripeCustomerId: "cus_1", subscriptionStatus: status }, "studio", catalogue)).toEqual({ kind: "checkout", priceId: "price_studio" });
});

it("offers no second checkout while a finished one awaits Stripe's confirmation", () => {
  const free = { subscriptionTier: "concept" };
  markCheckoutPending(1_000);
  expect(isCheckoutPending(1_000 + CHECKOUT_PENDING_TTL_MS - 1)).toBe(true);
  vi.spyOn(Date, "now").mockReturnValue(1_000 + 60_000);
  expect(planAction(free, "studio", catalogue)).toEqual({ kind: "pending" });
  expect(planActionMessage({ kind: "pending" }, "Production")).toMatch(/being confirmed/);
  vi.restoreAllMocks();
  expect(isCheckoutPending(1_000 + CHECKOUT_PENDING_TTL_MS)).toBe(false);
  markCheckoutPending();
  clearCheckoutPending();
  expect(planAction(free, "studio", catalogue)).toEqual({ kind: "checkout", priceId: "price_studio" });
});

it("posts checkout or portal requests and leaves for the returned Stripe page", async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push([url, init]);
    return Response.json({ url: url.endsWith("/checkout") ? "https://checkout.stripe.test/s" : "https://billing.stripe.test/p" });
  }));
  const go = vi.fn();
  await runPlanAction({ kind: "checkout", priceId: "price_studio" }, go);
  await runPlanAction({ kind: "portal" }, go);
  await runPlanAction({ kind: "current" }, go);
  expect(calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
    ["/api/stripe/checkout", "POST", JSON.stringify({ priceId: "price_studio" })],
    ["/api/stripe/portal", "POST", JSON.stringify({})],
  ]);
  expect(go.mock.calls).toEqual([["https://checkout.stripe.test/s"], ["https://billing.stripe.test/p"]]);
});

it("fails instead of leaving when the server refuses or returns no page", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Stripe is not configured" }, { status: 503 })));
  const refused = await runPlanAction({ kind: "checkout", priceId: "p" }, vi.fn()).catch((e: unknown) => e);
  expect(isBillingUnavailable(refused)).toBe(true);
  expect(isBillingUnavailable(new Error("500: boom"))).toBe(false);
  expect(isBillingUnavailable("503: not an error")).toBe(false);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
  const go = vi.fn();
  await expect(runPlanAction({ kind: "portal" }, go)).rejects.toThrow(/did not return/);
  expect(go).not.toHaveBeenCalled();
});

it("remembers only a paid plan from the login link, once", () => {
  expect(planIntentFromSearch("?next=checkout&tier=studio")).toBe("studio");
  expect(planIntentFromSearch("?next=checkout&tier=concept")).toBeNull();
  expect(planIntentFromSearch("?next=checkout&tier=production")).toBeNull();
  expect(planIntentFromSearch("?tier=production")).toBeNull();
  rememberPlanIntent("concept");
  expect(takePlanIntent()).toBeNull();
  rememberPlanIntent("production"); // not open
  expect(takePlanIntent()).toBeNull();
  rememberPlanIntent("studio");
  expect(peekPlanIntent()).toBe("studio");
  expect(takePlanIntent()).toBe("studio");
  expect(takePlanIntent()).toBeNull();
});

it("forgets a plan choice after 30 minutes, so it cannot surprise a later sign-in", () => {
  rememberPlanIntent("studio", 0);
  expect(peekPlanIntent(PLAN_INTENT_TTL_MS - 1)).toBe("studio");
  expect(takePlanIntent(PLAN_INTENT_TTL_MS)).toBeNull();
  sessionStorage.setItem("scenographist.plan-intent", "studio"); // an older plain value
  expect(peekPlanIntent()).toBeNull();
});
