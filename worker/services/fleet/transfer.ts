/**
 * Inputs, outputs and results of one leased attempt (#381, #388, #391), for the
 * local fleet fixture only.
 *
 * Every read and write starts from the caller's live lease: the job, its
 * tenant and its assignment come from that row, never from the request.
 * Uploads are keyed by attempt and digest, so neither a late nor a replaced
 * upload can change a result that was accepted.
 */
import type { z } from "zod";
import type { Env } from "../../env";
import { ApiError, notFound } from "../../lib/errors";
import {
  FLEET_EVIDENCE, fleetAssignmentSchema, fleetRecipeDigest, sha256Hex, verifyFleetReceipt,
  type FleetAssignment, type FleetFailure, type FleetReceipt, type FleetResult, type fleetProgressSchema,
} from "../../../shared/fleet";
import { admitFixtureJob, approvedRelease, checkAdmission, completeFixtureLease, credential, RETRY_DELAY, validCredential, type FixtureJob } from "./leases";
import { requireLocalFleet, type FleetIdentity } from "./registry";
import { recordUsage, settleUsage } from "../usage";
import type { UsageReport } from "../../../shared/usage";
import { fleetRoot } from "../../lib/storage-keys";

const tenantRoot = (env: Env, tenant: string) => fleetRoot(env.ENVIRONMENT, tenant);
const blobKey = (env: Env, tenant: string, digest: string) => `${tenantRoot(env, tenant)}/inputs/${digest}`;
/** Everything one attempt sent, its result record included. */
export const attemptRoot = (env: Env, a: { tenant_id: string; job_id: string; attempt_id: string }) => `${tenantRoot(env, a.tenant_id)}/attempts/${a.job_id}/${a.attempt_id}/`;
const attemptKey = (env: Env, a: { tenant_id: string; job_id: string; attempt_id: string }, name: string, digest: string) =>
  `${attemptRoot(env, a)}${name}/${digest}`;
const notCurrent = () => new ApiError(409, "Attempt is not current");

interface Attempt {
  job_id: string;
  attempt_id: string;
  tenant_id: string;
  manifest_digest: string;
  runtime_digest: string;
  receipt_key: string | null;
  deadline_ms: number | null;
  /** 1 while this attempt holds the lease and its bundle is still approved. */
  live: number;
  /** 1 once this attempt's result was accepted. */
  accepted: number;
  /** 1 for a job with a stored assignment, even if that file is lost. */
  has_assignment: number;
}

/** This node's own attempt, or 409. Another node's and an unknown attempt look the same. */
async function ownAttempt(env: Env, node: FleetIdentity, jobId: string, attemptId: string, now: number) {
  requireLocalFleet(env);
  const row = await env.DB.prepare(
    `SELECT j.id AS job_id, a.id AS attempt_id, j.tenant_id, j.manifest_digest, j.runtime_digest, n.receipt_key, j.deadline_ms, j.has_assignment,
            (j.status='leased' AND j.attempt_id=a.id AND j.node_id=n.id AND j.deadline_ms > ? AND ${approvedRelease("j")}) AS live,
            (j.status='succeeded' AND j.attempt_id=a.id) AS accepted
       FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id JOIN fleet_nodes n ON n.id=a.node_id
      WHERE a.id=? AND j.id=? AND j.environment=n.environment AND ${validCredential}`,
  ).bind(now, attemptId, jobId, ...credential(node, now)).first<Attempt>();
  if (!row) throw notCurrent();
  return row;
}
async function liveAttempt(env: Env, node: FleetIdentity, jobId: string, attemptId: string, now: number) {
  const attempt = await ownAttempt(env, node, jobId, attemptId, now);
  if (!attempt.live) throw notCurrent();
  return attempt;
}
/** Null for a lease-only fixture job, which has no stored assignment. */
async function assignmentOf(env: Env, attempt: Attempt) {
  const stored = await env.BUCKET.get(blobKey(env, attempt.tenant_id, attempt.manifest_digest));
  if (!stored) return null;
  const text = await stored.text();
  return { text, assignment: fleetAssignmentSchema.parse(JSON.parse(text)) };
}

export async function readAssignment(env: Env, node: FleetIdentity, jobId: string, attemptId: string, now = Date.now()) {
  const attempt = await liveAttempt(env, node, jobId, attemptId, now);
  const found = await assignmentOf(env, attempt);
  if (!found) throw notFound();
  return { text: found.text, leaseExpiresAt: new Date(attempt.deadline_ms!).toISOString() };
}

export async function readInput(env: Env, node: FleetIdentity, jobId: string, attemptId: string, name: string, now = Date.now()) {
  const attempt = await liveAttempt(env, node, jobId, attemptId, now);
  const input = (await assignmentOf(env, attempt))?.assignment.inputs.find(item => item.name === name);
  const object = input && await env.BUCKET.get(blobKey(env, attempt.tenant_id, input.sha256));
  if (!object) throw notFound();
  return object;
}

export async function storeOutput(
  env: Env, node: FleetIdentity, jobId: string, attemptId: string, name: string,
  upload: { body: ReadableStream | null; bytes: number; sha256: string }, clock = Date.now,
) {
  const attempt = await liveAttempt(env, node, jobId, attemptId, clock());
  const output = (await assignmentOf(env, attempt))?.assignment.outputs.find(item => item.name === name);
  if (!output) throw notFound();
  if (!upload.body || !Number.isSafeInteger(upload.bytes) || upload.bytes < 1) throw new ApiError(411, "Upload needs a length");
  if (upload.bytes > output.maxBytes) throw new ApiError(413, "Output is larger than its limit");
  // One file per output, so an attempt cannot store more than its limits. The same file may be sent again.
  const first = await env.DB.prepare(`UPDATE fleet_fixture_attempts SET uploads=json_set(uploads,'$."' || ?1 || '"',?2)
      WHERE id=?3 AND coalesce(json_extract(uploads,'$."' || ?1 || '"'),?2)=?2`).bind(name, upload.sha256, attemptId).run();
  if (!first.meta.changes) throw new ApiError(409, "Another file was already sent for this output");
  const key = attemptKey(env, attempt, name, upload.sha256);
  let stored: R2Object | null;
  try {
    // R2 refuses the write when the bytes do not match the digest.
    stored = await env.BUCKET.put(key, upload.body,
      { sha256: upload.sha256, httpMetadata: { contentType: output.mediaType } });
  } catch { throw new ApiError(422, "Output does not match its digest"); }
  if (stored?.size !== upload.bytes) throw new ApiError(422, "Output does not match its length");
  try { await liveAttempt(env, node, jobId, attemptId, clock()); } catch (error) { await dropRefused(env, attemptId, key); throw error; }
}
/**
 * Deletes a file that arrived too late, unless its attempt was accepted: a repeated upload has the key of the accepted file.
 * An attempt that has not ended in the database may still be accepted, so its file waits for expireAttemptFiles.
 */
async function dropRefused(env: Env, attemptId: string, key: string) {
  if (await env.DB.prepare("SELECT 1 FROM fleet_fixture_attempts WHERE id=? AND finished_ms IS NOT NULL AND outcome<>'succeeded'").bind(attemptId).first()) await env.BUCKET.delete(key);
}

/**
 * Accepts one result for the job. A success is checked against the assignment
 * and the stored bytes first; the lease then decides, in one statement,
 * whether this attempt may still finish. Repeating the same result succeeds.
 */
export async function finishAttempt(env: Env, node: FleetIdentity, jobId: string, attemptId: string, signed: FleetResult & { signature?: string }, now?: number) {
  const clock = () => now ?? Date.now(), attempt = await ownAttempt(env, node, jobId, attemptId, clock()), { signature, ...result } = signed;
  if (!attempt.receipt_key) return settleAttempt(env, node, attempt, result, null, clock);
  const receipt: FleetReceipt = { schema: "scenographist.fleet-receipt/v1", nodeId: node.id, jobId, attemptId,
    assignmentSha256: attempt.manifest_digest, runtimeSha256: attempt.runtime_digest, result };
  if (!signature || !await verifyFleetReceipt(receipt, attempt.receipt_key, signature)) throw new ApiError(422, "Result is not signed by this node");
  if (result.usage) await checkUsage(env, attemptId, result.usage, clock());
  // Only an accepted result keeps its receipt.
  const settled = await settleAttempt(env, node, attempt, result, JSON.stringify({ receipt, publicKey: attempt.receipt_key, signature }), clock);
  // Stored only now, so an attempt that was not accepted is never charged for. A repeated result stores it if this was cut short.
  if (result.usage) await recordUsage(env.DB, { userId: attempt.tenant_id, jobId, attemptId, reportedBy: `node:${node.id}`,
    outcome: result.status === "succeeded" ? "completed" : result.status }, result.usage);
  const ended = await env.DB.prepare("SELECT status FROM fleet_fixture_jobs WHERE id=?").bind(jobId).first<string>("status");
  if (ended === "succeeded" || ended === "exhausted")
    await settleUsage(env.DB, attempt.tenant_id, jobId, ended === "succeeded" ? "completed" : "failed");
  return settled;
}

/** A signature shows which node answered, not that it counted well: it cannot claim more time than it held the job. */
async function checkUsage(env: Env, attemptId: string, usage: UsageReport, now: number) {
  const held = await env.DB.prepare("SELECT coalesce(finished_ms, ?) - started_ms AS ms FROM fleet_fixture_attempts WHERE id=?").bind(now, attemptId).first<number>("ms");
  const gpu = usage.meters.find(m => m.unit === "gpu-millisecond")?.quantity ?? 0;
  if (Math.max(gpu, usage.endedMs - usage.startedMs) > (held ?? 0)) throw new ApiError(422, "Usage is longer than the attempt");
}

/** First bytes of each binary kind; null matches any byte (a WAV file holds its length there). */
const SIGNATURES = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/x-exr": [0x76, 0x2f, 0x31, 0x01],
  "audio/wav": [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x41, 0x56, 0x45],
} as const;
/** A first look before release: the bytes must at least be the assigned kind of file. It does not decode them or scan for malware. */
async function looksLike(env: Env, key: string, mediaType: FleetAssignment["outputs"][number]["mediaType"]) {
  if (mediaType !== "application/json") {
    const expected = SIGNATURES[mediaType];
    const start = await env.BUCKET.get(key, { range: { offset: 0, length: expected.length } });
    const bytes = start && new Uint8Array(await start.arrayBuffer());
    return !!bytes && expected.every((value, i) => value === null ? i < bytes.length : bytes[i] === value);
  }
  const object = await env.BUCKET.get(key);
  return !!object && await object.json().then(() => true, () => false);
}

async function settleAttempt(env: Env, node: FleetIdentity, attempt: Attempt, result: FleetResult, receipt: string | null, clock: () => number) {
  const { job_id: jobId, attempt_id: attemptId } = attempt;
  if (result.status !== "succeeded") return releaseAttempt(env, node, attempt, result.status,
    // Without a reason, a job its owner cancelled and one the node handed back would look the same.
    result.failure ?? (result.status === "cancelled" ? "cancelled" : null), receipt, clock());
  if (!attempt.live && !attempt.accepted) throw notCurrent();
  const assignment = (await assignmentOf(env, attempt))?.assignment;
  if (!assignment) throw notFound();
  const outputs = assignment.outputs.map(output => result.outputs.find(item => item.name === output.name));
  if (result.outputs.length !== outputs.length || outputs.some(item => !item)) throw new ApiError(422, "Result does not list the assigned outputs");
  for (const output of outputs) {
    const head = await env.BUCKET.head(attemptKey(env, attempt, output!.name, output!.sha256));
    if (head?.size !== output!.bytes) throw new ApiError(422, "An output was not uploaded");
    const { mediaType } = assignment.outputs.find(item => item.name === output!.name)!;
    if (!await looksLike(env, attemptKey(env, attempt, output!.name, output!.sha256), mediaType)) throw new ApiError(422, "An output is not the type it was assigned");
  }
  const record = JSON.stringify({
    schema: "scenographist.fleet-result/v1", jobId, attemptId, assignmentSha256: attempt.manifest_digest,
    device: assignment.device, evidence: FLEET_EVIDENCE[assignment.device],
    outputs: outputs.map(item => ({ name: item!.name, bytes: item!.bytes, sha256: item!.sha256 })),
  });
  const digest = await sha256Hex(record);
  await env.BUCKET.put(attemptKey(env, attempt, "result", digest), record, { sha256: digest, httpMetadata: { contentType: "application/json" } });
  // The checks took time. What counts is whether the lease still runs now.
  try { return await completeFixtureLease(env, node, jobId, attemptId, digest, clock(), receipt); } catch (error) { await dropRefused(env, attemptId, attemptKey(env, attempt, "result", digest)); throw error; }
}

/** The latest step a running attempt reported. A repeated or late report changes nothing. */
export async function recordProgress(env: Env, node: FleetIdentity, jobId: string, attemptId: string,
  progress: z.infer<typeof fleetProgressSchema>, now = Date.now()) {
  await liveAttempt(env, node, jobId, attemptId, now);
  await env.DB.prepare("UPDATE fleet_fixture_attempts SET progress_sequence=?,progress_phase=? WHERE id=? AND progress_sequence<? AND finished_ms IS NULL")
    .bind(progress.sequence, progress.checkpoint, attemptId, progress.sequence).run();
}

/** Gives the job back at once, instead of holding it until the lease runs out. */
async function releaseAttempt(env: Env, node: FleetIdentity, attempt: Attempt, outcome: "failed" | "cancelled", failure: FleetFailure | null, receipt: string | null, now: number) {
  const [released, recorded] = await env.DB.batch<{ outcome: string; failure: string | null }>([
    env.DB.prepare(
      `UPDATE fleet_fixture_jobs
          SET status=CASE WHEN attempt_number - attempt_base >= max_attempts THEN 'exhausted' ELSE 'queued' END,
              not_before_ms=? + ${RETRY_DELAY},
              deadline_ms=NULL,node_id=NULL,slot_id=NULL,finished_ms=?
        WHERE id=? AND attempt_id=? AND node_id=? AND environment=? AND status='leased' AND deadline_ms>?
          AND EXISTS (SELECT 1 FROM fleet_nodes n WHERE ${validCredential})`,
    ).bind(now, now, attempt.job_id, attempt.attempt_id, node.id, env.ENVIRONMENT, now, ...credential(node, now)),
    // The trigger has just written 'expired' for this attempt; the node said why it ended.
    env.DB.prepare("UPDATE fleet_fixture_attempts SET outcome=?,failure=? WHERE id=? AND changes()>0").bind(outcome, failure, attempt.attempt_id),
    env.DB.prepare("SELECT outcome,failure FROM fleet_fixture_attempts WHERE id=?").bind(attempt.attempt_id),
    env.DB.prepare("UPDATE fleet_fixture_attempts SET receipt=? WHERE id=? AND receipt IS NULL AND outcome=? AND failure IS ?").bind(receipt, attempt.attempt_id, outcome, failure),
  ]).then(([a, , c]) => [a, c] as const);
  const stored = recorded.results[0];
  if (!released.meta.changes && (stored?.outcome !== outcome || stored.failure !== failure)) throw notCurrent();
  return { jobId: attempt.job_id, attemptId: attempt.attempt_id, status: outcome };
}

/** A job with an assignment may finish only through finishAttempt, which checks its outputs. */
export async function requireLeaseOnlyJob(env: Env, node: FleetIdentity, jobId: string, attemptId: string, now = Date.now()) {
  if ((await ownAttempt(env, node, jobId, attemptId, now)).has_assignment) throw new ApiError(409, "This job needs its outputs");
}

/** Trusted fixture admission, like admitFixtureJob: there is no HTTP route. */
export async function admitRenderJob(env: Env, tenantId: string, job: {
  id: string; pool: string; requestId: string; runtimeSha256: string; minimumVram: number; maxAttempts: number;
  assignment: FleetAssignment; files: Record<string, Uint8Array>;
}, now = Date.now()) {
  requireLocalFleet(env);
  const assignment = fleetAssignmentSchema.parse(job.assignment);
  for (const input of assignment.inputs) {
    const bytes = job.files[input.name];
    if (!bytes || bytes.byteLength !== input.bytes || await sha256Hex(bytes) !== input.sha256)
      throw new ApiError(422, `Input ${input.name} does not match the assignment`);
  }
  const text = JSON.stringify(assignment), manifestSha256 = await sha256Hex(text);
  const request: FixtureJob = {
    id: job.id, pool: job.pool, requestId: job.requestId, manifestSha256, runtimeSha256: job.runtimeSha256,
    recipeSha256: await fleetRecipeDigest(assignment.recipe, job.runtimeSha256),
    minimumVram: job.minimumVram, slots: 1, maxAttempts: job.maxAttempts,
    deviceClass: assignment.device, wallClockMs: assignment.limits.wallClockMs, hasAssignment: true,
  };
  if (await checkAdmission(env, tenantId, request, now)) return;
  // Files come before the job: a node may claim it at once.
  for (const input of assignment.inputs) await env.BUCKET.put(blobKey(env, tenantId, input.sha256), job.files[input.name]);
  await env.BUCKET.put(blobKey(env, tenantId, manifestSha256), text);
  await admitFixtureJob(env, tenantId, request, now);
}

/** The signed receipt of one finished attempt, successful or not. */
export async function attemptReceipt(env: Env, attemptId: string) {
  requireLocalFleet(env);
  const text = await env.DB.prepare("SELECT receipt FROM fleet_fixture_attempts WHERE id=?").bind(attemptId).first<string | null>("receipt");
  return text ? JSON.parse(text) as { receipt: FleetReceipt; publicKey: string; signature: string } : null;
}

/** The accepted output of a tenant's finished job. Unfinished, foreign and unknown jobs look the same. */
export async function openRenderOutput(env: Env, tenantId: string, jobId: string, name: string) {
  requireLocalFleet(env);
  const row = await env.DB.prepare(
    `SELECT id AS job_id, attempt_id, tenant_id, result_digest FROM fleet_fixture_jobs
      WHERE id=? AND tenant_id=? AND environment=? AND status='succeeded'`,
  ).bind(jobId, tenantId, env.ENVIRONMENT).first<{ job_id: string; attempt_id: string; tenant_id: string; result_digest: string }>();
  const record = row && await env.BUCKET.get(attemptKey(env, row, "result", row.result_digest));
  const output = record && (await record.json<{ outputs: { name: string; sha256: string }[] }>()).outputs.find(item => item.name === name);
  const object = row && output && await env.BUCKET.get(attemptKey(env, row, name, output.sha256));
  if (!object) throw notFound();
  return object;
}
