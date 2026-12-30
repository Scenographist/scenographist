import { Link } from "wouter";
import { AddCredits } from "@/components/billing/top-up-dialog";
import { PlanChooser } from "@/components/billing/plan-chooser";
import { usePlanPrices } from "@/components/billing/plan-prices";
import { Button } from "@/components/ui/button";

/** Settings / Plans and tokens. The plans' words are in shared/plans.ts; prices come from Stripe only. */
export default function PlansPage() {
  const prices = usePlanPrices();
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 md:py-8">
        <header className="space-y-1">
          <p className="text-sm text-muted-foreground">
            <Link href="/settings" className="inline-flex min-h-11 items-center underline underline-offset-4">Settings</Link> / Plans and tokens
          </p>
          <h1 className="font-serif text-3xl">Plans and tokens</h1>
          <p className="text-sm text-muted-foreground">Editing by hand is free on every plan.</p>
        </header>
        <h2 className="sr-only">Plans</h2>
        <PlanChooser className="grid gap-4 md:grid-cols-3" />
        <section aria-labelledby="plans-credits" className="space-y-3 border-t pt-6">
          <h2 id="plans-credits" className="font-medium">Credits without changing plan</h2>
          <AddCredits listed />
          <p className="text-sm text-muted-foreground">No plan gives you credits today.</p>
        </section>
        {prices.isError && (
          <section aria-labelledby="plans-still" className="flex flex-wrap items-center justify-between gap-4 rounded-lg border bg-card p-5">
            <div className="min-w-0 flex-1 basis-60">
              <h2 id="plans-still" className="font-medium">Everything else still works</h2>
              <p className="text-sm text-muted-foreground">Your scenes, takes and review links do not need prices.</p>
            </div>
            <Button asChild variant="outline" className="min-h-11 sm:min-h-9">
              <Link href="/dashboard">Open Scenes</Link>
            </Button>
          </section>
        )}
      </div>
    </div>
  );
}
