// #131 recovery check: the read-only report behind GET /api/admin/recovery.
// It runs only when asked (it reads R2), and shows ids only, never keys.
import { useEffect, useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { adminGet, formatCount, isDenied, safeText, type SectionStatus } from "./api";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";
import { busy, busyClass, Figure, Figures, RequestFailed, SectionStatusLabel, TimeAgo, useNow } from "./parts";

export interface RecoveryData {
  generatedAt: string;
  retries: { continuationsLast24h: number; failedLast24h: number };
  deadLetters: { observable: boolean; last24h?: number; reason: string };
  missing: { source: string; rowsChecked: number; rowsWithMissingObjects: number; sample: string[]; truncated: boolean }[];
  orphans: { objectsListed: number; orphanedObjects: number; orphanedOwners: string[]; truncated: boolean };
}
export interface RecoveryResponse {
  status: SectionStatus;
  asOf: string;
  sourceAsOf: string | null;
  reason: string | null;
  data?: RecoveryData;
}

const SOURCE_LABEL: Record<string, string> = { generation_jobs: "Generation outputs", export_files: "Export files" };
const STATUSES: readonly string[] = ["ok", "degraded", "unavailable"];
const ids = (list: unknown) => (Array.isArray(list) ? list.filter((x) => typeof x === "string").map(safeText) : []);

export function RecoveryCheck({ onDenied }: { onDenied: () => void }) {
  const headingId = useId();
  const now = useNow();
  const query = useQuery<RecoveryResponse>({
    queryKey: ["/api/admin/recovery"],
    queryFn: ({ signal }) => adminGet<RecoveryResponse>("/api/admin/recovery", { signal }),
    enabled: false,
    retry: false,
  });
  const { isFetching, refetch } = query;
  const error = currentAdminError(query);
  const data = useVerifiedAdminData(["/api/admin/recovery"], query);
  const denied = isDenied(error);
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const run = () => void refetch();
  const status: SectionStatus | null = data ? (STATUSES.includes(data.status) && data.data ? data.status : "unavailable") : null;
  const report = status && status !== "unavailable" ? data!.data! : null;
  if (denied) return null;
  return (
    <section aria-labelledby={headingId} className="rounded-md border bg-card p-3" data-testid="admin-recovery" data-status={status ?? "not-run"}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} tabIndex={-1} className="mr-auto font-serif text-lg leading-tight outline-none">
          Recovery check
        </h3>
        {status && <SectionStatusLabel status={status} />}
        <Button type="button" size="sm" variant="outline" {...busy(isFetching, run)} className={busyClass} data-testid="button-recovery-run">
          {isFetching ? "Checking…" : data ? "Check again" : "Run check"}
        </Button>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground" data-testid="recovery-freshness">
        {data ? (
          <TimeAgo iso={data.asOf} now={now} prefix="checked " />
        ) : (
          "Not run yet. Reads D1 and R2 once when asked; it does not refresh on its own."
        )}
      </p>
      {error ? (
        <div className="mt-2">
          <RequestFailed what="The recovery check" error={error} onRetry={run} retrying={isFetching} focusAfter={() => document.getElementById(headingId)} />
          {data && <p className="mt-2 text-muted-foreground text-xs">Showing the last successful check.</p>}
        </div>
      ) : null}
      {data && safeText(data.reason) && (
        <p className="mt-2 text-xs" data-testid="recovery-reason">
          <span className="text-muted-foreground">Reason: </span>
          {safeText(data.reason) || "No reason was given."}
        </p>
      )}
      {status === "unavailable" && <p className="mt-2 text-xs text-muted-foreground">No figures are shown while the check is unavailable.</p>}
      {report && (
        <div className="mt-3 space-y-3">
          <Figures>
            <Figure label="Retries" value={formatCount(report.retries?.continuationsLast24h)} unit="in 24 h" />
            <Figure label="Failed jobs" value={formatCount(report.retries?.failedLast24h)} unit="in 24 h" />
            {(report.missing ?? []).map((m) => (
              <Figure
                key={m.source}
                label={`${SOURCE_LABEL[m.source] ?? safeText(m.source)} missing`}
                value={formatCount(m.rowsWithMissingObjects)}
                unit={`of ${formatCount(m.rowsChecked) ?? "?"} checked${m.truncated ? ", partial" : ""}`}
              />
            ))}
            <Figure
              label="Objects with no row"
              value={formatCount(report.orphans?.orphanedObjects)}
              unit={`of ${formatCount(report.orphans?.objectsListed) ?? "?"} listed${report.orphans?.truncated ? ", partial" : ""}`}
            />
            <Figure label="Dead letters, 24 h" value={formatCount(report.deadLetters?.last24h)} absent="not observable here" />
          </Figures>
          <p className="text-[11px] text-muted-foreground" data-testid="recovery-dead-letters">
            {safeText(report.deadLetters?.reason)}
          </p>
          {[...(report.missing ?? []).map((m) => [SOURCE_LABEL[m.source] ?? safeText(m.source), ids(m.sample)] as const),
            ["Orphaned owners", ids(report.orphans?.orphanedOwners)] as const]
            .filter(([, list]) => list.length)
            .map(([label, list]) => (
              <p key={label} className="text-xs" data-testid="recovery-sample">
                <span className="text-muted-foreground">{label}, sample ids: </span>
                <code className="break-all">{list.join(", ")}</code>
              </p>
            ))}
        </div>
      )}
    </section>
  );
}
