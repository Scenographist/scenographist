/**
 * The one place the Worker asks "does this account's plan allow it?" (#1273).
 *
 * `requireEntitlement` either returns the account's plan or throws a refusal
 * whose `details` is a PlanRefusal, the same shape on every route. A count is
 * checked again inside the INSERT with `room`, so two requests at the last
 * unit cannot both pass.
 *
 * The plan is read from the database on each call. A downgrade therefore
 * applies to the next request, to a call by a connected app, and to a job
 * that was queued before it.
 *
 * This is about plans only. Prices, balances, the platform's own limits and
 * what the operator has switched off are checked where they were.
 */
import {
  ENTITLEMENTS, ENTITLEMENT_KEYS, FREE_PLAN, PLAN_IDS, PLAN_MATRIX_VERSION, planInfo, planLine, planMatrix, planOf, planRank, valueProblem,
  type AccountEntitlements, type ChoiceKey, type EntitlementDefinition, type EntitlementKey, type LimitKey, type PlanId, type PlanRefusal, type PlanValues,
} from "../../shared/plans";
import { liveProject, liveScene } from "../db/deleted";
import type { Env } from "../env";
import { ApiError, unauthorized } from "../lib/errors";
import { everyonesLimit, storedBytes } from "./storage-limit";

export interface AccountPlan {
  userId: string;
  plan: PlanId;
  source: AccountEntitlements["source"];
  values: PlanValues;
}

export async function accountPlan(db: D1Database, userId: string): Promise<AccountPlan> {
  const row = await db.prepare("SELECT subscription_tier AS tier FROM users WHERE id = ?").bind(userId).first<{ tier: string }>();
  if (!row) throw unauthorized();
  const plan = planOf(row.tier);
  return { userId, plan, source: plan === FREE_PLAN ? "free" : "subscription", values: planMatrix[plan] };
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/** How much of a limit is in use now. Each takes the user id once. */
const IN_USE: Partial<Record<LimitKey, string>> = {
  "project.count": `SELECT COUNT(*) FROM projects WHERE user_id = ? AND ${liveProject("projects.id")}`,
  "jobs.running": "SELECT COUNT(*) FROM generation_jobs WHERE user_id = ? AND status = 'running'",
  "jobs.open": "SELECT COUNT(*) FROM generation_jobs WHERE user_id = ? AND status IN ('queued', 'running')",
  // Access an assistant got by signing in is not an app token.
  "token.count": `SELECT COUNT(*) FROM api_tokens WHERE user_id = ? AND oauth_client_id IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${NOW})`,
  // A link of a deleted scene does not open, and cannot be reached to revoke it.
  "review-link.count": `SELECT COUNT(*) FROM review_links WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${NOW})
    AND ${liveScene("review_links.scene_id")} AND ${liveProject("(SELECT project_id FROM scenes WHERE id = review_links.scene_id)")}`,
};

/** The limit to apply, or null when the plan sets none. A value that cannot be used allows nothing. */
export function limitOf(values: PlanValues, key: LimitKey): number | null {
  const value = values[key];
  if (valueProblem(key, value)) return 0;
  if (value === null) return ENTITLEMENTS[key].undecided === "refused" ? 0 : null;
  return value === "unlimited" ? null : value;
}

function includes(values: PlanValues, key: ChoiceKey, name: string): boolean {
  const value = values[key];
  if (valueProblem(key, value)) return false;
  if (value === null) return ENTITLEMENTS[key].undecided !== "refused";
  return value === "unlimited" || value.includes(name);
}

/** The cheapest higher plan that is open and has a decided value that allows it. An undecided or closed one is not advertised. */
function upgrade(plan: PlanId, key: EntitlementKey, allows: (values: PlanValues) => boolean): PlanId | null {
  return PLAN_IDS.find((id) => planInfo[id].open && planRank(id) > planRank(plan) && planMatrix[id][key] !== null && allows(planMatrix[id])) ?? null;
}

const STATUS: Partial<Record<EntitlementKey, 413 | 429>> = { "storage.bytes": 413, "jobs.running": 429, "jobs.open": 429 };

function refuse(account: AccountPlan, key: EntitlementKey, about: Pick<PlanRefusal, "limit" | "used" | "upgradeTo">): ApiError {
  const def: EntitlementDefinition = ENTITLEMENTS[key], used = about.limit !== null && about.limit > 0;
  const name = planInfo[account.plan].name;
  const details: PlanRefusal = { reason: used ? "plan_limit" : "not_included", entitlement: key, plan: account.plan, ...about, resetsAt: null };
  return new ApiError(
    used ? STATUS[key] ?? 403 : 403,
    used
      ? `${def.label}: you have reached the limit of the ${name} plan. Nothing was started.`
      : `${def.label}: this is not part of the ${name} plan. Nothing was started.`,
    details,
  );
}

export const choiceRefusal = (account: AccountPlan, key: ChoiceKey, name: string): ApiError | null =>
  includes(account.values, key, name) ? null
    : refuse(account, key, { limit: null, used: null, upgradeTo: upgrade(account.plan, key, (values) => includes(values, key, name)) });

export function limitRefusal(account: AccountPlan, key: LimitKey, used: number, more = 1): ApiError | null {
  const fits = (limit: number | null) => limit === null || used + more <= limit;
  const limit = limitOf(account.values, key);
  return fits(limit) ? null : refuse(account, key, { limit, used, upgradeTo: upgrade(account.plan, key, (values) => fits(limitOf(values, key))) });
}

const inUse = async (db: D1Database, userId: string, key: LimitKey) =>
  (await db.prepare(`SELECT (${IN_USE[key]}) AS n`).bind(userId).first<{ n: number }>())!.n;

/** `want` is a name for an entitlement that is a list, and how many more for a limit. */
export async function requireEntitlement(env: Pick<Env, "DB">, userId: string, key: ChoiceKey, want: string): Promise<AccountPlan>;
export async function requireEntitlement(env: Pick<Env, "DB">, userId: string, key: LimitKey, want: number): Promise<AccountPlan>;
export async function requireEntitlement(env: Pick<Env, "DB">, userId: string, key: EntitlementKey, want: string | number): Promise<AccountPlan> {
  const account = await accountPlan(env.DB, userId);
  const refusal = typeof want === "string"
    ? choiceRefusal(account, key as ChoiceKey, want)
    : limitOf(account.values, key as LimitKey) === null ? null
      : limitRefusal(account, key as LimitKey, await inUse(env.DB, userId, key as LimitKey), want);
  if (refusal) throw refusal;
  return account;
}

/** The same check as SQL, for the statement that adds `more`. */
export function room(account: AccountPlan, key: LimitKey, more = 1): { sql: string; args: unknown[] } {
  const limit = limitOf(account.values, key);
  return limit === null ? { sql: "1", args: [] } : { sql: `(${IN_USE[key]}) + ? <= ?`, args: [account.userId, more, limit] };
}

/** The refusal for an insert that `room` stopped. */
export async function noRoom(env: Pick<Env, "DB">, account: AccountPlan, key: LimitKey, more = 1): Promise<ApiError | null> {
  return limitOf(account.values, key) === null ? null : limitRefusal(account, key, await inUse(env.DB, account.userId, key), more);
}

/** Everything a plan says about starting these jobs. Checked when they are asked for, and the queue checks each again when it starts. */
export async function requireJobs(env: Pick<Env, "DB">, userId: string, jobs: { kind: string; quality: string | null }[]): Promise<void> {
  if (!jobs.length) return;
  const account = await requireEntitlement(env, userId, "jobs.open", jobs.length);
  for (const job of jobs) requireJobKind(account, job);
}

export function requireJobKind(account: AccountPlan, job: { kind: string; quality: string | null }): void {
  const refusal = choiceRefusal(account, "generation.kinds", job.kind)
    ?? (job.quality === null ? null : choiceRefusal(account, "generation.quality", job.quality))
    // A plan that runs no job at all, rather than one that is busy.
    ?? limitRefusal(account, "jobs.running", 0);
  if (refusal) throw refusal;
}

/** The most credits this account may spend in the ceiling's days: the platform's, or the plan's when that is lower. */
export async function accountCeiling(env: Pick<Env, "DB">, userId: string, platformCredits: number): Promise<number> {
  return Math.min(platformCredits, limitOf((await accountPlan(env.DB, userId)).values, "spending.credits") ?? Infinity);
}

/** What an account has, and how much of it is used: the values the checks above read. */
export async function accountEntitlements(env: Env, userId: string): Promise<AccountEntitlements> {
  const account = await accountPlan(env.DB, userId);
  const keys = Object.keys(IN_USE) as LimitKey[];
  const [counts, bytes] = await Promise.all([
    env.DB.prepare(`SELECT ${keys.map((key, i) => `(${IN_USE[key]}) AS n${i}`).join(", ")}`).bind(...keys.map(() => userId)).first<Record<string, number>>(),
    storedBytes(env, userId),
  ]);
  const used: Partial<Record<EntitlementKey, number>> = { "storage.bytes": bytes, ...Object.fromEntries(keys.map((key, i) => [key, counts![`n${i}`]])) };
  return {
    version: PLAN_MATRIX_VERSION,
    plan: account.plan,
    name: planInfo[account.plan].name,
    source: account.source,
    entitlements: ENTITLEMENT_KEYS.map((key) => {
      const def: EntitlementDefinition = ENTITLEMENTS[key], value = account.values[key];
      const decided = value !== null && !valueProblem(key, value);
      const limit = decided && !Array.isArray(value) ? (value as number | "unlimited") : null;
      // The lower of the plan and the setting for everyone, as an upload is checked.
      const everyone = key === "storage.bytes" ? everyonesLimit(env) : null;
      return {
        key, label: def.label, state: decided ? "set" : "undecided",
        limit: everyone === null ? limit : Math.min(everyone, typeof limit === "number" ? limit : Infinity),
        included: !decided || def.type !== "choice" ? null : value === "unlimited" ? Object.keys(def.options) : [...(value as readonly string[])],
        unit: def.type === "limit" ? def.unit : null,
        used: used[key] ?? null, resetsAt: null, text: planLine(key, value),
      };
    }),
  };
}
