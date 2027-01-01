// Credits an unfinished request left reserved (#547). An operator first finds
// the request in the provider's own records, then says here what they show.
// Two steps, because a settlement cannot be changed. The server decides
// whether it is allowed; "the records do not say" is not something to submit.
import { useEffect, useId, useRef, useState } from "react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { queryClient } from "@/lib/queryClient";
import { AdminActionError, adminGet, adminPost, isDenied, safeText } from "./api";
import { LoadMore } from "./audit";
import { ActionFailed } from "./grants";
import { LoadingState, RequestFailed, Timestamp } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

interface HeldCredit {
  userId: string; jobId: string; reference?: string; capability: string; reserved: number; since: string | null;
  provider?: string | null; providerJobId?: string | null; status?: string | null; startedAt?: string | null; endedAt?: string | null;
  notPlaced?: boolean; returnsAt?: string | null; returnPaused?: boolean;
  /** Why it still ends without an operator, and from when one may settle it. */
  waits?: { reason: string; until: string | null } | null;
}
interface HeldCredits { count: number; items: HeldCredit[]; nextCursor?: string | null }
interface Settled { userId: string; jobId: string; outcome: string; charged: number; released: number }

const KEY = "/api/admin/credits/held";
const credits = (micro: unknown) => {
  if (typeof micro !== "number" || !Number.isFinite(micro)) return "an unreported number of credits";
  const n = micro / 1_000_000;
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${n === 1 ? "credit" : "credits"}`;
};

const WAITS: Record<string, string> = {
  ending: "This is still settled by itself, usually within an hour or two.",
  placing: "Its result is still being put in the scene. If that fails for 7 days, its credits go back by themselves.",
  "used-elsewhere": "The person has its result in another scene, so its credits do not go back by themselves. It is still being put in its own scene, and is charged if that succeeds.",
  "scene-deleted": "Its scene is in Recently deleted. It cannot be settled here until the scene is restored or deleted for good.",
  unanswered: "The job did not answer, so it may still settle by itself. Refresh to check again.",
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
        {item.reference && <>
          <dt className="text-muted-foreground">Reference</dt>
          <dd className="break-all" data-testid="held-credit-reference">{safeText(item.reference)}</dd>
        </>}
        <dt className="text-muted-foreground">Request id</dt>
        <dd className="break-all">{safeText(item.jobId)}</dd>
        <dt className="text-muted-foreground">For</dt>
        <dd>{safeText(item.capability)}</dd>
        <dt className="text-muted-foreground">Since</dt>
        <dd>{item.since === null ? "before times were recorded" : <Timestamp iso={item.since} />}</dd>
        {item.provider && <>
          <dt className="text-muted-foreground">Provider</dt>
          <dd>{safeText(item.provider)}</dd>
          <dt className="text-muted-foreground">Provider&apos;s id</dt>
          <dd className="break-all" data-testid="held-credit-provider-id">{item.providerJobId ? safeText(item.providerJobId) : "Not known here. Look for the time instead."}</dd>
        </>}
        {item.startedAt && <><dt className="text-muted-foreground">Accepted</dt><dd><Timestamp iso={item.startedAt} /></dd></>}
        {item.status && <>
          <dt className="text-muted-foreground">Job</dt>
          <dd>{safeText(item.status)}{item.endedAt && <>, <Timestamp iso={item.endedAt} /></>}</dd>
        </>}
        {item.notPlaced && <>
          <dt className="text-muted-foreground">Result</dt>
          <dd data-testid="held-credit-not-placed">Made and stored, but it could not be put in the scene. The person was told.</dd>
          {(item.returnsAt || item.returnPaused) && <>
            <dt className="text-muted-foreground">Goes back</dt>
            <dd data-testid="held-credit-returns">
              {item.returnPaused
                ? "Not while its scene is in Recently deleted. That time does not count towards the 7 days."
                : <><Timestamp iso={item.returnsAt} />, unless it reaches the scene first.</>}
            </dd>
          </>}
        </>}
      </dl>
      {settled ? (
        <p ref={done} tabIndex={-1} role="status" className="text-xs outline-none" data-testid="held-credit-done">
          Settled. Charged: {credits(settled.charged)}. Returned: {credits(settled.released)}.
        </p>
      ) : item.waits ? (
        <p className="max-w-2xl text-xs" data-testid="held-credit-waits">
          {WAITS[item.waits.reason] ?? "This may still settle by itself."}
          {item.waits.until && <> You can settle it here from <Timestamp iso={item.waits.until} />, if it is still held then.</>}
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
  const query = useInfiniteQuery<HeldCredits>({
    queryKey: [KEY],
    queryFn: ({ pageParam, signal }) => adminGet<HeldCredits>(pageParam ? `${KEY}?cursor=${encodeURIComponent(String(pageParam))}` : KEY, { signal }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor || undefined,
    staleTime: 0,
  });
  const { isFetching, isFetchingNextPage, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = query;
  const list = useRef<HTMLUListElement>(null);
  const error = currentAdminError(query);
  const data = useVerifiedAdminData([KEY], query);
  const denied = isDenied(error);
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  if (denied) return null;
  const items = data?.pages.every((page) => Array.isArray(page.items)) ? data.pages.flatMap((page) => page.items) : null;
  const count = data?.pages[data.pages.length - 1].count ?? 0;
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
        reached the scene says so. Its credits go back by themselves after 7 days of failed tries. The reference comes
        from the server and is in the audit history too. A person&apos;s page can choose the request id.
      </p>
      {error && !isFetchNextPageError ? (
        <RequestFailed what="The held credits" error={error} onRetry={() => void refetch()} retrying={isFetching} />
      ) : !data ? (
        <LoadingState label="Loading held credits" />
      ) : items === null ? (
        <p className="rounded-md border p-4 text-xs text-muted-foreground">The server did not report a list of held credits.</p>
      ) : items.length === 0 ? (
        <p className="rounded-md border p-4 text-xs text-muted-foreground" data-testid="held-credits-empty">No credits are held.</p>
      ) : (
        <>
          <p role="status" className="text-xs" data-testid="held-credits-more">
            {count > items.length ? `Showing the oldest ${items.length} of ${count}.` : `Showing all ${items.length}.`}
          </p>
          <ul ref={list} tabIndex={-1} aria-label="Held credits, oldest first" className="space-y-3 outline-none">
            {items.map((item) => <HeldRow key={`${item.userId} ${item.jobId}`} item={item} onDenied={onDenied} />)}
          </ul>
          {error ? (
            <RequestFailed what="More held credits" error={error} onRetry={() => void fetchNextPage()} retrying={isFetching} focusAfter={() => list.current} />
          ) : hasNextPage && <LoadMore loading={isFetchingNextPage} onLoad={() => void fetchNextPage()} focusAfter={() => list.current} />}
        </>
      )}
    </div>
  );
}
