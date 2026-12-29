// Credits an unfinished request left reserved (#547). An operator first finds
// the request in the provider's own records, then says here what they show.
// Two steps, because a settlement cannot be changed. The server decides
// whether it is allowed; "the records do not say" is not something to submit.
import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { queryClient } from "@/lib/queryClient";
import { AdminActionError, adminGet, adminPost, isDenied, safeText } from "./api";
import { ActionFailed } from "./grants";
import { LoadingState, RequestFailed, Timestamp } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

interface HeldCredit { userId: string; jobId: string; capability: string; reserved: number; since: string | null; notPlaced?: boolean; returnsAt?: string | null; returnPaused?: boolean }
interface HeldCredits { count: number; items: HeldCredit[] }
interface Settled { userId: string; jobId: string; outcome: string; charged: number; released: number }

const KEY = "/api/admin/credits/held";
const credits = (micro: unknown) => {
  if (typeof micro !== "number" || !Number.isFinite(micro)) return "an unreported number of credits";
  const n = micro / 1_000_000;
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${n === 1 ? "credit" : "credits"}`;
};

const OUTCOMES = [
  { id: "not-run", label: "It never ran", effect: (price: string) => `The person is not charged and gets ${price} back. This does not count towards the spend limit.` },
  { id: "made-not-delivered", label: "It ran, and the person did not get the result", effect: (price: string) => `The person is not charged and gets ${price} back. This still counts towards the spend limit, because the provider bills us.` },
  { id: "delivered", label: "It ran, and the person has the result", effect: (price: string) => `The person is charged ${price}.` },
] as const;

function HeldRow({ item, onDenied }: { item: HeldCredit; onDenied: () => void }) {
  const id = useId();
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number] | null>(null);
  const [evidence, setEvidence] = useState("");
  const [confirming, setConfirming] = useState(false);
  // A second click can land before the button is disabled.
  const sending = useRef(false);
  const settle = useMutation({
    mutationFn: (body: { userId: string; jobId: string; outcome: string; evidence: string }) =>
      adminPost<{ settled: Settled }>("/api/admin/credits/settle", body),
    onError: (error) => {
      if (error instanceof AdminActionError && error.status === 401) onDenied();
    },
    onSettled: () => {
      sending.current = false;
      setConfirming(false);
      void queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/admin/audit") });
    },
  });
  const price = credits(item.reserved);
  const settled = settle.data?.settled;
  const done = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (settled) done.current?.focus(); }, [settled]);
  return (
    <li className="space-y-3 rounded-md border p-4" data-testid="held-credit">
      <h3 className="break-all text-xs font-normal" id={`${id}-title`}>
        <span className="font-serif text-lg">{price}</span> held for {safeText(item.userId)}
      </h3>
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Request</dt>
        <dd className="break-all">{safeText(item.jobId)}</dd>
        <dt className="text-muted-foreground">For</dt>
        <dd>{safeText(item.capability)}</dd>
        <dt className="text-muted-foreground">Since</dt>
        <dd>{item.since === null ? "before times were recorded" : <Timestamp iso={item.since} />}</dd>
        {item.notPlaced && <>
          <dt className="text-muted-foreground">Result</dt>
          <dd data-testid="held-credit-not-placed">Made and stored, but it could not be put in the scene. The person was told.</dd>
          {(item.returnsAt || item.returnPaused) && <>
            <dt className="text-muted-foreground">Goes back</dt>
            <dd data-testid="held-credit-returns">
              {item.returnPaused
                ? "Not while its scene is in Recently deleted. That time does not count towards the 7 days."
                : <><Timestamp iso={item.returnsAt} />, unless it reaches the scene or you settle it first.</>}
            </dd>
          </>}
        </>}
      </dl>
      {settled ? (
        <p ref={done} tabIndex={-1} role="status" className="text-xs outline-none" data-testid="held-credit-done">
          Settled. Charged: {credits(settled.charged)}. Returned: {credits(settled.released)}.
        </p>
      ) : (
        <form
          aria-labelledby={`${id}-title`}
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!outcome || sending.current) return;
            if (confirming) {
              sending.current = true;
              settle.mutate({ userId: item.userId, jobId: item.jobId, outcome: outcome.id, evidence: evidence.trim() });
            } else {
              settle.reset();
              setConfirming(true);
            }
          }}
        >
          <fieldset className="space-y-1 text-xs" disabled={settle.isPending}>
            <legend className="mb-1">What do the provider&apos;s records show?</legend>
            {OUTCOMES.map((o) => (
              <label key={o.id} className="flex min-h-8 items-center gap-2">
                <input type="radio" name={`${id}-outcome`} checked={outcome === o} onChange={() => { setOutcome(o); setConfirming(false); }} />
                {o.label}
              </label>
            ))}
          </fieldset>
          <div className="max-w-2xl space-y-1">
            <label htmlFor={`${id}-evidence`} className="text-xs">What you checked, and where</label>
            <Input id={`${id}-evidence`} value={evidence} onChange={(e) => { setEvidence(e.target.value); setConfirming(false); }} required maxLength={500} autoComplete="off" disabled={settle.isPending} />
          </div>
          {confirming && outcome && (
            <p role="status" className="text-xs" data-testid="held-credit-effect">
              {outcome.effect(price)} This cannot be changed afterwards.
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant={confirming ? "destructive" : "outline"} disabled={settle.isPending || !outcome || !evidence.trim()}>
              {settle.isPending ? "Settling…" : confirming ? "Confirm settlement" : "Settle"}
            </Button>
            {confirming && !settle.isPending && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
            )}
          </div>
          {settle.isError && <ActionFailed error={settle.error} testId="held-credit-error" />}
        </form>
      )}
    </li>
  );
}

export function CreditsView({ onDenied }: { onDenied: () => void }) {
  const query = useQuery<HeldCredits>({
    queryKey: [KEY],
    queryFn: ({ signal }) => adminGet<HeldCredits>(KEY, { signal }),
    staleTime: 0,
  });
  const { isFetching, refetch } = query;
  const error = currentAdminError(query);
  const data = useVerifiedAdminData([KEY], query);
  const denied = isDenied(error);
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  if (denied) return null;
  const items = data && Array.isArray(data.items) ? data.items : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-serif text-xl">Held credits</h2>
        <Button type="button" size="sm" variant="outline" disabled={isFetching} onClick={() => void refetch()}>
          {isFetching ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      <p className="max-w-2xl text-xs text-muted-foreground">
        Most of these requests stopped before we knew whether the provider ran them. Find each one in the
        provider&apos;s own records first. If the records do not say, leave it held. A result that was made but never
        reached the scene says so. Its credits go back by themselves after 7 days of failed tries.
      </p>
      {error ? (
        <RequestFailed what="The held credits" error={error} onRetry={() => void refetch()} retrying={isFetching} />
      ) : !data ? (
        <LoadingState label="Loading held credits" />
      ) : items === null ? (
        <p className="rounded-md border p-4 text-xs text-muted-foreground">The server did not report a list of held credits.</p>
      ) : items.length === 0 ? (
        <p className="rounded-md border p-4 text-xs text-muted-foreground" data-testid="held-credits-empty">No credits are held.</p>
      ) : (
        <>
          {data.count > items.length && (
            <p className="text-xs" data-testid="held-credits-more">Showing the oldest {items.length} of {data.count}.</p>
          )}
          <ul className="space-y-3">
            {items.map((item) => <HeldRow key={`${item.userId} ${item.jobId}`} item={item} onDenied={onDenied} />)}
          </ul>
        </>
      )}
    </div>
  );
}
