import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { CreditAccount, CreditHistoryPage } from "@shared/credit-account";
import { useAuth } from "@/hooks/use-auth";
import { apiRequest } from "@/lib/queryClient";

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

/**
 * The signed-in account's credits, for every screen that shows them. The account
 * is in the key, so another account never sees this one's balance. Mount it only
 * where a balance is on screen: it is read each time.
 */
export function useCreditAccount() {
  const { user } = useAuth();
  const query = useQuery({ queryKey: [CREDITS_KEY, user?.id], queryFn: readAccount, enabled: !!user, staleTime: 0 });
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
