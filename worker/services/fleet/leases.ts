import type { Env } from "../../env";
import { ApiError, notFound } from "../../lib/errors";
import { FRESHNESS_MS, requireLocalFleet, type FleetIdentity } from "./registry";

const LEASE_MS = 30_000;
const FIXTURE_GLOBAL_CAP = 20;
const pending = "status IN ('queued','leased')";
export const validCredential = "n.id = ? AND n.environment = ? AND n.credential_version = ? AND n.credential_digest = ? AND n.credential_expires_ms > ? AND n.desired_state <> 'revoked'";
const readyNode = `n.desired_state='active' AND n.last_seen_ms > ?
  AND (n.tenant_id IS NULL OR n.tenant_id=j.tenant_id)`;
const compatibleSlot = `json_extract(slot.value,'$.vramBytes') >= j.minimum_vram
  AND EXISTS (SELECT 1 FROM json_each(slot.value,'$.runtimeDigests') WHERE value=j.runtime_digest)
  AND EXISTS (SELECT 1 FROM json_each(slot.value,'$.recipeDigests') WHERE value=j.recipe_digest)`;
const freeNode = `NOT EXISTS (SELECT 1 FROM fleet_fixture_jobs busy
  WHERE busy.node_id=n.id AND busy.status='leased' AND busy.deadline_ms > ?)`;

export function credential(node: FleetIdentity, now: number) {
  return [node.id, node.environment, node.credential_version, node.credential_digest, now] as const;
}

export interface FixtureJob {
  id: string;
  pool: string;
  requestId: string;
  manifestSha256: string;
  recipeSha256: string;
  runtimeSha256: string;
  minimumVram: number;
  slots: number;
  maxAttempts: number;
}

/** The tenant argument comes from a trusted local fixture. There is no job admission HTTP route. */
export async function admitFixtureJob(env: Env, tenantId: string, job: FixtureJob, now = Date.now()) {
  requireLocalFleet(env);
  const result = await env.DB.prepare(
    `INSERT INTO fleet_fixture_jobs
      (id,environment,tenant_id,pool_id,request_id,manifest_digest,recipe_digest,runtime_digest,
       minimum_vram,slots_required,queued_ms,max_attempts)
     SELECT ?,environment,tenant_id,?,?,?,?,?,?,?,?,? FROM fleet_fixture_quotas q
      WHERE q.environment = ? AND q.tenant_id = ?
       AND (SELECT count(*) FROM fleet_fixture_jobs WHERE environment=q.environment AND tenant_id=q.tenant_id AND ${pending}) < q.pending_cap
       AND (SELECT count(*) FROM fleet_fixture_jobs WHERE environment=q.environment AND ${pending}) < ?`,
  ).bind(job.id, job.pool, job.requestId, job.manifestSha256, job.recipeSha256, job.runtimeSha256, job.minimumVram,
    job.slots, now, job.maxAttempts, env.ENVIRONMENT, tenantId, FIXTURE_GLOBAL_CAP).run();
  if (result.meta.changes !== 1) throw new ApiError(429, "Fleet fixture quota unavailable or exhausted");
}

interface LeaseRow {
  id: string;
  attempt_id: string;
  attempt_number: number;
  slot_id: string;
  deadline_ms: number;
  manifest_digest: string;
  recipe_digest: string;
  runtime_digest: string;
  request_id: string;
}

export async function claimFixtureLease(env: Env, node: FleetIdentity, now = Date.now()) {
  requireLocalFleet(env);
  const [,, active] = await env.DB.batch<LeaseRow>([
    // Recovery runs at poll time. Every edit also independently fences by expiry.
    env.DB.prepare(
      `UPDATE fleet_fixture_jobs
          SET status = CASE WHEN attempt_number >= max_attempts THEN 'exhausted' ELSE 'queued' END,
              deadline_ms = NULL,node_id = NULL,slot_id = NULL,finished_ms = ?
        WHERE environment = ? AND pool_id = ? AND status = 'leased'
          AND (deadline_ms <= ? OR EXISTS (
            SELECT 1 FROM fleet_nodes prior WHERE prior.id = node_id
             AND (prior.desired_state = 'revoked' OR prior.credential_expires_ms <= ?)))
          AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})`,
    ).bind(now, env.ENVIRONMENT, node.pool_id, now, now, ...credential(node, now)),
    // A candidate pairs the oldest compatible job with one free node/slot.
    env.DB.prepare(
      `WITH candidate AS MATERIALIZED (
         SELECT j.id AS job_id, json_extract(slot.value,'$.id') AS slot_id
           FROM fleet_nodes n JOIN fleet_pools p ON p.environment=n.environment AND p.id=n.pool_id
           JOIN fleet_fixture_jobs j ON j.environment=n.environment AND j.pool_id=n.pool_id
           JOIN json_each(n.slots) slot
          WHERE ${validCredential} AND ${readyNode}
            AND p.dispatch_enabled=1 AND j.status='queued' AND j.slots_required=1
            AND ${compatibleSlot} AND ${freeNode}
          ORDER BY j.queued_ms, j.id, slot_id LIMIT 1)
       UPDATE fleet_fixture_jobs
          SET status='leased',attempt_id=?,attempt_number=attempt_number+1,
              node_id=?,slot_id=(SELECT slot_id FROM candidate),leased_ms=?,deadline_ms=?,finished_ms=NULL
        WHERE id=(SELECT job_id FROM candidate) AND status='queued'`,
    ).bind(...credential(node, now), now - FRESHNESS_MS, now, crypto.randomUUID(), node.id, now, now + LEASE_MS),
    // Returning the same active assignment makes a lost claim reply replayable.
    env.DB.prepare(
      `SELECT j.id,j.attempt_id,j.attempt_number,j.slot_id,j.deadline_ms,j.manifest_digest,j.recipe_digest,j.runtime_digest,j.request_id
         FROM fleet_fixture_jobs j JOIN fleet_nodes n ON n.id=j.node_id
        WHERE ${validCredential} AND j.environment=n.environment AND j.status='leased' AND j.deadline_ms > ?`,
    ).bind(...credential(node, now), now),
  ]);
  const row = active.results[0];
  if (!row) return null;
  return { jobId: row.id, attemptId: row.attempt_id, attemptNumber: row.attempt_number, slotId: row.slot_id,
    leaseExpiresAt: new Date(row.deadline_ms).toISOString(), requestId: row.request_id, manifestSha256: row.manifest_digest,
    recipeSha256: row.recipe_digest, runtimeSha256: row.runtime_digest };
}

export async function renewFixtureLease(env: Env, node: FleetIdentity, jobId: string, attemptId: string, now = Date.now()) {
  requireLocalFleet(env);
  const expires = now + LEASE_MS;
  const updated = await env.DB.prepare(
    `UPDATE fleet_fixture_jobs SET deadline_ms=?
      WHERE id=? AND attempt_id=? AND node_id=? AND environment=? AND status='leased' AND deadline_ms>?
        AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})`,
  ).bind(expires, jobId, attemptId, node.id, env.ENVIRONMENT, now, ...credential(node, now)).run();
  if (updated.meta.changes !== 1) throw new ApiError(409, "Attempt is not current");
  return { leaseExpiresAt: new Date(expires).toISOString() };
}

export async function completeFixtureLease(env: Env, node: FleetIdentity, jobId: string, attemptId: string, digest: string, now = Date.now()) {
  requireLocalFleet(env);
  const [ , completion] = await env.DB.batch<{ result_digest: string }>([
    env.DB.prepare(
      `UPDATE fleet_fixture_jobs SET status='succeeded',result_digest=?,finished_ms=?
       WHERE id=? AND attempt_id=? AND node_id=? AND environment=? AND status='leased' AND deadline_ms>?
         AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})`,
    ).bind(digest, now, jobId, attemptId, node.id, env.ENVIRONMENT, now, ...credential(node, now)),
    env.DB.prepare(
      `SELECT result_digest FROM fleet_fixture_jobs
       WHERE id=? AND attempt_id=? AND node_id=? AND environment=? AND status='succeeded'
         AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})`,
    ).bind(jobId, attemptId, node.id, env.ENVIRONMENT, ...credential(node, now)),
  ]);
  if (completion.results[0]?.result_digest !== digest) throw new ApiError(409, "Attempt is not current");
  return { jobId, attemptId, resultSha256: digest };
}

/** Trusted fixture-only owner cancellation; unknown and foreign jobs share the same response. */
export async function cancelFixtureJob(env: Env, tenantId: string, jobId: string, now = Date.now()) {
  requireLocalFleet(env);
  const result = await env.DB.prepare(
    `UPDATE fleet_fixture_jobs SET status='cancelled',finished_ms=?
      WHERE environment=? AND tenant_id=? AND id=? AND ${pending}`,
  ).bind(now, env.ENVIRONMENT, tenantId, jobId).run();
  // Cancelling a leased job also closes its attempt in a trigger, which D1 counts.
  if (!result.meta.changes) throw notFound();
}

export async function fixtureQueueSummary(env: Env, now = Date.now()) {
  requireLocalFleet(env);
  const row = await env.DB.prepare(
    `WITH queued AS MATERIALIZED (
       SELECT j.*, p.dispatch_enabled FROM fleet_fixture_jobs j
       JOIN fleet_pools p ON p.environment=j.environment AND p.id=j.pool_id
       WHERE j.environment=? AND j.status='queued'
     ), capacity AS MATERIALIZED (
       SELECT j.id, (${compatibleSlot}) AS compatible, (${freeNode}) AS free
       FROM queued j
       JOIN fleet_nodes n ON n.environment=j.environment AND n.pool_id=j.pool_id
       LEFT JOIN json_each(n.slots) slot ON true
       WHERE j.slots_required=1 AND j.dispatch_enabled=1
         AND ${readyNode} AND n.credential_expires_ms > ?
     ), classified AS (
       SELECT j.queued_ms, CASE
         WHEN j.slots_required > 1 THEN 'multipleSlotsRequired'
         WHEN j.dispatch_enabled=0 THEN 'poolPaused'
         WHEN NOT EXISTS (SELECT 1 FROM capacity c WHERE c.id=j.id) THEN 'noReadyNode'
         WHEN NOT EXISTS (SELECT 1 FROM capacity c WHERE c.id=j.id AND c.compatible) THEN 'noCompatibleGpu'
         WHEN NOT EXISTS (SELECT 1 FROM capacity c WHERE c.id=j.id AND c.compatible AND c.free) THEN 'compatibleNodesBusy'
         ELSE 'ready'
       END AS reason FROM queued j
     )
     SELECT count(*) AS queued, min(queued_ms) AS oldest,
       count(CASE WHEN reason='multipleSlotsRequired' THEN 1 END) AS multipleSlotsRequired,
       count(CASE WHEN reason='poolPaused' THEN 1 END) AS poolPaused,
       count(CASE WHEN reason='noReadyNode' THEN 1 END) AS noReadyNode,
       count(CASE WHEN reason='noCompatibleGpu' THEN 1 END) AS noCompatibleGpu,
       count(CASE WHEN reason='compatibleNodesBusy' THEN 1 END) AS compatibleNodesBusy,
       count(CASE WHEN reason='ready' THEN 1 END) AS ready
     FROM classified`,
  ).bind(env.ENVIRONMENT, now, now - FRESHNESS_MS, now).first<{
    queued: number; oldest: number | null; multipleSlotsRequired: number;
    poolPaused: number; noReadyNode: number; noCompatibleGpu: number; compatibleNodesBusy: number; ready: number;
  }>();
  if (!row) throw new ApiError(503, "Fleet fixture queue unavailable");
  return {
    scope: "local-fixture",
    queued: row.queued,
    oldestWaitMs: row.oldest === null ? null : Math.max(0, now - row.oldest),
    multipleSlotsRequired: row.multipleSlotsRequired,
    waitingReasons: {
      poolPaused: row.poolPaused, noReadyNode: row.noReadyNode,
      noCompatibleGpu: row.noCompatibleGpu, compatibleNodesBusy: row.compatibleNodesBusy,
    },
    ready: row.ready,
  };
}
