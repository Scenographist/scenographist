// Audit history (#129): GET /api/admin/audit with filters and cursor paging.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminGet, isDenied, safeText, type AuditPage } from "./api";
import { busy, busyClass, cell, head, LoadingState, RequestFailed, ScrollRegion, Timestamp, useFocusHandOff } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";
import { useShortcut } from "@/lib/shortcuts";

type Filters = { actor: string; action: string; from: string; to: string };
const noFilters: Filters = { actor: "", action: "", from: "", to: "" };

/** A datetime-local value as the ISO instant the API filters on; empty when unset or invalid. */
function toIso(local: string): string {
  if (!local) return "";
  const t = new Date(local).getTime();
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}

/** An ISO instant as a datetime-local value in this browser's time zone. */
function toLocal(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = new Date(t), two = (n: number) => String(n).padStart(2, "0");
  const base = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.getSeconds() ? `${base}:${two(d.getSeconds())}` : base;
}

/**
 * Applied filters live in the page address (/admin/audit?actor=…&action=…&from=…&to=…)
 * so Back/Forward, reload and a copied link return to the same filtered history.
 * Times are UTC instants in the address and local times in the form.
 */
export function filtersFromSearch(search: string): Filters {
  const params = new URLSearchParams(search);
  return {
    actor: params.get("actor")?.trim() ?? "",
    action: params.get("action")?.trim() ?? "",
    from: toLocal(params.get("from") ?? ""),
    to: toLocal(params.get("to") ?? ""),
  };
}

export function auditPageHref(filters: Filters): string {
  return auditUrl(filters, null).replace("/api/admin/audit", "/admin/audit");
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

/** Load more stays focusable while loading; at the end of history focus moves to the entries. */
export function LoadMore({ loading, onLoad, focusAfter }: { loading: boolean; onLoad: () => void; focusAfter: () => HTMLElement | null }) {
  const ref = useFocusHandOff<HTMLButtonElement>(focusAfter);
  return (
    <Button ref={ref} type="button" size="sm" variant="outline" {...busy(loading, onLoad)} className={busyClass}>
      {loading ? "Loading…" : "Load more"}
    </Button>
  );
}

const none = <span className="text-muted-foreground">none</span>;
const field = "flex min-w-0 flex-col gap-1 text-[11px] text-muted-foreground";

export function AuditView({ onDenied }: { onDenied: () => void }) {
  const search = useSearch();
  const [, navigate] = useLocation();
  const applied = useMemo(() => filtersFromSearch(search), [search]);
  const [draft, setDraft] = useState<Filters>(applied);
  // Back/Forward and links change the applied filters; the form follows them.
  useEffect(() => setDraft(applied), [applied]);
  const apply = (next: Filters) => {
    const href = auditPageHref(next);
    if (href !== auditPageHref(applied)) navigate(href);
  };
  const [filterError, setFilterError] = useState("");
  const errorId = useId();
  const actorInput = useRef<HTMLInputElement>(null), fromInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // After more entries load, keyboard focus continues at the table.
  const moreTarget = () => document.querySelector<HTMLElement>('[role="region"][aria-label="Audit entries"]');
  const query = useInfiniteQuery<AuditPage>({
    queryKey: ["/api/admin/audit", applied],
    queryFn: ({ pageParam, signal }) => adminGet<AuditPage>(auditUrl(applied, pageParam as string | null), { signal }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor || undefined,
    staleTime: 0,
  });
  const { isFetching, isFetchingNextPage, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = query;
  const error = currentAdminError(query);
  const data = useVerifiedAdminData(["/api/admin/audit", applied], query);
  const denied = isDenied(error);
  const clear = () => { setDraft(noFilters); apply(noFilters); setFilterError(""); };
  useShortcut({ id: "admin-audit-filters", label: "Focus audit filters", group: "Operations", key: "", enabled: () => !denied,
    run: () => requestAnimationFrame(() => actorInput.current?.focus()) });
  useShortcut({ id: "admin-audit-clear", label: "Clear audit filters", group: "Operations", key: "", enabled: () => !denied,
    run: () => { clear(); requestAnimationFrame(() => actorInput.current?.focus()); } });
  useShortcut({ id: "admin-audit-refresh", label: "Refresh audit history", group: "Operations", key: "", enabled: () => !denied && !isFetching,
    run: () => { void refetch(); } });
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  if (denied) return null;

  const entries = data?.pages.flatMap((page) => (Array.isArray(page.entries) ? page.entries : [])) ?? [];
  const filtered = Object.values(applied).some((v) => v.trim());
  const set = (key: keyof Filters) => (event: { target: { value: string } }) => setDraft((d) => ({ ...d, [key]: event.target.value }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.from && draft.to && new Date(draft.from).getTime() >= new Date(draft.to).getTime()) {
      setFilterError("From must be earlier than To. Correct the local-time range and apply again.");
      fromInput.current?.focus();
      return;
    }
    setFilterError("");
    apply(draft);
  };
  const retry = () => void (isFetchNextPageError ? fetchNextPage() : refetch());
  return (
    <div className="space-y-4">
      <h2 ref={heading} tabIndex={-1} className="font-serif text-xl outline-none">Audit history</h2>
      <form onSubmit={submit} aria-label="Audit filters" className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_auto_auto_auto_auto] xl:items-end">
        <label className={field}>
          Actor user id
          <Input ref={actorInput} value={draft.actor} onChange={set("actor")} className="h-8 text-xs" autoComplete="off" spellCheck={false} />
        </label>
        <label className={field}>
          Action
          <Input value={draft.action} onChange={set("action")} className="h-8 text-xs" autoComplete="off" spellCheck={false} />
        </label>
        <label className={field}>
          From (local time)
          <Input ref={fromInput} type="datetime-local" value={draft.from} onChange={set("from")} aria-invalid={!!filterError} aria-describedby={filterError ? errorId : undefined} className="h-8 text-xs" />
        </label>
        <label className={field}>
          To (local time)
          <Input type="datetime-local" value={draft.to} onChange={set("to")} aria-invalid={!!filterError} aria-describedby={filterError ? errorId : undefined} className="h-8 text-xs" />
        </label>
        <Button type="submit" size="sm">
          Apply filters
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={clear}
        >
          Clear
        </Button>
      </form>
      {filterError && <p id={errorId} role="alert" className="text-xs text-destructive">{filterError}</p>}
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
      {error && (
        <RequestFailed
          what={isFetchNextPageError ? "More audit entries" : "The audit history"}
          error={error}
          onRetry={retry}
          retrying={isFetching}
          focusAfter={() => (isFetchNextPageError ? moreTarget() : heading.current)}
        />
      )}
      {error && data && <p className="text-xs text-muted-foreground">Showing entries from the last successful load.</p>}
      {data && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-[11px] text-muted-foreground" data-testid="admin-audit-count">
            {entries.length === 1 ? "1 entry shown" : `${entries.length.toLocaleString("en-US")} entries shown`}
            {hasNextPage ? " · more available" : entries.length > 0 ? " · end of history" : ""}
          </p>
          {hasNextPage && !error && (
            <LoadMore loading={isFetchingNextPage} onLoad={() => void fetchNextPage()} focusAfter={moreTarget} />
          )}
        </div>
      )}
    </div>
  );
}
