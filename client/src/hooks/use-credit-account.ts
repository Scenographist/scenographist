import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreditAccount, CreditHistoryPage, CreditOffers, TopUpPurchase } from "@shared/credit-account";
import { useAuth } from "@/hooks/use-auth";
import { PLAN_PRICES_FRESH_MS } from "@/lib/plan-checkout";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus } from "@/lib/request-reason";
import { formatStripeUnitAmount } from "@/lib/stripe-amount";

/** Starts the key of the balance and of its history, so one invalidation reads both again. */
export const CREDITS_KEY = "/api/billing/credits";

const read = async (url: string) => (await apiRequest("GET", url)).json();

/** An answer that is not a balance is a failed read, never an empty balance. */
async function readAccount(): Promise<CreditAccount> {
  const account = await read(CREDITS_KEY) as CreditAccount;
  if (account?.status === "unfunded") return account;
  if (account?.status === "funded" && [account.available, account.reserved, account.spent, account.debt ?? 0].every(Number.isSafeInteger)) return account;
  throw new Error("Not a credit balance");
}

/** Nothing could be read, or nothing can be read now: offline, a read waits without an error. */
const failed = (query: { data: unknown; isError: boolean; isPaused: boolean }) => !query.data && (query.isError || query.isPaused);

/** The same, but it stays true while a retry runs, so the text and the retry button stay on the page. */
const failedBefore = (query: { data: unknown; errorUpdateCount: number; isPaused: boolean }) => !query.data && (query.errorUpdateCount > 0 || query.isPaused);

/**
 * The signed-in account's credits, for every screen that shows them. The account
 * is in the key, so another account never sees this one's balance. Mount it only
 * where a balance is on screen: it is read each time. `onReturn` reads it again
 * when the person comes back to the window, as after paying in another one.
 */
export function useCreditAccount({ onReturn = false } = {}) {
  const { user } = useAuth();
  const query = useQuery({ queryKey: [CREDITS_KEY, user?.id], queryFn: readAccount, enabled: !!user, staleTime: 0, refetchOnWindowFocus: onReturn });
  return { ...query, failed: failed(query) };
}

/** Every change to the balance, newest first, a page at a time. */
export function useCreditHistory() {
  const { user } = useAuth();
  const query = useInfiniteQuery({
    queryKey: [CREDITS_KEY, user?.id, "history"],
    queryFn: async ({ pageParam }): Promise<CreditHistoryPage> => {
      const page = await read(`${CREDITS_KEY}/history${pageParam === null ? "" : `?before=${pageParam}`}`) as CreditHistoryPage;
      if (!Array.isArray(page?.items)) throw new Error("Not a credit history");
      return page;
    },
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.nextBefore,
    enabled: !!user,
    staleTime: 0,
  });
  return { ...query, failed: failed(query) };
}

/** What can be bought, only as the server lists it. `packs` is empty while credits are not on sale. */
export function useCreditOffers() {
  const query = useQuery({
    queryKey: [`${CREDITS_KEY}/top-ups`],
    queryFn: async (): Promise<CreditOffers> => {
      const offers = await read(`${CREDITS_KEY}/top-ups`) as CreditOffers;
      if (typeof offers?.offered !== "boolean" || !Array.isArray(offers.packs)) throw new Error("Not a list of offers");
      return offers;
    },
    staleTime: PLAN_PRICES_FRESH_MS,
    refetchOnWindowFocus: true,
  });
  // Never sell an amount whose price cannot be shown.
  const packs = (query.data?.offered ? query.data.packs : [])
    .flatMap((pack) => { const price = formatStripeUnitAmount(pack.amount, pack.currency); return price ? [{ ...pack, price }] : []; });
  return { ...query, packs, failed: failedBefore(query) };
}

/** When an unconfirmed purchase is asked about again: for about two minutes, then only by hand. */
export const PURCHASE_CHECKS_MS = [3_000, 5_000, 8_000, 15_000, 30_000, 60_000];

/** How one purchase stands. The server's answer only: coming back from the payment page proves nothing. */
export function useTopUpPurchase(id: string, enabled: boolean) {
  const { user } = useAuth();
  const client = useQueryClient();
  const queryKey = [`${CREDITS_KEY}/purchases`, user?.id, id];
  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<TopUpPurchase> => {
      const purchase = await read(`${CREDITS_KEY}/purchases/${encodeURIComponent(id)}`) as TopUpPurchase;
      if (!["added", "confirming", "failed", "not_paid"].includes(purchase?.state)) throw new Error("Not a purchase");
      return purchase;
    },
    enabled: enabled && !!user,
    staleTime: 0,
    refetchInterval: ({ state }) => {
      const open = state.error ? errorStatus(state.error) !== 404 : state.data?.state === "confirming";
      return (open && PURCHASE_CHECKS_MS[state.dataUpdateCount + state.errorUpdateCount - 1]) || false;
    },
  });
  const state = client.getQueryState(queryKey);
  return {
    ...query,
    failed: failedBefore(query),
    /** It is not asked about again by itself. */
    stopped: (state?.dataUpdateCount ?? 0) + (state?.errorUpdateCount ?? 0) > PURCHASE_CHECKS_MS.length,
  };
}
