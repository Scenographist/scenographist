/**
 * Keeps a tenant from waiting for ever while others hold every node (#450, D15).
 *
 * A node serves one tenant for life, so it is never handed over. Instead one
 * that can be spared gives itself up: its identity is revoked, its machine is
 * destroyed or wiped, and a new node takes its place with nothing left from the
 * last tenant. Between jobs only, so no work is lost.
 *
 * Off unless `FLEET_REBALANCE` holds three times in seconds. The owner sets
 * them, because each change costs a start-up and, without D27, a person's time.
 */
import type { Env } from "../../env";

export interface Rebalance {
  /** A tenant that waited this long with no node that could serve it is starving. */
  starvingMs: number;
  /** A tenant's only node works at least this long before it may be given up while there is still work for it. */
  turnMs: number;
  /** How long a given-up node counts as being replaced, so that one starving tenant never costs two nodes. */
  replaceMs: number;
}
export function rebalanceFrom(env: Pick<Env, "FLEET_REBALANCE">): Rebalance | null {
  if (!env.FLEET_REBALANCE) return null;
  const parts = env.FLEET_REBALANCE.split(",").map(Number);
  // A mistake must not start giving up nodes.
  if (parts.length !== 3 || parts.some(n => !(n > 0 && n <= 86_400))) return null;
  return { starvingMs: parts[0] * 1000, turnMs: parts[1] * 1000, replaceMs: parts[2] * 1000 };
}

/** The parts of a scheduling rule that this file shares with leases.ts. Times are numbers from our own clock. */
export interface Rules { compatibleSlot: string; approved: string; failingNode: string; validRelease: string; freshAfter: number; now: number }

/**
 * Given the node as `n`: whether it should give itself up now. True only if some
 * tenant is starving beyond the replacements already on their way, and this
 * node's tenant has had no work for it for as long, has another node, or has had
 * its turn. A short pause between two jobs is not worth a rebuilt machine.
 */
export function givesUp(r: Rules, { starvingMs, turnMs }: Rebalance): string {
  const { now, freshAfter } = r;
  const waiting = `w.environment=n.environment AND w.pool_id=n.pool_id AND w.status='queued' AND w.slots_required=1 AND w.not_before_ms<=${now}`;
  const fits = (node: string, job: string) => `EXISTS (SELECT 1 FROM json_each(${node}.slots) slot JOIN fleet_fixture_jobs j ON j.id=${job}.id WHERE ${r.compatibleSlot.replaceAll("n.", `${node}.`)})`;
  const live = (node: string) => `${node}.environment=n.environment AND ${node}.pool_id=n.pool_id AND ${node}.desired_state='active' AND ${node}.last_seen_ms>${freshAfter}
    AND ${node}.credential_expires_ms>${now} AND ${r.validRelease.replaceAll("n.", `${node}.`)} AND NOT ${r.failingNode.replaceAll("n.", `${node}.`)}`;
  return `n.tenant_id IS NOT NULL AND n.desired_state='active'
    AND NOT EXISTS (SELECT 1 FROM fleet_fixture_jobs busy WHERE busy.node_id=n.id AND busy.status='leased')
    AND EXISTS (SELECT 1 FROM fleet_pools p WHERE p.environment=n.environment AND p.id=n.pool_id AND p.dispatch_enabled=1)
    AND (SELECT count(DISTINCT w.tenant_id) FROM fleet_fixture_jobs w
          WHERE ${waiting} AND w.tenant_id<>n.tenant_id AND w.queued_ms<=${now - starvingMs} AND ${r.approved.replaceAll("j.", "w.")} AND ${fits("n", "w")}
            AND NOT EXISTS (SELECT 1 FROM fleet_nodes o WHERE ${live("o")} AND (o.tenant_id IS NULL OR o.tenant_id=w.tenant_id) AND ${fits("o", "w")}))
      > (SELECT count(*) FROM fleet_nodes gone WHERE gone.environment=n.environment AND gone.pool_id=n.pool_id AND gone.replacement_due_ms>${now})
    AND ((NOT EXISTS (SELECT 1 FROM fleet_fixture_jobs w WHERE ${waiting} AND w.tenant_id=n.tenant_id AND ${fits("n", "w")})
          AND NOT EXISTS (SELECT 1 FROM fleet_fixture_attempts a WHERE a.node_id=n.id AND a.finished_ms>${now - starvingMs}))
      OR EXISTS (SELECT 1 FROM fleet_nodes o WHERE ${live("o")} AND o.id<>n.id AND o.tenant_id=n.tenant_id)
      OR (SELECT min(a.started_ms) FROM fleet_fixture_attempts a WHERE a.node_id=n.id)<=${now - turnMs})`;
}
/** For a new node: a tenant with fewer working nodes comes first. The oldest job decides between equals. */
export const fewestNodesFirst = (freshAfter: number) => `CASE WHEN n.tenant_id IS NULL THEN (SELECT count(*) FROM fleet_nodes o
  WHERE o.environment=n.environment AND o.pool_id=n.pool_id AND o.tenant_id=j.tenant_id AND o.desired_state='active' AND o.last_seen_ms>${freshAfter}) ELSE 0 END`;
