/**
 * The account's last checkout, from GET /api/billing/status (#1082).
 * `open`: started and not paid. `confirming`: paid, and the plan is not recorded yet.
 * `unknown`: Stripe or the stored attempt could not be read.
 */
export type PendingCheckout = "none" | "open" | "confirming" | "unknown";

/**
 * GET /api/billing/plan: when the recorded plan renews or ends, as Stripe says now. Every field is
 * null when Stripe cannot be read or does not say it plainly; a screen then shows no date.
 */
export interface PlanRenewal {
  renewsAt: string | null;
  /** Set when the plan is set to stop. With `renewsAt` as well, it renews before that. */
  endsAt: string | null;
  /** The price of one month in the currency's smallest unit; null when the next charge can differ from it. */
  amount: number | null;
  currency: string | null;
}

export interface BillingStatus {
  tier: string;
  /** Stripe's status as the webhook recorded it; null before any subscription. */
  status: string | null;
  pendingCheckout: PendingCheckout;
}
