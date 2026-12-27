/**
 * Plan checkout: which Stripe price belongs to each plan, what a click on a
 * plan should do for the signed-in user, and the plan a visitor picked before
 * signing in.
 *
 * Plans are matched by product `metadata.tier`, never by product name or
 * position, and only an active, flat, every-1-month price counts. The server
 * assigns a subscriber's tier from the price's lookup key; the owner sets
 * both in Stripe (see the deployment handoff).
 */
import { isMonthlyPlanPrice, planOnSale, type PaidPlan } from "@shared/billing-sale";
import type { BillingStatus } from "@shared/billing-status";
import type { PlanTier } from "@shared/plans";
import { apiRequest } from "@/lib/queryClient";
import { formatStripeUnitAmount } from "@/lib/stripe-amount";

/** One product from GET /api/stripe/products. */
export interface StripeProduct {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  metadata: Record<string, string>;
  prices: Array<{
    id: string;
    unit_amount: number | null;
    currency: string;
    recurring: { interval?: string; interval_count?: number; usage_type?: "licensed" | "metered" } | null;
    active: boolean;
    lookup_key: string | null;
  }>;
}
export type StripePrice = StripeProduct["prices"][number] & { unit_amount: number };

/** The fields of GET /api/auth/user that billing needs. */
export interface BillingUser {
  subscriptionTier?: string | null;
  stripeCustomerId?: string | null;
  /** Stripe status recorded by the webhook; null before any subscription. */
  subscriptionStatus?: string | null;
}

/** Statuses in which a subscription still exists and can bill (mirrors the server's checkout guard). */
const LIVE_STATUSES = new Set(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]);

function isPaidTier(value: unknown): value is PaidPlan {
  return value === "studio" || value === "production";
}

/** The plan the server has recorded for this user; anything else is the free tier. */
export function currentTier(user: BillingUser | null | undefined): PlanTier {
  const tier = user?.subscriptionTier;
  return isPaidTier(tier) ? tier : "concept";
}

/** The active product for a tier, by its metadata. */
export function productForTier(products: StripeProduct[], tier: PlanTier) {
  return products.find((p) => p.active && p.metadata?.tier === tier);
}

/** A product's flat monthly price, or null when it has none the app can show or sell. */
export function monthlyPrice(product: StripeProduct | undefined): StripePrice | null {
  const price = product?.prices.find(
    (p) =>
      p.active &&
      typeof p.unit_amount === "number" &&
      p.recurring?.interval === "month" &&
      (p.recurring.usage_type === undefined || p.recurring.usage_type === "licensed") &&
      (p.recurring.interval_count ?? 1) === 1,
  );
  return (price as StripePrice | undefined) ?? null;
}

/**
 * The price sold for a tier: its product's flat monthly price, which must also
 * carry the tier as its lookup key. The webhook assigns a subscriber's plan
 * from the lookup key, so a price without it would take payment and leave the
 * buyer on the free tier.
 */
export function priceForTier(products: StripeProduct[], tier: PlanTier): StripePrice | null {
  const price = productForTier(products, tier)?.prices.find(candidate => isMonthlyPlanPrice(candidate, tier));
  return (price as StripePrice | undefined) ?? null;
}

/** How long a loaded price list is used before it is read again. */
export const PLAN_PRICES_FRESH_MS = 5 * 60 * 1000;

/**
 * The monthly price every page shows for a plan, or null when it has none.
 * Concept is free when Stripe lists no price for it, or lists zero. A price that
 * is listed but unusable is reported as missing, not as free.
 */
export function planPriceText(products: StripeProduct[], tier: PlanTier): string | null {
  const price = priceForTier(products, tier);
  if (tier === "concept" && (price ? price.unit_amount === 0 : !productForTier(products, tier)?.prices.some((p) => p.active)))
    return "Free";
  return price ? formatStripeUnitAmount(price.unit_amount, price.currency) : null;
}

export type PlanAction =
  /** Already on this plan. */
  | { kind: "current" }
  /** A paid subscriber changing or leaving a plan: Stripe's billing portal, so no second subscription starts. */
  | { kind: "portal" }
  /** A free user choosing a paid plan. */
  | { kind: "checkout"; priceId: string }
  /** No usable Stripe price for this plan. */
  | { kind: "unavailable" }
  /** The plan is not open yet, whatever Stripe lists. */
  | { kind: "closed" }
  /** A checkout just finished and Stripe has not confirmed it yet. */
  | { kind: "pending" };

/**
 * Whether a payment waits for Stripe's confirmation. The server's word counts on every
 * device; this browser's own note only fills in while the server cannot say.
 */
export function isConfirming(status: Partial<BillingStatus> | null | undefined): boolean {
  const known = status?.pendingCheckout;
  return known && known !== "unknown" ? known === "confirming" : isCheckoutPending();
}

export function planAction(
  user: BillingUser | null | undefined,
  tier: PlanTier,
  products: StripeProduct[],
  confirming = isCheckoutPending(),
): PlanAction {
  const current = currentTier(user);
  if (tier === current) return { kind: "current" };
  if (tier !== "concept" && !planOnSale(tier)) return { kind: "closed" };
  if (current !== "concept") return { kind: "portal" };
  // Recorded as free, but a subscription still exists (a payment problem or
  // one not yet confirmed): fix it in the portal rather than buy a second.
  if (user?.subscriptionStatus && LIVE_STATUSES.has(user.subscriptionStatus)) return { kind: "portal" };
  if (confirming) return { kind: "pending" };
  // A free user choosing Concept is already on it (handled above).
  const price = priceForTier(products, tier);
  // Never sell a price the pages cannot show.
  return price && planPriceText(products, tier) ? { kind: "checkout", priceId: price.id } : { kind: "unavailable" };
}

/** Leaving for a Stripe page; an object so tests can observe it. */
export const stripeRedirect = { go: (url: string) => window.location.assign(url) };

/** Start checkout or open the portal, then leave for Stripe. Throws on failure. */
export async function runPlanAction(action: PlanAction, go: (url: string) => void = (url) => stripeRedirect.go(url)) {
  if (action.kind === "checkout" || action.kind === "portal") {
    const response =
      action.kind === "checkout"
        ? await apiRequest("POST", "/api/stripe/checkout", { priceId: action.priceId })
        : await apiRequest("POST", "/api/stripe/portal", {});
    const { url } = (await response.json()) as { url?: string };
    if (!url) throw new Error("Stripe did not return a page to open");
    go(url);
  }
}

/**
 * The Worker answers 503 when billing has no Stripe keys (a fresh or test
 * environment). That is not a passing error: say payment is unavailable
 * rather than asking the user to try again.
 */
export const BILLING_NOT_SET_UP = "Payment is unavailable: billing is not set up yet.";
export const BILLING_UNAVAILABLE_MESSAGE = `${BILLING_NOT_SET_UP} Nothing was charged.`;

export function isBillingUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("503:");
}

/** What to tell the user when an action does not leave for Stripe. */
export function planActionMessage(action: PlanAction, planName: string): string | null {
  switch (action.kind) {
    case "current":
      return `You are already on the ${planName} plan.`;
    case "unavailable":
      return `The ${planName} plan has no price set up yet, so it cannot be bought right now.`;
    case "closed":
      return `The ${planName} plan is not open yet. Nothing was charged.`;
    case "pending":
      return "Your last payment is still being confirmed. Your plan updates in a moment.";
    default:
      return null;
  }
}

// A plan picked on the landing page survives the sign-in, including the
// Google redirect, for this tab only, and only for a short while: an
// abandoned choice must not surprise a later sign-in.
const INTENT_KEY = "scenographist.plan-intent";
export const PLAN_INTENT_TTL_MS = 30 * 60 * 1000;

export function rememberPlanIntent(tier: unknown, now = Date.now()) {
  if (!planOnSale(tier)) return;
  try {
    sessionStorage.setItem(INTENT_KEY, JSON.stringify({ tier, at: now }));
  } catch {
    /* storage unavailable: the visitor picks the plan again after signing in */
  }
}

/** The remembered plan, if any and still fresh, without clearing it. */
export function peekPlanIntent(now = Date.now()): PaidPlan | null {
  try {
    const raw = sessionStorage.getItem(INTENT_KEY);
    if (!raw) return null;
    const { tier, at } = JSON.parse(raw) as { tier?: unknown; at?: unknown };
    if (planOnSale(tier) && typeof at === "number" && now - at >= 0 && now - at < PLAN_INTENT_TTL_MS) return tier;
    sessionStorage.removeItem(INTENT_KEY);
    return null;
  } catch {
    return null;
  }
}

export function clearPlanIntent() {
  try {
    sessionStorage.removeItem(INTENT_KEY);
  } catch {
    /* nothing stored */
  }
}

/** Read and clear the remembered plan. */
export function takePlanIntent(now = Date.now()): PaidPlan | null {
  const tier = peekPlanIntent(now);
  clearPlanIntent();
  return tier;
}

/** Read the plan from a /login?next=checkout&tier=… link. */
export function planIntentFromSearch(search: string): PaidPlan | null {
  const params = new URLSearchParams(search);
  const tier = params.get("tier");
  return params.get("next") === "checkout" && planOnSale(tier) ? tier : null;
}

// After Stripe sends the user back, the webhook records the plan a little
// later. Until it does (or this expires), no second checkout is offered.
const PENDING_KEY = "scenographist.checkout-pending";
export const CHECKOUT_PENDING_TTL_MS = 10 * 60 * 1000;

export function markCheckoutPending(now = Date.now()) {
  try {
    localStorage.setItem(PENDING_KEY, String(now));
  } catch {
    /* the server's checkout guard still refuses a second subscription */
  }
}

export function isCheckoutPending(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(PENDING_KEY));
    if (at && now - at >= 0 && now - at < CHECKOUT_PENDING_TTL_MS) return true;
    localStorage.removeItem(PENDING_KEY);
    return false;
  } catch {
    return false;
  }
}

export function clearCheckoutPending() {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* nothing stored */
  }
}
