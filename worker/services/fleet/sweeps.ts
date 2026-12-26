/**
 * What the clean-up sweep did, for the admin page (#449). Local fixture and
 * trusted callers only: no route writes here, and no sweep is scheduled.
 */
import type { Env } from "../../env";
import { fleetSweepEventSchema, FLEET_SWEEP_LIMIT, type FleetSweepEvent } from "../../../shared/fleet";
import { requireLocalFleet } from "./registry";

/** Stores each event once, so a report may be sent again. Machines the sweep left alone are not kept. */
export async function recordSweepEvents(env: Env, events: readonly unknown[]) {
  requireLocalFleet(env);
  const kept = events.map(e => fleetSweepEventSchema.parse(e)).filter(e => e.action !== "protected");
  if (!kept.length) return;
  await env.DB.batch(kept.map(e => env.DB.prepare(
    "INSERT INTO fleet_sweep_events (environment,at_ms,resource_id,action,kind,reason) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING",
  ).bind(env.ENVIRONMENT, e.at, e.resourceId ?? "", e.action, e.kind ?? null, e.reason)));
}

/** The latest actions, newest first. */
export async function sweepHistory(env: Env): Promise<FleetSweepEvent[]> {
  requireLocalFleet(env);
  const { results } = await env.DB.prepare(
    "SELECT at_ms,resource_id,action,kind,reason FROM fleet_sweep_events WHERE environment=? ORDER BY at_ms DESC,resource_id LIMIT ?",
  ).bind(env.ENVIRONMENT, FLEET_SWEEP_LIMIT).all<{ at_ms: number; resource_id: string; action: FleetSweepEvent["action"]; kind: FleetSweepEvent["kind"] | null; reason: FleetSweepEvent["reason"] }>();
  return results.map(r => ({ at: r.at_ms, action: r.action, reason: r.reason,
    ...(r.resource_id ? { resourceId: r.resource_id } : {}), ...(r.kind ? { kind: r.kind } : {}) }));
}
