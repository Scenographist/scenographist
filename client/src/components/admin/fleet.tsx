import { useCallback, useEffect, useId, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { fleetDeviceClass, fleetId, fleetSweepEventSchema, FLEET_SWEEP_LIMIT, type FleetDeviceClass } from "@shared/fleet";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useShortcut } from "@/lib/shortcuts";
import { AdminRequestError, adminGet, formatCount, formatSeconds, isDenied, parseTime, safeText, STALE_AFTER_MS, type Overview, type SectionEnvelope } from "./api";
import { OVERVIEW_KEY } from "./overview";
import { busy, busyClass, cell, Figure, Figures, head, LoadingState, RequestFailed, ScrollRegion, TimeAgo, Timestamp, useNow } from "./parts";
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
const count = z.number().int().nonnegative();
const timestamp = z.string().datetime();
const waitingReasons = z.object({
  poolPaused: count,
  releaseNotApproved: count.default(0),
  waitingToRetry: count.default(0),
  noReadyNode: count,
  noCompatibleGpu: count,
  compatibleNodesBusy: count,
});
const reasonLabels = {
  poolPaused: "Pool dispatch paused",
  releaseNotApproved: "Worker bundle not approved",
  waitingToRetry: "Waiting before another attempt",
  noReadyNode: "No eligible node online",
  noCompatibleGpu: "No GPU matches memory, runtime and recipe",
  compatibleNodesBusy: "Compatible nodes busy",
};
const observation = z.object({
  environment: fleetId,
  asOf: timestamp,
  partial: z.boolean(),
  pools: z.array(z.object({
    id: fleetId, site_class: z.enum(["studio", "dedicated", "cloud-ephemeral"]),
    dispatch_enabled: z.union([z.literal(0), z.literal(1)]),
  })).max(100),
  nodes: z.array(z.object({
    id: fleetId, pool: fleetId, status: z.enum(["online", "offline", "draining", "revoked"]),
    lastSeen: timestamp.nullable(), slots: z.array(z.object({ vramBytes: count, deviceClass: fleetDeviceClass.optional() })).max(16),
    failing: z.boolean().default(false),
  })).max(100),
  queue: z.object({
    scope: z.literal("local-fixture"), queued: count, oldestWaitMs: count.nullable(), multipleSlotsRequired: count,
    waitingReasons: waitingReasons.optional(),
  }),
  sweeps: z.array(fleetSweepEventSchema).max(FLEET_SWEEP_LIMIT).default([]),
});
const sweepLabels = { destroyed: "Removed", protected: "Kept", failed: "Could not remove", refused: "Not removed", blocked: "Clean-up stopped" };
/** CPU and simulated slots are listed on their node, never counted as GPUs. */
const isGpu = (slot: { deviceClass?: FleetDeviceClass }) => (slot.deviceClass ?? "gpu") === "gpu";
const slotLabel = (slot: { vramBytes: number; deviceClass?: FleetDeviceClass }) =>
  slot.deviceClass === "cpu" ? "CPU" : `${formatGib.format(slot.vramBytes / 1024 ** 3)} GiB${isGpu(slot) ? "" : " (simulated)"}`;
const fleetEndpoint = "/api/admin/fleet";
const fleetKey = [fleetEndpoint];
const columns = ["Node", "Pool", "Status", "Slots", "Last heartbeat"];
const formatGib = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function FleetView({ onDenied }: { onDenied: () => void }) {
  const now = useNow();
  const heading = useRef<HTMLHeadingElement>(null);
  const deniedOnce = useRef(false);
  const overviewQuery = useQuery<Overview>({
    queryKey: OVERVIEW_KEY,
    queryFn: ({ signal }) => adminGet<Overview>(OVERVIEW_KEY[0], { signal }),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const fleetQuery = useQuery({
    queryKey: fleetKey,
    queryFn: async ({ signal }) => {
      const checked = observation.safeParse(await adminGet<unknown>(fleetEndpoint, { signal, missing: "not-found" }));
      if (!checked.success) throw new AdminRequestError("failed", 200, null);
      return checked.data;
    },
    staleTime: 0,
  });
  const overview = useVerifiedAdminData(OVERVIEW_KEY, overviewQuery);
  const fleet = useVerifiedAdminData(fleetKey, fleetQuery);
  const overviewError = currentAdminError(overviewQuery);
  const fleetError = currentAdminError(fleetQuery);
  const denied = isDenied(overviewError) || isDenied(fleetError);
  const fleetUnavailable = fleetError instanceof AdminRequestError && fleetError.kind === "not-found";
  const fetching = overviewQuery.isFetching || fleetQuery.isFetching;
  useEffect(() => {
    if (!denied || deniedOnce.current) return;
    deniedOnce.current = true;
    onDenied();
  }, [denied, onDenied]);
  const refresh = useCallback(() => {
    if (fetching) return;
    void overviewQuery.refetch();
    void fleetQuery.refetch();
  }, [fetching, fleetQuery, overviewQuery]);
  useShortcut({ id: "admin-fleet-refresh", label: "Refresh Fleet", key: "", group: "Operations", run: refresh });
  if (denied) return null;
  const reasons = fleet?.queue.waitingReasons;

  const queue = overview?.sections?.queue;
  const queueData = reported(queue);
  const rows = Array.isArray(queueData?.workloads) ? queueData.workloads : [];
  const queueTime = parseTime(queue?.asOf);
  const stale = queueTime !== null && now - queueTime > STALE_AFTER_MS;
  const environment = safeText(reported(overview?.sections?.capabilities)?.environment);
  const storageSection = overview?.sections?.storage;
  const storage = reported(storageSection);
  const storageTime = parseTime(storageSection?.asOf);
  const storageStale = storageTime !== null && now - storageTime > STALE_AFTER_MS;
  const slots = fleet?.nodes.flatMap(node => node.slots).filter(isGpu) ?? [];
  const memory = slots.reduce((sum, slot) => sum + slot.vramBytes, 0);
  const heartbeats = fleet?.nodes.map(node => node.lastSeen).filter((value): value is string => !!value) ?? [];
  const latestHeartbeat = heartbeats.sort().at(-1) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="fleet-title" ref={heading} tabIndex={-1} className="mr-auto font-serif text-xl outline-none">Fleet</h2>
        <Button type="button" size="sm" variant="outline" {...busy(fetching, refresh)} className={`${busyClass} min-h-11 sm:min-h-9`}>
          {fetching ? "Refreshing fleet…" : "Refresh fleet"}
        </Button>
      </div>

      <section aria-labelledby="fleet-title" className="space-y-3">
        {fleetUnavailable ? (
          <p role="status" className="rounded-md border p-4 text-xs">Fleet telemetry is unavailable in this environment.</p>
        ) : fleetError ? (
          <RequestFailed what="The fleet" error={fleetError} onRetry={refresh} retrying={fleetQuery.isFetching} focusAfter={() => heading.current} />
        ) : !fleet ? (
          <LoadingState label="Loading fleet" />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Local fixture · {safeText(fleet.environment)} · Observed <Timestamp iso={fleet.asOf} />
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-2 rounded-md border p-3 text-xs sm:grid-cols-3">
              <div><dt>Queued fixtures</dt><dd>{fleet.queue.queued}</dd></div>
              <div><dt>Oldest wait</dt><dd>{fleet.queue.oldestWaitMs === null ? "Not reported" : `${Math.round(fleet.queue.oldestWaitMs / 1000)} s`}</dd></div>
              <div><dt>Waiting for multiple slots</dt><dd>{fleet.queue.multipleSlotsRequired}</dd></div>
              {reasons && (Object.keys(reasonLabels) as (keyof typeof reasonLabels)[]).map(reason =>
                reasons[reason] > 0 && <div key={reason}><dt>{reasonLabels[reason]}</dt><dd>{reasons[reason]}</dd></div>
              )}
            </dl>
            {fleet.pools.length > 0 && (
              <ul aria-label="Fleet pools" className="flex flex-wrap gap-2 text-xs">
                {fleet.pools.map(pool => (
                  <li key={pool.id} className="rounded-md border p-2">
                    {safeText(pool.id)} · {safeText(pool.site_class)} · {pool.dispatch_enabled ? "Dispatch enabled" : "Dispatch paused"}
                  </li>
                ))}
              </ul>
            )}
            {fleet.partial && <p role="status" className="text-xs">Only part of the fleet was reported.</p>}
            {fleet.nodes.length === 0 ? <p className="text-xs">No nodes reported.</p> : (
              <ScrollRegion label="Fleet nodes">
                <Table>
                  <caption className="sr-only">Fleet nodes</caption>
                  <TableHeader><TableRow>{columns.map(name => <TableHead key={name} scope="col" className={head}>{name}</TableHead>)}</TableRow></TableHeader>
                  <TableBody>
                    {fleet.nodes.map(node => (
                      <TableRow key={node.id}>
                        <TableCell className={cell}>{safeText(node.id)}</TableCell>
                        <TableCell className={cell}>{safeText(node.pool)}</TableCell>
                        <TableCell className={cell}>{node.status}{node.failing && " · no new work after repeated failures"}</TableCell>
                        <TableCell className={cell}>
                          {node.slots.length ? node.slots.map(slotLabel).join(", ") : "Not reported"}
                        </TableCell>
                        <TableCell className={cell}>{node.lastSeen ? <Timestamp iso={node.lastSeen} /> : "Not reported"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollRegion>
            )}
            {fleet.sweeps.length > 0 && (
              <section aria-labelledby="fleet-sweeps" className="space-y-2">
                <h3 id="fleet-sweeps" className="font-serif text-lg">Clean-up</h3>
                <ul className="max-h-60 space-y-1 overflow-y-auto text-xs" tabIndex={0} aria-labelledby="fleet-sweeps">
                  {fleet.sweeps.map(event => (
                    <li key={`${event.at}-${event.resourceId}-${event.action}`}>
                      {sweepLabels[event.action]}{event.resourceId && ` ${event.kind ?? "resource"} ${safeText(event.resourceId)}`} · {event.reason} · <Timestamp iso={new Date(event.at).toISOString()} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </section>

      {overviewError && <RequestFailed what="Fleet telemetry" error={overviewError} onRetry={refresh} retrying={overviewQuery.isFetching} focusAfter={() => heading.current} />}
      {!overview && !overviewError && <LoadingState label="Loading Fleet" />}
      {overview && <div className="space-y-4" data-testid="fleet-telemetry">
        <p role="status" className="text-xs text-muted-foreground">
          {overviewQuery.isFetching ? "Refreshing Fleet…" : <>
            {environment || "Environment not reported"} · <TimeAgo iso={overview.generatedAt} now={now} prefix="checked " />
            {overviewError && " · Showing the last successful report"}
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
          <FleetSection title="Worker capacity" status={!fleet ? "Unavailable" : undefined}>
            <Figures>
              <Figure label="Eligible GPU slots" value={fleet ? formatCount(slots.length) : null} />
              <Figure label="GPU memory" value={fleet ? formatGib.format(memory / 1024 ** 3) : null} unit={fleet ? "GiB" : undefined} />
              <Figure label="Active leases" value={null} />
              <Figure label="Last heartbeat" value={latestHeartbeat} />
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
