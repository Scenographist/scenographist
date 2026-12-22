import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { BILLING_UNAVAILABLE_MESSAGE, isBillingUnavailable, runPlanAction, type PlanAction, type StripeProduct } from "@/lib/plan-checkout";

const unknownReadiness = "Payment availability could not be confirmed. You can continue for free.";
const PRICE_UNAVAILABLE_MESSAGE = "Prices could not be loaded. You can continue for free.";

const readinessQuery = queryOptions({
  queryKey: ["/api/capabilities"],
  queryFn: async ({ signal }): Promise<unknown> => {
    const response = await fetch("/api/capabilities", { cache: "no-store", signal });
    if (!response.ok) throw new Error(unknownReadiness);
    return response.json();
  },
  staleTime: 30_000,
  refetchOnWindowFocus: true,
  networkMode: "always",
  retry: false,
});

function checkoutBlock(data: unknown): string | null {
  const inventory = data as { contract?: unknown; capabilities?: unknown } | null | undefined;
  if (inventory?.contract !== "scenographist.capabilities/v1" || !Array.isArray(inventory.capabilities)) return unknownReadiness;
  const matches = inventory.capabilities.filter(row => row?.id === "billing.checkout");
  if (matches.length !== 1) return unknownReadiness;
  switch (matches[0].state) {
    case "available": return matches[0].reason === "ok" ? null : unknownReadiness;
    case "unconfigured": return BILLING_UNAVAILABLE_MESSAGE;
    case "disabled": return "Paid plans are not offered right now. You can continue for free.";
    case "unavailable": return "Payments are temporarily unavailable. Try again later or continue for free.";
    default: return unknownReadiness;
  }
}

export const checkoutProductsQuery = queryOptions<{ data: StripeProduct[] }>({
  queryKey: ["/api/stripe/products"], staleTime: 30_000, refetchOnWindowFocus: true, networkMode: "always", retry: false,
});

export function useCheckoutPlans() {
  const readiness = useQuery(readinessQuery);
  const readinessBlock = readiness.isSuccess ? checkoutBlock(readiness.data) : unknownReadiness;
  const products = useQuery({ ...checkoutProductsQuery, enabled: readinessBlock === null });
  const loading = readiness.isPending || products.isLoading;
  const hasPrices = products.isSuccess && Array.isArray(products.data?.data);
  const data = readinessBlock === null && hasPrices ? products.data.data : undefined;
  const message = readinessBlock ?? (hasPrices ? null
    : isBillingUnavailable(products.error) ? BILLING_UNAVAILABLE_MESSAGE : PRICE_UNAVAILABLE_MESSAGE);
  return { data, loading, message: loading ? null : message };
}

export class CheckoutReadinessError extends Error {}

export async function requireCheckoutReady(client: QueryClient) {
  // Recheck at the purchase action even if the page still has an available result.
  const inventory = await client.fetchQuery({ ...readinessQuery, staleTime: 0 }).catch(() => undefined);
  const message = checkoutBlock(inventory);
  if (message) throw new CheckoutReadinessError(message);
}

export function usePlanCheckoutMutation() {
  const client = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (action: PlanAction) => {
      if (action.kind === "checkout") await requireCheckoutReady(client);
      await runPlanAction(action);
    },
    onError: error => {
      const blocked = error instanceof CheckoutReadinessError;
      toast({
        title: blocked ? "Checkout could not start" : "Stripe could not be opened",
        description: blocked ? error.message : "Check billing status before starting another checkout.",
        variant: "destructive",
      });
    },
  });
}
