// Service notices (#1323): post one, see what customers see, and end it.
import { useEffect, useId, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { queryClient } from "@/lib/queryClient";
import { NOTICE_AREA_MAX, NOTICE_BODY_MAX, NOTICE_SEVERITIES, type AdminNotice, type NoticeSeverity } from "@shared/service-notice";
import { AdminActionError, adminGet, adminPost, isDenied, safeText } from "./api";
import { ActionFailed } from "./grants";
import { cell, head, LoadingState, RequestFailed, ScrollRegion, Timestamp } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

const KEY = ["/api/admin/notices"] as const;
const SEVERITY_LABEL: Record<NoticeSeverity, string> = {
  info: "Information",
  maintenance: "Planned maintenance",
  degraded: "Something works badly",
  outage: "Outage",
};

function refreshAfterChange() {
  void queryClient.invalidateQueries({ queryKey: KEY });
  void queryClient.invalidateQueries({ queryKey: ["/api/notices"] });
  void queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/admin/audit") });
}

/** The two date fields are read as UTC, as every other time in the console. */
const utc = (value: string) => (value ? `${value}:00.000Z` : undefined);

function state(notice: AdminNotice, now: number) {
  if (notice.endedAt) return "ended";
  if (notice.endsAt && Date.parse(notice.endsAt) <= now) return "over";
  return Date.parse(notice.startsAt) > now ? "planned" : "shown now";
}

function NoticeForm({ onDenied }: { onDenied: () => void }) {
  const id = useId();
  const [severity, setSeverity] = useState<NoticeSeverity>("info");
  const [area, setArea] = useState("");
  const [body, setBody] = useState("");
  const [starts, setStarts] = useState("");
  const [ends, setEnds] = useState("");
  const post = useMutation({
    mutationFn: () =>
      adminPost<{ notice: AdminNotice }>("/api/admin/notices", {
        severity,
        area: area.trim(),
        body: body.trim(),
        ...(starts && { startsAt: utc(starts) }),
        ...(ends && { endsAt: utc(ends) }),
      }),
    onSuccess: () => {
      setArea("");
      setBody("");
      setStarts("");
      setEnds("");
      refreshAfterChange();
    },
    onError: (error) => {
      if (error instanceof AdminActionError && error.status === 401) onDenied();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!post.isPending) post.mutate();
  };
  return (
    <form onSubmit={submit} aria-labelledby={`${id}-title`} className="max-w-2xl space-y-3 rounded-md border p-4" data-testid="admin-notice-form">
      <h3 id={`${id}-title`} className="font-serif text-lg">Post a notice</h3>
      <p className="text-xs text-muted-foreground">
        Signed-in people and the sign-in page show it within a minute. Leave out names, addresses and causes that are not confirmed.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${id}-severity`} className="text-xs">Kind</label>
          <select id={`${id}-severity`} value={severity} onChange={(e) => setSeverity(e.target.value as NoticeSeverity)}
            className="h-9 w-full rounded-md border bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
            {NOTICE_SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_LABEL[s]}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-area`} className="text-xs">Part of the service</label>
          <Input id={`${id}-area`} value={area} onChange={(e) => setArea(e.target.value)} required maxLength={NOTICE_AREA_MAX} autoComplete="off" />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-starts`} className="text-xs">Starts, UTC (empty: now)</label>
          <Input id={`${id}-starts`} type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-ends`} className="text-xs">Ends, UTC (empty: until you end it)</label>
          <Input id={`${id}-ends`} type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} />
        </div>
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-body`} className="text-xs">What customers need to know</label>
        <Textarea id={`${id}-body`} value={body} onChange={(e) => setBody(e.target.value)} required maxLength={NOTICE_BODY_MAX} rows={2} />
      </div>
      <Button type="submit" size="sm" disabled={post.isPending || !area.trim() || !body.trim()}>
        {post.isPending ? "Posting…" : "Post notice"}
      </Button>
      {post.isError && <ActionFailed error={post.error} testId="admin-notice-error" />}
      {post.isSuccess && <p role="status" className="text-xs">Notice posted.</p>}
    </form>
  );
}

export function NoticesView({ onDenied }: { onDenied: () => void }) {
  const query = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => adminGet<{ notices: AdminNotice[] }>("/api/admin/notices", { signal }),
    retry: false,
  });
  const error = currentAdminError(query);
  const data = useVerifiedAdminData(KEY, query);
  const denied = isDenied(error);
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  const end = useMutation({
    mutationFn: (id: string) => adminPost<{ notice: AdminNotice }>(`/api/admin/notices/${encodeURIComponent(id)}/end`, {}),
    onSettled: refreshAfterChange,
    onError: (failure) => {
      if (failure instanceof AdminActionError && failure.status === 401) onDenied();
    },
  });
  if (denied) return null;
  const now = Date.now();
  return (
    <div className="space-y-4">
      <h2 className="font-serif text-xl">Notices</h2>
      <NoticeForm onDenied={onDenied} />
      {error && <RequestFailed what="The notices" error={error} onRetry={() => void query.refetch()} retrying={query.isFetching} />}
      {!data && !error && <LoadingState label="Loading notices" />}
      {end.isError && <ActionFailed error={end.error} testId="admin-notice-end-error" />}
      {data && (data.notices.length === 0 ? <p className="text-xs text-muted-foreground">No notice has been posted.</p> : (
        <ScrollRegion label="Notices">
          <Table>
            <TableHeader>
              <TableRow>
                {["State", "Kind", "Part", "Text", "Starts", "Ends", "Action"].map((c) => <TableHead key={c} className={head}>{c}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.notices.map((n) => {
                const shown = state(n, now);
                return (
                  <TableRow key={n.id} data-testid="admin-notice-row">
                    <TableCell className={cell}>{shown}</TableCell>
                    <TableCell className={cell}>{SEVERITY_LABEL[n.severity] ?? safeText(n.severity)}</TableCell>
                    <TableCell className={cell}>{safeText(n.area)}</TableCell>
                    <TableCell className={`${cell} min-w-64 whitespace-normal`}>{safeText(n.body)}</TableCell>
                    <TableCell className={cell}><Timestamp iso={n.startsAt} /></TableCell>
                    <TableCell className={cell}>{n.endedAt || n.endsAt ? <Timestamp iso={n.endedAt ?? n.endsAt} /> : "until ended"}</TableCell>
                    <TableCell className={cell}>
                      {(shown === "shown now" || shown === "planned") && (
                        <Button type="button" size="sm" variant="outline" disabled={end.isPending} onClick={() => end.mutate(n.id)} aria-label={`End notice: ${safeText(n.area)}`}>
                          End
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </ScrollRegion>
      ))}
    </div>
  );
}
