import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CREDIT_LOTS_LISTED, type CreditLot, type FundedCredits } from "@shared/credit-account";
import { TokenHistory, creditDate } from "@/components/billing/token-history";
import { Button } from "@/components/ui/button";
import { CREDITS_KEY, useCreditAccount } from "@/hooks/use-credit-account";
import { creditAmount } from "@/lib/credits";

/** Where credits came from, as the ledger records it. Anything else is "Other". */
const ORIGINS: Record<string, string> = { monthly_grant: "Monthly", top_up: "Bought", signup_grant: "Free", restored: "Given back" };
const origin = (lot: CreditLot) => ORIGINS[lot.origin] ?? "Other";

/** What is left by origin, in the order it is used. Amounts with one expiry are one line. */
function byOrigin(lots: CreditLot[]) {
  const groups = new Map<string, Map<string | null, number>>();
  for (const lot of lots) {
    const group = groups.get(origin(lot)) ?? new Map<string | null, number>();
    groups.set(origin(lot), group.set(lot.expiresAt, (group.get(lot.expiresAt) ?? 0) + lot.remaining));
  }
  return Array.from(groups, ([name, ends]) => ({ name, ends: Array.from(ends, ([expiresAt, amount]) => ({ expiresAt, amount })) }));
}

/** The ledger uses what expires first, then the oldest. An origin is named only when these lots show it is used up before the next. */
function usedFirst(lots: CreditLot[], cut: boolean) {
  const runs = lots.map(origin).filter((name, i, all) => name !== all[i - 1]);
  if (!cut && runs.length > 1 && new Set(runs).size === runs.length)
    return `${runs[0]} credits are used first, then ${runs.slice(1).map((name) => name.toLowerCase()).join(", then ")} credits.`;
  return new Set(lots.map((lot) => lot.expiresAt)).size > 1 ? "Credits that expire first are used first, then the oldest." : null;
}

/** `readAt` is when the balance was read. Credits past their expiry are still listed only while a request may need them. */
function Expiry({ at, readAt }: { at: string | null; readAt: number }) {
  if (!at) return <>No expiry date</>;
  const time = <time dateTime={at}>{creditDate(at)}</time>;
  return Date.parse(at) > readAt ? <>Expires {time}</> : <>Expired {time}. Kept for requests that started before then.</>;
}

/** The answer stops at this number and does not say whether more exist. */
const isCut = (lots: CreditLot[]) => lots.length >= CREDIT_LOTS_LISTED;

function Lots({ lots, includesReserved, readAt }: { lots: CreditLot[]; includesReserved: boolean; readAt: number }) {
  const cut = isCut(lots);
  const order = usedFirst(lots, cut);
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium" id="credits-left-heading">What is left</h4>
      <ul aria-labelledby="credits-left-heading" className="space-y-2 text-sm tabular-nums" data-testid="credit-lots">
        {byOrigin(lots).map(({ name, ends }) => (
          <li key={name}>
            <span>{name}: {creditAmount(ends.reduce((sum, end) => sum + end.amount, 0))}</span>
            {ends.map(({ expiresAt, amount }) => (
              <span key={expiresAt} className="block text-muted-foreground">
                {ends.length > 1 && `${creditAmount(amount)}: `}<Expiry at={expiresAt} readAt={readAt} />
              </span>
            ))}
          </li>
        ))}
      </ul>
      {cut && <Note testId="credit-lots-cut">Only the {CREDIT_LOTS_LISTED} amounts that are used first are listed and added up here. There may be more.</Note>}
      {includesReserved && <Note>These amounts include reserved credits.</Note>}
      {order && <Note testId="credit-order">{order}</Note>}
    </div>
  );
}

function Note({ testId, children }: { testId?: string; children: ReactNode }) {
  return <p className="text-sm text-muted-foreground" data-testid={testId}>{children}</p>;
}

function Funded({ account, readAt }: { account: FundedCredits; readAt: number }) {
  const { available, reserved, spent, debt = 0, frozen, lots, held } = account;
  // A refund takes its credits back even while a request has them reserved.
  const short = !!lots && !isCut(lots) && lots.reduce((sum, lot) => sum + lot.remaining, 0) < reserved;
  const figures: [string, number][] = [["Available", available], ["Reserved", reserved], ["Spent", spent]];
  if (debt > 0) figures.push(["Owed", debt]);
  return (
    <>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm tabular-nums" data-testid="credit-figures">
        {figures.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{creditAmount(amount)}</dd></div>)}
      </dl>
      {/* More than one of these can be true at once. */}
      {frozen && <p className="text-sm" data-testid="credit-disputed">A payment on this account is disputed. New paid work is paused until the dispute is decided.</p>}
      {debt > 0 && <p className="text-sm" data-testid="credit-debt">A payment was taken back after its credits were used. New credits cover what is owed first, and new paid work is paused until then.</p>}
      {!available && !debt && <p className="text-sm" data-testid="credit-none">
        {short ? "More credits are reserved than are left, because credits were taken back." : reserved > 0 ? "Every credit left is reserved for requests that are not settled yet." : "No credits are left."} Manual scene editing is available.
      </p>}
      {!!held?.count && <Note testId="text-held-credits">
        {held.count === 1 ? "1 request" : `${held.count} requests`} did not finish. We do not know the outcome, so the credits stay reserved until it is checked. If a result could not be put in its scene, they can also go back by themselves after 7 days. Nothing runs again.
      </Note>}
      {!!lots?.length && <Lots lots={lots} includesReserved={reserved > 0 && !short} readAt={readAt} />}
    </>
  );
}

/** Settings → Plan and tokens: the credit balance, what it is made of, and its history. */
export function TokenBalance() {
  const client = useQueryClient();
  const { data, dataUpdatedAt, isError, isPaused, isFetching, isFetched, failed } = useCreditAccount();
  return (
    <section className="min-w-0 max-w-2xl flex-1 basis-60 space-y-3 py-2" aria-labelledby="workspace-credit-heading" data-testid="credit-balance">
      <h3 className="font-medium" id="workspace-credit-heading">Workspace credits</h3>
      {/* Always here, so a screen reader hears what changes in it. */}
      <div role="status" className="text-sm empty:hidden">
        {failed ? "The credit balance could not be loaded, so no figure is shown."
          : !data ? "Loading balance…"
          : (isError || isPaused) && <>The balance could not be refreshed. These figures are from <time dateTime={new Date(dataUpdatedAt).toISOString()}>{creditDate(dataUpdatedAt)}</time>.</>}
      </div>
      {data?.status === "unfunded" && <Note>No credit balance is funded for this workspace. Manual scene editing is available.</Note>}
      {data?.status === "funded" && <Funded account={data} readAt={dataUpdatedAt} />}
      {/* aria-disabled, not disabled, so focus stays on the button while it checks. */}
      <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8 aria-disabled:cursor-default aria-disabled:opacity-50"
        aria-disabled={isFetching || undefined} onClick={() => {
          // Older history that is still loading goes on loading.
          if (!isFetching) void client.invalidateQueries({ queryKey: [CREDITS_KEY] }, { cancelRefetch: false });
        }}>
        {isFetching ? "Checking balance…" : "Check balance again"}
      </Button>
      {/* An account that never had credits has no history. */}
      {isFetched && data?.status !== "unfunded" && <TokenHistory />}
    </section>
  );
}
