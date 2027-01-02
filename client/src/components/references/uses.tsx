import { useId, useState, type ReactNode } from "react";
import { EVIDENCE_PURPOSES, type EvidenceApproval, type EvidenceSourceDetail } from "@shared/project-evidence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { UseDraft } from "./source-draft";
import { labelClass, selectClass } from "./statement-form";
import { day } from "./statement-words";
import type { UseDecision } from "./use-evidence";

export const emptyUse: UseDraft = { purpose: "", audience: "", venue: "", outcome: "approved", until: "", note: "" };
const OUTCOMES: Record<EvidenceApproval["outcome"], string> = { approved: "Allowed", "changes-requested": "Changes needed first", withdrawn: "Withdrawn" };
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
const useName = (use: Pick<EvidenceApproval, "purpose" | "audience" | "venue">) => `${capital(use.purpose)}, for ${use.audience}, at ${use.venue}`;

function Decision({ use, children }: { use: EvidenceApproval; children?: ReactNode }) {
  const over = use.expiresAt !== null && Date.parse(use.expiresAt) <= Date.now();
  return (
    <li className="flex flex-wrap items-center gap-x-3 border-b py-2 last:border-b-0">
      <span className="min-w-0 flex-[1_1_14rem] break-words">{useName(use)}
        <span className="block text-xs text-muted-foreground">{OUTCOMES[use.outcome]} by you, {day(use.createdAt)}, version {use.version}
          {use.expiresAt && <> · {over ? "ended" : "until"} {day(use.expiresAt)}</>}{use.note && <> · {use.note}</>}</span></span>
      {children}
    </li>
  );
}

/** What the reference may be used for: decisions by the owner, one for each purpose, audience and venue (#546). */
export function Uses({ source, draft, onChange, onOpen, onCancel, busy, notice, onRecord }: {
  source: EvidenceSourceDetail;
  /** Absent while no use is being written. */
  draft?: UseDraft;
  onChange: (change: Partial<UseDraft>) => void;
  onOpen: () => void;
  onCancel: () => void;
  busy: boolean;
  notice: ReactNode;
  onRecord: (decision: UseDecision, written: boolean) => void;
}) {
  const id = useId(), [pressed, setPressed] = useState(false);
  const now = source.approvals.filter((use) => use.current && use.outcome !== "withdrawn"), before = source.approvals.filter((use) => !now.includes(use));
  const ends = draft?.until ? new Date(`${draft.until}T23:59:59`) : null;
  const missing = !draft ? null : !draft.purpose ? "Choose what it is for." : !draft.audience.trim() ? "Name who will see it." : !draft.venue.trim() ? "Name the venue."
    : ends && !(ends.getTime() > Date.now()) ? "Choose an end date that is not over." : null;
  const text = (name: "audience" | "venue" | "note", label: string, limit: number) => <label className={labelClass}>{label}
    <Input autoComplete="off" maxLength={limit} className="mt-1 h-11 text-foreground" value={draft?.[name] ?? ""} onChange={(event) => onChange({ [name]: event.target.value })} />
  </label>;
  return (
    <section aria-labelledby={`${id}-uses`} className="space-y-3 border-t pt-5 text-sm">
      <h2 id={`${id}-uses`} className="text-xs font-medium uppercase tracking-wider text-muted-foreground">What it may be used for</h2>
      <p className="text-xs text-muted-foreground">Only you can see this reference. Nothing is sent by recording this. Exports and review links do not check it yet.</p>
      {now.length ? <ul>{now.map((use) => <Decision key={useName(use)} use={use}>
        <Button type="button" variant="ghost" className="min-h-11 px-2 underline underline-offset-4" aria-disabled={busy} aria-label={`Withdraw: ${useName(use)}`}
          onClick={() => { if (!busy) onRecord({ purpose: use.purpose, audience: use.audience, venue: use.venue, version: source.version, outcome: "withdrawn", expiresAt: null }, false); }}>Withdraw</Button>
      </Decision>)}</ul> : <p>No use is recorded for version {source.version}.</p>}
      {before.length > 0 && <details><summary className="min-h-11 cursor-pointer py-3 text-xs">Earlier decisions · {before.length}</summary><ul>{before.map((use, n) => <Decision key={n} use={use} />)}</ul></details>}
      {!draft && notice && <div role="alert">{notice}</div>}
      {draft ? <form aria-label="Record a use" noValidate className="space-y-3 rounded-md border border-primary bg-card p-4"
        onSubmit={(event) => {
          event.preventDefault();
          setPressed(true);
          if (busy || missing) return;
          // The fields are locked while it is recorded, and one that has the focus would lose it.
          event.currentTarget.querySelector<HTMLElement>("[type=submit]")?.focus();
          onRecord({ purpose: draft.purpose as UseDecision["purpose"], audience: draft.audience.trim(), venue: draft.venue.trim(), version: source.version, outcome: draft.outcome,
            expiresAt: ends?.toISOString() ?? null, ...(draft.note.trim() ? { note: draft.note.trim() } : {}) }, true);
        }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className={labelClass}>What for
            <select autoFocus className={`${selectClass} mt-1`} value={draft.purpose} onChange={(event) => onChange({ purpose: event.target.value })}>
              <option value="" disabled>Choose</option>{EVIDENCE_PURPOSES.map((purpose) => <option key={purpose} value={purpose}>{capital(purpose)}</option>)}
            </select>
          </label>
          <label className={labelClass}>Your decision
            <select className={`${selectClass} mt-1`} value={draft.outcome} onChange={(event) => onChange({ outcome: event.target.value as UseDraft["outcome"] })}>
              <option value="approved">{OUTCOMES.approved}</option><option value="changes-requested">{OUTCOMES["changes-requested"]}</option>
            </select>
          </label>
          {text("audience", "Who will see it", 80)}{text("venue", "At which venue", 80)}
          <label className={labelClass}>Until (optional)
            <Input type="date" className="mt-1 h-11 text-foreground" value={draft.until} onChange={(event) => onChange({ until: event.target.value })} />
          </label>
          {text("note", "Note (optional)", 300)}
        </fieldset>
        <p className="text-xs text-muted-foreground">It counts for version {source.version} and for exactly this use. Nothing is sent by recording this.</p>
        <div role="alert">{pressed && missing}{notice}</div>
        <div className="flex flex-wrap gap-2.5">
          <Button type="submit" className="min-h-11" aria-disabled={busy}>{busy ? "Recording…" : "Record this use"}</Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={onCancel}>Cancel</Button>
        </div>
      </form> : <Button type="button" variant="outline" className="min-h-11" id="record-use" onClick={onOpen}>Record a use</Button>}
    </section>
  );
}
