export type PaidPlan = "studio" | "production";

/** The same predicate drives product copy and the server's checkout admission. */
export function isMonthlyPlanPrice(price: {
  active?: unknown;
  unit_amount?: unknown;
  currency?: unknown;
  lookup_key?: unknown;
  recurring?: { interval?: unknown; interval_count?: unknown; usage_type?: unknown } | null;
}, tier: PaidPlan | "concept") {
  return price.active === true && typeof price.unit_amount === "number" && Number.isSafeInteger(price.unit_amount)
    && price.unit_amount >= (tier === "concept" ? 0 : 1)
    && typeof price.currency === "string" && /^[a-z]{3}$/i.test(price.currency)
    && price.lookup_key === tier && price.recurring?.interval === "month"
    && (price.recurring.interval_count ?? 1) === 1
    && (price.recurring.usage_type === undefined || price.recurring.usage_type === "licensed");
}

export function paidPlan(value: unknown): value is PaidPlan {
  return value === "studio" || value === "production";
}
