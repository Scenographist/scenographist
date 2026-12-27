import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { BILLING_STATUS_KEY } from "@/hooks/use-checkout-confirming";
import type { BillingStatus } from "@shared/billing-status";
import {
  BILLING_UNAVAILABLE_MESSAGE,
  PLAN_PRICES_FRESH_MS,
  clearCheckoutPending,
  isBillingUnavailable,
  currentTier,
  isCheckoutPending,
  isConfirming,
  markCheckoutPending,
  planAction,
  planActionMessage,
  runPlanAction,
  takePlanIntent,
  type BillingUser,
  type StripeProduct,
} from "@/lib/plan-checkout";

const PLAN_NAMES = { studio: "Studio", production: "Production" } as const;
// Stripe's webhook records the plan shortly after the redirect back, sometimes
// only after a retry; keep checking for about two minutes.
export const REFRESH_AFTER_MS = [0, 3000, 8000, 15000, 30000, 60000, 120000];

/**
 * Signed-in only. Continues a checkout for the plan picked on the landing page
 * before sign-in, and reports the result when Stripe sends the user back to
 * /dashboard?checkout=success|cancelled.
 */
export function PlanCheckoutRunner() {
  const { user } = useAuth();
  const { toast } = useToast();
  const client = useQueryClient();

  useEffect(() => {
    if (!user) return;
    const tier = takePlanIntent();
    if (!tier) return;
    const name = PLAN_NAMES[tier];
    void (async () => {
      try {
        const products = await client.fetchQuery<{ data: StripeProduct[] }>({ queryKey: ["/api/stripe/products"], staleTime: PLAN_PRICES_FRESH_MS });
        // Paid on another device, perhaps. If this cannot be read, the server's checkout guard still holds.
        const status = await client.fetchQuery<BillingStatus>({ queryKey: BILLING_STATUS_KEY, staleTime: 0 }).catch(() => null);
        const action = planAction(user as BillingUser, tier, products?.data ?? [], isConfirming(status));
        const message = planActionMessage(action, name);
        if (message) {
          toast({ title: `${name} plan`, description: message });
          return;
        }
        toast({ title: `Opening ${name} checkout…` });
        await runPlanAction(action);
      } catch (error) {
        toast({
          title: "Checkout could not start",
          description: isBillingUnavailable(error)
            ? BILLING_UNAVAILABLE_MESSAGE
            : `Nothing was charged. Choose ${name} again from Settings → Plans.`,
          variant: "destructive",
        });
      }
    })();
  }, [user, client, toast]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("checkout");
    if (result !== "success" && result !== "cancelled") return;
    params.delete("checkout");
    const query = params.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    if (result === "cancelled") {
      toast({ title: "Checkout cancelled", description: "Nothing was charged." });
      return;
    }
    markCheckoutPending();
    toast({ title: "Thanks — confirming your payment", description: "Your plan updates as soon as Stripe confirms it." });
    const timers = REFRESH_AFTER_MS.map((ms) =>
      setTimeout(() => {
        void client.invalidateQueries({ queryKey: ["/api/auth/user"] });
        void client.invalidateQueries({ queryKey: BILLING_STATUS_KEY });
      }, ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [client, toast]);

  // Once the webhook has recorded the plan, stop treating checkout as pending.
  const tier = currentTier(user as BillingUser | null | undefined);
  useEffect(() => {
    if (tier === "concept" || !isCheckoutPending()) return;
    clearCheckoutPending();
    toast({ title: `Your ${PLAN_NAMES[tier]} plan is active` });
  }, [tier, toast]);

  return null;
}
