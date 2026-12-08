// Audit history (#129): GET /api/admin/audit with filters and cursor paging.
import { useEffect, useState, type FormEvent } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminGet, isDenied, safeText, type AuditPage } from "./api";
import { cell, head, LoadingState, RequestFailed, ScrollRegion, Timestamp } from "./parts";

type Filters = { actor: string; action: string; from: string; to: string };
const noFilters: Filters = { actor: "", action: "", from: "", to: "" };

/** A datetime-local value as the ISO instant the API filters on; empty when unset or invalid. */
function toIso(local: string): string {
  if (!local) return "";
  const t = new Date(local).getTime();
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}

export function auditUrl(filters: Filters, cursor: string | null): string {
  const params = new URLSearchParams();
  if (filters.actor.trim()) params.set("actor", filters.actor.trim());
  if (filters.action.trim()) params.set("action", filters.action.trim());
  if (toIso(filters.from)) params.set("from", toIso(filters.from));
  if (toIso(filters.to)) params.set("to", toIso(filters.to));
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return query ? `/api/admin/audit?${query}` : "/api/admin/audit";
}

const none = <span className="text-muted-foreground">none</span>;
const field = "flex min-w-0 flex-col gap-1 text-[11px] text-muted-foreground";

export function AuditView({ onDenied }: { onDenied: () => void }) {
  const [draft, setDraft] = useState<Filters>(noFilters);
  const [applied, setApplied] = useState<Filters>(noFilters);
  const query = useInfiniteQuery<AuditPage>({
    queryKey: ["/api/admin/audit", applied],
    queryFn: ({ pageParam, signal }) => adminGet<AuditPage>(auditUrl(applied, pageParam as string | null), { signal }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor || undefined,
    staleTime: 0,
  });
  const { data, error, isFetching, isFetchingNextPage, hasNextPage, fetchNextPage, refetch } = query;
  const denied = isDenied(error);
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  if (denied) return null;

  const entries = data?.pages.flatMap((page) => (Array.isArray(page.entries) ? page.entries : [])) ?? [];
  const filtered = Object.values(applied).some((v) => v.trim());
  const set = (key: keyof Filters) => (event: { target: { value: string } }) => setDraft((d) => ({ ...d, [key]: event.target.value }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setApplied(draft);
  };
  const retry = () => void (data ? fetchNextPage() : refetch());
  return (
    <div className="space-y-4">
      <h2 className="font-serif text-xl">Audit history</h2>
      <form onSubmit={submit} aria-label="Audit filters" className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_auto_auto_auto_auto] xl:items-end">
        <label className={field}>
          Actor user id
          <Input value={draft.actor} onChange={set("actor")} className="h-8 text-xs" autoComplete="off" spellCheck={false} />
        </label>
        <label className={field}>
          Action
          <Input value={draft.action} onChange={set("action")} className="h-8 text-xs" autoComplete="off" spellCheck={false} />
        </label>
        <label className={field}>
          From (local time)
          <Input type="datetime-local" value={draft.from} onChange={set("from")} className="h-8 text-xs" />
        </label>
        <label className={field}>
          To (local time)
          <Input type="datetime-local" value={draft.to} onChange={set("to")} className="h-8 text-xs" />
        </label>
        <Button type="submit" size="sm">
          Apply filters
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setDraft(noFilters);
            setApplied(noFilters);
          }}
        >
          Clear
        </Button>
      </form>
      {!data && !error && <LoadingState label="Loading audit history" />}
      {data && entries.length === 0 && !error && (
        <p className="rounded-md border p-4 text-xs text-muted-foreground" data-testid="admin-audit-empty">
          {filtered ? "No audit entries match these filters." : "No audit entries have been recorded yet."}
        </p>
      )}
      {entries.length > 0 && (
        <ScrollRegion label="Audit entries">
          <Table>
            <caption className="sr-only">Audit entries, newest first</caption>
            <TableHeader>
              <TableRow>
                {["At", "Actor user id", "Action", "Target", "Reason", "Outcome", "Correlation id"].map((c) => (
                  <TableHead key={c} scope="col" className={head}>
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <TableRow key={entry.id} data-testid="admin-audit-row">
                  <TableCell className={cell}>
                    <Timestamp iso={entry.at} />
                  </TableCell>
                  <TableCell className={cell}>{safeText(entry.actorUserId) || none}</TableCell>
                  <TableCell className={cell}>{safeText(entry.action)}</TableCell>
                  <TableCell className={cell}>{safeText(entry.target) || none}</TableCell>
                  <TableCell className="min-w-48 px-2 py-1.5 text-xs">{safeText(entry.reason) || none}</TableCell>
                  <TableCell className={cell}>{safeText(entry.outcome)}</TableCell>
                  <TableCell className={cell}>{safeText(entry.correlationId) || none}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ScrollRegion>
      )}
      {error && <RequestFailed what={data ? "More audit entries" : "The audit history"} error={error} onRetry={retry} retrying={isFetching} />}
      {data && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-[11px] text-muted-foreground" data-testid="admin-audit-count">
            {entries.length === 1 ? "1 entry shown" : `${entries.length.toLocaleString("en-US")} entries shown`}
            {hasNextPage ? " · more available" : entries.length > 0 ? " · end of history" : ""}
          </p>
          {hasNextPage && !error && (
            <Button type="button" size="sm" variant="outline" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>
              {isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
