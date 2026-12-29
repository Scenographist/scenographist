/**
 * Credits left reserved by an unknown outcome (#547).
 *
 * The Worker stopped between reserving the credits and settling them, so nobody
 * here knows whether the provider ran. An admin looks it up in the provider's
 * own records and states what they show. There is no answer for "unknown":
 * while the records do not tell, the credits stay reserved and keep counting
 * towards the spend ceiling. Nothing in this file runs on a timer. A finished
 * result that could not be put in the scene is the exception: its job returns the
 * credits after a week (job-credits.ts), and an admin can still settle it before.
 */
import type { Env } from "../../env";
import { ApiError, notFound } from "../../lib/errors";
import { now, secureId } from "../../lib/ids";
import { creditEntry, openCaps } from "../credit-ledger";
import { creditPolicy } from "../credit-policy";
import { creditsReturn } from "../job-credits";
import { HELD, HELD_AFTER_SECONDS } from "../workspace-credits";
import { conditionalAuditStatement, writeAudit } from "./audit";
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
const heldBefore = () => Math.floor(Date.now() / 1000) - HELD_AFTER_SECONDS;

/** Oldest first, all accounts. User ids only, as everywhere in the admin API. */
export async function listHeldCredits(env: Env, limit = 100) {
  const { results } = await env.DB.prepare(
    `SELECT user_id, job_id, quote_id, cap_microcredits, created_at, COUNT(*) OVER () AS total,
            EXISTS (SELECT 1 FROM generation_jobs g WHERE g.id = workspace_credit_reservations.job_id
              AND g.user_id = workspace_credit_reservations.user_id AND g.status = 'succeeded' AND g.error IS NOT NULL) AS not_placed
       FROM workspace_credit_reservations WHERE ${HELD} ORDER BY created_at, user_id, job_id LIMIT ?`,
  ).bind(heldBefore(), limit)
    .all<{ user_id: string; job_id: string; quote_id: string; cap_microcredits: number; created_at: number | null; total: number; not_placed: number }>();
  return {
    count: results[0]?.total ?? 0,
    items: await Promise.all(results.map(async (r) => ({
      userId: r.user_id, jobId: r.job_id, capability: r.quote_id, reserved: r.cap_microcredits,
      since: r.created_at === null ? null : new Date(r.created_at * 1000).toISOString(),
      // Made and stored, but not in the scene: only this kind of finished job has an error.
      notPlaced: r.not_placed === 1,
      ...(r.not_placed === 1 ? await creditsReturn(env, r.user_id, r.job_id) : {}),
    }))),
  };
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
  const target = `${input.userId} ${input.jobId}`;
  const at = now();
  // One batch: no settlement without its audit row. The conditions are in the
  // UPDATE, so a request that finishes late, or a second admin, cannot settle twice.
  const [updated] = await env.DB.batch<{ settled: number; reserved: number }>([
    env.DB.prepare(
      `UPDATE workspace_credit_reservations
          SET settlement_event_id = ?, settled_microcredits = cap_microcredits * ?, incurred_microcredits = cap_microcredits * ?
        WHERE user_id = ? AND job_id = ? AND substr(quote_id, 1, length(?)) = ? AND user_id <> ? AND ${HELD} AND ${ACTOR_AUTHORIZED}
        RETURNING settled_microcredits AS settled, cap_microcredits AS reserved`,
    ).bind(`review:${secureId()}`, Number(charged), Number(incurred), input.userId, input.jobId, FIXED_PRICE, FIXED_PRICE, actor.userId,
      heldBefore(), ...actorBinds(actor)),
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
