/**
 * Plans given by an operator (#1280): a whole plan, or one value of it, for a
 * limited time. The subscription from Stripe is not touched, so a Stripe event
 * neither ends an override nor is lost under it. It gives no credits: those come
 * from a paid invoice or an adjustment (credits.ts).
 *
 * Nobody can be given anything until the owner sets `planRules.overrideMaxDays` (#1314).
 */
import { ENTITLEMENTS, isPlan, planRules, valueProblem, type EntitlementKey, type PlanId } from "../../../shared/plans";
import type { Env } from "../../env";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { id } from "../../lib/ids";
import { accountEntitlements } from "../entitlements";
import { conditionalAuditStatement, writeAudit } from "./audit";
import { ACTOR_AUTHORIZED, actorAuthorized, actorRevoked, type Actor } from "./grants";

export interface OverrideInput {
  userId: string;
  plan?: string;
  entitlement?: string;
  value?: unknown;
  days: number;
  reason: string;
}

/** Never given by hand: this one is money. */
const NOT_GIVEN: EntitlementKey[] = ["credits.monthly"];

function checked(input: OverrideInput): { plan: PlanId | null; entitlement: EntitlementKey | null; value: string | null } {
  if ((input.plan === undefined) === (input.entitlement === undefined)) throw badRequest("Give either a plan or one entitlement");
  if (input.plan !== undefined) {
    if (!isPlan(input.plan)) throw badRequest("Unknown plan");
    return { plan: input.plan, entitlement: null, value: null };
  }
  if (!Object.hasOwn(ENTITLEMENTS, input.entitlement!)) throw badRequest("Unknown entitlement");
  const key = input.entitlement as EntitlementKey;
  if (NOT_GIVEN.includes(key)) throw badRequest("Credits are given by an adjustment, not by an override");
  if (input.value === undefined || input.value === null) throw badRequest("Give a value");
  const problem = valueProblem(key, input.value);
  if (problem) throw badRequest(problem);
  return { plan: null, entitlement: key, value: JSON.stringify(input.value) };
}

export async function giveOverride(env: Env, actor: Actor, input: OverrideInput) {
  const max = planRules.overrideMaxDays;
  if (max === null) throw new ApiError(503, "No rule for giving plans is approved, so none can be given yet");
  const given = checked(input);
  if (input.days > max) throw new ApiError(409, `A plan can be given for at most ${max} days`);
  const at = Math.floor(Date.now() / 1000), expires = at + input.days * 86_400, key = id("override");
  const audit = {
    actorUserId: actor.userId, action: "admin.give-plan" as const, reason: input.reason, correlationId: actor.correlationId,
    target: `${input.userId} ${given.plan ?? `${given.entitlement}=${given.value}`} ${input.days}d ${key}`,
  };
  // One batch: no override without its audit row.
  const [written] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO plan_overrides (id, user_id, plan, entitlement, value, reason, granted_by, created_at, expires_at)
       SELECT ?, id, ?, ?, ?, ?, ?, ?, ? FROM users WHERE id = ? AND id <> ? AND ${ACTOR_AUTHORIZED}`,
    ).bind(key, given.plan, given.entitlement, given.value, input.reason, actor.userId, at, expires, input.userId, actor.userId, actor.userId, actor.googleSub),
    conditionalAuditStatement(env.DB, { ...audit, outcome: "success" }, "changes() > 0"),
  ]);
  if (written.meta.changes > 0) return { id: key, userId: input.userId, expiresAt: new Date(expires * 1000).toISOString() };

  const [authorized, target] = await Promise.all([
    actorAuthorized(env, actor), env.DB.prepare("SELECT 1 AS ok FROM users WHERE id = ?").bind(input.userId).first(),
  ]);
  await writeAudit(env, { ...audit, target: target ? audit.target : "(unknown user)", outcome: "refused" });
  if (!authorized) throw actorRevoked();
  if (!target) throw notFound("User not found");
  throw new ApiError(409, "Another admin must change your own plan");
}

/** End an override now. Allowed without an approved rule: it only takes something back. */
export async function removeOverride(env: Env, actor: Actor, input: { userId: string; overrideId: string; reason: string }) {
  const audit = {
    actorUserId: actor.userId, action: "admin.remove-plan" as const, target: `${input.userId} ${input.overrideId}`,
    reason: input.reason, correlationId: actor.correlationId,
  };
  const at = Math.floor(Date.now() / 1000);
  const [written] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE plan_overrides SET removed_at = ? WHERE id = ? AND user_id = ? AND removed_at IS NULL AND expires_at > ? AND ${ACTOR_AUTHORIZED}`,
    ).bind(at, input.overrideId, input.userId, at, actor.userId, actor.googleSub),
    conditionalAuditStatement(env.DB, { ...audit, outcome: "success" }, "changes() > 0"),
  ]);
  if (written.meta.changes > 0) return { id: input.overrideId, userId: input.userId };
  const authorized = await actorAuthorized(env, actor);
  await writeAudit(env, { ...audit, target: "(no active override)", outcome: "refused" });
  if (!authorized) throw actorRevoked();
  throw notFound("No active override with this id");
}

/** One account's plan, where it comes from, its limits and its use. No name or address. */
export async function accountPlanView(env: Env, userId: string) {
  const row = await env.DB.prepare("SELECT subscription_tier, subscription_status FROM users WHERE id = ?").bind(userId)
    .first<{ subscription_tier: string; subscription_status: string | null }>();
  if (!row) throw notFound("User not found");
  const [entitlements, { results }] = await Promise.all([
    accountEntitlements(env, userId),
    env.DB.prepare(
      `SELECT id, plan, entitlement, value, reason, granted_by, created_at, expires_at, removed_at FROM plan_overrides
        WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
    ).bind(userId).all<{ id: string; plan: string | null; entitlement: string | null; value: string | null; reason: string; granted_by: string; created_at: number; expires_at: number; removed_at: number | null }>(),
  ]);
  const at = Date.now() / 1000, iso = (s: number | null) => (s === null ? null : new Date(s * 1000).toISOString());
  return {
    userId, subscription: { plan: row.subscription_tier, status: row.subscription_status }, entitlements,
    overrides: results.map((o) => ({
      id: o.id, plan: o.plan, entitlement: o.entitlement, value: o.value === null ? null : JSON.parse(o.value) as unknown,
      reason: o.reason, grantedBy: o.granted_by, createdAt: iso(o.created_at), expiresAt: iso(o.expires_at), removedAt: iso(o.removed_at),
      active: o.removed_at === null && o.expires_at > at,
    })),
  };
}
