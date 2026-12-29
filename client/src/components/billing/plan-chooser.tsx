import { useMutation } from "@tanstack/react-query";
import { CreditCard } from "lucide-react";
import { FREE_PLAN, PLANS, type PlanTier } from "@shared/plans";
import { PlanPricesNotice, usePlanPrices } from "@/components/billing/plan-prices";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useCheckoutConfirming } from "@/hooks/use-checkout-confirming";
import { useToast } from "@/hooks/use-toast";
import { currentTier, planAction, planPriceText, runPlanAction, type BillingUser, type PlanAction } from "@/lib/plan-checkout";

/** The plan cards and the way to Stripe's billing page, the same in Settings and on Plans. `className` lays out the cards. */
export function PlanChooser({ className }: { className: string }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const billingUser = (user ?? null) as BillingUser | null;
  const currentPlan = currentTier(billingUser);
  const confirming = useCheckoutConfirming(billingUser);
  const prices = usePlanPrices();
  const planMutation = useMutation({
    mutationFn: (action: PlanAction) => runPlanAction(action),
    onError: () =>
      toast({
        title: "Stripe could not be opened",
        description: "Check billing status before starting another checkout.",
        variant: "destructive",
      }),
  });
  // Stay disabled once Stripe is opening, so a second click cannot start another session.
  const leaving = planMutation.isPending || planMutation.isSuccess;

  const label = (id: PlanTier, name: string, action: PlanAction, price: string | null) => {
    switch (action.kind) {
      case "current":
        return "Current Plan";
      case "portal":
        return id === FREE_PLAN ? "Downgrade in billing" : "Change in billing";
      case "checkout":
        return `Choose ${name} · ${price} a month`;
      case "closed":
        return "Not open yet";
      case "pending":
        return "Confirming payment…";
      default:
        return prices.isLoading ? "Loading…" : "Unavailable";
    }
  };

  return (
    <>
      <PlanPricesNotice prices={prices} signedIn />
      <div className={className}>
        {PLANS.map((plan) => {
          const isCurrentPlan = plan.id === currentPlan;
          const action = planAction(billingUser, plan.id, prices.products, confirming);
          const price = planPriceText(prices.products, plan.id);
          const text = label(plan.id, plan.name, action, price);
          return (
            <section
              key={plan.id}
              aria-labelledby={`plan-name-${plan.id}`}
              className={`flex min-w-0 flex-col gap-3 rounded-lg border p-5 ${isCurrentPlan ? "border-primary bg-primary/5" : "bg-card"}`}
              data-testid={`plan-card-${plan.id}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 id={`plan-name-${plan.id}`} className="font-semibold">{plan.name}</h3>
                {isCurrentPlan && <Badge variant="outline" className="text-xs">Current</Badge>}
              </div>
              <p data-testid={`text-plan-price-${plan.id}`}>
                {price ? (
                  <>
                    <span className="font-serif text-4xl">{price}</span>
                    {price !== "Free" && <span className="text-sm text-muted-foreground"> a month</span>}
                  </>
                ) : (
                  <span className="text-sm text-muted-foreground">{prices.isLoading ? "Loading price" : "Price unavailable"}</span>
                )}
              </p>
              <p className="text-sm text-muted-foreground">{plan.description}</p>
              {plan.includes.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {plan.includes.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              <Button
                variant={action.kind === "checkout" ? "default" : "outline"}
                disabled={leaving || (action.kind !== "checkout" && action.kind !== "portal")}
                className="mt-auto h-auto min-h-11 w-full whitespace-normal sm:min-h-9"
                onClick={() => planMutation.mutate(action)}
                aria-label={`${text} – ${plan.name} plan`}
                data-testid={`button-plan-${plan.id}`}
              >
                {text}
              </Button>
            </section>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <CreditCard className="h-5 w-5 text-muted-foreground" aria-hidden />
          <div>
            <span className="font-medium">Billing & Payment</span>
            <p className="text-sm text-muted-foreground">
              {billingUser?.stripeCustomerId ? "Manage payment methods and invoices" : "Available after your first subscription"}
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          className="min-h-11 sm:min-h-9"
          disabled={!billingUser?.stripeCustomerId || leaving}
          onClick={() => planMutation.mutate({ kind: "portal" })}
          data-testid="button-manage-billing"
        >
          Manage
        </Button>
      </div>
    </>
  );
}
