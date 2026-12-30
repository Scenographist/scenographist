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
 * records (admin/credits.ts). Age alone never releases credits. The one timed ending
 * is a finished result that could not be put in the scene for RETURN_AFTER_MS of
 * failed tries: nothing is charged, and the price counts towards the ceiling.
 */
import { z } from "zod";
import { accountCeiling } from "./entitlements";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import type { Env } from "../env";
import type { Quality } from "../../shared/dress";
import { ApiError, capabilityRefused } from "../lib/errors";
import { liveJob } from "../db/deleted";
import { requiresReconciliation } from "../lib/job-reconciliation";
import { creditAccount } from "./credit-ledger";
import { PRICE_LIST_VERSION, approvedCeiling, findPrice, priceFor, studioJobs } from "./pricing";
import {
  HELD_AFTER_SECONDS,
  cannotPay,
  isCannotPay,
  passesSpendLimit,
  reconcileWorkspaceJob,
  reserveWorkspaceCredits,
  settleWorkspaceCredits,
  type SpendLimit,
  type TerminalEvidence,
} from "./workspace-credits";

const MICRO = 1_000_000;
const eventId = (jobId: string) => `${jobId}:end`;

interface Priced { kind: string; provider: string; quality: Quality | null; reference?: boolean }
const capability = (job: Priced) => `generation.${job.kind}.${job.provider}`;

/** Whether this job must hold a reservation. Work without a price is refused by requireStudioPrice. */
const charged = (job: Priced) => studioJobs.charge && job.quality !== null;

/** Refuse work without a price, or while the owner has approved no prices or no spend ceiling. */
export function requireStudioPrice(job: Priced) {
  if (job.quality === null) {
    // No quality means no price row: 3D from a prompt, splits and layouts. Also
    // checked at dispatch, for a job queued before prices were required.
    if (studioJobs.charge) throw capabilityRefused("This work has no approved price. Nothing was sent or charged.", capability(job), "price_missing");
    return;
  }
  const missing = !studioJobs.approved || !findPrice(job.kind, job.provider, job.quality, job.reference) ? "price_missing" : studioJobs.charge && !approvedCeiling() ? "ceiling_missing" : null;
  if (missing)
    throw capabilityRefused(
      `This has no approved ${missing === "price_missing" ? "price" : "spend limit"} yet. Nothing was sent or charged.`,
      capability(job), missing);
}

const refused = (status: 402 | 429, reason: string, credits: number) =>
  new ApiError(status, `${status === 429 ? "The spending limit for this period is reached." : cannotPay(reason)} Nothing was sent or charged.`, { reason, credits });

/** The platform's ceiling, or the plan's when that is lower. */
async function spendLimit(env: Env, userId: string): Promise<SpendLimit> {
  const ceiling = approvedCeiling()!;
  return {
    accountMicrocredits: await accountCeiling(env, userId, ceiling.accountCredits) * MICRO,
    totalMicrocredits: ceiling.totalCredits * MICRO,
    since: Math.floor(Date.now() / 1000) - ceiling.days * 86_400,
  };
}

/** One price a person saw and agreed to. A quality and a provider decide the model. */
export const shownPriceSchema = z
  .object({ credits: z.number().int().positive(), provider: z.string().min(1).max(100) })
  .strict();
export type ShownPrice = z.infer<typeof shownPriceSchema>;

/**
 * Refuse, before anything starts, when the price or provider is not the one the
 * person saw. `current` and `shown` list the paid items in the same order. The
 * refusal carries what holds now, so that it can be shown and confirmed.
 */
export function requireShownPrices(current: ShownPrice[], shown: ShownPrice[] | undefined) {
  if (!current.length || (!shown && !studioJobs.charge)) return;
  const same = shown?.length === current.length &&
    current.every((now, i) => shown[i].credits === now.credits && shown[i].provider === now.provider);
  if (same) return;
  const credits = current.reduce((sum, p) => sum + p.credits, 0);
  const now = `${credits} credits with ${[...new Set(current.map((p) => p.provider))].join(" and ")}`;
  throw new ApiError(409, shown
    ? `The price or its provider changed. It is now ${now}. Check it and confirm again. Nothing was sent or charged.`
    : `Confirm the price first: ${now}. Nothing was sent or charged.`,
  { reason: shown ? "price_changed" : "confirmation_required", credits, prices: current });
}

/**
 * Refuse a whole run before its first job when the balance or a spend ceiling
 * cannot cover it.
 */
export async function requireBalance(env: Env, userId: string, jobs: Priced[]) {
  const credits = jobs.filter(charged).reduce((sum, j) => sum + priceFor(j.kind, j.provider, j.quality!, j.reference).credits, 0);
  if (!credits) return;
  const balance = await creditAccount(env.DB, userId);
  if (!balance) throw refused(402, "unfunded", credits);
  if (balance.frozen) throw refused(402, "frozen", credits);
  if (balance.debt > 0) throw refused(402, "debt", credits);
  if (balance.available < credits * MICRO) throw refused(402, "insufficient", credits);
  if (await passesSpendLimit(env.DB, userId, credits * MICRO, await spendLimit(env, userId))) throw refused(429, "spend_ceiling", credits);
}

/** Reserve the price under the job's id. Nothing has been written or sent yet. False when the id already has a reservation. */
export async function reserveJobCredits(env: Env, userId: string, jobId: string, job: Priced): Promise<boolean> {
  if (!charged(job)) return true;
  requireStudioPrice(job);
  const { credits } = priceFor(job.kind, job.provider, job.quality!, job.reference);
  const status = await reserveWorkspaceCredits(env.DB, userId, jobId, {
    id: capability(job),
    version: `${credits}:${job.quality}${job.reference ? ":reference" : ""}`,
    capMicrocredits: credits * MICRO,
    rateVersion: PRICE_LIST_VERSION,
  }, await spendLimit(env, userId));
  if (status === "ceiling") throw refused(429, "spend_ceiling", credits);
  if (isCannotPay(status)) throw refused(402, status, credits);
  return status === "reserved";
}

/** Whether a reservation without a job is over: it was given back, or its request stopped before the job was written. */
export async function unusedReservation(env: Env, userId: string, jobId: string): Promise<boolean> {
  return !!(await env.DB.prepare(
    "SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ? AND (settlement_event_id IS NOT NULL OR created_at <= ?)",
  ).bind(userId, jobId, Math.floor(Date.now() / 1000) - HELD_AFTER_SECONDS).first());
}

/** The job's row was never written, so nothing can have been sent for it. */
export async function releaseUnwrittenJob(env: Env, userId: string, jobId: string, job: Priced) {
  if (!charged(job)) return;
  await settleWorkspaceCredits(env.DB, userId, jobId, eventId(jobId), 0)
    .catch(() => console.error(`Credits of unwritten job ${jobId} are still reserved`));
}

/**
 * What a person agreed to before one model call that has no job, such as a
 * scene breakdown (#1079). Returns the id it is charged under, or null when the
 * request named none. The account is part of it, because the browser chose the
 * operation id; `scope` keeps the same id on another item a call of its own.
 */
export async function confirmCall(
  userId: string, scope: string, job: Priced, { prices, operationId }: { prices?: ShownPrice[]; operationId?: string },
): Promise<string | null> {
  requireStudioPrice(job);
  const current = [{ credits: priceFor(job.kind, job.provider, job.quality!, job.reference).credits, provider: job.provider }];
  requireShownPrices(current, prices);
  if (charged(job) && !operationId) requireShownPrices(current, undefined);
  return operationId ? `call-${(await sha256Hex(canonicalJson([userId, scope, operationId]))).slice(0, 32)}` : null;
}

/** Whether this confirmed call was already reserved, whatever became of it. */
export const callReserved = async (env: Env, userId: string, callId: string) =>
  !!(await env.DB.prepare("SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?").bind(userId, callId).first());

/** One model call: say when it is sent, refused before it left, or answered, and at the end whether there is a usable result. */
export interface PaidCall { sent(): void; refused(): void; answered(): void; end(usable: boolean): Promise<void> }

/**
 * Reserve the price of one model call. No usable result charges nothing, but an
 * answered call still counts towards the spend limit. A call that got no answer
 * stays reserved until an admin has looked it up (admin/credits.ts).
 */
export async function openCall(env: Env, userId: string, callId: string | null, job: Priced): Promise<PaidCall> {
  requireStudioPrice(job);
  if (!charged(job)) return { sent() {}, refused() {}, answered() {}, async end() {} };
  if (!callId || !(await reserveJobCredits(env, userId, callId, job)))
    throw new ApiError(409, "This request was already submitted. It was not run again.", { reason: "already_submitted" });
  const full = priceFor(job.kind, job.provider, job.quality!, job.reference).credits * MICRO;
  let state: "not-sent" | "sent" | "answered" = "not-sent";
  return {
    sent() { state = "sent"; },
    refused() { state = "not-sent"; },
    answered() { state = "answered"; },
    async end(usable) {
      if (state === "sent") return console.error(`Call ${callId} got no answer; its credits are still reserved`);
      await settleWorkspaceCredits(env.DB, userId, callId, eventId(callId), usable ? full : 0, state === "answered" ? full : 0)
        .catch(() => console.error(`Credits of call ${callId} are still reserved`));
    },
  };
}

export const NO_PRICE = "This has no approved price, so it was not started. Nothing was sent or charged.";
export const NO_RESERVATION = "No credits were reserved for this, so it was not started. Nothing was sent or charged.";

/**
 * Why a queued job may not be sent, or null. Jobs queued by an earlier release,
 * or replayed from the dead-letter queue, never passed today's checks. `job` is
 * the stored row: a message can be old or incomplete.
 */
export async function sendRefusal(env: Env, userId: string, jobId: string, job: Priced): Promise<string | null> {
  const { kind, provider, quality, reference } = job;
  if (quality === null) return studioJobs.charge ? NO_PRICE : null;
  if (!studioJobs.approved || !findPrice(kind, provider, quality, reference)) return NO_PRICE;
  if (!charged(job)) return null;
  const open = await env.DB.prepare(
    "SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL",
  ).bind(userId, jobId).first();
  return open ? null : NO_RESERVATION;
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

/** Owner decision: how long tries to put a finished result in the scene may fail before its credits go back. */
const RETURN_AFTER_MS = 7 * 86_400_000;

/** Kept by the job's own object, in Unix milliseconds. */
export interface FailedPlacing {
  /** The first failed try. Moved forward by the time the scene spent in Recently deleted. */
  notPlacedSince?: number;
  /** Set while the scene is in Recently deleted, where no try can succeed and none counts. */
  waitingSince?: number;
}
/** When the credits go back, or null before the first failed try. */
export const returnTime = ({ notPlacedSince, waitingSince }: FailedPlacing, nowMs = Date.now()) =>
  notPlacedSince === undefined ? null : notPlacedSince + RETURN_AFTER_MS + (waitingSince === undefined ? 0 : nowMs - waitingSince);

/**
 * Whether a file of job `g` is in any of the person's scenes, their history or
 * takes, also in Recently deleted. Then the person has the result, so it is never
 * returned here and its files are never removed.
 */
const inUse = (where = "") => `EXISTS (SELECT 1 FROM scenes s, json_each(json_insert(g.output_keys, '$[#]', g.r2_key)) k
  WHERE s.user_id = g.user_id ${where} AND k.type = 'text' AND (instr(s.graph, json_quote(k.value))
    OR EXISTS (SELECT 1 FROM scene_operations o WHERE o.scene_id = s.id AND instr(o.entry, json_quote(k.value)))
    OR EXISTS (SELECT 1 FROM takes t WHERE t.scene_id = s.id AND instr(t.snapshot, json_quote(k.value)))))`;
const RETURNABLE = `EXISTS (SELECT 1 FROM generation_jobs g WHERE g.id = workspace_credit_reservations.job_id
  AND g.user_id = workspace_credit_reservations.user_id AND g.status = 'succeeded' AND ${liveJob("g")} AND NOT ${inUse()})`;

/** Whether credits are still reserved for a result that is nowhere, and whose scene is not in Recently deleted. */
export async function canReturnCredits(env: Env, userId: string, jobId: string): Promise<boolean> {
  return !!(await env.DB.prepare(`SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL AND ${RETURNABLE}`)
    .bind(userId, jobId).first());
}

/**
 * Settle at zero and fail the job with the reason, both or neither: an admin
 * settling at the same moment must not charge for files that are then removed.
 * False when it was settled already, or may not be returned.
 */
export async function returnJobCredits(env: Env, userId: string, jobId: string, reason: string): Promise<boolean> {
  const time = new Date().toISOString();
  const [returned] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE workspace_credit_reservations SET settlement_event_id = ?, settled_microcredits = 0, incurred_microcredits = cap_microcredits
       WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL AND ${RETURNABLE}`,
    ).bind(eventId(jobId), userId, jobId),
    env.DB.prepare(
      `UPDATE generation_jobs SET status = 'failed', status_reason = NULL, error = ?, finished_at = ?, updated_at = ?,
         r2_key = NULL, output_keys = '[]', thumbnail_key = NULL
       WHERE id = ? AND user_id = ? AND status = 'succeeded' AND changes() > 0`,
    ).bind(reason, time, time, jobId, userId),
  ]);
  return returned.meta.changes > 0;
}

/** Ample for the hourly sweep and a job's own object to settle. After it an admin may, in case they cannot. */
const OWN_ENDING_MS = 86_400_000;

/** Why an ended job is not for an admin to settle yet, and from when it is. `until` is null while nobody can say. */
export interface OwnEnding { reason: "ending" | "placing" | "used-elsewhere" | "scene-deleted" | "unanswered"; until: string | null }
export interface EndedJob {
  waits: OwnEnding | null;
  /** When a result that is not in the scene gives its credits back. */
  returnsAt: string | null;
  returnPaused: boolean;
  /** The row this was read from: a settlement checks that it has not changed since. */
  updatedAt: string | null;
}

/** Whether a job that is over will still settle, deliver its result or return its credits without an admin. */
export async function ownEnding(env: Env, userId: string, jobId: string): Promise<EndedJob> {
  const row = await env.DB.prepare(
    `SELECT e.*, g.updated_at, ${liveJob("g")} AS live, ${inUse()} AS used, ${inUse("AND s.id = g.scene_id")} AS arrived
     FROM (${ENDED} AND r.user_id = ? AND r.job_id = ?) e JOIN generation_jobs g ON g.id = e.id`,
  ).bind(userId, jobId).first<Ended & { updated_at: string; live: number; used: number; arrived: number }>();
  const answer = (waits: OwnEnding | null, more: Partial<EndedJob> = {}): EndedJob =>
    ({ waits, returnsAt: null, returnPaused: false, updatedAt: row?.updated_at ?? null, ...more });
  if (!row) return answer(null);
  const wait = (reason: OwnEnding["reason"], untilMs: number) =>
    untilMs > Date.now() ? { reason, until: new Date(untilMs).toISOString() } : null;
  const ended = Date.parse(row.updated_at);

  if (jobEvidence(row).kind === "usage-pending") {
    // A cancel while the job was being sent: the sender still records whether it was (queue.ts).
    const sending = row.status === "cancelled" && !row.provider_job_id && !row.started_at;
    return answer(sending ? wait("ending", ended + HELD_AFTER_SECONDS * 1000) : null);
  }
  if (row.status !== "succeeded") return answer(wait("ending", ended + OWN_ENDING_MS));
  let job: FailedPlacing | null;
  try {
    const res = await env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId)).fetch("https://job/status");
    if (!res.ok) throw new Error("The job did not answer");
    job = ((await res.json()) as { job: FailedPlacing | null }).job;
  } catch {
    return answer({ reason: "unanswered", until: null });
  }
  if (!job) return answer(wait("ending", ended + OWN_ENDING_MS));
  const at = returnTime(job);
  const last = (at ?? ended) + OWN_ENDING_MS;
  if (row.arrived) return answer(wait("ending", last));
  if (!row.live) return answer({ reason: "scene-deleted", until: null }, { returnPaused: !row.used });
  // The person has the file somewhere else, so it is never returned. The tries go on, and one that succeeds charges it.
  if (row.used) return answer(wait("used-elsewhere", last));
  return answer(wait("placing", last), { returnsAt: at === null ? null : new Date(at).toISOString() });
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
