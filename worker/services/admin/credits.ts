/**
 * Credits left reserved by an unknown outcome (#547).
 *
 * The Worker stopped between reserving the credits and settling them, so nobody
 * here knows whether the provider ran. An admin looks it up in the provider's
 * own records and states what they show. There is no answer for "unknown":
 * while the records do not tell, the credits stay reserved and keep counting
 * towards the spend ceiling. Nothing in this file runs on a timer. A finished
 * result that could not be put in the scene is the exception: its job returns the
 * credits after a week (job-credits.ts). An admin settles only what no longer ends
 * by itself.
 */
import { canonicalJson, sha256Hex } from "../../../shared/export/take-publication";
import type { Env } from "../../env";
import { ApiError, notFound } from "../../lib/errors";
import { now, secureId } from "../../lib/ids";
import { creditEntry, openCaps } from "../credit-ledger";
import { creditPolicy } from "../credit-policy";
import { ownEnding, type OwnEnding } from "../job-credits";
import { HELD, HELD_AFTER_SECONDS } from "../workspace-credits";
import { conditionalAuditStatement, encodeCursor, writeAudit } from "./audit";
import { ACTOR_AUTHORIZED, actorAuthorized, actorBinds, actorRevoked, type Actor } from "./grants";

/**
 * What the provider's records show, and what each means for the two amounts.
 * Images and Studio jobs have one fixed price each, so the full price is the only charge.
 */
export const HELD_OUTCOMES = {
  /** The provider never ran it. */
  "not-run": { charged: false, incurred: false },
  /** It ran, and the person did not get the result. Not charged; counts as spent. */
  "made-not-delivered": { charged: false, incurred: true },
  /** It ran, and the person has the result. */
  delivered: { charged: true, incurred: true },
} as const;
export type HeldOutcome = keyof typeof HELD_OUTCOMES;

/** generation.image, and generation.{kind}.{provider} for Studio jobs. */
const FIXED_PRICE = "generation.";
const IMAGE = "generation.image";
/** One model call without a job row; the rest of the id names the service. */
const BREAKDOWN = "generation.breakdown.";
const heldBefore = () => Math.floor(Date.now() / 1000) - HELD_AFTER_SECONDS;

const PAGE = 50;
interface HeldRow {
  user_id: string; job_id: string; quote_id: string; cap_microcredits: number; created_at: number | null;
  status: string | null; provider: string | null; provider_job_id: string | null;
  started_at: string | null; finished_at: string | null; error: string | null;
}

/**
 * The server's own name for a request. A person's page chooses an image's id, and
 * an id shaped like a secret is hidden wherever admins read it. Short groups never are.
 */
async function requestReference(userId: string, jobId: string) {
  return (await sha256Hex(canonicalJson([userId, jobId]))).slice(0, 24).replace(/(.{8})(?=.)/g, "$1-");
}

/**
 * Oldest first, all accounts, one page at a time. User ids only, as everywhere in
 * the admin API. `cursor` is the last row of the page before.
 */
export async function listHeldCredits(env: Env, cursor?: { at: string; id: string }) {
  const [user, ...job] = cursor?.id.split(" ") ?? [];
  const after = cursor ? "AND (COALESCE(r.created_at, 0), r.user_id, r.job_id) > (?, ?, ?)" : "";
  const [counted, page] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM workspace_credit_reservations WHERE ${HELD}`).bind(heldBefore()),
    env.DB.prepare(
      `SELECT r.user_id, r.job_id, r.quote_id, r.cap_microcredits, r.created_at,
              g.status, g.provider, g.provider_job_id, g.started_at, g.finished_at, g.error
         FROM (SELECT * FROM workspace_credit_reservations WHERE ${HELD}) r
         LEFT JOIN generation_jobs g ON g.id = r.job_id AND g.user_id = r.user_id
        WHERE 1 ${after} ORDER BY COALESCE(r.created_at, 0), r.user_id, r.job_id LIMIT ?`,
    ).bind(heldBefore(), ...(cursor ? [Date.parse(cursor.at) / 1000, user, job.join(" ")] : []), PAGE + 1),
  ]);
  const rows = page.results as unknown as HeldRow[];
  const shown = rows.slice(0, PAGE), last = shown[shown.length - 1];
  return {
    count: (counted.results[0] as { n: number }).n,
    nextCursor: rows.length > PAGE ? encodeCursor(new Date((last.created_at ?? 0) * 1000).toISOString(), `${last.user_id} ${last.job_id}`) : null,
    items: await Promise.all(shown.map(async (r) => {
      const { waits, returnsAt, returnPaused } = await ownEnding(env, r.user_id, r.job_id);
      return {
        userId: r.user_id, jobId: r.job_id, reference: await requestReference(r.user_id, r.job_id),
        capability: r.quote_id, reserved: r.cap_microcredits,
        since: r.created_at === null ? null : new Date(r.created_at * 1000).toISOString(),
        // What finds it in the provider's own records. An image or a breakdown has no id there that the app knows.
        provider: r.provider ?? (r.quote_id === IMAGE ? "workersai" : r.quote_id.startsWith(BREAKDOWN) ? r.quote_id.slice(BREAKDOWN.length) : null),
        providerJobId: r.provider_job_id, status: r.status, startedAt: r.started_at, endedAt: r.finished_at,
        // Made and stored, but not in the scene: only this kind of finished job has an error.
        notPlaced: r.status === "succeeded" && r.error !== null,
        waits, returnsAt, returnPaused,
      };
    })),
  };
}

function stillOwn({ reason, until }: OwnEnding) {
  const why = {
    ending: "This is still settled by itself.",
    placing: "Its result is still being put in the scene, or its credits go back by themselves.",
    "used-elsewhere": "The person has its result in another scene, and it is still being put in its own scene.",
    "scene-deleted": "Its scene is in Recently deleted. It cannot be settled until the scene is restored or deleted for good.",
    unanswered: "The job did not answer, so nobody can say whether it will still settle by itself. Try again later.",
  }[reason];
  return new ApiError(409, until ? `${why} You can settle it from ${until} if it is still held then.` : why, { reason, until });
}

export async function settleHeldCredits(
  env: Env,
  actor: Actor,
  input: { userId: string; jobId: string; outcome: HeldOutcome; evidence: string },
) {
  const { charged, incurred } = HELD_OUTCOMES[input.outcome];
  const entry = {
    actorUserId: actor.userId, action: "admin.settle-credits" as const,
    reason: `${input.outcome}: ${input.evidence}`, correlationId: actor.correlationId,
  };
  const target = `${input.userId} ${await requestReference(input.userId, input.jobId)} ${input.jobId}`;
  const { waits, updatedAt } = await ownEnding(env, input.userId, input.jobId);
  const at = now();
  // One batch: no settlement without its audit row. The conditions are in the
  // UPDATE, so a request that finishes late, or a second admin, cannot settle twice.
  const [updated] = await env.DB.batch<{ settled: number; reserved: number }>([
    env.DB.prepare(
      `UPDATE workspace_credit_reservations
          SET settlement_event_id = ?, settled_microcredits = cap_microcredits * ?, incurred_microcredits = cap_microcredits * ?
        WHERE user_id = ? AND job_id = ? AND substr(quote_id, 1, length(?)) = ? AND user_id <> ? AND ${HELD} AND ${ACTOR_AUTHORIZED}
          AND ? AND (SELECT updated_at FROM generation_jobs g WHERE g.id = workspace_credit_reservations.job_id
            AND g.user_id = workspace_credit_reservations.user_id) IS ?
        RETURNING settled_microcredits AS settled, cap_microcredits AS reserved`,
    ).bind(`review:${secureId()}`, Number(charged), Number(incurred), input.userId, input.jobId, FIXED_PRICE, FIXED_PRICE, actor.userId,
      heldBefore(), ...actorBinds(actor), Number(!waits), updatedAt),
    conditionalAuditStatement(env.DB, { ...entry, target, outcome: "success" }, "changes() > 0", [], at),
  ]);
  const row = updated.results[0];
  if (row)
    return { userId: input.userId, jobId: input.jobId, outcome: input.outcome, charged: row.settled, released: row.reserved - row.settled };

  const authorized = await actorAuthorized(env, actor);
  const found = await env.DB.prepare(
    "SELECT quote_id, settlement_event_id FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?",
  ).bind(input.userId, input.jobId).first<{ quote_id: string; settlement_event_id: string | null }>();
  await writeAudit(env, { ...entry, target: found ? target : "(unknown reservation)", outcome: "refused" });
  if (!authorized) throw actorRevoked();
  if (!found) throw notFound("No such reservation");
  if (input.userId === actor.userId) throw new ApiError(409, "Another admin must settle your own credits");
  if (found.settlement_event_id !== null) throw new ApiError(409, "This reservation is already settled");
  if (!found.quote_id.startsWith(FIXED_PRICE)) throw new ApiError(409, "This reservation has no fixed price, so it cannot be settled here");
  if (waits) throw stillOwn(waits);
  throw new ApiError(409, "This request may still be running. Try again later");
}

const MICRO = 1_000_000;

/**
 * Add credits to an account, or take unused ones back (#1078). The operation id
 * makes a double press one adjustment. Never one's own account, never more than
 * the approved amount, and never below what the account has left.
 */
export async function adjustCredits(
  env: Env,
  actor: Actor,
  input: { userId: string; credits: number; operationId: string; reason: string },
) {
  const limit = creditPolicy.adjustmentLimitCredits;
  if (limit === null) throw new ApiError(503, "No adjustment limit is approved, so credits cannot be adjusted yet");
  if (Math.abs(input.credits) > limit) throw new ApiError(409, `One adjustment can move at most ${limit} credits`);
  const microcredits = input.credits * MICRO;
  const sourceId = `adjustment:${input.operationId}`;
  const audit = {
    actorUserId: actor.userId, action: "admin.adjust-credits" as const, target: `${input.userId} ${input.credits}`,
    reason: input.reason, correlationId: actor.correlationId,
  };
  const entry = creditEntry({ userId: input.userId, kind: "adjustment", microcredits, sourceId, actorUserId: actor.userId, reason: input.reason });
  // One batch: no adjustment without its audit row.
  const [written] = await env.DB.batch([
    env.DB.prepare(`${entry.sql} AND u.id <> ? AND ${ACTOR_AUTHORIZED}
      AND (? > 0 OR EXISTS (SELECT 1 FROM workspace_credit_wallets w WHERE w.user_id = u.id
        AND w.funded_microcredits - w.spent_microcredits - ${openCaps("w.user_id")} + ? >= 0))`)
      .bind(...entry.args, actor.userId, ...actorBinds(actor), microcredits, microcredits),
    conditionalAuditStatement(env.DB, { ...audit, outcome: "success" }, "changes() > 0"),
  ]);
  const result = { userId: input.userId, credits: input.credits };
  if (written.meta.changes > 0) return { ...result, repeated: false };

  const [authorized, saved, target] = await Promise.all([
    actorAuthorized(env, actor),
    env.DB.prepare("SELECT user_id, microcredits FROM credit_ledger WHERE source_id = ?").bind(sourceId).first<{ user_id: string; microcredits: number }>(),
    env.DB.prepare("SELECT 1 AS ok FROM users WHERE id = ?").bind(input.userId).first(),
  ]);
  if (authorized && saved?.user_id === input.userId && saved.microcredits === microcredits) return { ...result, repeated: true };
  await writeAudit(env, { ...audit, target: target ? audit.target : "(unknown user)", outcome: "refused" });
  if (!authorized) throw actorRevoked();
  if (!target) throw notFound("User not found");
  if (input.userId === actor.userId) throw new ApiError(409, "Another admin must adjust your own credits");
  if (saved) throw new ApiError(409, "This adjustment id was already used for something else");
  throw new ApiError(409, "The account does not have that many unused credits");
}
