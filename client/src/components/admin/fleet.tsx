import { useCallback, useEffect, useId, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { useShortcut } from "@/lib/shortcuts";
import { adminGet, formatCount, formatSeconds, isDenied, parseTime, safeText, STALE_AFTER_MS, type Overview, type SectionEnvelope } from "./api";
import { OVERVIEW_KEY } from "./overview";
import { busy, busyClass, Figure, Figures, LoadingState, RequestFailed, TimeAgo, useNow } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

function reported<T>(section: SectionEnvelope<T> | undefined) {
  return section?.status === "ok" || section?.status === "degraded" ? section.data : undefined;
}

function FleetSection({ title, status, children }: { title: string; status?: "Unavailable" | "Stale"; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="min-w-0 space-y-3 rounded-md border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={heading} className="font-serif text-lg">{title}</h3>
        {status && <StatusLabel intent={status === "Stale" ? "warning" : "neutral"}>{status}</StatusLabel>}
      </div>
      {children}
    </section>
  );
}

const workloads = [{ id: "generation", label: "Generation" }, { id: "export", label: "Exports" }];

export function FleetView({ onDenied }: { onDenied: () => void }) {
  const now = useNow();
  const heading = useRef<HTMLHeadingElement>(null);
  const query = useQuery<Overview>({
    queryKey: OVERVIEW_KEY,
    queryFn: ({ signal }) => adminGet<Overview>(OVERVIEW_KEY[0], { signal }),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const { isFetching, refetch } = query;
  const data = useVerifiedAdminData(OVERVIEW_KEY, query);
  const error = currentAdminError(query);
  const denied = isDenied(error);
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  const refresh = useCallback(() => { if (!isFetching) void refetch(); }, [isFetching, refetch]);
  useShortcut({ id: "admin-fleet-refresh", label: "Refresh Fleet", key: "", group: "Operations", run: refresh });
  if (denied) return null;

  const queue = data?.sections?.queue;
  const queueData = reported(queue);
  const rows = Array.isArray(queueData?.workloads) ? queueData.workloads : [];
  const queueTime = parseTime(queue?.asOf);
  const stale = queueTime !== null && now - queueTime > STALE_AFTER_MS;
  const environment = safeText(reported(data?.sections?.capabilities)?.environment);
  const storageSection = data?.sections?.storage;
  const storage = reported(storageSection);
  const storageTime = parseTime(storageSection?.asOf);
  const storageStale = storageTime !== null && now - storageTime > STALE_AFTER_MS;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 ref={heading} tabIndex={-1} className="mr-auto font-serif text-xl outline-none">Fleet</h2>
        <Button type="button" size="sm" variant="outline" {...busy(isFetching, refresh)} className={`${busyClass} min-h-11 sm:min-h-9`}>Refresh</Button>
      </div>
      {error && <RequestFailed what="Fleet telemetry" error={error} onRetry={refresh} retrying={isFetching} focusAfter={() => heading.current} />}
      {!data && !error && <LoadingState label="Loading Fleet" />}
      {data && <div className="space-y-4" data-testid="fleet-telemetry">
        <p role="status" className="text-xs text-muted-foreground">
          {isFetching ? "Refreshing Fleet…" : <>
            {environment || "Environment not reported"} · <TimeAgo iso={data.generatedAt} now={now} prefix="checked " />
            {error && " · Showing the last successful report"}
            {stale && " · D1 workload is stale"}
          </>}
        </p>
        <div className="grid gap-3 lg:grid-cols-2">
          <FleetSection title="D1 workload" status={!rows.length ? "Unavailable" : stale ? "Stale" : undefined}>
            <p className="text-xs text-muted-foreground">Recorded job states · <TimeAgo iso={queue?.asOf} now={now} /></p>
            {!rows.length ? <p className="text-xs">{safeText(queue?.reason) || "No workload figures were reported."}</p> : workloads.map(({ id, label }) => {
              const row = rows.find(workload => workload?.workload === id);
              const oldest = row?.oldestQueuedSeconds;
              return (
                <div key={id} className="space-y-1 border-t pt-2">
                  <h4 className="text-xs">{label}</h4>
                  <Figures>
                    <Figure label="Queued jobs" value={formatCount(row?.queued)} />
                    <Figure label="Running jobs" value={formatCount(row?.running)} />
                    <Figure label="Oldest queued job" value={typeof oldest === "number" && Number.isFinite(oldest) && oldest >= 0 ? formatSeconds(oldest) : null}
                      absent={row?.queued === 0 ? "nothing queued" : "not reported"} />
                  </Figures>
                </div>
              );
            })}
          </FleetSection>
          <FleetSection title="Cloudflare queue transport" status="Unavailable">
            <Figures>
              <Figure label="Backlog messages" value={null} />
              <Figure label="Oldest message" value={null} />
            </Figures>
          </FleetSection>
          <FleetSection title="Worker capacity" status="Unavailable">
            <Figures>
              <Figure label="Eligible GPU slots" value={null} />
              <Figure label="GPU memory" value={null} />
              <Figure label="Active leases" value={null} />
              <Figure label="Last heartbeat" value={null} />
            </Figures>
          </FleetSection>
          <FleetSection title="Storage bindings" status={!storage ? "Unavailable" : storageStale ? "Stale" : undefined}>
            <p className="text-xs text-muted-foreground">Probe checked <TimeAgo iso={storageSection?.asOf} now={now} /></p>
            <Figures>
              <Figure label="D1" value={probeStatus(storage?.d1?.ok)} />
              <Figure label="R2" value={probeStatus(storage?.r2?.ok)} />
            </Figures>
          </FleetSection>
        </div>
      </div>}
    </div>
  );
}

function probeStatus(ok: unknown) {
  if (ok === true) return "responded";
  return ok === false ? "probe failed" : null;
}
