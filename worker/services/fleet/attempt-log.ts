/**
 * One log object per attempt (#450), for the local fleet fixture only.
 *
 * A node sends fixed event names and numbers, never text, so a credential, a
 * link or a customer's file name has no field to travel in. How long logs are
 * kept waits for D20: until then nothing can delete one.
 */
import type { Env } from "../../env";
import { ApiError } from "../../lib/errors";
import type { FleetAttemptLog } from "../../../shared/fleet";
import { credential, validCredential } from "./leases";
import { requireLocalFleet, type FleetIdentity } from "./registry";
import { fleetRoot } from "../../lib/storage-keys";

export interface Row { id: string; number: number; job_id: string; tenant_id: string; request_id: string; node_id: string }
const COLUMNS = "a.id,a.number,a.job_id,a.node_id,j.tenant_id,j.request_id";
/** Beside the attempt's outputs, so its IDs alone find it. */
export const attemptLogKey = (env: Env, row: Pick<Row, "id" | "job_id" | "tenant_id">) =>
  `${fleetRoot(env.ENVIRONMENT, row.tenant_id)}/logs/${row.job_id}/${row.id}.json`;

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

/** How many days a log is kept. No value until the owner records D20, and nothing is deleted before that. */
export const ATTEMPT_LOG_DAYS: number | null = null;
const DAY_MS = 86_400_000;
/** Where a pass over ended attempts goes on. An attempt can end in the past, so each new pass starts without one. */
export interface AttemptPlace { endedMs: number; id: string }
export interface EndedRow extends Row { finished_ms: number }

/** Ended attempts in a time range, oldest first, one page at a time. `rejected` leaves out those whose result was accepted. */
export async function endedAttempts(env: Env, after: AttemptPlace | null, limit: number, range: { from?: number; before?: number; rejected?: boolean }) {
  const from = after ?? { endedMs: range.from ?? 0, id: "" };
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS},a.finished_ms FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id
      WHERE j.environment=? AND a.finished_ms IS NOT NULL AND (a.finished_ms,a.id) > (?,?) AND a.finished_ms < ?${range.rejected ? " AND a.outcome<>'succeeded'" : ""}
      ORDER BY a.finished_ms,a.id LIMIT ?`,
  ).bind(env.ENVIRONMENT, from.endedMs, from.id, range.before ?? Number.MAX_SAFE_INTEGER, limit).all<EndedRow>();
  const last = results.at(-1);
  return { rows: results, next: last && results.length === limit ? { endedMs: last.finished_ms, id: last.id } : null };
}

/**
 * Gives every ended attempt without a log an empty one that says so: a node
 * that crashed or was revoked cannot send its own. A trusted caller runs it,
 * and calls again with `next` until that is null. Logs past their time stay gone.
 */
export async function fillAttemptLogs(env: Env, { after = null, limit = 100, days = ATTEMPT_LOG_DAYS, now = Date.now() }: { after?: AttemptPlace | null; limit?: number; days?: number | null; now?: number } = {}) {
  requireLocalFleet(env);
  const { rows, next } = await endedAttempts(env, after, limit, { from: days === null ? 0 : now - days * DAY_MS });
  // A read costs less than a refused write, and most attempts have their log.
  const written = await Promise.all(rows.map(async row => !await env.BUCKET.head(attemptLogKey(env, row)) && store(env, row, null)));
  return { written: written.filter(Boolean).length, next };
}

/**
 * Finds the logs of attempts that ended more than `days` ago, and deletes them
 * only with `remove`. Without a recorded number of days it does neither.
 */
export async function expireAttemptLogs(env: Env, { after = null, limit = 100, days = ATTEMPT_LOG_DAYS, remove = false, now = Date.now() }: { after?: AttemptPlace | null; limit?: number; days?: number | null; remove?: boolean; now?: number } = {}) {
  requireLocalFleet(env);
  if (days === null) throw new ApiError(409, "How long attempt logs are kept is not decided (D20)");
  if (!Number.isInteger(days) || days < 1) throw new ApiError(422, "Attempt logs are kept for whole days");
  const { rows, next } = await endedAttempts(env, after, limit, { before: now - days * DAY_MS });
  const found = (await Promise.all(rows.map(row => env.BUCKET.head(attemptLogKey(env, row))))).filter(o => o !== null);
  if (remove && found.length) await env.BUCKET.delete(found.map(o => o.key));
  return { logs: found.length, bytes: found.reduce((n, o) => n + o.size, 0), removed: remove ? found.length : 0, next };
}

/**
 * One tenant's logs, counted from both sides: what the bucket holds against the
 * attempts the database knows. Exact when nothing is running.
 */
export async function countAttemptLogs(env: Env, tenantId: string) {
  requireLocalFleet(env);
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS},a.finished_ms FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id WHERE j.environment=? AND j.tenant_id=?`,
  ).bind(env.ENVIRONMENT, tenantId).all<Row & { finished_ms: number | null }>();
  const ended = new Map(results.map(row => [attemptLogKey(env, row), row.finished_ms !== null]));
  const count = { attempts: results.length, ended: [...ended.values()].filter(Boolean).length, logs: 0, bytes: 0, largest: 0, endedWithoutLog: 0, logsWithoutAttempt: 0 };
  let cursor: string | undefined, withLog = 0;
  do {
    const page = await env.BUCKET.list({ prefix: `${fleetRoot(env.ENVIRONMENT, tenantId)}/logs/`, cursor });
    for (const { key, size } of page.objects) {
      count.logs += 1; count.bytes += size; count.largest = Math.max(count.largest, size);
      if (!ended.has(key)) count.logsWithoutAttempt += 1;
      else if (ended.get(key)) withLog += 1;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { ...count, endedWithoutLog: count.ended - withLog };
}

/** Everything recorded for one request, found with IDs only. */
export async function traceRequest(env: Env, tenantId: string, requestId: string) {
  requireLocalFleet(env);
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS},a.outcome,a.failure FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id
      WHERE j.environment=? AND j.tenant_id=? AND j.request_id=? ORDER BY a.number`,
  ).bind(env.ENVIRONMENT, tenantId, requestId).all<Row & { outcome: string | null; failure: string | null }>();
  return Promise.all(results.map(async row => {
    const prefix = `${fleetRoot(env.ENVIRONMENT, row.tenant_id)}/attempts/${row.job_id}/${row.id}/`;
    const [log, files] = await Promise.all([env.BUCKET.get(attemptLogKey(env, row)), env.BUCKET.list({ prefix })]);
    return { jobId: row.job_id, attemptId: row.id, number: row.number, nodeId: row.node_id, outcome: row.outcome, failure: row.failure,
      transfers: files.objects.map(o => ({ name: o.key.slice(prefix.length).split("/")[0], bytes: o.size })), log: log && await log.json<Record<string, unknown>>() };
  }));
}
