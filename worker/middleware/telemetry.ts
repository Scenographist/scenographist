/**
 * Request telemetry (#127), mounted first on /api/*.
 *
 *  - Gives every request a fresh random correlation id (never an inbound
 *    header such as cf-ray, which a caller can set), returns it as
 *    `x-correlation-id` and adds it to JSON error bodies, except on the
 *    JSON-RPC endpoint /api/mcp, so a user's report can be matched to a row
 *    here.
 *  - After the response is ready, adds the request to a per-minute rollup in
 *    D1 keyed by the matched route *pattern* and status class. It stores no
 *    concrete path, query string, body, user id or address.
 *  - 5xx responses also leave one row in a capped error sample.
 *
 * The write runs in waitUntil, after the response, and swallows its own
 * failures: telemetry can never fail or delay a request. Setting the
 * TELEMETRY variable to "off" stops all writes without a deploy.
 *
 * Durations are wall-clock milliseconds as the Worker sees them; the Workers
 * clock only advances across I/O, so pure CPU time reads as zero.
 */
import { createMiddleware } from "hono/factory";
import { matchedRoutes } from "hono/route";
import type { Context } from "hono";
import type { AppEnv, Env } from "../env";
import { isJsonRpcPath } from "../lib/errors";

export const ROLLUP_RETENTION_DAYS = 14;
export const ERROR_SAMPLE_LIMIT = 500;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
/** Routes that fall through to the JSON 404 share one label. */
export const UNMATCHED_ROUTE = "(unmatched)";

export const telemetryEnabled = (env: Env) => env.TELEMETRY !== "off";

/** "2026-12-08T10:15": the rollup bucket for a moment. */
export const minuteOf = (ms: number) => new Date(ms).toISOString().slice(0, 16);

/* ---------------------------------------------------------------------------
 * Background writes
 * ------------------------------------------------------------------------ */

const pending = new Set<Promise<void>>();
let lastPruneAt = 0;

/**
 * Run a telemetry write after the response. Failures are swallowed here, so
 * the returned promise never rejects. Outside a Worker request (tests call
 * app.fetch without an execution context) the write is only tracked, and
 * flushTelemetry() waits for it.
 */
function background(c: Context<AppEnv>, work: () => Promise<unknown>): void {
  const task: Promise<void> = (async () => {
    try {
      await work();
    } catch (err) {
      console.warn("Telemetry write failed:", (err as Error)?.message ?? "unknown");
    }
  })().finally(() => pending.delete(task));
  pending.add(task);
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    // No execution context: nothing to extend, the task still runs.
  }
}

/** Test hook: wait until every telemetry write started so far has settled. */
export async function flushTelemetry(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

/** Test hook: forget when the last prune ran, so the next write prunes again. */
export function resetTelemetryPruneClock(): void {
  lastPruneAt = 0;
}

/** Drop rollups and counters past retention and trim the error sample. */
export async function pruneTelemetry(env: Env, nowMs = Date.now()): Promise<void> {
  const cutoff = minuteOf(nowMs - ROLLUP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM request_rollups WHERE minute < ?").bind(cutoff),
    env.DB.prepare("DELETE FROM auth_events WHERE minute < ?").bind(cutoff),
    trimErrorsStatement(env),
  ]);
}

function trimErrorsStatement(env: Env) {
  return env.DB.prepare(
    `DELETE FROM request_errors WHERE correlation_id NOT IN
       (SELECT correlation_id FROM request_errors ORDER BY at DESC LIMIT ?)`,
  ).bind(ERROR_SAMPLE_LIMIT);
}

/** At most once an hour per isolate, riding on a write that is happening anyway. */
async function pruneIfDue(env: Env, nowMs: number): Promise<void> {
  if (nowMs - lastPruneAt < PRUNE_INTERVAL_MS) return;
  lastPruneAt = nowMs;
  await pruneTelemetry(env, nowMs);
}

/* ---------------------------------------------------------------------------
 * Auth outcome counters
 * ------------------------------------------------------------------------ */

export type AuthEventKind =
  | `signin.success.${"password" | "google" | "twitter"}`
  | `signin.failure.${"password" | "google" | "twitter"}`
  | `rate_limited.${string}`;

/** Count one sign-in outcome or rate-limit refusal. No identifier is stored. */
export function recordAuthEvent(c: Context<AppEnv>, kind: AuthEventKind): void {
  if (!telemetryEnabled(c.env)) return;
  const minute = minuteOf(Date.now());
  background(c, () =>
    c.env.DB.prepare(
      `INSERT INTO auth_events (minute, kind, count) VALUES (?, ?, 1)
       ON CONFLICT (minute, kind) DO UPDATE SET count = count + 1`,
    )
      .bind(minute, kind)
      .run(),
  );
}

/* ---------------------------------------------------------------------------
 * Request rollups
 * ------------------------------------------------------------------------ */

/**
 * The pattern of the handler this request matched ("/api/scenes/:id"), never
 * the concrete path. Middleware and the JSON 404 fallback register for every
 * method, so the last method-specific match is the handler.
 */
export function routePattern(c: Context<AppEnv>): string {
  const routes = matchedRoutes(c);
  for (let i = routes.length - 1; i >= 0; i--) {
    if (routes[i].method !== "ALL") return routes[i].path;
  }
  return UNMATCHED_ROUTE;
}

/** The shape of an opaque job or export id; anything else is not stored. */
const OPAQUE_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * The opaque id a job or export route was called with: the path segment that
 * sits where the pattern has `:id` directly after `collection`. The caller
 * chooses that segment, so it is kept only when it looks like an id.
 */
export function idAfter(pattern: string, pathname: string, collection: "jobs" | "exports") {
  const parts = pattern.split("/");
  const index = parts.findIndex((part, i) => part === ":id" && parts[i - 1] === collection);
  const value = index < 0 ? undefined : pathname.split("/")[index];
  return value && OPAQUE_ID.test(value) ? value : undefined;
}

const statusClass = (status: number) =>
  status >= 500 ? "5xx" : status >= 400 ? "4xx" : status >= 300 ? "3xx" : "2xx";

function isWebSocketUpgrade(c: Context<AppEnv>) {
  return c.req.header("Upgrade")?.toLowerCase() === "websocket" || c.res.status === 101;
}


/** Add the correlation id to a JSON error body that does not carry it yet. */
async function tagErrorBody(c: Context<AppEnv>, correlationId: string): Promise<void> {
  const res = c.res;
  if (res.status < 400 || !res.headers.get("content-type")?.includes("application/json")) return;
  const text = await res.text();
  let out = text;
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object" && !Array.isArray(body) && !("correlationId" in body))
      out = JSON.stringify({ ...body, correlationId });
  } catch {
    // Not JSON after all: pass the body through unchanged.
  }
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  // Clear first: assigning over an existing response would merge its headers back.
  c.res = undefined;
  c.res = new Response(out, { status: res.status, headers });
}

export const telemetry = createMiddleware<AppEnv>(async (c, next) => {
  // Always fresh: an inbound header (cf-ray included) is caller-controlled.
  const correlationId = crypto.randomUUID();
  c.set("correlationId", correlationId);
  const started = Date.now();
  const pathname = new URL(c.req.url).pathname;

  await next();

  if (isWebSocketUpgrade(c)) return;

  try {
    if (!isJsonRpcPath(pathname)) await tagErrorBody(c, correlationId);
    try {
      c.res.headers.set("x-correlation-id", correlationId);
    } catch {
      // A response passed through from fetch or a Durable Object is immutable.
      const res = c.res;
      c.res = undefined;
      c.res = new Response(res.body, res);
      c.res.headers.set("x-correlation-id", correlationId);
    }
  } catch (err) {
    console.warn("Correlation id not attached:", (err as Error)?.message ?? "unknown");
  }

  if (pathname === "/api/health" || !telemetryEnabled(c.env)) return;

  const nowMs = Date.now();
  const durationMs = Math.max(0, nowMs - started);
  const status = c.res.status;
  const route = routePattern(c);
  const incident = c.get("incident");
  const jobId = incident?.jobId ?? idAfter(route, pathname, "jobs");
  const exportId = incident?.exportId ?? idAfter(route, pathname, "exports");

  background(c, async () => {
    const statements = [
      c.env.DB.prepare(
        `INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms)
         VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT (minute, route, status_class) DO UPDATE SET
           count = count + 1,
           total_ms = total_ms + excluded.total_ms,
           max_ms = MAX(max_ms, excluded.max_ms)`,
      ).bind(minuteOf(nowMs), route, statusClass(status), durationMs, durationMs),
    ];
    if (status >= 500) {
      statements.push(
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO request_errors
             (correlation_id, at, route, status, duration_ms, job_id, export_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          correlationId,
          new Date(nowMs).toISOString(),
          route,
          status,
          durationMs,
          jobId ?? null,
          exportId ?? null,
        ),
        trimErrorsStatement(c.env),
      );
    }
    await c.env.DB.batch(statements);
    await pruneIfDue(c.env, nowMs);
  });
});
