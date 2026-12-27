import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  BILLING_NOT_SET_UP,
  BILLING_UNAVAILABLE_MESSAGE,
  PLAN_PRICES_FRESH_MS,
  isBillingUnavailable,
  type StripeProduct,
} from "@/lib/plan-checkout";

/**
 * The plan catalogue, for every page that shows or sells a plan (#132).
 * `products` is empty unless the latest read succeeded: after a failed refresh
 * the earlier prices are not shown and cannot start a checkout.
 */
export function usePlanPrices() {
  const query = useQuery<{ data: StripeProduct[] }>({
    queryKey: ["/api/stripe/products"],
    retry: false,
    staleTime: PLAN_PRICES_FRESH_MS,
    // The app default never refreshes; a tab left open must not keep old prices.
    refetchOnWindowFocus: true,
  });
  // A retry with no earlier prices sets the query back to pending. Keep the last failure until
  // the retry ends, so the notice and its focused button stay on the page.
  const failure = useRef<Error | null>(null);
  if (!query.isPending) failure.current = query.error;
  return {
    products: query.isSuccess ? (query.data?.data ?? []) : [],
    isLoading: query.isLoading,
    isError: failure.current !== null,
    error: failure.current,
    /** When the last failed read ended; 0 when none failed. */
    failedAt: query.errorUpdatedAt,
    /** True when the prices loaded. */
    retry: async () => (await query.refetch()).isSuccess,
  };
}
export type PlanPrices = ReturnType<typeof usePlanPrices>;

/**
 * Why there are no prices, with a way to try again and the free plan as the alternative.
 * `signedIn` adds what a customer needs to hear. It speaks only of loading prices: a payment
 * made just before may still be on its way, so "nothing was charged" could be untrue.
 */
export function PlanPricesNotice({ prices, signedIn = false }: { prices: PlanPrices; signedIn?: boolean }) {
  const status = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"idle" | "retrying" | "loaded">("idle");
  const notSetUp = isBillingUnavailable(prices.error);
  const retry = async () => {
    setState("retrying");
    const loaded = await prices.retry();
    setState(loaded ? "loaded" : "idle");
    // The button goes away with the problem; keep keyboard focus here.
    if (loaded) status.current?.focus();
  };
  return (
    <div className={signedIn && prices.isError ? "rounded-lg border border-amber-500/40 bg-amber-500/10 p-4" : undefined}>
      <div ref={status} tabIndex={-1} role="status" className={`text-sm outline-none ${signedIn ? "" : "text-muted-foreground"}`} data-testid={prices.isError && notSetUp ? "billing-unavailable" : "plan-prices-status"}>
        {prices.isError ? (
          // The key makes a repeated failure new text, so a screen reader hears it again.
          <span key={prices.failedAt}>
            {notSetUp ? (signedIn ? BILLING_NOT_SET_UP : BILLING_UNAVAILABLE_MESSAGE) : "Prices could not be loaded, so paid plans cannot be bought right now."} The free Concept plan still works.
            {signedIn && " Loading prices charges nothing and does not change your plan."}
          </span>
        ) : state === "loaded" && "Prices loaded."}
      </div>
      {prices.isError && prices.failedAt > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          Last tried <time dateTime={new Date(prices.failedAt).toISOString()}>{new Date(prices.failedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
        </p>
      )}
      {prices.isError && (
        <Button type="button" variant="outline" className="mt-2 min-h-11" aria-disabled={state === "retrying"} onClick={() => state !== "retrying" && void retry()} data-testid="button-retry-prices">
          {state === "retrying" ? "Loading prices…" : "Try loading prices again"}
        </Button>
      )}
    </div>
  );
}
