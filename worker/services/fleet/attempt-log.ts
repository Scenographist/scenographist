/**
 * One log object per attempt (#450), for the local fleet fixture only.
 *
 * A node sends fixed event names and numbers, never text, so a credential, a
 * link or a customer's file name has no field to travel in. How long logs are
 * kept waits for D20: nothing here deletes one.
 */
import type { Env } from "../../env";
import { ApiError } from "../../lib/errors";
import type { FleetAttemptLog } from "../../../shared/fleet";
import { credential, validCredential } from "./leases";
import { requireLocalFleet, type FleetIdentity } from "./registry";

interface Row { id: string; number: number; job_id: string; tenant_id: string; request_id: string; node_id: string }
const COLUMNS = "a.id,a.number,a.job_id,a.node_id,j.tenant_id,j.request_id";
/** Beside the attempt's outputs, so its IDs alone find it. */
export const attemptLogKey = (env: Env, row: Pick<Row, "id" | "job_id" | "tenant_id">) =>
  `fleet-fixture/${env.ENVIRONMENT}/${row.tenant_id}/logs/${row.job_id}/${row.id}.json`;

/** False when the attempt already has one: the first log stays. */
async function store(env: Env, row: Row, log: FleetAttemptLog | null) {
  const text = JSON.stringify({ schema: "scenographist.fleet-attempt-log/v1", requestId: row.request_id, jobId: row.job_id, attemptId: row.id,
    attemptNumber: row.number, nodeId: row.node_id, received: log !== null, ...(log ?? { entries: [] }) });
  return !!await env.BUCKET.put(attemptLogKey(env, row), text, { onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json" } });
}

/** Accepted while this node's attempt is running. A repeat changes nothing. */
export async function storeAttemptLog(env: Env, node: FleetIdentity, jobId: string, attemptId: string, log: FleetAttemptLog, now = Date.now()) {
  requireLocalFleet(env);
  const row = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id JOIN fleet_nodes n ON n.id=a.node_id
      WHERE a.id=? AND j.id=? AND j.attempt_id=a.id AND j.status='leased' AND j.deadline_ms>? AND j.environment=n.environment AND ${validCredential}`,
  ).bind(attemptId, jobId, now, ...credential(node, now)).first<Row>();
  if (!row) throw new ApiError(409, "Attempt is not current");
  await store(env, row, log);
}

/**
 * Gives every ended attempt without a log an empty one that says so: a node
 * that crashed or was revoked cannot send its own. A trusted caller runs it.
 */
export async function fillAttemptLogs(env: Env, limit = 100) {
  requireLocalFleet(env);
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id
      WHERE j.environment=? AND a.finished_ms IS NOT NULL ORDER BY a.finished_ms DESC, a.id LIMIT ?`,
  ).bind(env.ENVIRONMENT, limit).all<Row>();
  const written = await Promise.all(results.map(row => store(env, row, null)));
  return written.filter(Boolean).length;
}

/** Everything recorded for one request, found with IDs only. */
export async function traceRequest(env: Env, tenantId: string, requestId: string) {
  requireLocalFleet(env);
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS},a.outcome,a.failure FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id
      WHERE j.environment=? AND j.tenant_id=? AND j.request_id=? ORDER BY a.number`,
  ).bind(env.ENVIRONMENT, tenantId, requestId).all<Row & { outcome: string | null; failure: string | null }>();
  return Promise.all(results.map(async row => {
    const prefix = `fleet-fixture/${env.ENVIRONMENT}/${row.tenant_id}/attempts/${row.job_id}/${row.id}/`;
    const [log, files] = await Promise.all([env.BUCKET.get(attemptLogKey(env, row)), env.BUCKET.list({ prefix })]);
    return { jobId: row.job_id, attemptId: row.id, number: row.number, nodeId: row.node_id, outcome: row.outcome, failure: row.failure,
      transfers: files.objects.map(o => ({ name: o.key.slice(prefix.length).split("/")[0], bytes: o.size })), log: log && await log.json<Record<string, unknown>>() };
  }));
}
