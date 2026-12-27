/**
 * Operations overview (#128): platform-wide aggregates for super admins.
 *
 * Every section is computed on its own inside `section()`, so one failing
 * source yields `unavailable` with a reason while the others still load. A
 * source that is missing (telemetry switched off, nothing recorded yet) is
 * reported as unavailable, never as zero.
 *
 * Freshness: `asOf` is query time; `sourceAsOf` is the newest timestamp in the
 * rows a section read. The API section reports stale collection (no rollup in
 * the window) as degraded with null figures, not as a measured zero. The
 * response carries ADMIN_CONTRACT_VERSION; docs/super-admin.md has the shape.
 *
 * Privacy: sections return counts, durations, route patterns, provider ids
 * and opaque job/export ids only. No query here selects an address, a name, a
 * prompt, a title, an R2 key, a comment, a token hash or a secret value.
 *
 * Timestamps in the tables come in two shapes (SQLite's "YYYY-MM-DD HH:MM:SS"
 * default and ISO strings written by the Worker), so time windows compare
 * unixepoch(column) rather than the text.
 */
import { deadLettersSince } from "../dead-letters";
import type { Env } from "../../env";
import { ADMIN_CONTRACT_VERSION } from "../../../shared/admin";
import { adminCapabilitySection } from "../capabilities";
import { scheduleReport, type TaskReport } from "../schedule";
import { allAdapters, adapterProblem } from "../adapters";
import { providers } from "../providers";
import { liveScene } from "../../db/deleted";
import { minuteOf, collectionEnabled } from "../../middleware/telemetry";

export type SectionStatus = "ok" | "degraded" | "unavailable";
export interface Section<T> {
  status: SectionStatus;
  /** When this section was computed (query time). */
  asOf: string;
  /**
   * The newest timestamp in the data the section was computed from (latest
   * rollup minute, latest auth event, latest job or export update...), or null
   * when the source holds no rows. Compare with asOf to tell a measured zero
   * from a source that has stopped being written.
   */
  sourceAsOf: string | null;
  reason: string | null;
  data?: T;
}

/** What a section's loader returns: data with an optional degradation, or a missing source. */
type Loaded<T> =
  | { data: T; degraded?: string | null; sourceAsOf: string | null }
  | { unavailable: string; sourceAsOf?: string | null };

async function section<T>(name: string, load: () => Promise<Loaded<T>>): Promise<Section<T>> {
  try {
    const result = await load();
    const asOf = new Date().toISOString();
    const sourceAsOf = result.sourceAsOf ?? null;
    if ("unavailable" in result)
      return { status: "unavailable", asOf, sourceAsOf, reason: result.unavailable };
    return result.degraded
      ? { status: "degraded", asOf, sourceAsOf, reason: result.degraded, data: result.data }
      : { status: "ok", asOf, sourceAsOf, reason: null, data: result.data };
  } catch (err) {
    // The detail goes to the log; the response only says the source failed.
    console.error(`Admin overview section ${name} failed:`, (err as Error)?.message ?? "unknown");
    return {
      status: "unavailable",
      asOf: new Date().toISOString(),
      sourceAsOf: null,
      reason: "source query failed",
    };
  }
}

/** Unix seconds (from SQL unixepoch) as an ISO string, or null. */
const fromEpoch = (value: number | null | undefined) =>
  value === null || value === undefined ? null : new Date(value * 1000).toISOString();
/** A rollup minute ("YYYY-MM-DDTHH:MM", UTC) as an ISO string. */
const fromMinute = (minute: string | null | undefined) => (minute ? `${minute}:00.000Z` : null);
/** The newest of several ISO timestamps, or null when none is present. */
const newestOf = (...values: (string | null)[]) =>
  values.filter((v): v is string => v !== null).sort().pop() ?? null;

export const API_WINDOW_MINUTES = 60;
/** A queued job older than this marks its section degraded. */
export const STALE_QUEUE_SECONDS = 10 * 60;
const DAY_SECONDS = 24 * 60 * 60;

const seconds = (ms: number) => Math.floor(ms / 1000);
const TELEMETRY_OFF = "telemetry is switched off";

/* ---------------------------------------------------------------------------
 * API errors and latency (from #127's rollups)
 * ------------------------------------------------------------------------ */

export interface ApiData {
  windowMinutes: number;
  /**
   * The window figures are null (not 0) when no rollup was written inside the
   * window: collection has stopped, so a zero would not be a measurement.
   */
  requests: number | null;
  errors5xx: number | null;
  errors4xx: number | null;
  p50Ms: number | null;
  maxMs: number | null;
  byRoute: { route: string; requests: number; errors5xx: number; avgMs: number }[] | null;
  recentErrors: { correlationId: string; route: string; status: number; at: string }[];
}

type RecentError = ApiData["recentErrors"][number];

async function recentErrors(env: Env, nowMs: number): Promise<RecentError[]> {
  const { results: errors } = await env.DB.prepare(
    `SELECT correlation_id, route, status, at FROM request_errors
      WHERE at >= ? ORDER BY at DESC LIMIT 10`,
  )
    .bind(new Date(nowMs - DAY_SECONDS * 1000).toISOString())
    .all<{ correlation_id: string; route: string; status: number; at: string }>();
  return errors.map((e) => ({
    correlationId: e.correlation_id,
    route: e.route,
    status: e.status,
    at: e.at,
  }));
}

async function apiSection(env: Env, nowMs: number): Promise<Loaded<ApiData>> {
  if (!(await collectionEnabled(env))) return { unavailable: TELEMETRY_OFF };
  const any = await env.DB.prepare("SELECT 1 AS ok FROM request_rollups LIMIT 1").first();
  if (!any) return { unavailable: "no request telemetry recorded yet" };
  // Existence first, then the newest minute: an empty table and a stale
  // collector are reported differently.
  const newest = await env.DB.prepare("SELECT MAX(minute) AS minute FROM request_rollups").first<{
    minute: string | null;
  }>();
  if (!newest?.minute) return { unavailable: "no request telemetry recorded yet" };
  const sourceAsOf = fromMinute(newest.minute);

  const since = minuteOf(nowMs - API_WINDOW_MINUTES * 60 * 1000);
  if (newest.minute <= since) {
    // Telemetry is on but nothing has been written inside the window: the
    // collector is stale, so the window figures are unknown, not zero.
    return {
      data: {
        windowMinutes: API_WINDOW_MINUTES,
        requests: null,
        errors5xx: null,
        errors4xx: null,
        p50Ms: null,
        maxMs: null,
        byRoute: null,
        recentErrors: await recentErrors(env, nowMs),
      },
      degraded: `no telemetry in the last ${API_WINDOW_MINUTES} minutes`,
      sourceAsOf,
    };
  }
  const { results: rows } = await env.DB.prepare(
    `SELECT route, status_class, SUM(count) AS count, SUM(total_ms) AS total_ms, MAX(max_ms) AS max_ms
       FROM request_rollups WHERE minute > ? GROUP BY route, status_class`,
  )
    .bind(since)
    .all<{ route: string; status_class: string; count: number; total_ms: number; max_ms: number }>();

  let requests = 0,
    errors5xx = 0,
    errors4xx = 0,
    maxMs: number | null = null;
  const routes = new Map<string, { requests: number; errors5xx: number; totalMs: number }>();
  for (const row of rows) {
    requests += row.count;
    if (row.status_class === "5xx") errors5xx += row.count;
    if (row.status_class === "4xx") errors4xx += row.count;
    maxMs = maxMs === null ? row.max_ms : Math.max(maxMs, row.max_ms);
    const entry = routes.get(row.route) ?? { requests: 0, errors5xx: 0, totalMs: 0 };
    entry.requests += row.count;
    entry.totalMs += row.total_ms;
    if (row.status_class === "5xx") entry.errors5xx += row.count;
    routes.set(row.route, entry);
  }

  // Approximate median: rollups keep sums, not samples, so this is the
  // average duration of the route/status group in which the middle request
  // falls once the groups are ordered by their average.
  let p50Ms: number | null = null;
  const groups = rows
    .filter((r) => r.count > 0)
    .map((r) => ({ avg: r.total_ms / r.count, count: r.count }))
    .sort((a, b) => a.avg - b.avg);
  let seen = 0;
  for (const group of groups) {
    seen += group.count;
    if (seen * 2 >= requests) {
      p50Ms = Math.round(group.avg);
      break;
    }
  }

  return {
    data: {
      windowMinutes: API_WINDOW_MINUTES,
      requests,
      errors5xx,
      errors4xx,
      p50Ms,
      maxMs,
      byRoute: [...routes.entries()]
        .map(([route, r]) => ({
          route,
          requests: r.requests,
          errors5xx: r.errors5xx,
          avgMs: Math.round(r.totalMs / r.requests),
        }))
        .sort((a, b) => b.requests - a.requests || a.route.localeCompare(b.route))
        .slice(0, 20),
      recentErrors: await recentErrors(env, nowMs),
    },
    degraded: errors5xx > 0 ? `${errors5xx} server error(s) in the last ${API_WINDOW_MINUTES} minutes` : null,
    sourceAsOf,
  };
}

/* ---------------------------------------------------------------------------
 * Queue lag by workload
 * ------------------------------------------------------------------------ */

export interface Workload {
  workload: "generation" | "export";
  queued: number;
  running: number;
  oldestQueuedSeconds: number | null;
  failedLast24h: number;
  succeededLast24h: number;
  /**
   * #159 stopped statuses (migration 0014), reached in the last 24 hours.
   * They are terminal and never counted as queued, running, failed or
   * succeeded. Null for a workload that has no such status: exports have no
   * blocked or interrupted state. An export cancelled by its owner (#160,
   * migration 0015) keeps status 'failed' with cancelled_at set; it is counted
   * as cancelled, never as failed. Interrupted jobs are work lost mid-flight
   * and degrade the queue section; cancelled work is an owner's choice and
   * blocked jobs never started, so both are reported but do not.
   */
  blockedLast24h: number | null;
  interruptedLast24h: number | null;
  cancelledLast24h: number | null;
  /**
   * Retry continuations created in the last 24 hours (generation_jobs rows
   * with retry_of set, migration 0012). Null for a workload whose retries are
   * not recorded in D1 (exports retry as queue messages only).
   */
  retriedLast24h: number | null;
  /** Retry continuations still queued: a retry was requested and has not started. Null as above. */
  awaitingRetry: number | null;
}

interface WorkloadRow {
  queued: number | null;
  running: number | null;
  oldest: number | null;
  failed: number | null;
  succeeded: number | null;
  blocked: number | null;
  interrupted: number | null;
  cancelled: number | null;
  retried: number | null;
  awaiting: number | null;
  newest: number | null;
}

/**
 * The status an export package is reported with. #160 (migration 0015) keeps
 * an owner-cancelled package at status 'failed' and sets cancelled_at; the
 * product API reports it as 'cancelled' (routes/exports.ts), and so does every
 * admin read.
 */
export const EXPORT_STATUS_SQL = "(CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' ELSE status END)";

type Stopped = "blocked" | "interrupted" | "cancelled";

/**
 * `status` is the SQL expression for a row's reported status, `finished` for
 * when it reached it. `retries` says whether the table records retry
 * continuations (retry_of). `stopped` lists which of #159's stopped statuses
 * the workload can reach: all three for generation_jobs (migration 0014),
 * only 'cancelled' for export_packages (migration 0015).
 * Returns the newest update time alongside, for the section's sourceAsOf.
 */
async function workload(
  env: Env,
  name: Workload["workload"],
  table: "generation_jobs" | "export_packages",
  status: string,
  finished: string,
  retries: boolean,
  stopped: readonly Stopped[],
  nowMs: number,
): Promise<{ workload: Workload; newest: string | null }> {
  const dayAgo = seconds(nowMs) - DAY_SECONDS;
  const retryColumns = retries
    ? `SUM(retry_of IS NOT NULL AND unixepoch(created_at) >= ?1) AS retried,
            SUM(retry_of IS NOT NULL AND ${status} = 'queued') AS awaiting,`
    : "NULL AS retried, NULL AS awaiting,";
  const stoppedColumns = (["blocked", "interrupted", "cancelled"] as const)
    .map((s) =>
      stopped.includes(s) ? `SUM(${status} = '${s}' AND unixepoch(${finished}) >= ?1) AS ${s},` : `NULL AS ${s},`,
    )
    .join("\n            ");
  const row = await env.DB.prepare(
    `SELECT SUM(${status} = 'queued') AS queued,
            SUM(${status} = 'running') AS running,
            MIN(CASE WHEN ${status} = 'queued' THEN unixepoch(created_at) END) AS oldest,
            SUM(${status} = 'failed' AND unixepoch(${finished}) >= ?1) AS failed,
            SUM(${status} = 'succeeded' AND unixepoch(${finished}) >= ?1) AS succeeded,
            ${retryColumns}
            ${stoppedColumns}
            MAX(unixepoch(updated_at)) AS newest
       FROM ${table}`,
  )
    .bind(dayAgo)
    .first<WorkloadRow>();
  return {
    workload: {
      workload: name,
      queued: row?.queued ?? 0,
      running: row?.running ?? 0,
      oldestQueuedSeconds:
        row?.oldest === null || row?.oldest === undefined
          ? null
          : Math.max(0, seconds(nowMs) - row.oldest),
      failedLast24h: row?.failed ?? 0,
      succeededLast24h: row?.succeeded ?? 0,
      blockedLast24h: stopped.includes("blocked") ? (row?.blocked ?? 0) : null,
      interruptedLast24h: stopped.includes("interrupted") ? (row?.interrupted ?? 0) : null,
      cancelledLast24h: stopped.includes("cancelled") ? (row?.cancelled ?? 0) : null,
      retriedLast24h: retries ? (row?.retried ?? 0) : null,
      awaitingRetry: retries ? (row?.awaiting ?? 0) : null,
    },
    newest: fromEpoch(row?.newest),
  };
}

const generationWorkload = (env: Env, nowMs: number) =>
  workload(env, "generation", "generation_jobs", "status", "COALESCE(finished_at, updated_at)", true,
    ["blocked", "interrupted", "cancelled"], nowMs);
const exportWorkload = (env: Env, nowMs: number) =>
  workload(env, "export", "export_packages", EXPORT_STATUS_SQL, "COALESCE(cancelled_at, updated_at)", false,
    ["cancelled"], nowMs);

const stale = (w: Workload) =>
  w.oldestQueuedSeconds !== null && w.oldestQueuedSeconds > STALE_QUEUE_SECONDS;

async function queueSection(env: Env, nowMs: number): Promise<Loaded<{ workloads: Workload[] }>> {
  const [lost, ...loaded] = await Promise.all([
    deadLettersSince(env, new Date(nowMs - 24 * 60 * 60 * 1000).toISOString()),
    generationWorkload(env, nowMs),
    exportWorkload(env, nowMs),
  ]);
  const workloads = loaded.map((l) => l.workload);
  const lagging = workloads.filter(stale).map((w) => w.workload);
  const interrupted = workloads.filter((w) => (w.interruptedLast24h ?? 0) > 0);
  const reasons = [
    lagging.length
      ? `oldest queued ${lagging.join(" and ")} work has waited over ${STALE_QUEUE_SECONDS / 60} minutes`
      : null,
    lost ? `${lost} queue message(s) failed every delivery in the last 24 hours` : null,
    ...interrupted.map((w) => `${w.interruptedLast24h} ${w.workload} job(s) interrupted in the last 24 hours`),
  ].filter((r): r is string => r !== null);
  return {
    data: { workloads },
    degraded: reasons.length ? reasons.join("; ") : null,
    sourceAsOf: newestOf(...loaded.map((l) => l.newest)),
  };
}

/* ---------------------------------------------------------------------------
 * Providers
 * ------------------------------------------------------------------------ */

export interface ProviderStatus {
  id: string;
  /**
   * unavailable: the provider cannot run here (a secret or binding is
   * absent), reason "not configured", and no outcome counts.
   * degraded: configured, but it failed more jobs than it completed in the
   * last 24 hours. ok: configured otherwise.
   */
  status: SectionStatus;
  configured: boolean;
  reason: string | null;
  /** Null, not 0, when the provider is not configured. */
  failedLast24h: number | null;
  succeededLast24h: number | null;
}

/**
 * Whether each provider in the register can run on this deployment. Only the
 * presence of its secrets and bindings is read; no value is returned, and the
 * reason does not name the variables.
 */
function providerConfigured(env: Env, id: string): boolean {
  const adapters = allAdapters().filter((a) => a.provider === id);
  // Workers AI providers run through the AI binding, not through an adapter.
  if (!adapters.length) return id.startsWith("workersai") && !!env.AI;
  return adapters.every((adapter) => adapterProblem(env, adapter) === null);
}

async function providersSection(
  env: Env,
  nowMs: number,
): Promise<Loaded<{ providers: ProviderStatus[] }>> {
  const { results } = await env.DB.prepare(
    `SELECT provider,
            SUM(status = 'failed') AS failed,
            SUM(status = 'succeeded') AS succeeded
       FROM generation_jobs
      WHERE provider IS NOT NULL AND status IN ('failed','succeeded')
        AND unixepoch(COALESCE(finished_at, updated_at)) >= ?
      GROUP BY provider`,
  )
    .bind(seconds(nowMs) - DAY_SECONDS)
    .all<{ provider: string; failed: number; succeeded: number }>();
  const outcomes = new Map(results.map((r) => [r.provider, r]));
  const newest = await env.DB.prepare(
    `SELECT MAX(unixepoch(COALESCE(finished_at, updated_at))) AS newest
       FROM generation_jobs WHERE provider IS NOT NULL`,
  ).first<{ newest: number | null }>();

  const list = Object.keys(providers).map((id): ProviderStatus => {
    if (!providerConfigured(env, id))
      return {
        id,
        status: "unavailable",
        configured: false,
        reason: "not configured",
        failedLast24h: null,
        succeededLast24h: null,
      };
    const failed = outcomes.get(id)?.failed ?? 0;
    const succeeded = outcomes.get(id)?.succeeded ?? 0;
    const failing = failed > succeeded;
    return {
      id,
      status: failing ? "degraded" : "ok",
      configured: true,
      reason: failing ? "failed more jobs than it completed in the last 24 hours" : null,
      failedLast24h: failed,
      succeededLast24h: succeeded,
    };
  });
  const unconfigured = list.filter((p) => p.status === "unavailable").length;
  const failing = list.filter((p) => p.status === "degraded").length;
  return {
    data: { providers: list },
    degraded: [
      failing ? `${failing} provider(s) failed more jobs than they completed in the last 24 hours` : null,
      unconfigured ? `${unconfigured} provider(s) not configured` : null,
    ].filter(Boolean).join("; ") || null,
    sourceAsOf: fromEpoch(newest?.newest),
  };
}

/* ---------------------------------------------------------------------------
 * Usage and credit cost
 * ------------------------------------------------------------------------ */

export interface UsageData {
  users: number;
  newUsers7d: number;
  scenes: number;
  jobsLast24h: number;
  creditsLast24h: number;
  creditsLast30d: number;
  tiers: { concept: number; studio: number; production: number };
}

async function usageSection(env: Env, nowMs: number): Promise<Loaded<UsageData>> {
  const nowSeconds = seconds(nowMs);
  const [users, scenes, jobs] = await env.DB.batch<Record<string, number | null>>([
    env.DB.prepare(
      `SELECT COUNT(*) AS users,
              MAX(unixepoch(created_at)) AS newest,
              SUM(unixepoch(created_at) >= ?) AS new_users,
              SUM(subscription_tier = 'concept') AS concept,
              SUM(subscription_tier = 'studio') AS studio,
              SUM(subscription_tier = 'production') AS production
         FROM users`,
    ).bind(nowSeconds - 7 * DAY_SECONDS),
    env.DB.prepare(`SELECT COUNT(*) AS scenes, MAX(unixepoch(created_at)) AS newest FROM scenes WHERE ${liveScene("scenes.id")}`),
    // Credits sum every quote recorded on a job row created in the window,
    // the same rule the owner's own usage report applies.
    env.DB.prepare(
      `SELECT SUM(unixepoch(created_at) >= ?1) AS jobs_day,
              SUM(CASE WHEN unixepoch(created_at) >= ?1 THEN cost_credits END) AS credits_day,
              SUM(CASE WHEN unixepoch(created_at) >= ?2 THEN cost_credits END) AS credits_month,
              MAX(unixepoch(created_at)) AS newest
         FROM generation_jobs`,
    ).bind(nowSeconds - DAY_SECONDS, nowSeconds - 30 * DAY_SECONDS),
  ]);
  const u = users.results[0] ?? {};
  const sc = scenes.results[0] ?? {};
  const j = jobs.results[0] ?? {};
  return {
    data: {
      users: u.users ?? 0,
      newUsers7d: u.new_users ?? 0,
      scenes: sc.scenes ?? 0,
      jobsLast24h: j.jobs_day ?? 0,
      creditsLast24h: j.credits_day ?? 0,
      creditsLast30d: j.credits_month ?? 0,
      tiers: {
        concept: u.concept ?? 0,
        studio: u.studio ?? 0,
        production: u.production ?? 0,
      },
    },
    sourceAsOf: newestOf(fromEpoch(u.newest), fromEpoch(sc.newest), fromEpoch(j.newest)),
  };
}

/* ---------------------------------------------------------------------------
 * Storage probes
 * ------------------------------------------------------------------------ */

export interface Probe {
  ok: boolean;
  latencyMs: number | null;
}

async function probe(run: () => Promise<unknown>): Promise<Probe> {
  const started = Date.now();
  try {
    await run();
    return { ok: true, latencyMs: Date.now() - started };
  } catch {
    return { ok: false, latencyMs: null };
  }
}

async function storageSection(env: Env, nowMs: number): Promise<Loaded<{ d1: Probe; r2: Probe }>> {
  const [d1, r2] = await Promise.all([
    probe(() => env.DB.prepare("SELECT 1").first()),
    // A head of a key that never exists: exercises the bucket, reads no object
    // and lists no keys.
    probe(() => env.BUCKET.head("__admin-health-probe__")),
  ]);
  const failed = [!d1.ok && "D1", !r2.ok && "R2"].filter(Boolean);
  return {
    data: { d1, r2 },
    degraded: failed.length ? `${failed.join(" and ")} probe failed` : null,
    // The probes are live measurements: the source is as fresh as the request.
    sourceAsOf: new Date(nowMs).toISOString(),
  };
}

/* ---------------------------------------------------------------------------
 * Exports
 * ------------------------------------------------------------------------ */

export interface ExportsData {
  failedLast24h: number;
  succeededLast24h: number;
  /** Packages cancelled by their owner in the last 24 hours (#160); not failures. */
  cancelledLast24h: number;
  queued: number;
  oldestQueuedSeconds: number | null;
  recentFailures: { packageId: string; kind: string; at: string }[];
}

async function exportsSection(env: Env, nowMs: number): Promise<Loaded<ExportsData>> {
  const { workload: totals, newest } = await exportWorkload(env, nowMs);
  // The newest failures of the last seven days, by opaque package id. An
  // owner-cancelled package (cancelled_at set, #160) is not a failure.
  const { results } = await env.DB.prepare(
    `SELECT id, kind, updated_at FROM export_packages
      WHERE status = 'failed' AND cancelled_at IS NULL AND unixepoch(updated_at) >= ?
      ORDER BY unixepoch(updated_at) DESC, id DESC LIMIT 10`,
  )
    .bind(seconds(nowMs) - 7 * DAY_SECONDS)
    .all<{ id: string; kind: string; updated_at: string }>();
  return {
    data: {
      failedLast24h: totals.failedLast24h,
      succeededLast24h: totals.succeededLast24h,
      cancelledLast24h: totals.cancelledLast24h ?? 0,
      queued: totals.queued,
      oldestQueuedSeconds: totals.oldestQueuedSeconds,
      recentFailures: results.map((r) => ({
        packageId: r.id,
        kind: r.kind,
        at: toIso(r.updated_at),
      })),
    },
    degraded: [
      totals.failedLast24h ? `${totals.failedLast24h} export(s) failed in the last 24 hours` : null,
      stale(totals) ? `oldest queued export has waited over ${STALE_QUEUE_SECONDS / 60} minutes` : null,
    ].filter(Boolean).join("; ") || null,
    sourceAsOf: newest,
  };
}

/** SQLite's "YYYY-MM-DD HH:MM:SS" (UTC) or an ISO string, as an ISO string. */
function toIso(value: string): string {
  const ms = Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(ms) ? value : new Date(ms).toISOString();
}

/* ---------------------------------------------------------------------------
 * Auth trends
 * ------------------------------------------------------------------------ */

export interface AuthData {
  signInsLast24h: number;
  failedSignInsLast24h: number;
  rateLimitedLast24h: number;
  activeSessions: number;
}

async function authSection(env: Env, nowMs: number): Promise<Loaded<AuthData>> {
  if (!(await collectionEnabled(env))) return { unavailable: TELEMETRY_OFF };
  const any = await env.DB.prepare("SELECT 1 AS ok FROM auth_events LIMIT 1").first();
  if (!any) return { unavailable: "no sign-in telemetry recorded yet" };
  const newest = await env.DB.prepare("SELECT MAX(minute) AS minute FROM auth_events").first<{
    minute: string | null;
  }>();
  if (!newest?.minute) return { unavailable: "no sign-in telemetry recorded yet" };

  const events = await env.DB.prepare(
    `SELECT SUM(CASE WHEN kind LIKE 'signin.success.%' THEN count END) AS ok,
            SUM(CASE WHEN kind LIKE 'signin.failure.%' THEN count END) AS failed,
            SUM(CASE WHEN kind = 'rate_limited.RL_AUTH' THEN count END) AS limited
       FROM auth_events WHERE minute > ?`,
  )
    .bind(minuteOf(nowMs - DAY_SECONDS * 1000))
    .first<{ ok: number | null; failed: number | null; limited: number | null }>();
  const sessions = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?")
    .bind(seconds(nowMs))
    .first<{ n: number }>();

  const data: AuthData = {
    signInsLast24h: events?.ok ?? 0,
    failedSignInsLast24h: events?.failed ?? 0,
    rateLimitedLast24h: events?.limited ?? 0,
    activeSessions: sessions?.n ?? 0,
  };
  return {
    data,
    degraded: [
      data.failedSignInsLast24h >= 10 && data.failedSignInsLast24h > data.signInsLast24h
        ? "failed sign-ins outnumber successful ones in the last 24 hours" : null,
      data.rateLimitedLast24h ? `${data.rateLimitedLast24h} sign-in attempt(s) were rate limited in the last 24 hours` : null,
    ].filter(Boolean).join("; ") || null,
    sourceAsOf: fromMinute(newest.minute),
  };
}

/* ---------------------------------------------------------------------------
 * Connectors (MCP)
 * ------------------------------------------------------------------------ */

export interface ConnectorsData {
  activeTokens: number;
  revokedTokens: number;
  tokensUsedLast24h: number;
  /** HTTP 4xx and 5xx answers on /api/mcp; null when telemetry cannot say. */
  mcpErrorsLast24h: number | null;
}

async function connectorsSection(env: Env, nowMs: number): Promise<Loaded<ConnectorsData>> {
  const tokens = await env.DB.prepare(
    `SELECT SUM(revoked_at IS NULL) AS active,
            SUM(revoked_at IS NOT NULL) AS revoked,
            SUM(revoked_at IS NULL AND unixepoch(last_used_at) >= ?) AS used,
            MAX(MAX(unixepoch(created_at), COALESCE(unixepoch(last_used_at), 0),
                    COALESCE(unixepoch(revoked_at), 0))) AS newest
       FROM api_tokens`,
  )
    .bind(seconds(nowMs) - DAY_SECONDS)
    .first<{ active: number | null; revoked: number | null; used: number | null; newest: number | null }>();

  let mcpErrors: number | null = null;
  let mcpServerErrors = 0;
  if ((await collectionEnabled(env)) && (await env.DB.prepare("SELECT 1 AS ok FROM request_rollups LIMIT 1").first())) {
    const row = await env.DB.prepare(
      `SELECT SUM(CASE WHEN status_class IN ('4xx','5xx') THEN count END) AS errors,
              SUM(CASE WHEN status_class = '5xx' THEN count END) AS server
         FROM request_rollups
        WHERE minute > ? AND (route = '/api/mcp' OR route LIKE '/api/mcp/%')`,
    )
      .bind(minuteOf(nowMs - DAY_SECONDS * 1000))
      .first<{ errors: number | null; server: number | null }>();
    mcpErrors = row?.errors ?? 0;
    mcpServerErrors = row?.server ?? 0;
  }

  return {
    data: {
      activeTokens: tokens?.active ?? 0,
      revokedTokens: tokens?.revoked ?? 0,
      tokensUsedLast24h: tokens?.used ?? 0,
      mcpErrorsLast24h: mcpErrors,
    },
    degraded: mcpServerErrors
      ? `${mcpServerErrors} MCP server error(s) in the last 24 hours`
      : null,
    sourceAsOf: fromEpoch(tokens?.newest),
  };
}

/* ---------------------------------------------------------------------------
 * Hourly jobs (#1323)
 * ------------------------------------------------------------------------ */

export function scheduleTrouble(tasks: TaskReport[]): string | null {
  const late = tasks.filter((t) => t.late).length;
  const failing = tasks.filter((t) => !t.late && t.lastFailedAt && t.lastFailedAt > (t.lastOkAt ?? "")).length;
  return [
    late ? `${late} hourly job(s) have not worked for over two hours` : null,
    failing ? `${failing} hourly job(s) failed on the last run` : null,
  ].filter(Boolean).join("; ") || null;
}

async function scheduleSection(env: Env, nowMs: number): Promise<Loaded<{ tasks: TaskReport[] }>> {
  const tasks = await scheduleReport(env, nowMs);
  return {
    data: { tasks },
    degraded: scheduleTrouble(tasks),
    sourceAsOf: newestOf(...tasks.flatMap((t) => [t.lastOkAt, t.lastFailedAt])),
  };
}

/* ---------------------------------------------------------------------------
 * Overview and incident drill-down
 * ------------------------------------------------------------------------ */

export async function buildOverview(env: Env, nowMs = Date.now()) {
  const [api, queue, providersStatus, usage, storage, exportsStatus, auth, connectors, capabilities, schedule] =
    await Promise.all([
      section("api", () => apiSection(env, nowMs)),
      section("queue", () => queueSection(env, nowMs)),
      section("providers", () => providersSection(env, nowMs)),
      section("usage", () => usageSection(env, nowMs)),
      section("storage", () => storageSection(env, nowMs)),
      section("exports", () => exportsSection(env, nowMs)),
      section("auth", () => authSection(env, nowMs)),
      section("connectors", () => connectorsSection(env, nowMs)),
      // #132 environment readiness: docs/capabilities.md.
      section("capabilities", () => adminCapabilitySection(env, nowMs)),
      section("schedule", () => scheduleSection(env, nowMs)),
    ]);
  return {
    contractVersion: ADMIN_CONTRACT_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    sections: {
      api,
      queue,
      providers: providersStatus,
      usage,
      storage,
      exports: exportsStatus,
      auth,
      connectors,
      capabilities,
      schedule,
    },
  };
}

type Linked = { id: string; kind: string; status: string } | null;

/** One sampled failing request and the job or export it concerned, by id only. */
export async function findIncident(env: Env, correlationId: string) {
  const row = await env.DB.prepare(
    `SELECT correlation_id, at, route, status, duration_ms, job_id, export_id
       FROM request_errors WHERE correlation_id = ?`,
  )
    .bind(correlationId)
    .first<{
      correlation_id: string;
      at: string;
      route: string;
      status: number;
      duration_ms: number;
      job_id: string | null;
      export_id: string | null;
    }>();
  if (!row) return null;
  const job: Linked = row.job_id
    ? await env.DB.prepare("SELECT id, kind, status FROM generation_jobs WHERE id = ?")
        .bind(row.job_id)
        .first<NonNullable<Linked>>()
    : null;
  const exported: Linked = row.export_id
    ? await env.DB.prepare(`SELECT id, kind, ${EXPORT_STATUS_SQL} AS status FROM export_packages WHERE id = ?`)
        .bind(row.export_id)
        .first<NonNullable<Linked>>()
    : null;
  return {
    correlationId: row.correlation_id,
    route: row.route,
    status: row.status,
    at: row.at,
    durationMs: row.duration_ms,
    job,
    export: exported,
  };
}
