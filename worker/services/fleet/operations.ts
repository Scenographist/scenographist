/**
 * Operator actions on the local fleet fixture (#390). Trusted callers only:
 * there is no HTTP route until the owner decides which actions an operator may
 * take and #130 separates that permission from read access.
 *
 * The change and its audit row are one transaction. The operation ID is the
 * audit row's correlation ID, so a repeated request finds its first answer.
 */
import type { Env } from "../../env";
import { ApiError } from "../../lib/errors";
import { conditionalAuditStatement, type AuditInput } from "../admin/audit";
import { fleetOperationSchema, type FleetAction, type FleetFailure, type FleetOperation } from "../../../shared/fleet";
import { pendingRoom, recoverLeases } from "./leases";
import { requireLocalFleet } from "./registry";
import { signatureProblem, TRUSTED_KEYS, type BundleSignature, type BundleStatement } from "../../../shared/fleet-release";

type Change = [sql: string, ...binds: (string | number)[]];
/** SQL that makes each change only from a state where it means something. */
const CHANGES: Record<FleetAction, (env: string, target: string, now: number) => Change> = {
  "pool.pause": (e, t) => ["UPDATE fleet_pools SET dispatch_enabled=0 WHERE environment=? AND id=? AND dispatch_enabled=1", e, t],
  "pool.resume": (e, t) => ["UPDATE fleet_pools SET dispatch_enabled=1 WHERE environment=? AND id=? AND dispatch_enabled=0", e, t],
  "node.drain": (e, t) => ["UPDATE fleet_nodes SET desired_state='draining' WHERE environment=? AND id=? AND desired_state='active'", e, t],
  // Also clears a node that was stopped for failing jobs. A revoked node never returns.
  "node.resume": (e, t, now) => ["UPDATE fleet_nodes SET desired_state='active',health_reset_ms=? WHERE environment=? AND id=? AND desired_state<>'revoked'", now, e, t],
  "node.revoke": (e, t) => ["UPDATE fleet_nodes SET desired_state='revoked' WHERE environment=? AND id=? AND desired_state<>'revoked'", e, t],
  "job.cancel": (e, t, now) => ["UPDATE fleet_fixture_jobs SET status='cancelled',finished_ms=min(?, coalesce(deadline_ms, 9e15)) WHERE environment=? AND id=? AND status IN ('queued','leased')", now, e, t],
  // Only a job that used every attempt. It gets a new set, if its tenant has room for them.
  "job.requeue": (e, t) => [`UPDATE fleet_fixture_jobs SET status='queued',attempt_base=attempt_number,not_before_ms=0
      WHERE environment=? AND id=? AND status='exhausted' AND EXISTS (SELECT 1 FROM fleet_fixture_quotas q
        WHERE q.environment=fleet_fixture_jobs.environment AND q.tenant_id=fleet_fixture_jobs.tenant_id
          AND ${pendingRoom("fleet_fixture_jobs.attempt_limit_ms * fleet_fixture_jobs.slots_required * fleet_fixture_jobs.max_attempts")})`, e, t],
  "release.approve": (e, t) => ["INSERT INTO fleet_releases (environment,digest,state) SELECT ?,?,'approved' WHERE true ON CONFLICT DO NOTHING", e, t],
  // Withdrawal is final: the same bytes cannot be approved again.
  "release.withdraw": (e, t) => ["UPDATE fleet_releases SET state='withdrawn' WHERE environment=? AND digest=? AND state='approved'", e, t],
  // Final, and withdraws every release that only this key signed. Nodes that run one are refused from their next request on.
  "key.revoke": (e, t) => ["INSERT INTO fleet_revoked_keys (environment,key_id) SELECT ?,? WHERE true ON CONFLICT DO NOTHING", e, t],
};

const recorded = "EXISTS (SELECT 1 FROM admin_audit WHERE correlation_id=? AND action LIKE 'fleet.%')";

/** Makes one change with one audit row. A change that does not apply is refused, and the refusal is recorded. */
export async function runFleetOperation(env: Env, actorUserId: string, input: FleetOperation, now = Date.now()) {
  return change(env, actorUserId, input, CHANGES[fleetOperationSchema.parse(input).action](env.ENVIRONMENT, input.target, now), now);
}
async function change(env: Env, actorUserId: string, input: FleetOperation, [sql, ...binds]: Change, now: number) {
  requireLocalFleet(env);
  const { operationId, action, target, reason } = fleetOperationSchema.parse(input);
  const entry: Omit<AuditInput, "outcome"> = { actorUserId, action: `fleet.${action}`, target, reason, correlationId: operationId };
  const at = new Date(now).toISOString();
  const guarded = sql.includes(" ON CONFLICT") ? sql.replace(" ON CONFLICT", ` AND NOT ${recorded} ON CONFLICT`) : `${sql} AND NOT ${recorded}`;
  const results = await env.DB.batch<{ actor_user_id: string; action: string; target: string; outcome: string }>([
    env.DB.prepare(guarded).bind(...binds, operationId),
    conditionalAuditStatement(env.DB, { ...entry, outcome: "success" }, "changes() > 0", [], at),
    conditionalAuditStatement(env.DB, { ...entry, outcome: "refused" }, `NOT ${recorded}`, [operationId], at),
    env.DB.prepare("SELECT actor_user_id,action,target,outcome FROM admin_audit WHERE correlation_id=? AND action LIKE 'fleet.%'").bind(operationId),
    // A refused node cannot ask for work any more, so its lease must not wait for a poll that may never come.
    recoverLeases(env, now),
  ]);
  const row = results[3].results[0];
  if (row.actor_user_id !== actorUserId || row.action !== entry.action || row.target !== target) throw new ApiError(409, "This operation ID was used for another change");
  if (row.outcome !== "success") throw new ApiError(409, "The change does not apply to the current state");
  return { operationId, action, target };
}

/**
 * Approves a release by its signature, or adds a second key's signature to an approved one, which is how keys are
 * changed. The control plane checks the signature itself and remembers the key, so that revoking the key reaches
 * this release. `release.approve` has no signature and is for local trials only.
 */
export async function approveSignedRelease(env: Env, actorUserId: string, input: Omit<FleetOperation, "action" | "target">, statement: BundleStatement, signature: BundleSignature, keys = TRUSTED_KEYS, now = Date.now()) {
  requireLocalFleet(env);
  const operation = fleetOperationSchema.parse({ ...input, action: "release.approve", target: statement.bundleSha256 });
  const problem = await signatureProblem(statement, signature, keys);
  if (problem) throw new ApiError(422, `Release not approved: ${problem}`);
  return change(env, actorUserId, operation, [`INSERT INTO fleet_release_signatures (environment,digest,key_id) SELECT ?,?,?
    WHERE NOT EXISTS (SELECT 1 FROM fleet_revoked_keys WHERE environment=? AND key_id=?)
      AND NOT EXISTS (SELECT 1 FROM fleet_releases WHERE environment=? AND digest=? AND state='withdrawn') ON CONFLICT DO NOTHING`,
  env.ENVIRONMENT, operation.target, signature.keyId, env.ENVIRONMENT, signature.keyId, env.ENVIRONMENT, operation.target], now);
}

export interface DeadLetter { jobId: string; requestId: string; pool: string; finishedAt: string; attempts: { number: number; nodeId: string; outcome: string; failure: FleetFailure | null; lastStep: string | null }[] }
/** Jobs that used every attempt, most recent first, with how each attempt ended. */
export async function deadLetters(env: Env, limit = 50): Promise<DeadLetter[]> {
  requireLocalFleet(env);
  const { results } = await env.DB.prepare(
    `SELECT j.id,j.request_id,j.pool_id,j.finished_ms,(SELECT json_group_array(json_object('number',a.number,'nodeId',a.node_id,
        'outcome',a.outcome,'failure',a.failure,'lastStep',a.progress_phase) ORDER BY a.number) FROM fleet_fixture_attempts a WHERE a.job_id=j.id) AS attempts
       FROM fleet_fixture_jobs j WHERE j.environment=? AND j.status='exhausted' ORDER BY j.finished_ms DESC,j.id LIMIT ?`,
  ).bind(env.ENVIRONMENT, limit).all<{ id: string; request_id: string; pool_id: string; finished_ms: number; attempts: string }>();
  return results.map(row => ({ jobId: row.id, requestId: row.request_id, pool: row.pool_id,
    finishedAt: new Date(row.finished_ms).toISOString(), attempts: JSON.parse(row.attempts) as DeadLetter["attempts"] }));
}
