/** Links that let a recipient open a package (#1096) or the client copy of an estimate (#1097) without an account. */
import { useId, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { packageDate } from "./package-date";

export interface PackageLink {
  id: string; receipt?: number; recipient: string; passwordProtected: boolean; expiresAt: string; revokedAt: string | null;
  downloads: number; lastDownloadAt: string | null; state: "active" | "expired" | "revoked";
}
const LASTS = [["24", "1 day"], ["168", "7 days"], ["720", "30 days"], ["2160", "90 days"]] as const;
const STATE = { active: "Open", expired: "Ended", revoked: "Revoked" } as const;
const control = "min-h-11 w-full text-xs sm:min-h-8 sm:h-8";

function Downloads({ root, linkId }: { root: string; linkId: string }) {
  const q = useQuery<{ downloads: { path: string | null; at: string }[] }>({ queryKey: [root, linkId], queryFn: async () => (await apiRequest("GET", `${root}/${linkId}`)).json(), staleTime: 0 });
  if (q.isError) return <p>The downloads could not be read.</p>;
  if (!q.data) return <p role="status">Reading downloads…</p>;
  return <ul>{q.data.downloads.map((d, i) => <li key={i} className="break-all">{new Date(d.at).toLocaleString()} · {d.path ?? "Whole package"}</li>)}</ul>;
}

export const PackageLinks = ({ packageId, receipt }: { packageId: string; receipt: number | null }) => (
  <ShareLinks
    root={`/api/exports/${packageId}/links`}
    about="Anyone with a link can download this package without an account, until the link ends or you revoke it. They see its files, their digests, and who and what the receipt is for. A copy already downloaded cannot be recalled."
    missing={receipt === null ? "Issue a receipt first. A link stands on a receipt that is still current." : undefined}
    send={{ receipt }}
  />
);
export const EstimateLinks = ({ endpoint, missing }: { endpoint: string; missing?: string }) => (
  <ShareLinks
    root={`${endpoint}/links`}
    about="Anyone with a link can open the client copy of this version without an account, until the link ends or you revoke it. They see only the lines above. Archiving the estimate stops its links. A copy already downloaded cannot be recalled."
    missing={missing}
    needsRecipient
  />
);

interface Props {
  root: string; about: string;
  /** Why no link can be made yet. */
  missing?: string;
  /** Sent along with each new link. */
  send?: object;
  /** Nothing else says who it is for. */
  needsRecipient?: boolean;
}
function ShareLinks({ root, about, missing, send, needsRecipient = false }: Props) {
  const client = useQueryClient(), ids = useId();
  const [made, setMade] = useState<string | null>(null), [copied, setCopied] = useState<boolean | null>(null), [shown, setShown] = useState<string | null>(null);
  const key = [root];
  const q = useQuery<{ available: boolean; links: PackageLink[] } | null>({
    queryKey: key,
    staleTime: 0,
    queryFn: async () => {
      try {
        const body = await (await apiRequest("GET", root)).json();
        return Array.isArray(body?.links) ? body : null;
      } catch (error) {
        // An older Worker has no such route.
        if (errorStatus(error) === 404) return null;
        throw error;
      }
    },
  });
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const create = useMutation({
    mutationFn: async (body: object) => (await (await apiRequest("POST", root, body)).json()) as { path: string },
    onSuccess: ({ path }) => { setCopied(null); setMade(`${location.origin}${path}`); void refresh(); },
  });
  const revoke = useMutation({ mutationFn: (id: string) => apiRequest("DELETE", `${root}/${id}`), onSuccess: () => { setMade(null); void refresh(); } });
  if (q.isError) return <p className="text-xs text-muted-foreground">Links could not be read: {serverReason((q.error as Error).message)}</p>;
  const data = q.data;
  // Turned off here and nothing left to revoke: there is nothing to say.
  if (!data || (!data.available && !data.links.length)) return null;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (create.isPending) return;
    const form = new FormData(event.currentTarget), text = (name: string) => String(form.get(name) ?? "").trim(), password = String(form.get("password") ?? "");
    create.mutate({ ...send, expiresInHours: Number(form.get("lasts")), ...(text("recipient") ? { recipient: text("recipient") } : {}), ...(password ? { password } : {}) });
  };
  return (
    <section aria-label="Download links" className="space-y-2 rounded-sm border p-3 text-xs" data-testid="package-links">
      <h3 className="font-mono text-muted-foreground">Download links</h3>
      <p className="text-muted-foreground">{about}</p>
      {data.links.length > 0 && (
        <ul className="space-y-2" aria-label="Links">
          {data.links.map((l) => (
            <li key={l.id} data-state={l.state} className="space-y-1 border-t pt-2">
              <p className="break-words">{l.recipient} · {STATE[l.state]}{l.state === "active" ? ` until ${packageDate(l.expiresAt)}` : ""}{l.passwordProtected ? " · password" : ""}</p>
              <p className="text-muted-foreground">{l.receipt !== undefined && `Receipt ${l.receipt} · `}{l.downloads === 0 ? "Not downloaded" : `${l.downloads} ${l.downloads === 1 ? "download" : "downloads"}, last ${packageDate(l.lastDownloadAt!)}`}</p>
              <div className="flex flex-wrap gap-2">
                {l.downloads > 0 && <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-8" aria-expanded={shown === l.id} onClick={() => setShown(shown === l.id ? null : l.id)}>Downloads</Button>}
                {l.state === "active" && <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={revoke.isPending} aria-label={`Revoke the link for ${l.recipient}`} onClick={() => revoke.mutate(l.id)}>Revoke</Button>}
              </div>
              {shown === l.id && <Downloads root={root} linkId={l.id} />}
            </li>
          ))}
        </ul>
      )}
      {revoke.isError && <p role="alert" className="text-destructive">{serverReason((revoke.error as Error).message)}</p>}
      {made && (
        <div className="space-y-1 rounded-sm border p-2" data-testid="new-package-link">
          <p>Copy this link now. It is not shown again.</p>
          <Input readOnly aria-label="New link" value={made} className={control} onFocus={(e) => e.target.select()} />
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={async () => {
            try { await navigator.clipboard.writeText(made); setCopied(true); } catch { setCopied(false); }
          }}>Copy link</Button>
          {copied !== null && <p role="status">{copied ? "Copied." : "The browser did not allow copying. Select the link and copy it."}</p>}
        </div>
      )}
      {!data.available ? <p>New links are turned off here.</p> : missing ? <p>{missing}</p> : (
        <form key={made} aria-label="Make a link" className="space-y-2 border-t pt-2" onSubmit={submit}>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1"><label htmlFor={`${ids}r`} className="text-muted-foreground">Who it is for{needsRecipient ? "" : " (optional)"}</label><Input id={`${ids}r`} name="recipient" required={needsRecipient} maxLength={200} autoComplete="off" className={control} /></div>
            <div className="space-y-1">
              <label htmlFor={`${ids}l`} className="text-muted-foreground">Works for</label>
              <select id={`${ids}l`} name="lasts" required defaultValue="" className={`${control} rounded-sm border bg-background px-2`}>
                <option value="" disabled>Choose</option>
                {LASTS.map(([hours, label]) => <option key={hours} value={hours}>{label}</option>)}
              </select>
            </div>
            <div className="space-y-1"><label htmlFor={`${ids}p`} className="text-muted-foreground">Password (optional)</label><Input id={`${ids}p`} name="password" type="password" minLength={4} maxLength={200} autoComplete="new-password" className={control} /></div>
          </div>
          <Button type="submit" variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={create.isPending}>{create.isPending ? "Making the link…" : "Make a link"}</Button>
          {create.isError && <p role="alert" className="text-destructive">{serverReason((create.error as Error).message)}</p>}
        </form>
      )}
    </section>
  );
}
