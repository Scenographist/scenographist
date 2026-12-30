import { useEffect, useRef, useState } from "react";
import type { CreditChange } from "@shared/credit-account";
import { Button } from "@/components/ui/button";
import { useCreditHistory } from "@/hooks/use-credit-account";
import { creditAmount } from "@/lib/credits";

export const creditDate = (at: string | number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** What each kind of ledger row did (docs/credit-lifecycle.md). */
const KINDS: Record<string, string> = {
  // The total received by then. What had been spent already has rows of its own.
  opening: "Credits received before this history began",
  signup_grant: "Free credits",
  monthly_grant: "Monthly credits",
  top_up: "Bought credits",
  restored: "Given back: a refund did not go through",
  settlement: "Charged for a request",
  release: "Request ended without a charge",
  expiry: "Expired",
  refund: "Taken back: payment refunded",
  dispute_lost: "Taken back: disputed payment",
};
const changeName = ({ kind, microcredits }: CreditChange) =>
  kind === "adjustment" ? (microcredits > 0 ? "Added by an admin" : "Taken back by an admin") : KINDS[kind] ?? "Other change";

const touch = "min-h-11 sm:min-h-8 aria-disabled:cursor-default aria-disabled:opacity-50";

function Changes() {
  const { data, failed, isPending, isRefetchError, isPaused, isFetchNextPageError, isFetching, isFetched, isFetchingNextPage, hasNextPage, fetchNextPage, refetch } = useCreditHistory();
  const items = data?.pages.flatMap((page) => page.items) ?? [];
  const body = useRef<HTMLTableSectionElement>(null);
  // The button that loads changes may go away with its answer: the keyboard moves to the first new row.
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    if (firstNew.current === null || items.length <= firstNew.current) return;
    body.current?.rows[firstNew.current].focus();
    firstNew.current = null;
  }, [items.length]);
  const load = async (ask: () => Promise<{ isError: boolean }>) => {
    if (isFetching) return;
    firstNew.current = items.length;
    if ((await ask()).isError) firstNew.current = null;
  };
  return (
    <div id="credit-history" className="space-y-3">
      <div role="status" className="text-sm empty:hidden">
        {failed ? "The credit history could not be loaded."
          : isPending ? "Loading history…"
          : isFetchNextPageError ? "Older changes could not be loaded."
          : (isRefetchError || isPaused) ? "The history could not be refreshed. It may be out of date."
          : !items.length && "No changes are recorded."}
      </div>
      {items.length > 0 && (
        <table className="w-full text-sm" data-testid="credit-history-table">
          <caption className="sr-only">Credit history, newest first</caption>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-normal">Date</th>
              <th scope="col" className="py-2 pr-3 font-normal">Change</th>
              <th scope="col" className="py-2 text-right font-normal">Credits</th>
            </tr>
          </thead>
          <tbody ref={body}>
            {items.map((item) => (
              <tr key={item.id} tabIndex={-1} className="border-b align-top last:border-0">
                <td className="py-2 pr-3 text-muted-foreground"><time dateTime={item.at}>{creditDate(item.at)}</time></td>
                <td className="py-2 pr-3">
                  {changeName(item)}
                  {item.expiresAt && <span className="block text-muted-foreground">Expiry date <time dateTime={item.expiresAt}>{creditDate(item.expiresAt)}</time></span>}
                </td>
                <td className="whitespace-nowrap py-2 text-right tabular-nums">{item.microcredits > 0 && "+"}{creditAmount(item.microcredits)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {items.length > 0 && <p className="text-sm text-muted-foreground" data-testid="credit-history-extent">
        {hasNextPage ? `The newest ${items.length} changes are shown. There are older ones.` : "All changes are shown."}
      </p>}
      {hasNextPage && <Button type="button" size="sm" variant="outline" className={touch} aria-disabled={isFetching || undefined} onClick={() => void load(fetchNextPage)}>
        {isFetchingNextPage ? "Loading older changes…" : "Show older changes"}
      </Button>}
      {!data && isFetched && <Button type="button" size="sm" variant="outline" className={touch} aria-disabled={isFetching || undefined} onClick={() => void load(refetch)}>Try again</Button>}
    </div>
  );
}

/** Every change to the credit balance. It is read when it is opened. */
export function TokenHistory() {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-3">
      <Button type="button" size="sm" variant="outline" className={touch} aria-expanded={open} aria-controls={open ? "credit-history" : undefined} onClick={() => setOpen(!open)}>
        {open ? "Hide credit history" : "Show credit history"}
      </Button>
      {open && <Changes />}
    </div>
  );
}
