import { createContext, useContext, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useIsMutating, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { CLAIM_ASPECTS, CLAIM_EVIDENCE, CLAIM_RESULTS, type ClaimRequest, type PackageReceipt } from "./receipt-data";

/**
 * What was typed in a form that has not been accepted yet, by the address it
 * posts to. Esc, Back and choosing another receipt all unmount the form, and
 * the text is still there on return. Held in memory for this page only.
 */
interface Draft {
  values: Record<string, string[]>;
  /** Counts accepted sends, so the fields start empty again after each. */
  sent: number;
}
const drafts = new WeakMap<QueryClient, Map<string, Draft>>();
function draftFor(client: QueryClient, path: string): Draft {
  const forms = drafts.get(client) ?? new Map<string, Draft>();
  drafts.set(client, forms);
  const found = forms.get(path) ?? { values: {}, sent: 0 };
  forms.set(path, found);
  return found;
}
const Typed = createContext<Draft["values"]>({});

const control = "min-h-11 w-full text-xs sm:min-h-8 sm:h-8";

function Text({ label, name, required, max = 200, type }: { label: string; name: string; required?: boolean; max?: number; type?: string }) {
  const id = useId();
  const typed = useContext(Typed)[name]?.[0];
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-muted-foreground">
        {label}
        {required ? "" : " (optional)"}
      </label>
      <Input id={id} name={name} defaultValue={typed} type={type} required={required} maxLength={type ? undefined : max} className={control} autoComplete="off" />
    </div>
  );
}
function Choice({ label, name, options }: { label: string; name: string; options: readonly string[] }) {
  const id = useId();
  const typed = useContext(Typed)[name]?.[0];
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-muted-foreground">{label}</label>
      <select id={id} name={name} defaultValue={typed} className={`${control} rounded-sm border bg-background px-2`}>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}

/** Posts a form. A refusal shows the server's reason and keeps what was typed. */
function ReceiptForm({
  packageId, label, submit, busy, path, body, onDone, children,
}: {
  packageId: string;
  label: string;
  submit: string;
  busy: string;
  path: string;
  body: (data: FormData) => unknown;
  onDone?: (result: unknown) => void;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const draft = draftFor(client, path);
  const send = useMutation({
    mutationKey: ["package-receipt-form", path],
    mutationFn: async (data: unknown) => (await apiRequest("POST", path, data)).json(),
    // Given here, not to mutate(), so both happen when the sheet closed before the answer came.
    onSuccess: () => {
      draft.values = {};
      draft.sent += 1;
      void client.invalidateQueries({ queryKey: ["package-receipts", packageId] });
    },
  });
  // Also true for a send from before the sheet was closed and opened again.
  const pending = useIsMutating({ mutationKey: ["package-receipt-form", path] }) > 0;
  // Two presses can come before the first shows as pending; a check must not be recorded twice.
  const sending = useRef(false);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current || pending) return;
    sending.current = true;
    send.mutate(body(new FormData(event.currentTarget)), { onSuccess: (result) => onDone?.(result), onSettled: () => { sending.current = false; } });
  };
  return (
    <form aria-label={label} className="space-y-2" onSubmit={onSubmit}
      onChange={(event) => {
        const data = new FormData(event.currentTarget);
        draft.values = Object.fromEntries(Array.from(new Set(data.keys()), (name) => [name, data.getAll(name).map(String)]));
      }}>
      <Typed.Provider value={draft.values}>
        <div key={draft.sent} className="grid gap-2 sm:grid-cols-2">{children}</div>
      </Typed.Provider>
      <Button type="submit" variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={pending}>
        {pending ? busy : submit}
      </Button>
      {send.isError && <p role="alert" className="text-destructive">{serverReason((send.error as Error).message)}</p>}
    </form>
  );
}
const text = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

export function IssueReceiptForm({ packageId, onDone }: { packageId: string; onDone: (issued: { receipt: PackageReceipt; reprint: boolean }) => void }) {
  return (
    <ReceiptForm
      packageId={packageId} label="Issue a receipt" submit="Issue receipt" busy="Reading every file…" path={`/api/exports/${packageId}/receipts`}
      body={(d) => {
        const application = text(d, "application"), version = text(d, "version"), environment = text(d, "environment");
        const statement = text(d, "rights"), until = text(d, "rightsUntil");
        return {
          recipient: text(d, "recipient"),
          purpose: text(d, "purpose"),
          // Sent as typed: the server refuses a program without its version rather than dropping it here.
          ...(application || version || environment ? { receiver: { application, version, ...(environment ? { environment } : {}) } } : {}),
          ...(statement || until ? { rights: [{ statement, ...(until ? { validUntil: until } : {}) }] } : {}),
        };
      }}
      onDone={(r) => onDone(r as { receipt: PackageReceipt; reprint: boolean })}
    >
      <Text label="Recipient" name="recipient" required />
      <Text label="Purpose" name="purpose" required />
      <Text label="Program they will open it in" name="application" />
      <Text label="Program version" name="version" />
      <Text label="Operating system or device" name="environment" />
      <Text label="Rights to the media used, for every file" name="rights" max={500} />
      <Text label="Rights end on" name="rightsUntil" type="date" />
    </ReceiptForm>
  );
}

function FilesChecked({ paths }: { paths: string[] }) {
  const typed = useContext(Typed).files;
  const [files, setFiles] = useState<string[]>(typed ?? []);
  return (
    <fieldset className="space-y-1 sm:col-span-2">
      <legend className="text-muted-foreground">Files checked</legend>
      {paths.map((path) => (
        <label key={path} className="flex min-h-11 items-center gap-2 break-all sm:min-h-6">
          <input
            type="checkbox"
            name="files"
            value={path}
            checked={files.includes(path)}
            // The browser asks for one before the form can be sent.
            required={files.length === 0}
            onChange={(e) => setFiles((now) => (e.target.checked ? [...now, path] : now.filter((p) => p !== path)))}
          />
          {path}
        </label>
      ))}
    </fieldset>
  );
}

export function RecordCheckForm({ receipt }: { receipt: PackageReceipt }) {
  return <CheckForm packageId={receipt.packageId} path={`/api/exports/${receipt.packageId}/receipts/${receipt.sequence}/claims`} files={receipt.files.map((f) => f.path)} />;
}
/** Also shown to a recipient, whose link says where it is sent (#1097). */
export function CheckForm({ packageId, path, files, onDone }: { packageId: string; path: string; files: string[]; onDone?: () => void }) {
  return (
    <ReceiptForm
      packageId={packageId} label="Record a check" submit="Record check" busy="Recording…" path={path} onDone={onDone}
      body={(d): ClaimRequest => ({
        aspect: text(d, "aspect") as ClaimRequest["aspect"],
        files: d.getAll("files").map(String),
        receiver: { application: text(d, "application"), version: text(d, "version"), environment: text(d, "environment") },
        test: text(d, "test"),
        result: text(d, "result") as ClaimRequest["result"],
        observedLoss: text(d, "observedLoss"),
        evidence: text(d, "evidence") as ClaimRequest["evidence"],
        reviewer: text(d, "reviewer"),
        ...(text(d, "validUntil") ? { validUntil: text(d, "validUntil") } : {}),
      })}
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
      <FilesChecked paths={files} />
    </ReceiptForm>
  );
}

export function RevokeForm({ receipt }: { receipt: PackageReceipt }) {
  return (
    <ReceiptForm packageId={receipt.packageId} label="Revoke this receipt" submit="Revoke receipt" busy="Revoking…"
      path={`/api/exports/${receipt.packageId}/receipts/${receipt.sequence}/revoke`} body={(d) => ({ reason: text(d, "reason") })}>
      <Text label="Reason" name="reason" required max={500} />
    </ReceiptForm>
  );
}
