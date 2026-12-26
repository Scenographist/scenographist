/**
 * The account's last checkout, from GET /api/billing/status (#1082).
 * `open`: started and not paid. `confirming`: paid, and the plan is not recorded yet.
 * `unknown`: Stripe or the stored attempt could not be read.
 */
export type PendingCheckout = "none" | "open" | "confirming" | "unknown";

export interface BillingStatus {
  tier: string;
  /** Stripe's status as the webhook recorded it; null before any subscription. */
  status: string | null;
  pendingCheckout: PendingCheckout;
}
