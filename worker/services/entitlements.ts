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
  ENTITLEMENTS, ENTITLEMENT_KEYS, FREE_PLAN, PLAN_IDS, PLAN_MATRIX_VERSION, planInfo, planLine, planMatrix, planOf, planRank, planRules, valueProblem,
  type AccountEntitlements, type ChoiceKey, type EntitlementDefinition, type EntitlementKey, type LimitKey, type PlanId, type PlanRefusal, type PlanValues,
} from "../../shared/plans";
import { liveProject, liveScene } from "../db/deleted";
import type { Env } from "../env";
import { ApiError, unauthorized } from "../lib/errors";
import { everyonesLimit, measureStorage } from "./storage-limit";

interface Period { start: number; end: number | null }
export interface AccountPlan {
  userId: string;
  plan: PlanId;
  source: AccountEntitlements["source"];
  /** Unix seconds, or null when the plan does not end by itself. */
  until: number | null;
  billing: { start: number; end: number } | null;
  values: PlanValues;
  /** The day and the period that counts are made in now. Unix seconds. */
  periods: Record<"day" | "period", Period>;
}

interface PlanRow {
  tier: string; status: string | null; start: number | null; end: number | null; ends: number | null;
  late_since: number | null; late_tier: string | null; overrides: string;
}
interface Override { plan: string | null; entitlement: string | null; value: string | null; expires: number }

/**
 * Days are UTC. A paid period is Stripe's. When it has ended and the renewal has
 * not arrived, the next one starts at the same second, so a late event changes
 * nothing. Without a subscription it is the calendar month, in UTC.
 */
function periodsAt(at: number, billing: AccountPlan["billing"]): AccountPlan["periods"] {
  const day = at - (at % 86_400), date = new Date(at * 1000);
  const month = (n: number) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + n, 1) / 1000;
  return {
    day: { start: day, end: day + 86_400 },
    period: !billing ? { start: month(0), end: month(1) } : at < billing.end ? billing : { start: billing.end, end: null },
  };
}

/** A cancelled plan ends by Stripe's own event. Stripe tries to deliver for three days; after that the stored date ends it. */
const END_EVENT_WAIT = 3 * 86_400;

/** What an operator gives is added to the plan and never takes away: no limit beats a number, a number a lower one, and lists are joined. */
function raised(key: EntitlementKey, own: unknown, given: unknown): unknown {
  if (given === null || valueProblem(key, given)) return own;
  if (own === null) return ENTITLEMENTS[key].undecided === "refused" ? given : own;
  if (valueProblem(key, own)) return given;
  if (own === "unlimited" || given === "unlimited") return "unlimited";
  return Array.isArray(own) ? [...new Set([...own, ...(given as string[])])] : Math.max(own as number, given as number);
}

export async function accountPlan(db: D1Database, userId: string): Promise<AccountPlan> {
  const at = Math.floor(Date.now() / 1000);
  const row = await db.prepare(
    `SELECT subscription_tier AS tier, subscription_status AS status, plan_period_start AS start, plan_period_end AS end, plan_ends_at AS ends,
       past_due_since AS late_since, past_due_tier AS late_tier,
       (SELECT json_group_array(json_object('plan', plan, 'entitlement', entitlement, 'value', value, 'expires', expires_at))
          FROM (SELECT * FROM plan_overrides WHERE user_id = users.id AND removed_at IS NULL AND expires_at > ? ORDER BY created_at, id)) AS overrides
     FROM users WHERE id = ?`,
  ).bind(at, userId).first<PlanRow>();
  if (!row) throw unauthorized();

  const over = row.ends ? at >= row.ends + END_EVENT_WAIT : false;
  let plan = over ? FREE_PLAN : planOf(row.tier), source: AccountPlan["source"] = plan === FREE_PLAN ? "free" : "subscription";
  const paid = plan;
  let until = plan !== FREE_PLAN && row.ends ? row.ends : null;
  const graceEnds = row.status === "past_due" && row.late_since !== null && planRules.graceDays !== null ? row.late_since + planRules.graceDays * 86_400 : 0;
  if (at < graceEnds && planRank(planOf(row.late_tier)) > planRank(plan)) { plan = planOf(row.late_tier); source = "grace"; until = graceEnds; }
  const billing = plan !== FREE_PLAN && row.start !== null && row.end !== null && row.end > row.start ? { start: row.start, end: row.end } : null;

  const overrides = JSON.parse(row.overrides) as Override[];
  // The highest plan given, and only while it is higher than the one the person pays for.
  for (const o of overrides)
    if (o.plan !== null && (planRank(planOf(o.plan)) > planRank(plan) || (source === "override" && o.plan === plan && o.expires > until!)))
      { plan = planOf(o.plan); source = "override"; until = o.expires; }
  // A plan that was given brings no monthly credits: those come with a paid invoice.
  const values = { ...planMatrix[plan], ...(source === "override" ? { "credits.monthly": planMatrix[paid]["credits.monthly"] } : {}) } as Record<string, unknown>;
  for (const o of overrides)
    if (o.entitlement !== null && Object.hasOwn(ENTITLEMENTS, o.entitlement))
      values[o.entitlement] = raised(o.entitlement as EntitlementKey, values[o.entitlement], JSON.parse(o.value!));
  return { userId, plan, source, until, billing, values: values as PlanValues, periods: periodsAt(at, billing) };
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
/** Counted per day or period in usage_counters, whether or not the plan sets a limit. */
const COUNTED = { "jobs.day": "day", "jobs.period": "period" } as const;
type CountedKey = keyof typeof COUNTED;
const isCounted = (key: EntitlementKey): key is CountedKey => Object.hasOwn(COUNTED, key);
const COUNTED_KEYS = Object.keys(COUNTED) as CountedKey[];

const usage = (account: AccountPlan, key: LimitKey): { sql: string; args: unknown[] } => isCounted(key)
  ? { sql: "SELECT COALESCE(SUM(used), 0) FROM usage_counters WHERE user_id = ? AND entitlement = ? AND period = ?", args: [account.userId, key, account.periods[COUNTED[key]].start] }
  : { sql: IN_USE[key]!, args: [account.userId] };
const iso = (seconds: number | null) => (seconds === null ? null : new Date(seconds * 1000).toISOString());
const resetsAt = (account: AccountPlan, key: EntitlementKey) => (isCounted(key) ? iso(account.periods[COUNTED[key]].end) : null);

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

const STATUS: Partial<Record<EntitlementKey, 413 | 429>> = { "storage.bytes": 413, "jobs.running": 429, "jobs.open": 429, "jobs.day": 429, "jobs.period": 429 };

function refuse(account: AccountPlan, key: EntitlementKey, about: Pick<PlanRefusal, "limit" | "used" | "upgradeTo">): ApiError {
  const def: EntitlementDefinition = ENTITLEMENTS[key], used = about.limit !== null && about.limit > 0;
  const name = planInfo[account.plan].name;
  const details: PlanRefusal = { reason: used ? "plan_limit" : "not_included", entitlement: key, plan: account.plan, ...about, resetsAt: used ? resetsAt(account, key) : null };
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

async function inUse(db: D1Database, account: AccountPlan, key: LimitKey) {
  const { sql, args } = usage(account, key);
  return (await db.prepare(`SELECT (${sql}) AS n`).bind(...args).first<{ n: number }>())!.n;
}

/** Null when the plan has room for `more`. */
async function overLimit(db: D1Database, account: AccountPlan, key: LimitKey, more: number) {
  return limitOf(account.values, key) === null ? null : limitRefusal(account, key, await inUse(db, account, key), more);
}

/** `want` is a name for an entitlement that is a list, and how many more for a limit. */
export async function requireEntitlement(env: Pick<Env, "DB">, userId: string, key: ChoiceKey, want: string): Promise<AccountPlan>;
export async function requireEntitlement(env: Pick<Env, "DB">, userId: string, key: LimitKey, want: number): Promise<AccountPlan>;
export async function requireEntitlement(env: Pick<Env, "DB">, userId: string, key: EntitlementKey, want: string | number): Promise<AccountPlan> {
  const account = await accountPlan(env.DB, userId);
  const refusal = typeof want === "string"
    ? choiceRefusal(account, key as ChoiceKey, want)
    : await overLimit(env.DB, account, key as LimitKey, want);
  if (refusal) throw refusal;
  return account;
}

type Limits = LimitKey | readonly LimitKey[];

/** The same check as SQL, for the statement that adds `more`. */
export function room(account: AccountPlan, keys: Limits, more = 1): { sql: string; args: unknown[] } {
  const parts = [keys].flat().flatMap((key) => {
    const limit = limitOf(account.values, key), { sql, args } = usage(account, key);
    return limit === null ? [] : [{ sql: `(${sql}) + ? <= ?`, args: [...args, more, limit] }];
  });
  return parts.length ? { sql: parts.map((p) => p.sql).join(" AND "), args: parts.flatMap((p) => p.args) } : { sql: "1", args: [] };
}

/** The refusal for an insert that `room` stopped. */
export async function noRoom(env: Pick<Env, "DB">, account: AccountPlan, keys: Limits, more = 1): Promise<ApiError | null> {
  for (const key of [keys].flat()) {
    const refusal = await overLimit(env.DB, account, key, more);
    if (refusal) return refusal;
  }
  return null;
}

/** What one more generation needs. */
export const GENERATION_LIMITS = ["jobs.open", "jobs.day", "jobs.period"] as const;
/** The oldest use that is kept, in seconds. */
const KEEP_USE = 400 * 86_400;

/**
 * Count the generations of one run, in the batch that saves its jobs. They are saved
 * together, so the first job stands for all. A generation counts when it is accepted,
 * and stays counted if it fails or is cancelled.
 */
export function countGenerations(db: D1Database, account: AccountPlan, firstJobId: string, jobs: number): D1PreparedStatement[] {
  return [
    ...COUNTED_KEYS.map((key) => db.prepare(
      `INSERT INTO usage_counters (user_id, entitlement, period, used)
       SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM generation_jobs WHERE id = ? AND user_id = ?)
       ON CONFLICT (user_id, entitlement, period) DO UPDATE SET used = used + excluded.used`,
    ).bind(account.userId, key, account.periods[COUNTED[key]].start, jobs, firstJobId, account.userId)),
    db.prepare("DELETE FROM usage_counters WHERE user_id = ? AND period < ?").bind(account.userId, account.periods.day.start - KEEP_USE),
  ];
}

/** Take one generation that has no job row yet, such as an image. All its limits, or none and the refusal. */
export async function takeGeneration(env: Pick<Env, "DB">, account: AccountPlan): Promise<ApiError | null> {
  const free = room(account, COUNTED_KEYS);
  const [first] = await env.DB.batch(COUNTED_KEYS.map((key, i) => env.DB.prepare(
    `INSERT INTO usage_counters (user_id, entitlement, period, used)
     SELECT ?, ?, ?, 1 WHERE ${i ? "changes() > 0" : free.sql}
     ON CONFLICT (user_id, entitlement, period) DO UPDATE SET used = used + 1`,
  ).bind(account.userId, key, account.periods[COUNTED[key]].start, ...(i ? [] : free.args))));
  return first.meta.changes > 0 ? null : await noRoom(env, account, COUNTED_KEYS) ?? new ApiError(409, "Another request took the last one. Try again.");
}

/** Everything a plan says about starting these jobs. Checked when they are asked for, and the queue checks each again when it starts. */
export async function requireJobs(env: Pick<Env, "DB">, userId: string, jobs: { kind: string; quality: string | null }[]): Promise<void> {
  if (!jobs.length) return;
  const account = await accountPlan(env.DB, userId);
  for (const key of GENERATION_LIMITS) {
    const refusal = await overLimit(env.DB, account, key, jobs.length);
    if (refusal) throw refusal;
  }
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
  const keys = [...Object.keys(IN_USE), ...COUNTED_KEYS] as LimitKey[], uses = keys.map((key) => usage(account, key));
  const [counts, bytes] = await Promise.all([
    env.DB.prepare(`SELECT ${uses.map((use, i) => `(${use.sql}) AS n${i}`).join(", ")}`).bind(...uses.flatMap((use) => use.args)).first<Record<string, number>>(),
    measureStorage(env, userId).then((m) => m.usedBytes),
  ]);
  const used: Partial<Record<EntitlementKey, number>> = { "storage.bytes": bytes, ...Object.fromEntries(keys.map((key, i) => [key, counts![`n${i}`]])) };
  return {
    version: PLAN_MATRIX_VERSION,
    plan: account.plan,
    name: planInfo[account.plan].name,
    source: account.source,
    until: iso(account.until),
    period: account.billing && { start: iso(account.billing.start)!, end: iso(account.billing.end)! },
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
        used: used[key] ?? null, resetsAt: resetsAt(account, key), text: planLine(key, value),
      };
    }),
  };
}
