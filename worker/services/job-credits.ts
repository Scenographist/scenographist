/**
 * Credits for Studio jobs (#360, #547): objects, worlds and splits.
 *
 * A priced job reserves its credits before its row is written, under the job's
 * own id, and is settled from the row it ends with. Only three endings settle:
 *
 *  - it finished and its result was delivered: the full price;
 *  - it provably never reached the provider: nothing;
 *  - the provider gave its final answer and there is no usable result: nothing,
 *    but the price counts towards the spend ceiling, as it does for images.
 *
 * Any other ending (no final answer, or stopped after the provider accepted it)
 * leaves the credits reserved. An admin settles those from the provider's own
 * records (admin/credits.ts). Nothing here releases credits because of their age.
 */
import type { Env } from "../env";
import type { Quality } from "../../shared/dress";
import { ApiError, capabilityRefused } from "../lib/errors";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import type { Confirmation } from "../../shared/confirmation";
import { requiresReconciliation } from "../lib/job-reconciliation";
import { approvedCeiling, priceFor, priceTable, studioJobs } from "./pricing";
import {
  HELD_AFTER_SECONDS,
  cannotPay,
  isCannotPay,
  reconcileWorkspaceJob,
  reserveWorkspaceCredits,
  settleWorkspaceCredits,
  workspaceCreditBalance,
  type TerminalEvidence,
} from "./workspace-credits";

const MICRO = 1_000_000;
const eventId = (jobId: string) => `${jobId}:end`;

export interface Priced { kind: string; provider: string; quality: Quality | null }
const capability = (job: Priced) => `generation.${job.kind}.${job.provider}`;

/** Whether this job must hold a reservation. Work without a price is refused by requireStudioPrice. */
const charged = (job: Priced) => studioJobs.charge && job.quality !== null;

/** Refuse work without a price, or while the owner has approved no prices or no spend ceiling. */
export function requireStudioPrice(job: Priced) {
  if (job.quality === null) {
    // No quality means no price row: 3D from a prompt, splits and layouts. Also
    // checked at dispatch, for a job queued before prices were required.
    if (studioJobs.charge || priceTable.some((r) => r.kind === job.kind && r.provider === job.provider))
      throw capabilityRefused("This work has no approved price. Nothing was sent or charged.", capability(job), "price_missing");
    return;
  }
  const missing = !studioJobs.approved ? "price_missing" : studioJobs.charge && !approvedCeiling() ? "ceiling_missing" : null;
  if (missing)
    throw capabilityRefused(
      `This has no approved ${missing === "price_missing" ? "price" : "spend limit"} yet. Nothing was sent or charged.`,
      capability(job), missing);
}

const refused = (status: 402 | 429, reason: string, credits: number) =>
  new ApiError(status, `${status === 429 ? "The spending limit for this period is reached." : cannotPay(reason)} Nothing was sent or charged.`, { reason, credits });

/** Refuse a whole run before its first job when the balance cannot cover it. */
export async function requireBalance(env: Env, userId: string, jobs: Priced[]) {
  const credits = jobs.filter(charged).reduce((sum, j) => sum + priceFor(j.kind, j.provider, j.quality!).credits, 0);
  if (!credits) return;
  const balance = await workspaceCreditBalance(env.DB, userId);
  if (!balance) throw refused(402, "unfunded", credits);
  if (balance.available < credits * MICRO) throw refused(402, "insufficient", credits);
}

/** Reserve the price under the job's id. Nothing has been written or sent yet. */
async function reserveJobCredits(env: Env, userId: string, jobId: string, job: Priced, digest: string) {
  requireStudioPrice(job);
  const ceiling = approvedCeiling()!;
  const { credits } = priceFor(job.kind, job.provider, job.quality!);
  const status = await reserveWorkspaceCredits(env.DB, userId, jobId, {
    id: capability(job),
    version: `${credits}:${job.quality}:${digest}`,
    capMicrocredits: credits * MICRO,
  }, {
    accountMicrocredits: ceiling.accountCredits * MICRO,
    totalMicrocredits: ceiling.totalCredits * MICRO,
    since: Math.floor(Date.now() / 1000) - ceiling.days * 86_400,
  });
  if (status === "ceiling") throw refused(429, "spend_ceiling", credits);
  if (isCannotPay(status)) throw refused(402, status, credits);
  // Another delivery of the same press reserved it first and is starting the work.
  if (status === "finalized") await refuseRepeat(env, userId, jobId, credits);
  if (status !== "reserved") throw submitted(credits);
}

export const submitted = (credits: number) =>
  new ApiError(409, "This request was already submitted. It was not run again.", { reason: "already_submitted", credits });

/** The reservations of one confirmed press. Each job takes its own. */
export interface PaidRun { take(job: Priced): string }

const priceOf = (job: Priced) => priceFor(job.kind, job.provider, job.quality!).credits;

/** A priced job starts only inside a confirmed run. Returns the id its credits are reserved under, or null when it is not charged. */
export function takeReservation(job: Priced, run: PaidRun | null | undefined) {
  if (!charged(job)) return null;
  if (!run) {
    requireStudioPrice(job);
    throw unconfirmed(job);
  }
  return run.take(job);
}

/**
 * Do `work`, which starts `jobs`, once for one confirmed press (#1196).
 *
 * The credits of every job are reserved before anything is written, so a run
 * cannot stop half paid. The same operation id returns the first run's jobs
 * through `replay`; with another request it is refused. A job that `work` did
 * not write releases its credits. Work that charges nothing passes straight through.
 */
export async function confirmedRun<T>(
  env: Env,
  userId: string,
  confirm: Confirmation | undefined,
  request: unknown,
  jobs: Priced[],
  work: (run: PaidRun | null) => Promise<T>,
  replay: (jobIds: string[]) => Promise<T>,
): Promise<T> {
  const paid = jobs.filter(charged);
  if (!paid.length) return work(null);
  paid.forEach(requireStudioPrice);
  const credits = paid.reduce((sum, job) => sum + priceOf(job), 0);
  if (!confirm) throw new ApiError(409, "Confirm the price first. Nothing was sent or charged.", { reason: "confirmation_required", credits });

  // The browser chose the operation id, so the account is part of every job id.
  const [key, digest] = await Promise.all([sha256Hex(canonicalJson([userId, confirm.operationId])), sha256Hex(canonicalJson(request))]);
  const reserved = paid.map((job, i) => ({ job, id: `job-${key.slice(0, 32)}-${i}`, taken: false }));
  const saved = await env.DB.prepare(
    `SELECT r.job_id, r.quote_version, r.settled_microcredits AS settled, r.created_at AS at, g.id AS written FROM workspace_credit_reservations r
       LEFT JOIN generation_jobs g ON g.id = r.job_id AND g.user_id = r.user_id
      WHERE r.user_id = ? AND r.job_id >= ? AND r.job_id < ? ORDER BY length(r.job_id), r.job_id`,
  ).bind(userId, `job-${key.slice(0, 32)}-`, `job-${key.slice(0, 32)}.`)
    .all<{ job_id: string; quote_version: string; settled: number | null; at: number | null; written: string | null }>();
  if (saved.results.length) {
    if (saved.results.some((r) => !r.quote_version.endsWith(`:${digest}`)))
      throw new ApiError(409, "This confirmation was already used for a different request.", { reason: "operation_reused", credits });
    const written = saved.results.filter((r) => r.written);
    // The first delivery is still writing the others: half a run is not an answer.
    // After a while it is taken to have broken off, and what it started is shown.
    const writing = saved.results.some((r) => !r.written && r.settled === null && (r.at ?? 0) > Math.floor(Date.now() / 1000) - HELD_AFTER_SECONDS);
    if (written.length && !writing) return replay(written.map((r) => r.job_id));
    if (saved.results.every((r) => r.settled === 0 && !r.written))
      throw new ApiError(409, "This request did not start and was not charged. Send it again as a new request.", { reason: "already_finished", credits });
    throw submitted(credits);
  }
  if (confirm.credits !== credits)
    throw new ApiError(409, "The price changed. Check it and confirm again. Nothing was sent or charged.", { reason: "price_changed", credits });

  await requireBalance(env, userId, paid);
  const release = async (ids: string[]) => {
    for (const id of ids) {
      try {
        // A row means it may be sent: its own ending settles it.
        if (await env.DB.prepare("SELECT 1 FROM generation_jobs WHERE id = ?").bind(id).first()) continue;
        await settleWorkspaceCredits(env.DB, userId, id, eventId(id), 0);
      } catch {
        console.error(`Credits of unwritten job ${id} are still reserved`);
      }
    }
  };
  const held: string[] = [];
  try {
    for (const { id, job } of reserved) {
      await reserveJobCredits(env, userId, id, job, digest);
      held.push(id);
    }
    return await work({
      take(job) {
        const next = reserved.find((r) => !r.taken && r.job.kind === job.kind && r.job.provider === job.provider && r.job.quality === job.quality);
        if (!next) throw new ApiError(409, "This work changed after its price was confirmed. Nothing more was started.", { reason: "price_changed", credits });
        next.taken = true;
        return next.id;
      },
    });
  } finally {
    await release(held);
  }
}

const unconfirmed = (job: Priced) =>
  new ApiError(409, "Confirm the price first. Nothing was sent or charged.", { reason: "confirmation_required", credits: priceOf(job), capability: capability(job) });

/**
 * The id one confirmed call is charged under, or null when it is not charged.
 * The account is part of it, because the browser chose the operation id.
 */
export async function confirmCall(userId: string, job: Priced, confirm: Confirmation | undefined): Promise<string | null> {
  requireStudioPrice(job);
  if (!charged(job)) return null;
  if (!confirm) throw unconfirmed(job);
  if (confirm.credits !== priceOf(job))
    throw new ApiError(409, "The price changed. Check it and confirm again. Nothing was sent or charged.", { reason: "price_changed", credits: priceOf(job) });
  return callIdOf(userId, confirm);
}

/** The id of a press, whatever it costs now: a repeat must find the first one also after the price changed. */
export const callIdOf = async (userId: string, confirm: Confirmation) =>
  `call-${(await sha256Hex(canonicalJson([userId, confirm.operationId]))).slice(0, 32)}`;

/**
 * Refuse a press that was made before, whatever it costs now. While its end is
 * not known the page keeps the id (`already_submitted`); once it is over, the
 * next press is a new one (`already_finished`).
 */
export async function refuseRepeat(env: Env, userId: string, pressId: string, credits: number): Promise<void> {
  const row = await env.DB.prepare("SELECT settled_microcredits AS settled FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?")
    .bind(userId, pressId).first<{ settled: number | null }>();
  if (!row) return;
  if (row.settled === null) throw submitted(credits);
  throw new ApiError(409, row.settled ? "This request already ran and was charged. It was not run again." : "This request ended without a result and was not charged. Send it again as a new request.",
    { reason: "already_finished", credits });
}

/**
 * Charge one model call that has no job row, such as a scene breakdown (#1079).
 * `work` says when the call is sent, refused before it left, or answered. No usable
 * result charges nothing. A call that got no answer stays reserved until an
 * admin has looked it up (admin/credits.ts).
 */
export async function chargeCall<T>(
  env: Env, userId: string, callId: string | null, job: Priced,
  work: (call: { sent(): void; refused(): void; answered(): void }) => Promise<T>,
): Promise<T> {
  requireStudioPrice(job);
  if (!charged(job)) return work({ sent() {}, refused() {}, answered() {} });
  if (!callId) throw unconfirmed(job);
  await reserveJobCredits(env, userId, callId, job, callId);
  const full = priceOf(job) * MICRO;
  let state: "not-sent" | "sent" | "answered" = "not-sent";
  const settleCall = async (actual: number) => {
    if (state === "sent") return console.error(`Call ${callId} got no answer; its credits are still reserved`);
    await settleWorkspaceCredits(env.DB, userId, callId, eventId(callId), actual, state === "answered" ? full : 0)
      .catch(() => console.error(`Credits of call ${callId} are still reserved`));
  };
  let result: T;
  try {
    result = await work({ sent: () => { state = "sent"; }, refused: () => { state = "not-sent"; }, answered: () => { state = "answered"; } });
  } catch (error) {
    await settleCall(0);
    throw error;
  }
  await settleCall(full);
  return result;
}

/** Checked just before submission: a job queued without a reservation is never sent. */
export async function assertReserved(env: Env, userId: string, jobId: string, job: Priced) {
  if (!charged(job)) return;
  const open = await env.DB.prepare(
    "SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL",
  ).bind(userId, jobId).first();
  if (!open) throw new ApiError(409, "This job has no reserved credits. It was not sent.");
}

interface Ended {
  id: string; user_id: string; status: string; status_reason: string | null; error: string | null;
  provider_job_id: string | null; started_at: string | null; finished_at: string | null;
  cancellation_disposition: string | null;
  quote_id: string; quote_version: string; cap_microcredits: number;
}

/** What the stored row proves. Anything it does not prove is "usage-pending". */
export function jobEvidence(row: Omit<Ended, "id" | "user_id" | "quote_id" | "quote_version">): TerminalEvidence {
  const { finished_at: finishedAt, provider_job_id: providerOperationId } = row;
  if (!finishedAt || requiresReconciliation(row)) return { kind: "usage-pending" };
  if (row.status === "succeeded" && providerOperationId)
    return { kind: "accepted", providerOperationId, finishedAt, actualMicrocredits: row.cap_microcredits };
  if (row.status === "cancelled" && (row.cancellation_disposition === "before-dispatch" || row.cancellation_disposition === "provider-refused"))
    return { kind: "cancelled-before-start", finishedAt };
  // A layout or split records its cancel as this failure, whether or not the provider had it.
  if (row.status !== "failed" || row.error === "Cancelled") return { kind: "usage-pending" };
  if (providerOperationId) return { kind: "ended-without-result", providerOperationId, finishedAt };
  return row.started_at ? { kind: "usage-pending" } : { kind: "failed-before-start", finishedAt };
}

const ENDED = `SELECT g.id, g.user_id, g.status, g.status_reason, g.error, g.provider_job_id, g.started_at, g.finished_at,
    g.cancellation_disposition, r.quote_id, r.quote_version, r.cap_microcredits
  FROM workspace_credit_reservations r JOIN generation_jobs g ON g.id = r.job_id AND g.user_id = r.user_id
  WHERE r.settlement_event_id IS NULL AND g.status NOT IN ('queued','running')`;

const settle = (env: Env, row: Ended) =>
  reconcileWorkspaceJob(env.DB, row.user_id, row.id, eventId(row.id),
    { id: row.quote_id, version: row.quote_version, capMicrocredits: row.cap_microcredits }, jobEvidence(row));

/**
 * A row says "succeeded" just before its result goes into the scene. Only the
 * job's own object knows whether that also happened. No answer throws, and the
 * credits stay reserved.
 */
async function undelivered(env: Env, row: Ended): Promise<boolean> {
  if (row.status !== "succeeded") return false;
  const res = await env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(row.id)).fetch("https://job/undelivered", { method: "POST" });
  if (!res.ok) throw new Error("The job did not answer");
  return ((await res.json()) as { undelivered: boolean }).undelivered;
}

/** Settle one job if it has ended. Never throws: the hourly sweep repeats it. */
export async function settleJobCredits(env: Env, userId: string, jobId: string, { delivered = false } = {}) {
  try {
    const row = await env.DB.prepare(`${ENDED} AND r.user_id = ? AND r.job_id = ?`).bind(userId, jobId).first<Ended>();
    return row && (delivered || !(await undelivered(env, row))) ? await settle(env, row) : null;
  } catch {
    console.error(`Credits of job ${jobId} are still reserved; the sweep will settle them`);
    return null;
  }
}

/**
 * Settle jobs whose own settlement was interrupted. Waits until a job has been
 * over for a while, because a finished job can still fail while its result is
 * put in the scene. Unresolved ones stay at the front of the table for good, so
 * they are left out here and cannot use up the limit.
 */
export async function sweepJobCredits(env: Env, nowMs = Date.now(), limit = 200) {
  const { results } = await env.DB.prepare(
    `${ENDED} AND g.finished_at <= ? AND g.status_reason IS NOT 'provider-outcome-unknown' AND g.error IS NOT 'Cancelled'
       AND g.cancellation_disposition IS NOT 'unverified' ORDER BY g.finished_at, g.id LIMIT ?`,
  ).bind(new Date(nowMs - HELD_AFTER_SECONDS * 1000).toISOString(), limit).all<Ended>();
  let settled = 0;
  for (const row of results) {
    // One job that does not answer must not hold up the others.
    const wait = await undelivered(env, row).catch(() => true);
    if (!wait && (await settle(env, row)) === "settled") settled++;
  }
  return { checked: results.length, settled };
}
