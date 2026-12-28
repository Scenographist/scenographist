import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { serverReason } from "@/lib/request-reason";
import { packageDate } from "./package-date";
import { takeLabel } from "./export-source";
import { IssueReceiptForm, RecordCheckForm, RevokeForm } from "./receipt-forms";
import { receiverName, type JudgedClaim, type ReceiptDetail, type Receipts } from "./receipt-data";
import type { PackageSource } from "./types";

const STATE = {
  current: { label: "Current", intent: "neutral" },
  held: { label: "Held", intent: "warning" },
  revoked: { label: "Revoked", intent: "error" },
} as const;

function More({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="border-t">
      <summary className="flex min-h-11 cursor-pointer items-center sm:min-h-8">{title}</summary>
      <div className="space-y-2 pb-2">{children}</div>
    </details>
  );
}

function Check({ claim }: { claim: JudgedClaim }) {
  const r = claim.request;
  return (
    <li data-state={claim.state}>
      <span aria-hidden>{r.result === "passed" ? "✓ " : r.result === "failed" ? "✕ " : "~ "}</span>
      {r.aspect} {r.result} · {receiverName(r.receiver)} · {r.evidence} · {r.reviewer}, {packageDate(claim.recordedAt)}
      <span className="block text-muted-foreground">{claim.source === "recipient" ? `Typed in by the recipient, through the link for ${claim.link?.recipient ?? "this package"}. Who they are was not checked.` : "Typed in by the package owner."} Not a tool result.</span>
      <span className="block text-muted-foreground">
        Test: {r.test} Files: {r.files.join(", ")}
      </span>
      {claim.state !== "current" && (
        <span className="block text-destructive">
          {claim.state === "expired" ? `No longer holds: ${claim.reasons.join("; ")}` : "On hold with this receipt"}
        </span>
      )}
    </li>
  );
}

function Receipt({ detail }: { detail: ReceiptDetail }) {
  const { receipt: r, claims, state } = detail;
  const checks = claims.length;
  return (
    <div className="space-y-2" data-testid="package-receipt">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 [&_dd]:min-w-0 [&_dd]:break-words [&_dt]:text-muted-foreground">
        <dt>Receipt</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <span>Number {r.sequence}, issued {packageDate(r.issuedAt)}</span>
          <StatusLabel intent={STATE[state].intent}>{STATE[state].label}</StatusLabel>
        </dd>
        <dt>Recipient</dt>
        <dd data-testid="receipt-recipient">{r.recipient}</dd>
        <dt>Purpose</dt>
        <dd>{r.purpose}</dd>
        <dt>Source</dt>
        <dd>{takeLabel(r.source.take)}, scene revision {r.source.revision}</dd>
        <dt>Receiver build</dt>
        <dd data-testid="receipt-receiver">{r.receiver ? `${receiverName(r.receiver)} · planned, not a result` : "Not stated"}</dd>
        <dt>Media rights</dt>
        <dd data-testid="receipt-rights">
          {r.rights ? r.rights.map((x, i) => (
            <span key={i} className="block">
              {x.statement}{x.validUntil ? ` · until ${x.validUntil}` : ""}{x.files.length < r.files.length ? ` · ${x.files.join(", ")}` : ""} · as stated, not checked
            </span>
          )) : "Not stated"}
        </dd>
        <dt>Receipt digest</dt>
        <dd className="break-all font-mono" data-testid="receipt-digest">sha256 {detail.digest}</dd>
        <dt>Differences</dt>
        <dd data-testid="receipt-differences">
          {checks ? claims.map((c) => `${c.request.aspect}: ${c.request.observedLoss}`).join("; ") : "None recorded, because no check has been recorded"}
        </dd>
        <dt>Unsupported</dt>
        <dd data-testid="receipt-unsupported">
          {r.limitations.length ? (
            <ul className="list-disc pl-4">{r.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
          ) : (
            "The writers stated no limits"
          )}
        </dd>
        <dt>Disposition</dt>
        <dd data-testid="receipt-disposition">
          {checks ? `${checks} ${checks === 1 ? "check" : "checks"} recorded, listed below` : "Receiver result not recorded"} · production approval {r.productionApproval}
        </dd>
      </dl>
      {detail.revoked && <p className="text-destructive">Revoked {packageDate(detail.revoked.at)}: {detail.revoked.reason}. A copy already delivered cannot be recalled.</p>}
      {detail.problems.length > 0 && (
        <ul className="list-disc pl-4 text-destructive" data-testid="receipt-problems">{detail.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      {checks > 0 && <ul className="space-y-1" aria-label="Recorded checks">{claims.map((c, i) => <Check key={i} claim={c} />)}</ul>}
      <p className="text-muted-foreground">Checks are statements by the person who entered them. Scenographist does not verify them.</p>
      <More title={`File digests · ${r.files.length} ${r.files.length === 1 ? "file" : "files"}`}>
        <ul className="space-y-1 font-mono">
          {r.files.map((f) => <li key={f.path} className="break-all">{f.path} · {f.format}<span className="block text-muted-foreground">sha256 {f.sha256}</span></li>)}
        </ul>
      </More>
      {state !== "revoked" && (
        <>
          <More title="Record a check">
            <RecordCheckForm receipt={r} />
          </More>
          <More title="Revoke this receipt">
            <RevokeForm receipt={r} />
          </More>
        </>
      )}
    </div>
  );
}

/**
 * The receipt of a produced package (#543, #140): who it was for, its digest,
 * and the differences, unsupported items and result people recorded. An older
 * Worker has no receipts route, and the section says so.
 */
export function PackageReceipts({ packageId, take, receipts }: { packageId: string; take: PackageSource["take"]; receipts: Receipts }) {
  const [reprint, setReprint] = useState<number | null>(null);
  const { list, issued, detail, sequence } = receipts;
  const issue = (
    <IssueReceiptForm
      packageId={packageId}
      onDone={({ receipt, reprint: same }) => {
        setReprint(same ? receipt.sequence : null);
        receipts.choose(receipt.sequence);
      }}
    />
  );
  return (
    <section aria-label="Receipt" className="space-y-2 rounded-sm border p-3 text-xs" data-testid="package-receipts">
      <h3 className="font-mono text-muted-foreground">Receipt</h3>
      {take?.recorded === false ? (
        <p>No receipt: this older package did not record its take. Use Export again with these settings to write one that does.</p>
      ) : !take ? (
        <p>A receipt needs a package made from a saved take. This one came from the live scene: use Back, choose a take under Export from, and export that.</p>
      ) : list.isPending || (issued && sequence !== null && detail.isPending) ? (
        <p role="status">Reading receipts…</p>
      ) : list.data === "unavailable" ? (
        <p data-testid="receipts-unavailable">
          Receipts are not available on this server yet. No recipient, digest, difference or receiver result can be recorded for this package.
        </p>
      ) : list.isError || detail.isError ? (
        <div className="space-y-2">
          <p role="status" className="text-destructive">Receipts could not be read: {serverReason(((list.error ?? detail.error) as Error).message)}</p>
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={list.isFetching || detail.isFetching}
            onClick={() => void (list.isError ? list.refetch() : detail.refetch())}>
            Retry receipts
          </Button>
        </div>
      ) : issued?.receipts.length ? (
        <>
          {issued.receipts.length > 1 && (
            <label className="flex flex-wrap items-center gap-2">
              Show
              <select className="min-h-11 min-w-0 max-w-full rounded-sm border bg-background px-2 sm:min-h-8" value={sequence ?? ""} onChange={(e) => { setReprint(null); receipts.choose(Number(e.target.value)); }}>
                {[...issued.receipts].reverse().map((r) => (
                  <option key={r.sequence} value={r.sequence}>Receipt {r.sequence} · {r.recipient}{r.revoked ? " · revoked" : ""}</option>
                ))}
              </select>
            </label>
          )}
          {reprint !== null && reprint === sequence && <p role="status">Nothing has changed since receipt {reprint}, so no new one was issued.</p>}
          {detail.data && <Receipt key={detail.data.receipt.sequence} detail={detail.data} />}
          <More title="Issue another receipt">{issue}</More>
        </>
      ) : (
        <>
          <p>No receipt has been issued. Issuing one reads every file and records its digest, who it is for and what for. It sends nothing.</p>
          {issue}
        </>
      )}
    </section>
  );
}
