/**
 * What a recipient sees through a link: one package and its files (#1096), or
 * the client copy of one estimate (#1097). Rendered outside the signed-in app, and never sends a session.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CheckForm } from "@/components/export/receipt-forms";
import { PACKS } from "@/components/export/types";
import { leadText, type clientEstimate } from "@shared/project-estimates";

interface Shared {
  recipient: string; purpose: string; expiresAt: string; pack: string; target: string | null; units: string; limitations: string[];
  receipt: { digest: string; issuedAt: string };
  /** Absent from an older Worker. */
  mayRecordChecks?: boolean;
  files: { path: string; bytes: number; sha256: string; format: string; units: string; fidelity: "exact" | "visual_only" }[];
}
interface SharedEstimate {
  kind: "estimate"; recipient: string; expiresAt: string; files: { path: string }[];
  estimate: ReturnType<typeof clientEstimate>;
}
type Failure = { status: number; message: string; passwordRequired?: boolean };

const grantKey = (token: string) => `package-grant:${token}`;
const size = (bytes: number) => (bytes < 1000 ? `${bytes} bytes` : bytes < 1e6 ? `${(bytes / 1e3).toFixed(1)} kB` : `${(bytes / 1e6).toFixed(1)} MB`);
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export async function request<T>(token: string, grant: string, path = "", init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/package-links/${encodeURIComponent(token)}${path}`, {
      ...init, credentials: "omit",
      headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(grant ? { "X-Package-Grant": grant } : {}) },
    });
  } catch {
    throw { status: 0, message: "The server could not be reached. Try again." } satisfies Failure;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw { status: res.status, message: body.error ?? "Something went wrong. Try again.", passwordRequired: body.details?.passwordRequired } satisfies Failure;
  return body as T;
}

const Page = ({ children }: { children: ReactNode }) => <main className="mx-auto min-h-screen max-w-3xl space-y-6 p-4 sm:p-8">{children}</main>;

export default function PackagePage({ token }: { token: string }) {
  const [grant, setGrant] = useState(() => sessionStorage.getItem(grantKey(token)) ?? "");
  const [data, setData] = useState<Shared | SharedEstimate | null>(null), [failure, setFailure] = useState<Failure | null>(null);
  const [sent, setSent] = useState(false);
  const load = useCallback(() => {
    let current = true;
    request<Shared | SharedEstimate>(token, grant).then((d) => { if (current) { setData(d); setFailure(null); } }, (f: Failure) => { if (current) { setData(null); setFailure(f); } });
    return () => { current = false; };
  }, [token, grant]);
  useEffect(load, [load]);

  if (failure?.passwordRequired)
    return <Password token={token} onPass={(pass) => { sessionStorage.setItem(grantKey(token), pass); setGrant(pass); }} />;
  if (failure)
    return (
      <Page>
        <h1 className="text-lg font-medium">{failure.status === 404 ? "This link does not work" : "This link could not be opened"}</h1>
        <p role="alert" className="text-sm text-muted-foreground">
          {failure.status === 404 ? "It may have ended, been revoked, or been copied without its last letters. Ask the person who sent it for a new one." : failure.message}
        </p>
        {failure.status !== 404 && <Button variant="outline" className="min-h-11" onClick={load}>Try again</Button>}
      </Page>
    );
  if (!data) return <Page><p role="status" className="text-sm text-muted-foreground">Opening the link…</p></Page>;
  const href = (path: string) => `/api/package-links/${encodeURIComponent(token)}/${path}${grant ? `?grant=${encodeURIComponent(grant)}` : ""}`;
  if ("kind" in data) return <Estimate data={data} href={href} />;
  return (
    <Page>
      <header className="space-y-2">
        <h1 className="text-lg font-medium">{PACKS.find((p) => p.kind === data.pack)?.title ?? "Package"}{data.target ? ` · ${data.target}` : ""}</h1>
        <p className="text-sm">For {data.recipient}. {data.purpose}</p>
        <p className="text-sm text-muted-foreground">This link works until {date(data.expiresAt)}. Downloads are counted, and the sender can see when they were made.</p>
        <Button asChild className="min-h-11"><a href={href("archive")} download>Download all as ZIP</a></Button>
      </header>
      <section aria-label="Files" className="space-y-2">
        <h2 className="text-sm font-medium">{data.files.length} {data.files.length === 1 ? "file" : "files"}</h2>
        <ul className="divide-y rounded-sm border text-xs">
          {data.files.map((f) => (
            <li key={f.path} className="space-y-1 p-3">
              <a className="inline-flex min-h-11 items-center break-all font-mono underline sm:min-h-0" href={href(`files/${f.path.split("/").map(encodeURIComponent).join("/")}`)} download>{f.path}</a>
              <p className="text-muted-foreground">{size(f.bytes)} · {f.format} · {f.units} · {f.fidelity === "exact" ? "exact" : "visual only"}</p>
              <p className="break-all font-mono text-muted-foreground">sha256 {f.sha256}</p>
            </li>
          ))}
        </ul>
      </section>
      {data.limitations.length > 0 && (
        <section aria-label="Limits" className="space-y-1 text-xs">
          <h2 className="text-sm font-medium">What these files do not hold</h2>
          <ul className="list-disc pl-4">{data.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </section>
      )}
      {data.mayRecordChecks && (
        <details className="rounded-sm border px-3 text-xs">
          <summary className="flex min-h-11 cursor-pointer items-center">Tell the sender what you checked</summary>
          <div className="space-y-2 pb-3">
            <p className="text-muted-foreground">The sender sees what you write here as a statement by you. Nobody checks who you are.</p>
            {sent && <p role="status">Sent.</p>}
            <CheckForm packageId="" path={href("claims")} files={data.files.map((f) => f.path)} onDone={() => setSent(true)} />
          </div>
        </details>
      )}
      <p className="break-all font-mono text-xs text-muted-foreground" data-testid="package-receipt-digest">Receipt of {date(data.receipt.issuedAt)}, sha256 {data.receipt.digest}</p>
    </Page>
  );
}

function Estimate({ data, href }: { data: SharedEstimate; href: (path: string) => string }) {
  const { estimate } = data;
  return (
    <Page>
      <header className="space-y-2">
        <h1 className="text-lg font-medium">Project estimate</h1>
        <p className="text-sm">For {data.recipient}. As of {estimate.asOf}, in {estimate.currency}.</p>
        <p className="text-sm text-muted-foreground">This link works until {date(data.expiresAt)}. Downloads are counted, and the sender can see when they were made.</p>
        <div className="flex flex-wrap gap-2">
          {data.files.map(({ path }) => <Button key={path} asChild variant="outline" className="min-h-11"><a href={href(`files/${path}`)} download>Download {path.split(".").pop()!.toUpperCase()}</a></Button>)}
        </div>
      </header>
      <section aria-label="Lines" className="space-y-2 text-sm">
        <ul className="divide-y rounded-sm border">
          {estimate.rows.map((row, i) => (
            <li key={i} className="flex flex-wrap justify-between gap-x-4 gap-y-1 p-3">
              <span className="break-words">{row.item} · {row.quantity} {row.unit}</span>
              <span>{row.amount ? `${row.amount} ${estimate.currency}` : "Not priced"} · {leadText(row.lead)}</span>
            </li>
          ))}
        </ul>
        <p className="font-medium">Total · {estimate.total ? `${estimate.total} ${estimate.currency}` : `not complete, ${estimate.subtotal} ${estimate.currency} so far`}</p>
        <p className="text-muted-foreground">{estimate.leadAssumption}</p>
      </section>
    </Page>
  );
}

function Password({ token, onPass }: { token: string; onPass: (grant: string) => void }) {
  const [password, setPassword] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      onPass((await request<{ grant: string }>(token, "", "/unlock", { method: "POST", body: JSON.stringify({ password }) })).grant);
    } catch (failure) {
      setMessage((failure as Failure).message);
    }
    setBusy(false);
  };
  return (
    <Page>
      <form className="mx-auto max-w-sm space-y-3" onSubmit={submit}>
        <h1 className="text-lg font-medium">This link has a password</h1>
        <p className="text-sm text-muted-foreground">Ask the person who sent the link for it.</p>
        <Input type="password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus className="min-h-11" />
        {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
        <Button type="submit" className="min-h-11 w-full" disabled={!password || busy}>{busy ? "Opening…" : "Open"}</Button>
      </form>
    </Page>
  );
}
