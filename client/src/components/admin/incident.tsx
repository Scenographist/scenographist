// Incident detail (#129): one API error by correlation id, with the job or
// export it touched when the server linked one.
import { useEffect, useRef } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { adminGet, AdminRequestError, formatCount, isDenied, safeText, type Incident, type IncidentRef } from "./api";
import { inlineLink, LoadingState, RequestFailed, Timestamp } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

/** The incident last opened; the overview returns focus to its link. */
export const incidentReturn: { id: string | null } = { id: null };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-0.5 border-b py-2 last:border-0 sm:grid-cols-[12rem_1fr]">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-xs">{children}</dd>
    </div>
  );
}

function Linked({ value, none }: { value: IncidentRef | null | undefined; none: string }) {
  if (!value) return <span className="text-muted-foreground">{none}</span>;
  return (
    <>
      <code className="break-all">{safeText(value.id)}</code> · {safeText(value.kind)} · {safeText(value.status)}
    </>
  );
}

export function IncidentView({ correlationId, onDenied }: { correlationId: string; onDenied: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const key = ["/api/admin/incidents", correlationId];
  const query = useQuery<Incident>({
    queryKey: key,
    queryFn: ({ signal }) =>
      adminGet<Incident>(`/api/admin/incidents/${encodeURIComponent(correlationId)}`, { signal, missing: "not-found" }),
    staleTime: 0,
  });
  const { isFetching, refetch } = query;
  const error = currentAdminError(query);
  const data = useVerifiedAdminData(key, query);
  const denied = isDenied(error);
  useEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);
  // Drill-down moves focus to the detail heading; the way back is remembered.
  useEffect(() => {
    incidentReturn.id = correlationId;
    heading.current?.focus();
  }, [correlationId]);

  if (denied) return null;
  const notFound = error instanceof AdminRequestError && error.kind === "not-found";
  const duration = formatCount(data?.durationMs);
  return (
    <div className="max-w-3xl space-y-4">
      <Link href="/admin" className={inlineLink} data-testid="link-admin-back">
        Back to overview
      </Link>
      <h2 ref={heading} tabIndex={-1} className="font-serif text-xl outline-none">
        Incident <code className="break-all font-mono text-sm">{safeText(correlationId)}</code>
      </h2>
      {notFound ? (
        <div role="alert" className="rounded-md border p-3 text-xs" data-testid="admin-incident-missing">
          No incident is recorded for this correlation id. Check the id, or return to the overview for the recent API
          errors.
        </div>
      ) : error ? (
        <RequestFailed what="This incident" error={error} onRetry={() => void refetch()} retrying={isFetching} focusAfter={() => heading.current} />
      ) : !data ? (
        <LoadingState label="Loading incident" />
      ) : (
        <dl className="rounded-md border bg-card px-3" data-testid="admin-incident">
          <Row label="Correlation id">
            <code className="break-all">{safeText(data.correlationId)}</code>
          </Row>
          <Row label="Route">{safeText(data.route)}</Row>
          <Row label="HTTP status">{formatCount(data.status) ?? <span className="text-muted-foreground">not reported</span>}</Row>
          <Row label="At">
            <Timestamp iso={data.at} />
          </Row>
          <Row label="Duration">{duration === null ? <span className="text-muted-foreground">not measured</span> : `${duration} ms`}</Row>
          <Row label="Job">
            <Linked value={data.job} none="No job is linked to this request." />
          </Row>
          <Row label="Export">
            <Linked value={data.export} none="No export is linked to this request." />
          </Row>
        </dl>
      )}
    </div>
  );
}
