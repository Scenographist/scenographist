/**
 * Operations overview (#128): platform-wide aggregates for super admins.
 *
 * Every section is computed on its own inside `section()`, so one failing
 * source yields `unavailable` with a reason while the others still load. A
 * source that is missing (telemetry switched off, nothing recorded yet) is
 * reported as unavailable, never as zero.
 *
 * Privacy: sections return counts, durations, route patterns, provider ids
 * and opaque job/export ids only. No query here selects an address, a name, a
 * prompt, a title, an R2 key, a comment, a token hash or a secret value.
 *
 * Timestamps in the tables come in two shapes (SQLite's "YYYY-MM-DD HH:MM:SS"
 * default and ISO strings written by the Worker), so time windows compare
 * unixepoch(column) rather than the text.
 */
import type { Env } from "../../env";
import { allAdapters, adapterProblem } from "../adapters";
import { providers } from "../providers";
import { minuteOf, collectionEnabled } from "../../middleware/telemetry";

export type SectionStatus = "ok" | "degraded" | "unavailable";
export interface Section<T> {
  status: SectionStatus;
  asOf: string;
  reason: string | null;
  data?: T;
}

/** What a section's loader returns: data with an optional degradation, or a missing source. */
type Loaded<T> = { data: T; degraded?: string | null } | { unavailable: string };

async function section<T>(name: string, load: () => Promise<Loaded<T>>): Promise<Section<T>> {
  try {
    const result = await load();
    const asOf = new Date().toISOString();
    if ("unavailable" in result) return { status: "unavailable", asOf, reason: result.unavailable };
    return result.degraded
      ? { status: "degraded", asOf, reason: result.degraded, data: result.data }
      : { status: "ok", asOf, reason: null, data: result.data };
  } catch (err) {
    // The detail goes to the log; the response only says the source failed.
    console.error(`Admin overview section ${name} failed:`, (err as Error)?.message ?? "unknown");
    return { status: "unavailable", asOf: new Date().toISOString(), reason: "source query failed" };
  }
}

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
  requests: number;
  errors5xx: number;
  errors4xx: number;
  p50Ms: number | null;
  maxMs: number | null;
  byRoute: { route: string; requests: number; errors5xx: number; avgMs: number }[];
  recentErrors: { correlationId: string; route: string; status: number; at: string }[];
}

async function apiSection(env: Env, nowMs: number): Promise<Loaded<ApiData>> {
  if (!(await collectionEnabled(env))) return { unavailable: TELEMETRY_OFF };
  const any = await env.DB.prepare("SELECT 1 AS ok FROM request_rollups LIMIT 1").first();
  if (!any) return { unavailable: "no request telemetry recorded yet" };

  const since = minuteOf(nowMs - API_WINDOW_MINUTES * 60 * 1000);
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

  const { results: errors } = await env.DB.prepare(
    `SELECT correlation_id, route, status, at FROM request_errors
      WHERE at >= ? ORDER BY at DESC LIMIT 10`,
  )
    .bind(new Date(nowMs - DAY_SECONDS * 1000).toISOString())
    .all<{ correlation_id: string; route: string; status: number; at: string }>();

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
      recentErrors: errors.map((e) => ({
        correlationId: e.correlation_id,
        route: e.route,
        status: e.status,
        at: e.at,
      })),
    },
    degraded: errors5xx > 0 ? `${errors5xx} server error(s) in the last ${API_WINDOW_MINUTES} minutes` : null,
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
}

interface WorkloadRow {
  queued: number | null;
  running: number | null;
  oldest: number | null;
  failed: number | null;
  succeeded: number | null;
}

/** `finished` is the SQL expression for when a row reached its final status. */
async function workload(
  env: Env,
  name: Workload["workload"],
  table: "generation_jobs" | "export_packages",
  finished: string,
  nowMs: number,
): Promise<Workload> {
  const dayAgo = seconds(nowMs) - DAY_SECONDS;
  const row = await env.DB.prepare(
    `SELECT SUM(status = 'queued') AS queued,
            SUM(status = 'running') AS running,
            MIN(CASE WHEN status = 'queued' THEN unixepoch(created_at) END) AS oldest,
            SUM(status = 'failed' AND unixepoch(${finished}) >= ?1) AS failed,
            SUM(status = 'succeeded' AND unixepoch(${finished}) >= ?1) AS succeeded
       FROM ${table}`,
  )
    .bind(dayAgo)
    .first<WorkloadRow>();
  return {
    workload: name,
    queued: row?.queued ?? 0,
    running: row?.running ?? 0,
    oldestQueuedSeconds:
      row?.oldest === null || row?.oldest === undefined
        ? null
        : Math.max(0, seconds(nowMs) - row.oldest),
    failedLast24h: row?.failed ?? 0,
    succeededLast24h: row?.succeeded ?? 0,
  };
}

const generationWorkload = (env: Env, nowMs: number) =>
  workload(env, "generation", "generation_jobs", "COALESCE(finished_at, updated_at)", nowMs);
const exportWorkload = (env: Env, nowMs: number) =>
  workload(env, "export", "export_packages", "updated_at", nowMs);

const stale = (w: Workload) =>
  w.oldestQueuedSeconds !== null && w.oldestQueuedSeconds > STALE_QUEUE_SECONDS;

async function queueSection(env: Env, nowMs: number): Promise<Loaded<{ workloads: Workload[] }>> {
  const workloads = await Promise.all([generationWorkload(env, nowMs), exportWorkload(env, nowMs)]);
  const lagging = workloads.filter(stale).map((w) => w.workload);
  return {
    data: { workloads },
    degraded: lagging.length
      ? `oldest queued ${lagging.join(" and ")} work has waited over ${STALE_QUEUE_SECONDS / 60} minutes`
      : null,
  };
}

/* ---------------------------------------------------------------------------
 * Providers
 * ------------------------------------------------------------------------ */

export interface ProviderStatus {
  id: string;
  configured: boolean;
  reason: string | null;
  failedLast24h: number;
  succeededLast24h: number;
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

  const list = Object.keys(providers).map((id): ProviderStatus => {
    const configured = providerConfigured(env, id);
    return {
      id,
      configured,
      reason: configured ? null : "not configured",
      failedLast24h: outcomes.get(id)?.failed ?? 0,
      succeededLast24h: outcomes.get(id)?.succeeded ?? 0,
    };
  });
  const unconfigured = list.filter((p) => !p.configured).length;
  const failing = list.filter((p) => p.failedLast24h > p.succeededLast24h).length;
  return {
    data: { providers: list },
    degraded: unconfigured
      ? `${unconfigured} provider(s) not configured`
      : failing
        ? `${failing} provider(s) failed more jobs than they completed in the last 24 hours`
        : null,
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
              SUM(unixepoch(created_at) >= ?) AS new_users,
              SUM(subscription_tier = 'concept') AS concept,
              SUM(subscription_tier = 'studio') AS studio,
              SUM(subscription_tier = 'production') AS production
         FROM users`,
    ).bind(nowSeconds - 7 * DAY_SECONDS),
    env.DB.prepare("SELECT COUNT(*) AS scenes FROM scenes"),
    // Credits sum every quote recorded on a job row created in the window,
    // the same rule the owner's own usage report applies.
    env.DB.prepare(
      `SELECT SUM(unixepoch(created_at) >= ?1) AS jobs_day,
              SUM(CASE WHEN unixepoch(created_at) >= ?1 THEN cost_credits END) AS credits_day,
              SUM(CASE WHEN unixepoch(created_at) >= ?2 THEN cost_credits END) AS credits_month
         FROM generation_jobs`,
    ).bind(nowSeconds - DAY_SECONDS, nowSeconds - 30 * DAY_SECONDS),
  ]);
  const u = users.results[0] ?? {};
  const j = jobs.results[0] ?? {};
  return {
    data: {
      users: u.users ?? 0,
      newUsers7d: u.new_users ?? 0,
      scenes: scenes.results[0]?.scenes ?? 0,
      jobsLast24h: j.jobs_day ?? 0,
      creditsLast24h: j.credits_day ?? 0,
      creditsLast30d: j.credits_month ?? 0,
      tiers: {
        concept: u.concept ?? 0,
        studio: u.studio ?? 0,
        production: u.production ?? 0,
      },
    },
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

async function storageSection(env: Env): Promise<Loaded<{ d1: Probe; r2: Probe }>> {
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
  };
}

/* ---------------------------------------------------------------------------
 * Exports
 * ------------------------------------------------------------------------ */

export interface ExportsData {
  failedLast24h: number;
  succeededLast24h: number;
  queued: number;
  oldestQueuedSeconds: number | null;
  recentFailures: { packageId: string; kind: string; at: string }[];
}

async function exportsSection(env: Env, nowMs: number): Promise<Loaded<ExportsData>> {
  const totals = await exportWorkload(env, nowMs);
  // The newest failures of the last seven days, by opaque package id.
  const { results } = await env.DB.prepare(
    `SELECT id, kind, updated_at FROM export_packages
      WHERE status = 'failed' AND unixepoch(updated_at) >= ?
      ORDER BY unixepoch(updated_at) DESC, id DESC LIMIT 10`,
  )
    .bind(seconds(nowMs) - 7 * DAY_SECONDS)
    .all<{ id: string; kind: string; updated_at: string }>();
  return {
    data: {
      failedLast24h: totals.failedLast24h,
      succeededLast24h: totals.succeededLast24h,
      queued: totals.queued,
      oldestQueuedSeconds: totals.oldestQueuedSeconds,
      recentFailures: results.map((r) => ({
        packageId: r.id,
        kind: r.kind,
        at: toIso(r.updated_at),
      })),
    },
    degraded: totals.failedLast24h
      ? `${totals.failedLast24h} export(s) failed in the last 24 hours`
      : stale(totals)
        ? `oldest queued export has waited over ${STALE_QUEUE_SECONDS / 60} minutes`
        : null,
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
    degraded: data.rateLimitedLast24h
      ? `${data.rateLimitedLast24h} sign-in attempt(s) were rate limited in the last 24 hours`
      : data.failedSignInsLast24h >= 10 && data.failedSignInsLast24h > data.signInsLast24h
        ? "failed sign-ins outnumber successful ones in the last 24 hours"
        : null,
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
            SUM(revoked_at IS NULL AND unixepoch(last_used_at) >= ?) AS used
       FROM api_tokens`,
  )
    .bind(seconds(nowMs) - DAY_SECONDS)
    .first<{ active: number | null; revoked: number | null; used: number | null }>();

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
  };
}

/* ---------------------------------------------------------------------------
 * Overview and incident drill-down
 * ------------------------------------------------------------------------ */

export async function buildOverview(env: Env, nowMs = Date.now()) {
  const [api, queue, providersStatus, usage, storage, exportsStatus, auth, connectors] =
    await Promise.all([
      section("api", () => apiSection(env, nowMs)),
      section("queue", () => queueSection(env, nowMs)),
      section("providers", () => providersSection(env, nowMs)),
      section("usage", () => usageSection(env, nowMs)),
      section("storage", () => storageSection(env)),
      section("exports", () => exportsSection(env, nowMs)),
      section("auth", () => authSection(env, nowMs)),
      section("connectors", () => connectorsSection(env, nowMs)),
    ]);
  return {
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
    ? await env.DB.prepare("SELECT id, kind, status FROM export_packages WHERE id = ?")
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
