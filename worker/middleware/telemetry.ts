/**
 * Request telemetry (#127), mounted first on /api/*.
 *
 *  - Accepts bounded Cloudflare-shaped cf-ray values, otherwise generates a UUID; returns it as
 *    `x-correlation-id` and adds it to JSON error bodies (JSON-RPC uses error.data), so reports can be matched to a row
 *    here.
 *  - After the response is ready, adds the request to a per-minute rollup in
 *    D1 keyed by a closed route group and status class. It stores no
 *    concrete path, query string, body, user id or address.
 *  - 5xx responses also leave one row in a capped error sample.
 *
 * The write runs in waitUntil, after the response, and swallows its own
 * failures: telemetry writes do not block responses. The D1 flag stops collection without a deploy;
 * TELEMETRY=off is an additional environment hard-off.
 *
 * Writes are coalesced per isolate (from the unpushed review fixes d798402): a
 * request only adds to an in-memory buffer, and one flush at a time per binding
 * writes it, one D1 batch after another, each carrying everything that arrived
 * while the previous one ran (a flush hands over before its last batch, so two
 * can briefly overlap; see MAX_FLUSH_ROUNDS). The D1
 * write rate is bounded by D1's own latency, not by the request rate, so a
 * flood of anonymous 401s or 429s adds to counters in memory instead of
 * issuing one upsert each. Each batch keeps at most ERROR_SAMPLES_PER_FLUSH
 * new 5xx samples; the rest of a burst is counted in the rollup only. Every
 * statement still carries the D1 kill-switch condition.
 *
 * Durations are wall-clock milliseconds as the Worker sees them; the Workers
 * clock only advances across I/O, so pure CPU time reads as zero.
 */
import { createMiddleware } from "hono/factory";
import { matchedRoutes } from "hono/route";
import type { Context } from "hono";
import type { AppEnv, Env } from "../env";
import { routeGroup, correlationFromRay } from "../lib/telemetry-dimensions";
import { correlateRpcError, isJsonRpcPath } from "../lib/errors";

export const ROLLUP_RETENTION_DAYS = 14;
export const ERROR_SAMPLE_LIMIT = 500;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
/** Routes that fall through to the JSON 404 share one label. */
export const UNMATCHED_ROUTE = "(unmatched)";

export const telemetryEnabled = (env: Env) => env.TELEMETRY !== "off";
const enabledSql = "(SELECT enabled FROM telemetry_control WHERE name='TELEMETRY')=1";
/** The D1 flag changes without replacing Worker bindings or deploying code. */
export async function collectionEnabled(env: Env): Promise<boolean> {
  if (!telemetryEnabled(env)) return false;
  return (await env.DB.prepare("SELECT enabled FROM telemetry_control WHERE name='TELEMETRY'").first<{enabled:number}>())?.enabled === 1;
}

/** "2026-12-08T10:15": the rollup bucket for a moment. */
export const minuteOf = (ms: number) => new Date(ms).toISOString().slice(0, 16);

/* ---------------------------------------------------------------------------
 * Background writes
 * ------------------------------------------------------------------------ */

const pending = new Set<Promise<void>>();
let lastPruneAt = 0;

/** New 5xx samples kept per flush; the rest of a burst is counted in the rollup only. */
export const ERROR_SAMPLES_PER_FLUSH = 20;
/**
 * Batches one flush may run back to back. A flush runs in the waitUntil of the
 * request that started it, so this bounds that invocation's D1 calls (one
 * batch, plus the hourly prune batch, per round). Before its last batch a
 * flush hands the buffer over (see drain), so rows recorded meanwhile start
 * the next flush in their own request instead of waiting in memory.
 */
const MAX_FLUSH_ROUNDS = 8;

interface RollupCell {
  minute: string;
  route: string;
  statusClass: string;
  count: number;
  totalMs: number;
  maxMs: number;
}
interface ErrorSample {
  correlationId: string;
  at: string;
  route: string;
  status: number;
  durationMs: number;
  jobId: string | null;
  exportId: string | null;
}
interface TelemetryBuffer {
  rollups: Map<string, RollupCell>;
  auth: Map<string, { minute: string; kind: string; count: number }>;
  errors: ErrorSample[];
  /** The flush that will take what is recorded next; null starts a new one. */
  owner: symbol | null;
}

/** One buffer per D1 binding (one per isolate in production). */
const buffers = new WeakMap<D1Database, TelemetryBuffer>();
function bufferFor(env: Env): TelemetryBuffer {
  let buffer = buffers.get(env.DB);
  if (!buffer) {
    buffer = { rollups: new Map(), auth: new Map(), errors: [], owner: null };
    buffers.set(env.DB, buffer);
  }
  return buffer;
}
const isEmpty = (b: TelemetryBuffer) => !b.rollups.size && !b.auth.size && !b.errors.length;

/** Write what is buffered, one batch at a time, until the buffer is empty. */
async function drain(env: Env, buffer: TelemetryBuffer, token: symbol): Promise<void> {
  try {
    for (let round = 0; round < MAX_FLUSH_ROUNDS && !isEmpty(buffer); round++) {
      const rollups = [...buffer.rollups.values()];
      const auth = [...buffer.auth.values()];
      const errors = buffer.errors;
      buffer.rollups = new Map();
      buffer.auth = new Map();
      buffer.errors = [];
      // Last permitted batch: let go now, so a request recording while it is
      // in flight starts the next flush instead of leaving rows in memory
      // until some later request arrives.
      if (round === MAX_FLUSH_ROUNDS - 1 && buffer.owner === token) buffer.owner = null;
      try {
        const statements = [
          ...rollups.map((r) =>
            env.DB.prepare(
              `INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms)
               SELECT ?, ?, ?, ?, ?, ? WHERE ${enabledSql}
               ON CONFLICT (minute, route, status_class) DO UPDATE SET
                 count = count + excluded.count,
                 total_ms = total_ms + excluded.total_ms,
                 max_ms = MAX(max_ms, excluded.max_ms)`,
            ).bind(r.minute, r.route, r.statusClass, r.count, r.totalMs, r.maxMs),
          ),
          ...auth.map((e) =>
            env.DB.prepare(
              `INSERT INTO auth_events (minute, kind, count) SELECT ?, ?, ? WHERE ${enabledSql}
               ON CONFLICT (minute, kind) DO UPDATE SET count = count + excluded.count`,
            ).bind(e.minute, e.kind, e.count),
          ),
          ...errors.map((e) =>
            env.DB.prepare(
              `INSERT INTO request_errors
                 (correlation_id, at, route, status, duration_ms, job_id, export_id)
               SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${enabledSql}
               ON CONFLICT(correlation_id) DO UPDATE SET at=excluded.at,route=excluded.route,status=excluded.status,
                 duration_ms=excluded.duration_ms,job_id=excluded.job_id,export_id=excluded.export_id`,
            ).bind(e.correlationId, e.at, e.route, e.status, e.durationMs, e.jobId, e.exportId),
          ),
        ];
        if (errors.length) statements.push(trimErrorsStatement(env));
        await env.DB.batch(statements);
        await pruneIfDue(env, Date.now());
      } catch {
        console.warn("Telemetry write failed");
      }
    }
  } finally {
    // Cleared synchronously after the last emptiness check: anything recorded
    // from now on starts the next flush itself. A flush that already handed
    // over must not release its successor.
    if (buffer.owner === token) buffer.owner = null;
  }
}

/** Start a flush for this request unless one is already running for the binding. */
function scheduleFlush(c: Context<AppEnv>, buffer: TelemetryBuffer): void {
  if (buffer.owner) return;
  const token = Symbol("telemetry flush");
  buffer.owner = token;
  const env = c.env;
  background(c, () => drain(env, buffer, token));
}

/**
 * Run a telemetry write after the response. Failures are swallowed here, so
 * the returned promise never rejects. Outside a Worker request (tests call
 * app.fetch without an execution context) the write is only tracked, and
 * flushTelemetry() waits for it.
 */
function background(c: Context<AppEnv>, work: () => Promise<unknown>): void {
  let ctx: {waitUntil(promise:Promise<unknown>):void}|undefined;
  try {ctx=c.executionCtx;} catch { /* Test-only direct app.fetch calls. */ }
  const task: Promise<void> = (async () => {
    try {
      await work();
    } catch {
      console.warn("Telemetry write failed");
    }
  })().finally(() => pending.delete(task));
  if(ctx)ctx.waitUntil(task);
  else pending.add(task); // Production request I/O never enters this test registry.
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
    env.DB.prepare("DELETE FROM request_errors WHERE at < ?").bind(new Date(nowMs - ROLLUP_RETENTION_DAYS * 86400000).toISOString()),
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
  try {await pruneTelemetry(env, nowMs);} catch(error) {lastPruneAt=0;throw error;}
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
  const buffer = bufferFor(c.env);
  const key = `${minute}\u0000${kind}`;
  const cell = buffer.auth.get(key);
  if (cell) cell.count++;
  else buffer.auth.set(key, { minute, kind, count: 1 });
  scheduleFlush(c, buffer);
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
  // Audit callers still need a static handler pattern; telemetry uses groups below.
  const routes=matchedRoutes(c);
  for(let i=routes.length-1;i>=0;i--)if(routes[i].method!=="ALL")return routes[i].path;
  return UNMATCHED_ROUTE;
}

const statusClass = (status: number) =>
  status >= 500 ? "5xx" : status >= 400 ? "4xx" : status >= 300 ? "3xx" : "2xx";

/** Bounded error preparation; preserve JSON-RPC mandatory members via error.data. */
async function tagErrorBody(c: Context<AppEnv>, correlationId: string): Promise<void> {
  const res=c.res;
  if (res.status<400 || c.req.method==='HEAD') return;
  // The OAuth consent and error pages (#142) are for a person in a browser: keep
  // their HTML explanation; the correlation id still goes in the header.
  if (c.req.path.startsWith('/api/oauth/') && res.headers.get('content-type')?.startsWith('text/html')) return;
  const reader=res.body?.getReader(),chunks:Uint8Array[]=[];
  let size=0,body:Record<string,unknown>=isJsonRpcPath(c.req.path)
    ? {jsonrpc:'2.0',id:null,error:{code:-32603,message:'Request failed'}} : {error:'Request failed'};
  try {
    if (reader && res.headers.get('content-type')?.includes('application/json')) {
      while(true) {
        const part=await reader.read();if(part.done)break;
        size+=part.value.byteLength;if(size>65536)break;chunks.push(part.value);
      }
      if(size<=65536) {
        const bytes=new Uint8Array(size);let offset=0;
        for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
        const value:unknown=JSON.parse(new TextDecoder().decode(bytes));
        if(value && typeof value==='object' && !Array.isArray(value))body=value as Record<string,unknown>;
      }
    }
  } catch { /* Do not retain or print malformed upstream content. */ }
  finally {await reader?.cancel().catch(()=>{});}
  if(body.jsonrpc==='2.0' && body.error && typeof body.error==='object' && !Array.isArray(body.error)) {
    body={...body,error:correlateRpcError(body.error,correlationId)};
  } else body={...body,correlationId};
  const headers=new Headers(res.headers);
  for(const name of ['content-length','content-encoding','etag','content-md5','digest'])headers.delete(name);
  headers.set('content-type','application/json; charset=UTF-8');
  c.res=undefined;
  c.res=new Response(JSON.stringify(body),{status:res.status,statusText:res.statusText,headers});
}

export const telemetry = createMiddleware<AppEnv>(async (c, next) => {
  // Never retain arbitrary caller-supplied IDs; only bounded Ray syntax is accepted.
  const correlationId = correlationFromRay(c.req.header("cf-ray"));
  c.set("correlationId", correlationId);
  const started = Date.now();
  const pathname = c.req.path;

  await next();

  if (c.res.status===101) {
    const response=c.res,headers=new Headers(response.headers);headers.set('x-correlation-id',correlationId);
    c.res=undefined;c.res=new Response(null,{status:101,headers,webSocket:response.webSocket});
    return;
  }

  try {
    await tagErrorBody(c, correlationId);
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
    console.warn("Correlation id not attached");
  }

  // The probes are not user traffic. A readiness 503 is the probe's own report
  // of an outage, not a request error to store in the database that may be down.
  if (pathname === "/api/health" || pathname === "/api/ready" || !telemetryEnabled(c.env)) return;

  const nowMs = Date.now();
  const durationMs = Math.max(0, nowMs - started);
  const status = c.res.status;
  const route = routeGroup(c.req.path);
  const incident = c.get("incident");
  const jobId = incident?.jobId; // Explicit server context only; never inspect path parameters.
  const exportId = incident?.exportId;
  const buffer = bufferFor(c.env);
  const minute = minuteOf(nowMs);
  const cls = statusClass(status);
  const key = `${minute}\u0000${route}\u0000${cls}`;
  const cell = buffer.rollups.get(key);
  if (cell) {
    cell.count++;
    cell.totalMs += durationMs;
    cell.maxMs = Math.max(cell.maxMs, durationMs);
  } else {
    buffer.rollups.set(key, { minute, route, statusClass: cls, count: 1, totalMs: durationMs, maxMs: durationMs });
  }
  if (status >= 500 && buffer.errors.length < ERROR_SAMPLES_PER_FLUSH)
    buffer.errors.push({
      correlationId,
      at: new Date(nowMs).toISOString(),
      route,
      status,
      durationMs,
      jobId: jobId ?? null,
      exportId: exportId ?? null,
    });
  scheduleFlush(c, buffer);
});
