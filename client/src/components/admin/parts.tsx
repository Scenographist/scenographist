// Shared pieces of the operations console: the states every view can be in and
// the small display helpers (status, freshness, figures, scrolling tables).
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusDot, type DotStatus } from "@/components/ui/status-dot";
import { StatusLabel } from "@/components/ui/status-label";
import { AdminRequestError, formatAbsolute, formatAge, parseTime, safeText, type SectionStatus } from "./api";

/** A clock for relative times; it only re-renders, it never fetches. */
export function useNow(everyMs = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

export function AccessDenied() {
  return (
    <div role="alert" className="max-w-xl rounded-md border p-4" data-testid="admin-denied">
      <h2 className="font-serif text-xl">You do not have operator access</h2>
      <p className="mt-2 text-xs text-muted-foreground">
        The operations console is limited to granted operators signed in with Google. Operations data is not available
        to this session.
      </p>
    </div>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3" data-testid="admin-loading">
      <p className="text-xs text-muted-foreground">{label}…</p>
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

/** A failed request: what failed, the correlation id when the server gave one, and Retry. */
export function RequestFailed({
  what,
  error,
  onRetry,
  retrying = false,
}: {
  what: string;
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const known = error instanceof AdminRequestError ? error : null;
  return (
    <div role="alert" className="rounded-md border border-destructive/40 p-3 text-xs" data-testid="admin-failed">
      <p className="text-destructive">
        {what} could not be loaded
        {known?.status ? ` (HTTP ${known.status})` : known ? " (no response)" : ""}.
      </p>
      {known?.correlationId && (
        <p className="mt-1 text-muted-foreground">
          Correlation id <code className="break-all">{safeText(known.correlationId)}</code>
        </p>
      )}
      <Button type="button" size="sm" variant="outline" className="mt-2" onClick={onRetry} disabled={retrying}>
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

const STATUS_DOT: Record<SectionStatus, DotStatus> = { ok: "final", degraded: "draft", unavailable: "failed" };
const STATUS_INTENT = { ok: "neutral", degraded: "warning", unavailable: "error" } as const;

/** Status as a word with its dot; the dot is decoration, the word is the meaning. */
export function SectionStatusLabel({ status }: { status: SectionStatus }) {
  return (
    <StatusLabel intent={STATUS_INTENT[status]} data-testid="section-status">
      <StatusDot status={STATUS_DOT[status]} decorative />
      {status}
    </StatusLabel>
  );
}

/** Relative time on screen, absolute time in the title and for assistive technology. */
export function TimeAgo({ iso, now, prefix = "" }: { iso: unknown; now: number; prefix?: string }) {
  const at = parseTime(iso);
  const absolute = formatAbsolute(iso);
  if (at === null || absolute === null) return <span className="text-muted-foreground">{prefix}time not reported</span>;
  return (
    <time dateTime={new Date(at).toISOString()} title={absolute} className="whitespace-nowrap">
      {prefix}
      {formatAge(Math.max(0, now - at))}
      <span className="sr-only"> ({absolute})</span>
    </time>
  );
}

/** An absolute timestamp for table cells. */
export function Timestamp({ iso }: { iso: unknown }) {
  const at = parseTime(iso);
  const absolute = formatAbsolute(iso);
  if (at === null || absolute === null) return <span className="text-muted-foreground">not reported</span>;
  return (
    <time dateTime={new Date(at).toISOString()} className="whitespace-nowrap">
      {absolute}
    </time>
  );
}

export function Figures({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">{children}</dl>;
}

/** One labelled value. A null value is said in words, never as a zero or a dash. */
export function Figure({ label, value, unit, absent = "not reported" }: { label: string; value: string | null; unit?: string; absent?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">
        {value === null ? (
          <span className="text-muted-foreground">{absent}</span>
        ) : (
          <>
            {value}
            {unit ? <span className="text-muted-foreground"> {unit}</span> : null}
          </>
        )}
      </dd>
    </div>
  );
}

/** Wide tables scroll inside this labelled, keyboard-focusable region, not the page. */
export function ScrollRegion({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      // The region is the one scroller: the Table's own overflow wrapper is
      // made visible, or it would scroll instead and leave keyboard users a
      // scrollable area they cannot focus (axe scrollable-region-focusable).
      className="max-w-full overflow-x-auto rounded-sm border focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring [&>div]:overflow-visible"
    >
      {children}
    </div>
  );
}

export const cell = "px-2 py-1.5 text-xs whitespace-nowrap";
export const head = "h-8 px-2 text-[11px] font-normal text-muted-foreground whitespace-nowrap";
/** Inline links keep a 24 px target. */
export const inlineLink =
  "inline-flex min-h-6 items-center rounded-sm underline underline-offset-2 focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring";
