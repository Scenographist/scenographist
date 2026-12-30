import { FREE_PLAN } from "@shared/plans";
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BillingStatus } from "@shared/billing-status";
import { currentTier, isConfirming, type BillingUser } from "@/lib/plan-checkout";

export const BILLING_STATUS_KEY = ["/api/billing/status"];
/** How often a payment that is being confirmed is asked about. */
export const CONFIRMING_CHECK_MS = 30_000;

/** Whether this account has a payment Stripe is still confirming, on any device (#1082). */
export function useCheckoutConfirming(user: BillingUser | null | undefined): boolean {
  const client = useQueryClient();
  const tier = currentTier(user);
  const { data } = useQuery<BillingStatus>({
    queryKey: BILLING_STATUS_KEY,
    // Only a free account can be waiting for its plan.
    enabled: !!user && tier === FREE_PLAN,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.pendingCheckout === "confirming" ? CONFIRMING_CHECK_MS : false),
  });
  // The plan was recorded while this page was open: show it here too.
  const recorded = data?.tier;
  useEffect(() => {
    if (user && recorded && recorded !== tier) void client.invalidateQueries({ queryKey: ["/api/auth/user"] });
  }, [client, recorded, tier, !user]);
  return isConfirming(data);
}
