import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { fleetId } from "@shared/fleet";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AdminRequestError, adminGet, isDenied, safeText } from "./api";
import { cell, head, LoadingState, RequestFailed, ScrollRegion, Timestamp } from "./parts";
import { currentAdminError, useVerifiedAdminData } from "./verified-read";

const count = z.number().int().nonnegative();
const timestamp = z.string().datetime();
const waitingReasons = z.object({
  poolPaused: count,
  noReadyNode: count,
  noCompatibleGpu: count,
  compatibleNodesBusy: count,
});
const reasonLabels = {
  poolPaused: "Pool dispatch paused",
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
    lastSeen: timestamp.nullable(), slots: z.array(z.object({ vramBytes: count })).max(16),
  })).max(100),
  queue: z.object({
    scope: z.literal("local-fixture"), queued: count, oldestWaitMs: count.nullable(), multipleSlotsRequired: count,
    waitingReasons: waitingReasons.optional(),
  }),
});

const endpoint = "/api/admin/fleet";
const queryKey = [endpoint];
const columns = ["Node", "Pool", "Status", "GPU slots", "Last heartbeat"];
const formatGib = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function FleetView({ onDenied }: { onDenied: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  const request = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const checked = observation.safeParse(await adminGet<unknown>(endpoint, { signal, missing: "not-found" }));
      if (!checked.success) throw new AdminRequestError("failed", 200, null);
      return checked.data;
    },
    staleTime: 0,
  });
  const data = useVerifiedAdminData(queryKey, request);
  const error = currentAdminError(request);
  const denied = isDenied(error);
  const unavailable = error instanceof AdminRequestError && error.kind === "not-found";
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  if (denied) return null;
  const reasons = data?.queue.waitingReasons;

  return (
    <section aria-labelledby="fleet-title" className="space-y-3">
      <h2 id="fleet-title" ref={title} tabIndex={-1} className="font-serif text-xl">Fleet</h2>
      {unavailable ? (
        <p role="status" className="rounded-md border p-4 text-xs">Fleet telemetry is unavailable in this environment.</p>
      ) : error ? (
        <RequestFailed what="The fleet" error={error} onRetry={() => void request.refetch()}
          retrying={request.isFetching} focusAfter={() => title.current} />
      ) : !data ? (
        <LoadingState label="Loading fleet" />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Local fixture · {safeText(data.environment)} · Observed <Timestamp iso={data.asOf} />
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => { if (!request.isFetching) void request.refetch(); }} aria-disabled={request.isFetching}>
              {request.isFetching ? "Refreshing fleet…" : "Refresh fleet"}
            </Button>
          </div>
          <dl className="grid grid-cols-2 gap-2 rounded-md border p-3 text-xs sm:grid-cols-3">
            <div><dt>Queued fixtures</dt><dd>{data.queue.queued}</dd></div>
            <div><dt>Oldest wait</dt><dd>{data.queue.oldestWaitMs === null ? "Not reported" : `${Math.round(data.queue.oldestWaitMs / 1000)} s`}</dd></div>
            <div><dt>Waiting for multiple slots</dt><dd>{data.queue.multipleSlotsRequired}</dd></div>
            {reasons && (Object.keys(reasonLabels) as (keyof typeof reasonLabels)[]).map(reason =>
              reasons[reason] > 0 && <div key={reason}><dt>{reasonLabels[reason]}</dt><dd>{reasons[reason]}</dd></div>
            )}
          </dl>
          {data.pools.length > 0 && (
            <ul aria-label="Fleet pools" className="flex flex-wrap gap-2 text-xs">
              {data.pools.map(pool => (
                <li key={pool.id} className="rounded-md border p-2">
                  {safeText(pool.id)} · {safeText(pool.site_class)} · {pool.dispatch_enabled ? "Dispatch enabled" : "Dispatch paused"}
                </li>
              ))}
            </ul>
          )}
          {data.partial && <p role="status" className="text-xs">Only part of the fleet was reported.</p>}
          {data.nodes.length === 0 ? <p className="text-xs">No nodes reported.</p> : (
            <ScrollRegion label="Fleet nodes">
              <Table>
                <caption className="sr-only">Fleet nodes</caption>
                <TableHeader><TableRow>{columns.map(name => <TableHead key={name} scope="col" className={head}>{name}</TableHead>)}</TableRow></TableHeader>
                <TableBody>
                  {data.nodes.map(node => (
                    <TableRow key={node.id}>
                      <TableCell className={cell}>{safeText(node.id)}</TableCell>
                      <TableCell className={cell}>{safeText(node.pool)}</TableCell>
                      <TableCell className={cell}>{node.status}</TableCell>
                      <TableCell className={cell}>
                        {node.slots.length ? node.slots.map(slot => `${formatGib.format(slot.vramBytes / 1024 ** 3)} GiB`).join(", ") : "Not reported"}
                      </TableCell>
                      <TableCell className={cell}>{node.lastSeen ? <Timestamp iso={node.lastSeen} /> : "Not reported"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollRegion>
          )}
        </>
      )}
    </section>
  );
}
