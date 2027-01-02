/**
 * Studio with no credits available. Only paid work stops: editing by hand, asking for changes, Undo, takes, Share and
 * Export never ask about credits. Nothing is said for an account that never had credits, or while the balance is not known.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { PAID_PLANS } from "@shared/plans";
import { AddCreditsButton } from "@/components/billing/top-up-dialog";
import { usePlanPrices } from "@/components/billing/plan-prices";
import { Button } from "@/components/ui/button";
import { useCapability } from "@/hooks/use-assistance-availability";
import { useAuth } from "@/hooks/use-auth";
import { CREDITS_KEY, useCreditAccount } from "@/hooks/use-credit-account";
import { DISPUTED, noneLeft, OWED } from "@/lib/credits";
import { planAction, type BillingUser } from "@/lib/plan-checkout";
import { AskShown } from "./ask-voice";

export interface Empty {
  /** What is true about this account, in the words of Settings. */
  why: string;
  /** A disputed account cannot buy credits either. */
  frozen: boolean;
}
/** Set by the Studio page while nothing is available, for everything in it that has a price. */
export const NoCredits = createContext<Empty | null>(null);

const SETTLED_MS = 5_000;

/** `jobs` changes when a job of the scene starts or ends, which is when credits are reserved, charged or given back. */
export function useNoCredits(jobs: string | undefined): Empty | null {
  const client = useQueryClient(), { data, isError } = useCreditAccount({ onReturn: true });
  const before = useRef(jobs);
  useEffect(() => {
    const changed = before.current !== undefined && before.current !== jobs;
    before.current = jobs;
    if (!changed) return;
    const read = () => void client.invalidateQueries({ queryKey: [CREDITS_KEY] });
    read();
    // The server says that a job failed just before it gives the credits back.
    const again = setTimeout(read, SETTLED_MS);
    return () => clearTimeout(again);
  }, [client, jobs]);
  // A failed refresh may hide credits that arrived since.
  const account = !isError && data?.status === "funded" && data.available === 0 ? data : null;
  const owed = (account?.debt ?? 0) > 0, frozen = !!account?.frozen;
  const why = account && ([frozen && DISPUTED, owed && OWED].filter(Boolean).join(" ") || noneLeft(account));
  return useMemo(() => (why ? { why, frozen } : null), [why, frozen]);
}

/** Beside paid buttons that wait for credits. They name it with aria-describedby. */
export function NoCreditsNote({ id }: { id: string }) {
  const empty = useContext(NoCredits);
  return empty && <p id={id} data-testid="no-credits-note" className="text-xs">{empty.why} This needs credits, so it cannot start now.</p>;
}

interface LineProps {
  /** To the size of what is selected, or to the object list. */
  onByHand: () => void;
  announce: (text: string) => void;
  /** Just before the payment page opens in this tab. */
  onLeave?: () => void;
}

/** One line by Ask. */
export function NoCreditsLine(props: LineProps) {
  const now = useContext(NoCredits);
  // The balance is read again while the purchase is open: the dialog and what is chosen in it stay.
  const [buying, setBuying] = useState(false), last = useRef(now);
  if (now || !buying) last.current = now;
  return last.current && <Line {...props} empty={last.current} onBuying={setBuying} />;
}

function Line({ empty, onByHand, announce, onLeave, onBuying }: LineProps & { empty: Empty; onBuying: (open: boolean) => void }) {
  const { user } = useAuth(), { products } = usePlanPrices();
  const written = useCapability("analysis.commands");
  // Said once, in full: not before it is known whether requests are read here.
  const reading = useIsFetching({ queryKey: ["/api/capabilities"] }) > 0 && !written;
  const text = reading ? "" : `${empty.why} Generating needs credits. ${written?.state === "available" ? "Editing and asking for changes still work." : "Editing by hand still works."}`;
  const shown = useContext(AskShown), said = useRef("");
  useEffect(() => {
    if (!shown || !text || said.current === text) return;
    said.current = text;
    announce(text);
  }, [shown, text, announce]);
  const plans = PAID_PLANS.some((plan) => planAction(user as BillingUser | null, plan, products).kind === "checkout");
  return text && (
    <section aria-label="Credits" data-testid="no-credits" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t bg-card px-3 py-1 font-mono text-xs touch:[&_a]:min-h-11 touch:[&_button]:min-h-11">
      <p className="min-w-0 flex-[1_1_18rem]">{text}</p>
      <Button size="sm" type="button" variant="outline" onClick={onByHand}>Edit by hand</Button>
      {!empty.frozen && <AddCreditsButton quiet onOpen={onBuying} onLeave={onLeave} />}
      {plans && <Link href="/settings/plans" className="inline-flex min-h-9 items-center underline underline-offset-4">See plans</Link>}
    </section>
  );
}
