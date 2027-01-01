import { FREE_PLAN, PLANS, type PaidPlan, type PlanId } from "./plans";

/** The same predicate drives product copy and the server's checkout admission. */
export function isMonthlyPlanPrice(price: {
  active?: unknown;
  unit_amount?: unknown;
  currency?: unknown;
  lookup_key?: unknown;
  recurring?: { interval?: unknown; interval_count?: unknown; usage_type?: unknown } | null;
}, tier: PlanId) {
  return price.active === true && typeof price.unit_amount === "number" && Number.isSafeInteger(price.unit_amount)
    && price.unit_amount >= (tier === FREE_PLAN ? 0 : 1)
    && typeof price.currency === "string" && /^[a-z]{3}$/i.test(price.currency)
    && price.lookup_key === tier && price.recurring?.interval === "month"
    && (price.recurring.interval_count ?? 1) === 1
    && (price.recurring.usage_type === undefined || price.recurring.usage_type === "licensed");
}

/**
 * The one price that sells a plan, from the prices of every active product tagged with it.
 * Null when there is none, and also when there are several: the order in which Stripe
 * lists them must not decide what a buyer pays.
 */
export function planOffer<P extends Parameters<typeof isMonthlyPlanPrice>[0]>(prices: readonly P[], tier: PlanId): P | null {
  const [offer, another] = prices.filter(price => isMonthlyPlanPrice(price, tier));
  return offer && !another ? offer : null;
}

/** A paid plan that may be bought today. Checkout, plan buttons and sign-in links all ask here. */
export function planOnSale(value: unknown): value is PaidPlan {
  return value !== FREE_PLAN && PLANS.some(plan => plan.open && plan.id === value);
}
