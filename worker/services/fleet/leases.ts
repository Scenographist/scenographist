import type { Env } from "../../env";
import { ApiError, notFound } from "../../lib/errors";
import type { FleetDeviceClass } from "../../../shared/fleet";
import { failingNode } from "./health";
import { fewestNodesFirst, givesUp, rebalanceFrom } from "./fairness";
import { FRESHNESS_MS, requireLocalFleet, validRelease, type FleetIdentity } from "./registry";

const LEASE_MS = 30_000;
const FIXTURE_GLOBAL_CAP = 20;
const pending = "status IN ('queued','leased')";
export const validCredential = "n.id = ? AND n.environment = ? AND n.credential_version = ? AND n.credential_digest = ? AND n.credential_expires_ms > ? AND n.desired_state <> 'revoked' AND " + validRelease;
/** The first retry is immediate; later ones wait, so a job that always fails does not occupy a node in a loop. */
export const RETRY_DELAY = "CASE attempt_number - attempt_base WHEN 1 THEN 0 WHEN 2 THEN 15000 ELSE 60000 END";
/** The time an attempt may spend moving its files, on top of its own run time. */
export const TRANSFER_MS = 300_000;
const readyNode = `n.desired_state='active' AND n.last_seen_ms > ?
  AND (n.tenant_id IS NULL OR n.tenant_id=j.tenant_id) AND NOT ${failingNode}`;
/** For a row of fleet_fixture_jobs named `job`. */
export const approvedRelease = (job: string) => `EXISTS (SELECT 1 FROM fleet_releases r
  WHERE r.environment=${job}.environment AND r.digest=${job}.runtime_digest AND r.state='approved')`;
const attemptsLeft = "attempt_number - attempt_base < max_attempts";
/** A CPU recipe may run on any node that offers it. GPU work needs exactly its own class. A node runs only the bundle it enrolled with, whatever else it reports. */
const compatibleSlot = `j.runtime_digest=n.release_digest AND json_extract(slot.value,'$.vramBytes') >= j.minimum_vram
  AND (j.device_class='cpu' OR json_extract(slot.value,'$.deviceClass')=j.device_class)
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
  /** Defaults to "gpu", which never lands on a CPU or simulated slot. */
  deviceClass?: FleetDeviceClass;
  /** Run time of one attempt, without transfers. */
  wallClockMs?: number;
  /** It has a stored assignment, so a bare digest cannot finish it. */
  hasAssignment?: boolean;
}

/**
 * Device time a tenant has used or could still use: what finished attempts
 * took, plus the full limit for every attempt a pending job may still make.
 */
const committedMs = `(
  (SELECT coalesce(sum(a.finished_ms - a.started_ms),0) FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs b ON b.id=a.job_id
    WHERE b.environment=q.environment AND b.tenant_id=q.tenant_id AND a.finished_ms IS NOT NULL)
  + (SELECT coalesce(sum(b.attempt_limit_ms * b.slots_required * (b.max_attempts - (b.attempt_number - b.attempt_base) + (b.status='leased'))),0)
      FROM fleet_fixture_jobs b WHERE b.environment=q.environment AND b.tenant_id=q.tenant_id AND b.status IN ('queued','leased')))`;
/** Places kept for tenants with nothing pending, at most half of all, so that a full queue still takes everyone's first job. */
const reserved = `(CASE WHEN EXISTS (SELECT 1 FROM fleet_fixture_jobs WHERE environment=q.environment AND tenant_id=q.tenant_id AND ${pending}) THEN
  min(${FIXTURE_GLOBAL_CAP / 2}, (SELECT count(*) FROM fleet_fixture_quotas idle WHERE idle.environment=q.environment AND idle.tenant_id<>q.tenant_id AND idle.pending_cap>0
    AND NOT EXISTS (SELECT 1 FROM fleet_fixture_jobs WHERE environment=idle.environment AND tenant_id=idle.tenant_id AND ${pending}))) ELSE 0 END)`;
/** Room for one more pending job in the tenant's cap, the fixture's cap and the tenant's device time. `more` is the SQL for the device time it adds. */
export const pendingRoom = (more: string) => `(SELECT count(*) FROM fleet_fixture_jobs WHERE environment=q.environment AND tenant_id=q.tenant_id AND ${pending}) < q.pending_cap
       AND (SELECT count(*) FROM fleet_fixture_jobs WHERE environment=q.environment AND ${pending}) + ${reserved} < ${FIXTURE_GLOBAL_CAP}
       AND ${committedMs} + ${more} <= q.compute_cap_ms`;

const noRoom = () => new ApiError(429, "Fleet fixture quota unavailable or exhausted");
function terms(job: FixtureJob) {
  const device = job.deviceClass ?? "gpu", limitMs = (job.wallClockMs ?? 600_000) + TRANSFER_MS;
  if (device === "cpu" && job.minimumVram) throw new ApiError(422, "CPU work cannot ask for GPU memory");
  return { device, limitMs, committedMs: limitMs * job.slots * job.maxAttempts };
}

/**
 * The tenant argument comes from a trusted local fixture. There is no job
 * admission HTTP route. Repeating a request admits nothing new.
 */
export async function admitFixtureJob(env: Env, tenantId: string, job: FixtureJob, now = Date.now()) {
  requireLocalFleet(env);
  const { device, limitMs, committedMs } = terms(job);
  // A lease that ended while nobody asked for work must not hold the tenant's last place.
  const [, result] = await env.DB.batch([recoverLeases(env, now), env.DB.prepare(
    `INSERT INTO fleet_fixture_jobs
      (id,environment,tenant_id,pool_id,request_id,manifest_digest,recipe_digest,runtime_digest,
       minimum_vram,slots_required,queued_ms,max_attempts,device_class,attempt_limit_ms,has_assignment)
     SELECT ?,environment,tenant_id,?,?,?,?,?,?,?,?,?,?,?,? FROM fleet_fixture_quotas q
      WHERE q.environment = ? AND q.tenant_id = ?
       AND ${pendingRoom("?")}
     ON CONFLICT DO NOTHING`,
  ).bind(job.id, job.pool, job.requestId, job.manifestSha256, job.recipeSha256, job.runtimeSha256, job.minimumVram,
    job.slots, now, job.maxAttempts, device, limitMs, job.hasAssignment ? 1 : 0, env.ENVIRONMENT, tenantId, committedMs)]);
  if (result.meta.changes === 1) return;
  if (!await alreadyAdmitted(env, tenantId, job)) throw noRoom();
}
/** Whether this very request is a job already. Throws when its IDs belong to other work. */
async function alreadyAdmitted(env: Env, tenantId: string, job: FixtureJob) {
  const { device, limitMs } = terms(job);
  const taken = await env.DB.prepare(
    `SELECT (id=? AND environment=? AND tenant_id=? AND request_id=? AND pool_id=? AND manifest_digest=? AND recipe_digest=? AND runtime_digest=?
        AND minimum_vram=? AND slots_required=? AND max_attempts=? AND device_class=? AND attempt_limit_ms=?) AS same
       FROM fleet_fixture_jobs WHERE id=? OR (environment=? AND tenant_id=? AND request_id=?)`,
  ).bind(job.id, env.ENVIRONMENT, tenantId, job.requestId, job.pool, job.manifestSha256, job.recipeSha256, job.runtimeSha256,
    job.minimumVram, job.slots, job.maxAttempts, device, limitMs, job.id, env.ENVIRONMENT, tenantId, job.requestId).all<{ same: number }>();
  if (!taken.results.every(row => row.same)) throw new ApiError(409, "This request was already used for other work");
  return taken.results.length > 0;
}

/**
 * Refuses, before anything is stored, a request that admission would refuse now. True when it is a job already.
 * Admission decides again: this only keeps refused requests from leaving files.
 */
export async function checkAdmission(env: Env, tenantId: string, job: FixtureJob, now = Date.now()) {
  if (await alreadyAdmitted(env, tenantId, job)) return true;
  const [, room] = await env.DB.batch([recoverLeases(env, now), env.DB.prepare(`SELECT 1 FROM fleet_fixture_quotas q WHERE q.environment=? AND q.tenant_id=? AND ${pendingRoom("?")}`)
    .bind(env.ENVIRONMENT, tenantId, terms(job).committedMs)]);
  if (!room.results.length) throw noRoom();
  return false;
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
  device_class: FleetDeviceClass;
}

/**
 * Queues again, or gives up, every job whose lease, bundle or node is no longer good.
 * The attempt ended with its lease, not when a poll noticed, so the tenant pays for no more than that.
 */
export function recoverLeases(env: Env, now: number, node?: FleetIdentity) {
  return env.DB.prepare(
    `UPDATE fleet_fixture_jobs
        SET status = CASE WHEN ${attemptsLeft} THEN 'queued' ELSE 'exhausted' END,
            not_before_ms = min(?, deadline_ms) + ${RETRY_DELAY},
            deadline_ms = NULL,node_id = NULL,slot_id = NULL,finished_ms = min(?, deadline_ms)
      WHERE environment = ? AND status = 'leased'
        AND (deadline_ms <= ? OR NOT ${approvedRelease("fleet_fixture_jobs")} OR EXISTS (
          SELECT 1 FROM fleet_nodes prior WHERE prior.id = node_id
           AND (prior.desired_state = 'revoked' OR prior.credential_expires_ms <= ? OR NOT ${validRelease.replaceAll("n.", "prior.")})))
        ${node ? `AND pool_id = ? AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})` : ""}`,
  ).bind(now, now, env.ENVIRONMENT, now, now, ...(node ? [node.pool_id, ...credential(node, now)] : []));
}

export async function claimFixtureLease(env: Env, node: FleetIdentity, now = Date.now()) {
  requireLocalFleet(env);
  const share = rebalanceFrom(env);
  const results = await env.DB.batch<LeaseRow>([
    // Recovery runs at poll time. Every edit also independently fences by expiry.
    recoverLeases(env, now, node),
    // Before asking for more work: the node may be needed for a tenant that has none.
    ...(share ? [env.DB.prepare(
      `UPDATE fleet_nodes AS n SET desired_state='revoked',replacement_due_ms=? WHERE ${validCredential}
         AND ${givesUp({ compatibleSlot, approved: approvedRelease("j"), failingNode, validRelease, freshAfter: now - FRESHNESS_MS, now }, share)}`,
    ).bind(now + share.replaceMs, ...credential(node, now))] : []),
    // A candidate pairs the oldest compatible job with one free node/slot.
    env.DB.prepare(
      `WITH candidate AS MATERIALIZED (
         SELECT j.id AS job_id, json_extract(slot.value,'$.id') AS slot_id
           FROM fleet_nodes n JOIN fleet_pools p ON p.environment=n.environment AND p.id=n.pool_id
           JOIN fleet_fixture_jobs j ON j.environment=n.environment AND j.pool_id=n.pool_id
           JOIN json_each(n.slots) slot
          WHERE ${validCredential} AND ${readyNode}
            AND p.dispatch_enabled=1 AND j.status='queued' AND j.slots_required=1
            AND j.not_before_ms <= ? AND ${approvedRelease("j")}
            AND ${compatibleSlot} AND ${freeNode}
          ORDER BY ${fewestNodesFirst(now - FRESHNESS_MS)}, j.queued_ms, j.id, slot_id LIMIT 1)
       UPDATE fleet_fixture_jobs
          SET status='leased',attempt_id=?,attempt_number=attempt_number+1,
              node_id=?,slot_id=(SELECT slot_id FROM candidate),leased_ms=?,deadline_ms=?,finished_ms=NULL
        WHERE id=(SELECT job_id FROM candidate) AND status='queued'`,
    ).bind(...credential(node, now), now - FRESHNESS_MS, now, now, crypto.randomUUID(), node.id, now, now + LEASE_MS),
    // Returning the same active assignment makes a lost claim reply replayable.
    env.DB.prepare(
      `SELECT j.id,j.attempt_id,j.attempt_number,j.slot_id,j.deadline_ms,j.manifest_digest,j.recipe_digest,j.runtime_digest,j.request_id,j.device_class
         FROM fleet_fixture_jobs j JOIN fleet_nodes n ON n.id=j.node_id
        WHERE ${validCredential} AND j.environment=n.environment AND j.status='leased' AND j.deadline_ms > ?`,
    ).bind(...credential(node, now), now),
  ]);
  const row = results.at(-1)!.results[0];
  if (!row) return null;
  return { jobId: row.id, attemptId: row.attempt_id, attemptNumber: row.attempt_number, slotId: row.slot_id,
    leaseExpiresAt: new Date(row.deadline_ms).toISOString(), requestId: row.request_id, manifestSha256: row.manifest_digest,
    recipeSha256: row.recipe_digest, runtimeSha256: row.runtime_digest, device: row.device_class };
}

/** A lease never runs past its attempt's own limit, however often a node renews it. */
export async function renewFixtureLease(env: Env, node: FleetIdentity, jobId: string, attemptId: string, now = Date.now()) {
  requireLocalFleet(env);
  const updated = await env.DB.prepare(
    `UPDATE fleet_fixture_jobs SET deadline_ms=max(deadline_ms, min(?, leased_ms + attempt_limit_ms))
      WHERE id=? AND attempt_id=? AND node_id=? AND environment=? AND status='leased' AND deadline_ms>?
        AND ${approvedRelease("fleet_fixture_jobs")}
        AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})
      RETURNING deadline_ms`,
  ).bind(now + LEASE_MS, jobId, attemptId, node.id, env.ENVIRONMENT, now, ...credential(node, now)).first<{ deadline_ms: number }>();
  if (!updated) throw new ApiError(409, "Attempt is not current");
  return { leaseExpiresAt: new Date(updated.deadline_ms).toISOString() };
}

export async function completeFixtureLease(env: Env, node: FleetIdentity, jobId: string, attemptId: string, digest: string, now = Date.now(), receipt: string | null = null) {
  requireLocalFleet(env);
  const [ , completion] = await env.DB.batch<{ result_digest: string }>([
    env.DB.prepare(
      `UPDATE fleet_fixture_jobs SET status='succeeded',result_digest=?,finished_ms=?
       WHERE id=? AND attempt_id=? AND node_id=? AND environment=? AND status='leased' AND deadline_ms>?
         AND ${approvedRelease("fleet_fixture_jobs")}
         AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})`,
    ).bind(digest, now, jobId, attemptId, node.id, env.ENVIRONMENT, now, ...credential(node, now)),
    env.DB.prepare(
      `SELECT result_digest FROM fleet_fixture_jobs
       WHERE id=? AND attempt_id=? AND node_id=? AND environment=? AND status='succeeded'
         AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})`,
    ).bind(jobId, attemptId, node.id, env.ENVIRONMENT, ...credential(node, now)),
    // In the same change, so that no accepted result is without its receipt.
    env.DB.prepare(`UPDATE fleet_fixture_attempts SET receipt=? WHERE id=? AND receipt IS NULL
       AND EXISTS (SELECT 1 FROM fleet_fixture_jobs WHERE id=? AND attempt_id=? AND node_id=? AND status='succeeded' AND result_digest=?)`)
      .bind(receipt, attemptId, jobId, attemptId, node.id, digest),
  ]);
  if (completion.results[0]?.result_digest !== digest) throw new ApiError(409, "Attempt is not current");
  return { jobId, attemptId, resultSha256: digest };
}

/** Trusted fixture-only owner cancellation; unknown and foreign jobs share the same response. */
export async function cancelFixtureJob(env: Env, tenantId: string, jobId: string, now = Date.now()) {
  requireLocalFleet(env);
  const result = await env.DB.prepare(
    `UPDATE fleet_fixture_jobs SET status='cancelled',finished_ms=min(?, coalesce(deadline_ms, 9e15))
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
       SELECT j.queued_ms, j.tenant_id, CASE
         WHEN j.slots_required > 1 THEN 'multipleSlotsRequired'
         WHEN j.dispatch_enabled=0 THEN 'poolPaused'
         WHEN NOT ${approvedRelease("j")} THEN 'releaseNotApproved'
         WHEN j.not_before_ms > ? THEN 'waitingToRetry'
         WHEN NOT EXISTS (SELECT 1 FROM capacity c WHERE c.id=j.id) THEN 'noReadyNode'
         WHEN NOT EXISTS (SELECT 1 FROM capacity c WHERE c.id=j.id AND c.compatible) THEN 'noCompatibleGpu'
         WHEN NOT EXISTS (SELECT 1 FROM capacity c WHERE c.id=j.id AND c.compatible AND c.free) THEN 'compatibleNodesBusy'
         ELSE 'ready'
       END AS reason FROM queued j
     )
     SELECT count(*) AS queued, min(queued_ms) AS oldest,
       count(CASE WHEN reason='multipleSlotsRequired' THEN 1 END) AS multipleSlotsRequired,
       count(CASE WHEN reason='poolPaused' THEN 1 END) AS poolPaused,
       count(CASE WHEN reason='releaseNotApproved' THEN 1 END) AS releaseNotApproved,
       count(CASE WHEN reason='waitingToRetry' THEN 1 END) AS waitingToRetry,
       (SELECT count(*) FROM fleet_fixture_jobs WHERE environment=? AND status='exhausted') AS deadLettered,
       count(CASE WHEN reason='noReadyNode' THEN 1 END) AS noReadyNode,
       count(CASE WHEN reason='noCompatibleGpu' THEN 1 END) AS noCompatibleGpu,
       count(CASE WHEN reason='compatibleNodesBusy' THEN 1 END) AS compatibleNodesBusy,
       count(CASE WHEN reason='ready' THEN 1 END) AS ready,
       count(DISTINCT CASE WHEN reason='noReadyNode' THEN tenant_id END) AS tenantsWithoutNode
     FROM classified`,
  ).bind(env.ENVIRONMENT, now, now - FRESHNESS_MS, now, now, env.ENVIRONMENT).first<{
    queued: number; oldest: number | null; multipleSlotsRequired: number;
    releaseNotApproved: number; waitingToRetry: number; deadLettered: number;
    poolPaused: number; noReadyNode: number; noCompatibleGpu: number; compatibleNodesBusy: number; ready: number; tenantsWithoutNode: number;
  }>();
  if (!row) throw new ApiError(503, "Fleet fixture queue unavailable");
  return {
    scope: "local-fixture",
    queued: row.queued,
    oldestWaitMs: row.oldest === null ? null : Math.max(0, now - row.oldest),
    multipleSlotsRequired: row.multipleSlotsRequired,
    waitingReasons: {
      poolPaused: row.poolPaused, releaseNotApproved: row.releaseNotApproved, waitingToRetry: row.waitingToRetry, noReadyNode: row.noReadyNode,
      noCompatibleGpu: row.noCompatibleGpu, compatibleNodesBusy: row.compatibleNodesBusy,
    },
    ready: row.ready,
    /** Tenants with work that no working node may take. Every node serves another tenant, or none works. */
    tenantsWithoutNode: row.tenantsWithoutNode,
    /** Jobs that used every attempt. They wait for an operator. */
    deadLettered: row.deadLettered,
  };
}
