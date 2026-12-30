import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { AddCreditsButton } from "@/components/billing/top-up-dialog";
import { Button } from "@/components/ui/button";
import { CREDITS_KEY, useTopUpPurchase } from "@/hooks/use-credit-account";
import { creditAmount } from "@/lib/credits";
import { errorStatus } from "@/lib/request-reason";

const touch = "min-h-11 sm:min-h-9 aria-disabled:cursor-default aria-disabled:opacity-50";

/** What the person reads, and what they can do next: choose again, or have it checked again. */
interface Said { lead: string; words: string; next?: "choose" | "check" }

const CANCELLED: Said = { lead: "You left the payment page.", words: "If you did not pay there, nothing was charged and no credits were added.", next: "choose" };

function saidOf({ data, error, failed, stopped }: ReturnType<typeof useTopUpPurchase>): Said {
  if (data?.state === "added") return { lead: `Paid. ${creditAmount(data.microcredits)} credits were added.`, words: "Your balance is below." };
  if (data?.state === "failed") return { lead: "The payment did not go through.", words: "No credits were added. You can try another way to pay.", next: "choose" };
  if (data?.state === "not_paid") return { lead: "This purchase was not paid.", words: "No credits were added.", next: "choose" };
  // A payment can arrive and still bring no credits, so none are promised.
  if (data?.state === "confirming") return !stopped
    ? { lead: "Your payment is being confirmed.", words: "No credits have been added yet. You can close this and look at your balance later. Do not pay again.", next: "check" }
    : data.paid
    ? { lead: "You paid, but the credits have not been added.", words: "Do not pay again. If they are still missing tomorrow, contact support.", next: "check" }
    : { lead: "Your payment is not confirmed yet.", words: "Some ways to pay take a few days. No credits have been added yet. Do not pay again. You can close this and look at your balance later.", next: "check" };
  if (errorStatus(error) === 404) return { lead: "This purchase was not found on this account.", words: "If you started it with another account, sign in to that one." };
  if (failed) return { lead: "This payment could not be checked.", words: "That says nothing about the payment itself. Check again before you pay a second time.", next: "check" };
  return { lead: "Checking your payment…", words: "" };
}

function Result({ id }: { id: string }) {
  const cancelled = id === "cancelled";
  const client = useQueryClient();
  const [, navigate] = useLocation();
  const purchase = useTopUpPurchase(id, !cancelled);
  const { lead, words, next } = cancelled ? CANCELLED : saidOf(purchase);
  const added = purchase.data?.state === "added";
  const text = useRef<HTMLDivElement>(null), check = useRef<HTMLButtonElement>(null);
  // Read before the answer is drawn: a settled purchase takes the button away.
  const onCheck = check.current !== null && document.activeElement === check.current;

  // Another site was on screen until now: begin at the answer, not at the top of the page.
  useEffect(() => text.current?.focus(), []);
  useEffect(() => { if (onCheck && next !== "check") text.current?.focus(); }, [next]);
  // The balance may have been read just before the credits arrived.
  useEffect(() => { if (added) void client.invalidateQueries({ queryKey: [CREDITS_KEY] }); }, [added, client]);

  return (
    <section aria-label="Your purchase" className={`flex flex-wrap items-center gap-4 rounded-lg border p-4 sm:p-5 ${added ? "border-primary" : "bg-card"}`} data-testid="purchase-result">
      <div ref={text} tabIndex={-1} role="status" className="min-w-0 flex-1 basis-60 space-y-1 text-sm outline-none">
        <p className="text-base">{lead}</p>
        {words && <p className="text-muted-foreground">{words}</p>}
      </div>
      <div className="flex flex-wrap gap-3">
        {next === "choose" && <AddCreditsButton label="Choose credits again" />}
        {next === "check" && <Button ref={check} type="button" variant="outline" className={touch} aria-disabled={purchase.isFetching || undefined}
          onClick={() => { if (!purchase.isFetching) void purchase.refetch(); }}>
          {purchase.isFetching ? "Checking…" : "Check again"}
        </Button>}
        <Button type="button" variant="outline" className={touch} onClick={() => {
          navigate("/settings", { replace: true });
          // The button goes away: keep the keyboard on the page.
          document.getElementById("settings-plan")?.focus();
        }}>Close</Button>
      </div>
    </section>
  );
}

/**
 * What became of a purchase, on the page Stripe returns to. Its id stays in the
 * address until it is closed, so a reload or Back asks the server again.
 */
export function PurchaseResult() {
  const id = new URLSearchParams(useSearch()).get("purchase");
  return id ? <Result key={id} id={id} /> : null;
}
