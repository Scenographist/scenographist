import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useCreditAccount, useCreditOffers } from "@/hooks/use-credit-account";
import { creditAmount } from "@/lib/credits";
import { stripeRedirect } from "@/lib/plan-checkout";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { cn } from "@/lib/utils";

const touch = "min-h-11 sm:min-h-9 aria-disabled:cursor-default aria-disabled:opacity-50";
const packName = (credits: number) => `${credits.toLocaleString("en-US")} ${credits === 1 ? "credit" : "credits"}`;

type Offers = ReturnType<typeof useCreditOffers>;

/** The payment page never opened, so nothing can have been charged. */
function problemOf(error: unknown) {
  const reason = errorStatus(error) === undefined
    ? "Scenographist could not be reached. Check your connection and try again."
    : serverReason((error as Error).message);
  return /nothing was charged/i.test(reason) ? reason : `${reason.replace(/[.\s]*$/, "")}. Nothing was charged.`;
}

function TopUpForm({ packs, expiresAfterDays, close, onLeave }: { packs: Offers["packs"]; expiresAfterDays: number | null; close: () => void; onLeave?: () => void }) {
  const [chosen, setChosen] = useState(packs[0].id);
  const pack = packs.find(({ id }) => id === chosen) ?? packs[0];
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { data: account } = useCreditAccount();
  const debt = account?.status === "funded" ? account.debt ?? 0 : 0;
  // Refs, not state: a second press can come before the first is drawn.
  const busy = useRef(false), closed = useRef(false);
  /** One id for one press. It is used again only when no answer to it arrived. */
  const unanswered = useRef<{ packId: string; id: string } | null>(null);

  useEffect(() => {
    closed.current = false;
    // Back from the payment page can restore this page as it was left.
    const back = (event: PageTransitionEvent) => { if (event.persisted) { busy.current = false; setOpening(false); } };
    window.addEventListener("pageshow", back);
    return () => { closed.current = true; window.removeEventListener("pageshow", back); };
  }, []);

  const pay = async () => {
    if (busy.current) return;
    busy.current = true;
    setOpening(true);
    setProblem(null);
    if (unanswered.current?.packId !== pack.id) unanswered.current = { packId: pack.id, id: crypto.randomUUID() };
    try {
      const response = await apiRequest("POST", "/api/billing/credits/top-up", { packId: pack.id, operationId: unanswered.current.id });
      const { url } = await response.json() as { url: string };
      unanswered.current = null;
      // Closed meanwhile: the person no longer wants to pay.
      if (closed.current) return;
      onLeave?.();
      stripeRedirect.go(url);
    } catch (error) {
      const status = errorStatus(error);
      // 504: the server got no answer from Stripe.
      if (status !== undefined && status !== 504) unanswered.current = null;
      busy.current = false;
      setOpening(false);
      setProblem(problemOf(error));
    }
  };

  return (
    <form className="min-w-0 space-y-5" onSubmit={(event) => { event.preventDefault(); void pay(); }}>
      {/* Not disabled either: Enter on an amount submits, and the focus must stay on it. */}
      <fieldset className="min-w-0 space-y-2" aria-disabled={opening || undefined}>
        <legend className="pb-2 text-sm text-muted-foreground">How many</legend>
        {packs.map(({ id, credits, price }) => (
          <label key={id} className="flex min-h-14 cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-4 py-2 has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
            <input type="radio" name="credit-pack" className="h-[18px] w-[18px] shrink-0 accent-primary outline-none" value={id} checked={id === pack.id}
              onChange={() => { if (!busy.current) { setChosen(id); setProblem(null); } }} />
            <span className="flex-1">{packName(credits)}</span>
            <span className="tabular-nums">{price}</span>
          </label>
        ))}
      </fieldset>
      <ul className="space-y-1 text-sm">
        <li>{expiresAfterDays === null ? "Credits you buy have no expiry date." : `Credits you buy expire ${expiresAfterDays === 1 ? "one day" : `${expiresAfterDays} days`} after the payment.`}</li>
        <li>Credits that expire first are used first.</li>
        {debt > 0 && <li>You owe {creditAmount(debt)} credits. What you buy covers that first.</li>}
        <li>This is one purchase. Nothing is bought again on its own.</li>
      </ul>
      <div className="space-y-3 border-t pt-4">
        <p className="text-sm">
          <span className="text-base font-semibold tabular-nums">{pack.price}</span> for {packName(pack.credits)}
          <span className="block text-muted-foreground">The payment page shows the total before you pay.</span>
        </p>
        <p role="alert" className="text-sm text-destructive empty:hidden" data-testid="top-up-problem">{problem}</p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button type="button" variant="outline" className={touch} onClick={close}>Cancel</Button>
          {/* aria-disabled, not disabled, so focus stays on the button while the page opens. */}
          <Button type="submit" className={touch} aria-disabled={opening || undefined}>{opening ? "Opening the payment page…" : "Continue to payment"}</Button>
        </div>
      </div>
    </form>
  );
}

/**
 * Opens the purchase of credits. Nothing at all while credits are not on sale. `quiet` is for a line among other buttons,
 * `onOpen` for a place that could go away while it is open, and `onLeave` runs just before the payment page opens.
 */
export function AddCreditsButton({ label = "Add credits", quiet = false, onOpen, onLeave }: { label?: string; quiet?: boolean; onOpen?: (open: boolean) => void; onLeave?: () => void }) {
  const { packs, data } = useCreditOffers();
  const [open, setOpen] = useState(false);
  const show = (next: boolean) => { setOpen(next); onOpen?.(next); };
  if (!packs.length) return null;
  return (
    <Dialog open={open} onOpenChange={show}>
      <DialogTrigger asChild><Button {...(quiet && { size: "sm", variant: "outline" })} className={cn(touch, quiet && "border-primary text-primary")}>{label}</Button></DialogTrigger>
      <DialogContent className="max-h-[100dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-serif text-3xl font-normal">Add credits</DialogTitle>
          <DialogDescription>Your plan stays the same. What you buy is added to the credits you have.</DialogDescription>
        </DialogHeader>
        <TopUpForm packs={packs} expiresAfterDays={data!.expiresAfterDays} close={() => show(false)} onLeave={onLeave} />
      </DialogContent>
    </Dialog>
  );
}

/** The way to buy credits, or one line that says why there is none. `listed` also shows what is sold. */
export function AddCredits({ listed = false }: { listed?: boolean }) {
  const { packs, data, failed, isFetching, refetch } = useCreditOffers();
  return (
    <>
      <p role="status" className="text-sm text-muted-foreground empty:hidden" data-testid="credit-offers">
        {packs.length > 0 ? null
          : data ? "Credits are not on sale yet."
          : failed ? "Could not check whether credits are on sale."
          : "Checking whether credits are on sale…"}
      </p>
      {failed && <Button type="button" variant="outline" className={touch} aria-disabled={isFetching || undefined} onClick={() => { if (!isFetching) void refetch(); }}>
        Check again whether credits are on sale
      </Button>}
      {listed && packs.length > 0 && (
        <ul aria-label="Credits on sale" className="grid gap-3 sm:grid-cols-3">
          {packs.map(({ id, credits, price }) => (
            <li key={id} className="flex flex-wrap justify-between gap-x-3 rounded-lg border bg-card px-4 py-3">
              <span>{packName(credits)}</span><span className="tabular-nums">{price}</span>
            </li>
          ))}
        </ul>
      )}
      <AddCreditsButton />
    </>
  );
}
