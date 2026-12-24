import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { CLAIM_ASPECTS, CLAIM_EVIDENCE, CLAIM_RESULTS, type ClaimRequest, type PackageReceipt } from "./receipt-data";

const control = "min-h-11 w-full text-xs sm:min-h-8 sm:h-8";

function Text({ label, name, required, max = 200, type }: { label: string; name: string; required?: boolean; max?: number; type?: string }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-muted-foreground">
        {label}
        {required ? "" : " (optional)"}
      </label>
      <Input id={id} name={name} type={type} required={required} maxLength={type ? undefined : max} className={control} autoComplete="off" />
    </div>
  );
}
function Choice({ label, name, options }: { label: string; name: string; options: readonly string[] }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-muted-foreground">{label}</label>
      <select id={id} name={name} className={`${control} rounded-sm border bg-background px-2`}>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}

/** Posts a form. A refusal shows the server's reason and keeps what was typed. */
function ReceiptForm({
  label, submit, busy, path, body, onDone, children,
}: {
  label: string;
  submit: string;
  busy: string;
  path: string;
  body: (data: FormData) => unknown;
  onDone: (result: unknown) => void;
  children: ReactNode;
}) {
  const send = useMutation({ mutationFn: async (data: unknown) => (await apiRequest("POST", path, data)).json() });
  // Two presses can come before the first shows as pending; a check must not be recorded twice.
  const sending = useRef(false);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    const form = event.currentTarget;
    send.mutate(body(new FormData(form)), { onSuccess: (result) => { form.reset(); onDone(result); }, onSettled: () => { sending.current = false; } });
  };
  return (
    <form aria-label={label} className="space-y-2" onSubmit={onSubmit}>
      <div className="grid gap-2 sm:grid-cols-2">{children}</div>
      <Button type="submit" variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={send.isPending}>
        {send.isPending ? busy : submit}
      </Button>
      {send.isError && <p role="alert" className="text-destructive">{serverReason((send.error as Error).message)}</p>}
    </form>
  );
}
const text = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

export function IssueReceiptForm({ packageId, onDone }: { packageId: string; onDone: (issued: { receipt: PackageReceipt; reprint: boolean }) => void }) {
  return (
    <ReceiptForm
      label="Issue a receipt" submit="Issue receipt" busy="Reading every file…" path={`/api/exports/${packageId}/receipts`}
      body={(d) => {
        const application = text(d, "application"), version = text(d, "version"), environment = text(d, "environment");
        return {
          recipient: text(d, "recipient"),
          purpose: text(d, "purpose"),
          // Sent as typed: the server refuses a program without its version rather than dropping it here.
          ...(application || version || environment ? { receiver: { application, version, ...(environment ? { environment } : {}) } } : {}),
        };
      }}
      onDone={(r) => onDone(r as { receipt: PackageReceipt; reprint: boolean })}
    >
      <Text label="Recipient" name="recipient" required />
      <Text label="Purpose" name="purpose" required />
      <Text label="Program they will open it in" name="application" />
      <Text label="Program version" name="version" />
      <Text label="Operating system or device" name="environment" />
    </ReceiptForm>
  );
}

export function RecordCheckForm({ receipt, onDone }: { receipt: PackageReceipt; onDone: () => void }) {
  const [files, setFiles] = useState<string[]>([]);
  return (
    <ReceiptForm
      label="Record a check" submit="Record check" busy="Recording…" path={`/api/exports/${receipt.packageId}/receipts/${receipt.sequence}/claims`}
      body={(d): ClaimRequest => ({
        aspect: text(d, "aspect") as ClaimRequest["aspect"],
        files,
        receiver: { application: text(d, "application"), version: text(d, "version"), environment: text(d, "environment") },
        test: text(d, "test"),
        result: text(d, "result") as ClaimRequest["result"],
        observedLoss: text(d, "observedLoss"),
        evidence: text(d, "evidence") as ClaimRequest["evidence"],
        reviewer: text(d, "reviewer"),
        ...(text(d, "validUntil") ? { validUntil: text(d, "validUntil") } : {}),
      })}
      onDone={() => { setFiles([]); onDone(); }}
    >
      <Choice label="What was checked" name="aspect" options={CLAIM_ASPECTS} />
      <Choice label="Result" name="result" options={CLAIM_RESULTS} />
      <Text label="Program it was opened in" name="application" required />
      <Text label="Program version" name="version" required />
      <Text label="Operating system or device" name="environment" required />
      <Text label="Checked by" name="reviewer" required />
      <Text label="Test" name="test" required max={500} />
      <Text label="Differences or losses seen (write None if none)" name="observedLoss" required max={1000} />
      <Choice label="Kind of evidence" name="evidence" options={CLAIM_EVIDENCE} />
      <Text label="Valid until" name="validUntil" type="date" />
      <fieldset className="space-y-1 sm:col-span-2">
        <legend className="text-muted-foreground">Files checked</legend>
        {receipt.files.map((f) => (
          <label key={f.path} className="flex min-h-11 items-center gap-2 break-all sm:min-h-6">
            <input
              type="checkbox"
              checked={files.includes(f.path)}
              // The browser asks for one before the form can be sent.
              required={files.length === 0}
              onChange={(e) => setFiles((now) => (e.target.checked ? [...now, f.path] : now.filter((p) => p !== f.path)))}
            />
            {f.path}
          </label>
        ))}
      </fieldset>
    </ReceiptForm>
  );
}

export function RevokeForm({ receipt, onDone }: { receipt: PackageReceipt; onDone: () => void }) {
  return (
    <ReceiptForm label="Revoke this receipt" submit="Revoke receipt" busy="Revoking…"
      path={`/api/exports/${receipt.packageId}/receipts/${receipt.sequence}/revoke`} body={(d) => ({ reason: text(d, "reason") })} onDone={onDone}>
      <Text label="Reason" name="reason" required max={500} />
    </ReceiptForm>
  );
}
