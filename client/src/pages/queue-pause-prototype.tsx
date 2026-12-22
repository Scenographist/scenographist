import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearch } from "wouter";
import { CommandPalette } from "@/components/command-palette";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { Textarea } from "@/components/ui/textarea";
import { useShortcut } from "@/lib/shortcuts";

const route = "/dev/queue-pause";
const storageKey = "scenographist.queue-pause-fixture.v1";
const cases = [
  ["review", "Authorized review"],
  ["read-only", "Read-only receipt"],
  ["stale", "Stale approval"],
  ["conflict", "Newer pause"],
  ["uncertain", "Uncertain completion"],
] as const;
type Scenario = (typeof cases)[number][0];
type Proposal = "review" | "uncertain";
type Draft = { reason: string; sent: Partial<Record<Proposal, string>> };
type Receipt = { id: string; actor: string; revision: number; recorded: string; reason: string; pending?: boolean };

const existingPause: Receipt = {
  id: "SIM-027", actor: "Operator B", revision: 20, recorded: "14:32 UTC",
  reason: "Verify the cue-preview worker after a configuration change.",
};
const states: Record<Scenario, { title: string; detail: string; approval: string }> = {
  review: { title: "Ready for review", detail: "Confirm the scope before recording a simulated pause.", approval: "Revision 19 · verified 14:30 UTC" },
  "read-only": { title: "Read-only access", detail: "This staff role can inspect the audit receipt. Pause requires operate access.", approval: "Operate access missing" },
  stale: { title: "Approval expired", detail: "The approval for revision 18 expired at 14:28 UTC. Request a fresh approval for revision 19 before pausing.", approval: "Revision 18 · expired" },
  conflict: { title: "Newer pause already recorded", detail: "Revision 20 superseded this proposal. Review its receipt before making another decision.", approval: "Revision 19 · superseded" },
  uncertain: { title: "Ready for review", detail: "Confirm the scope before recording a simulated pause.", approval: "Revision 19 · verified 14:30 UTC" },
};

function readDraft(): Draft {
  try {
    const data = JSON.parse(sessionStorage.getItem(storageKey) ?? "{}") as Partial<Draft> | null;
    return {
      reason: typeof data?.reason === "string" ? data.reason : "",
      sent: {
        review: typeof data?.sent?.review === "string" ? data.sent.review : undefined,
        uncertain: typeof data?.sent?.uncertain === "string" ? data.sent.uncertain : undefined,
      },
    };
  } catch {
    return { reason: "", sent: {} };
  }
}

function QueueFacts({ approval }: { approval: string }) {
  return (
    <section aria-labelledby="pause-scope" className="rounded-md border bg-card p-3 sm:p-6">
      <h2 id="pause-scope" className="font-serif text-2xl">Pause scope</h2>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:mt-3 sm:grid-cols-1 sm:gap-y-4">
        <div className="col-span-full grid gap-1">
          <dt className="text-muted-foreground">Queue</dt>
          <dd>Preview renders · West test pool</dd>
        </div>
        <div className="grid content-start gap-1 border-t pt-2 sm:pt-3">
          <dt className="text-muted-foreground">Affected work</dt>
          <dd>7 queued jobs held. 2 active jobs finish.</dd>
        </div>
        <div className="grid content-start gap-1 border-t pt-2 sm:pt-3">
          <dt className="text-muted-foreground">Expiry</dt>
          <dd>14:45 UTC · 15-minute review window</dd>
        </div>
        <div className="col-span-full grid gap-1 border-t pt-2 sm:pt-3">
          <dt className="text-muted-foreground">Recovery</dt>
          <dd>Review the receipt at expiry. Resuming requires a new recorded decision.</dd>
        </div>
        <div className="col-span-full grid gap-1 border-t pt-2 sm:pt-3">
          <dt className="text-muted-foreground">Approval</dt>
          <dd>{approval}</dd>
        </div>
      </dl>
    </section>
  );
}

function PauseReview({ scenario, draft, onReason, onSend }: {
  scenario: Scenario;
  draft: Draft;
  onReason: (reason: string) => void;
  onSend: (proposal: Proposal, reason: string) => void;
}) {
  const readOnly = scenario === "read-only";
  const proposal = scenario === "review" || scenario === "uncertain" ? scenario : null;
  const hasSent = proposal !== null && draft.sent[proposal] !== undefined;
  const [confirmed, setConfirmed] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(readOnly);
  const status = useRef<HTMLHeadingElement>(null);
  const reason = useRef<HTMLTextAreaElement>(null);
  const receiptHeading = useRef<HTMLHeadingElement>(null);
  const send = useRef<HTMLButtonElement>(null);
  const nextFocus = useRef<"status" | "reason" | "receipt" | null>(null);
  const fixture = states[scenario];
  const receipt: Receipt | null = hasSent && proposal ? {
    id: proposal === "uncertain" ? "SIM-029" : "SIM-028", actor: "Operator A", revision: 19, recorded: "14:31 UTC",
    reason: draft.sent[proposal] ?? "", pending: proposal === "uncertain",
  } : readOnly || scenario === "conflict" ? existingPause : null;
  const canSend = proposal !== null && !hasSent && !cancelled && confirmed && !!draft.reason.trim();
  const title = hasSent ? receipt?.pending ? "Completion uncertain" : "Simulated pause recorded"
    : cancelled ? "Review cancelled" : fixture.title;
  const description = hasSent ? receipt?.pending
    ? "The outcome is unconfirmed. Check the existing receipt before deciding what to do next."
    : "The queue stays paused in this fixture until a separate resume decision."
    : cancelled ? "Your reason is saved for this tab." : fixture.detail;

  useEffect(() => {
    const target = nextFocus.current;
    if (!target) return;
    nextFocus.current = null;
    ({ status, reason, receipt: receiptHeading })[target].current?.focus();
  });

  function openReceipt() {
    if (receiptOpen) receiptHeading.current?.focus();
    else {
      nextFocus.current = "receipt";
      setReceiptOpen(true);
    }
  }
  function resumeReview() {
    nextFocus.current = "reason";
    setCancelled(false);
  }
  function cancel() {
    nextFocus.current = "status";
    setConfirmed(false);
    setCancelled(true);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!proposal || !canSend) return;
    nextFocus.current = "status";
    setConfirmed(false);
    onSend(proposal, draft.reason.trim());
  }

  useShortcut({ id: "pause-receipt", key: "r", label: "View operation receipt", enabled: () => !!receipt, run: openReceipt });
  useShortcut({ id: "pause-cancel", key: "", label: "Cancel pause review", enabled: () => !readOnly && !hasSent && !cancelled, run: cancel });
  useShortcut({ id: "pause-draft", key: "", label: "Return to pause draft", enabled: () => cancelled, run: resumeReview });
  useShortcut({ id: "pause-confirm", key: "", label: "Focus the pause confirmation button", enabled: () => canSend, run: () => send.current?.focus() });

  return (
    <div className="grid gap-3 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] md:items-start md:gap-4">
      <QueueFacts approval={fixture.approval} />
      <section aria-labelledby="pause-status" className="min-w-0 rounded-md border bg-card p-3 sm:p-6">
        <div role="status" aria-live="polite" className="space-y-2">
          <h2 id="pause-status" ref={status} tabIndex={-1} className="font-serif text-2xl focus-visible:outline focus-visible:outline-ring">{title}</h2>
          <p className="text-muted-foreground">{description}</p>
        </div>
        {!readOnly && !hasSent && !cancelled && (
          <form className="mt-2 space-y-2 sm:mt-4 sm:space-y-4" onSubmit={submit}>
            <div className="space-y-2">
              <label htmlFor="pause-reason">Reason</label>
              <Textarea id="pause-reason" ref={reason} value={draft.reason} onChange={event => onReason(event.target.value)}
                maxLength={240} rows={3} placeholder="Use a synthetic reason" className="min-h-20 resize-y text-sm" />
            </div>
            {proposal && (
              <label className="flex min-h-11 items-center gap-3">
                <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}
                  className="size-4 shrink-0 accent-primary focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-ring" />
                <span>I confirm a pause for Preview renders only.</span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" type="button" onClick={cancel} className="min-h-11">Cancel</Button>
              <Button type="submit" ref={send} disabled={!canSend} className="min-h-11">Simulate pause</Button>
            </div>
          </form>
        )}
        {cancelled && <Button type="button" variant="outline" className="mt-4 min-h-11" onClick={resumeReview}>Return to draft</Button>}
        {receipt && !receiptOpen && (
          <Button type="button" variant="outline" className="mt-4 min-h-11" aria-keyshortcuts="R" onClick={openReceipt}>View operation receipt</Button>
        )}
        {receipt && receiptOpen && (
          <section aria-labelledby="pause-receipt" className="mt-5 space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="pause-receipt" ref={receiptHeading} tabIndex={-1} className="font-serif text-2xl focus-visible:outline focus-visible:outline-ring">Operation receipt</h3>
              <StatusLabel intent={receipt.pending ? "warning" : "neutral"}>{receipt.pending ? "Outcome unconfirmed" : "Pause recorded"}</StatusLabel>
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
              <div><dt className="text-muted-foreground">Reference</dt><dd>{receipt.id}</dd></div>
              <div><dt className="text-muted-foreground">Actor</dt><dd>{receipt.actor}</dd></div>
              <div><dt className="text-muted-foreground">Policy</dt><dd>Revision {receipt.revision}</dd></div>
              <div><dt className="text-muted-foreground">Queue</dt><dd>Preview renders</dd></div>
              <div><dt className="text-muted-foreground">Recorded</dt><dd>{receipt.recorded}</dd></div>
              <div className="col-span-full"><dt className="text-muted-foreground">Reason</dt><dd className="break-words">{receipt.reason}</dd></div>
            </dl>
            {receipt.pending && <p>Keep this reference for follow-up. The prototype makes one attempt and records no resume decision.</p>}
          </section>
        )}
      </section>
    </div>
  );
}

export default function QueuePausePrototype() {
  const search = new URLSearchParams(useSearch());
  const scenario = cases.find(([value]) => value === search.get("case"))?.[0] ?? "review";
  const [draft, setDraft] = useState(readDraft);
  const saved = useRef(draft);
  const more = useRef<HTMLDetailsElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  function update(next: Draft) {
    saved.current = next;
    setDraft(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep the in-memory fixture available. */ }
  }
  function record(proposal: Proposal, reason: string) {
    if (saved.current.sent[proposal] !== undefined) return;
    update({ ...saved.current, sent: { ...saved.current.sent, [proposal]: reason } });
  }
  useShortcut({ id: "pause-more", key: "m", label: "Open prototype scenarios", run: () => {
    if (more.current) {
      more.current.open = true;
      more.current.querySelector("summary")?.focus();
    }
  } });

  return (
    <div className="dark min-h-dvh bg-background font-mono text-[12.5px] leading-relaxed text-foreground">
      <header className="border-b bg-card">
        <div className="mx-auto flex min-h-14 max-w-5xl flex-wrap items-center justify-between gap-x-4 px-4 sm:px-8">
          <p>Operations <span className="hidden sm:inline"><span aria-hidden="true" className="text-muted-foreground">/</span> Queue pause</span></p>
          <div className="flex items-center gap-2">
            <StatusLabel>Simulation</StatusLabel>
            <CommandPalette />
            <details ref={more} className="relative">
              <summary aria-keyshortcuts="M" className="flex min-h-11 cursor-pointer items-center rounded-sm px-2 focus-visible:outline focus-visible:outline-ring">More <span aria-hidden="true" className="ml-1 text-muted-foreground">⌄</span></summary>
              <nav aria-label="Prototype scenarios" className="absolute right-0 z-10 grid w-52 rounded-md border bg-popover p-1 shadow-lg">
                {cases.map(([value, label]) => (
                  <Link key={value} href={`${route}?case=${value}`} aria-current={scenario === value ? "page" : undefined}
                    className="flex min-h-11 items-center rounded-sm px-2 hover:bg-accent focus-visible:outline focus-visible:outline-ring aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary"
                    onClick={() => { if (more.current) more.current.open = false; heading.current?.focus(); }}>
                    {label}
                  </Link>
                ))}
              </nav>
            </details>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-2 px-4 py-2 sm:space-y-7 sm:px-8 sm:py-12">
        <div className="space-y-1">
          <h1 ref={heading} tabIndex={-1} className="font-serif text-3xl leading-none focus-visible:outline focus-visible:outline-ring sm:text-5xl">Review queue pause</h1>
          <p className="text-muted-foreground">Synthetic queue and receipt data. No live work is affected.</p>
        </div>
        <PauseReview key={scenario} scenario={scenario} draft={draft} onReason={reason => update({ ...saved.current, reason })} onSend={record} />
      </main>
    </div>
  );
}
