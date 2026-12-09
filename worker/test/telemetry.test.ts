/**
 * Request telemetry (#127): correlation ids, per-minute rollups, the error
 * sample, auth counters, retention and the guarantees around failure.
 */
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import type { AppEnv } from "../env";
import { ApiError, onError } from "../lib/errors";
import {
  ERROR_SAMPLE_LIMIT,
  ROLLUP_RETENTION_DAYS,
  UNMATCHED_ROUTE,
  flushTelemetry,
  minuteOf,
  pruneTelemetry,
  resetTelemetryPruneClock,
  telemetry,
} from "../middleware/telemetry";
import { json, registerUser, request, requestAs, requestWithBearer, resetDatabase } from "./helpers";

type TestEnv = typeof env;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

beforeEach(async () => {
  // Freeze the clock in the middle of a minute, so a test's requests can never
  // straddle a minute boundary and land in two rollup buckets.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Math.floor(Date.now() / 60_000) * 60_000 + 30_000);
  await resetDatabase();
  resetTelemetryPruneClock();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Rollup {
  minute: string;
  route: string;
  status_class: string;
  count: number;
  total_ms: number;
  max_ms: number;
}
const rollups = async () =>
  (await env.DB.prepare("SELECT * FROM request_rollups ORDER BY route, status_class").all<Rollup>()).results;
const errorRows = async () =>
  (await env.DB.prepare("SELECT * FROM request_errors ORDER BY at").all<Record<string, string | number | null>>())
    .results;
const columns = async (table: string) =>
  (await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()).results.map((c) => c.name).sort();

/** D1 that refuses any statement matching the pattern; everything else is real. */
function failingDb(pattern: RegExp): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare")
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error("stub: D1 unavailable");
          return target.prepare(sql);
        };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** A small app with the middleware under test and one route per outcome. */
function testApp() {
  const test = new Hono<AppEnv>();
  test.use("/api/*", telemetry);
  test.get("/api/things/:id", (c) => c.json({ id: c.req.param("id") }));
  test.post("/api/things/:id/validate", () => {
    throw new ApiError(422, "That does not validate", [{ field: "size" }]);
  });
  test.get("/api/things/:id/boom", () => {
    throw new Error("kaboom with internal detail");
  });
  test.get("/api/jobs/:id/boom", () => {
    throw new Error("job route failed");
  });
  test.get("/api/exports/:id/files/*", (c) => c.json({ error: "Export store is down" }, 503));
  test.get("/api/health", (c) => c.json({ status: "ok" }));
  test.get("/api/raw", () => new Response("plain", { status: 200 }));
  test.get("/api/redirect", (c) => c.redirect("/elsewhere"));
  test.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  test.onError(onError);
  return test;
}

const SECRETS = {
  userId: "user-PRIVATE-7f3a",
  sceneId: "scene-PRIVATE-91bc",
  query: "PRIVATE-QUERY-VALUE",
  body: "PRIVATE-BODY-VALUE",
  ip: "203.0.113.77",
  cookie: "PRIVATE-COOKIE",
};

async function call(test: Hono<AppEnv>, path: string, init: RequestInit = {}, testEnv: TestEnv = env) {
  const headers = new Headers(init.headers);
  headers.set("cf-connecting-ip", SECRETS.ip);
  headers.set("Cookie", `scenographist_session=${SECRETS.cookie}`);
  const res = await test.fetch(new Request(`https://example.com${path}`, { ...init, headers }), testEnv);
  await flushTelemetry();
  return res;
}

describe("request telemetry", () => {
  it("rolls known requests up by closed route group and status class", async () => {
    const test = testApp();
    const ok = await call(test, `/api/things/${SECRETS.sceneId}?q=${SECRETS.query}`);
    expect(ok.status).toBe(200);
    await call(test, `/api/things/${SECRETS.userId}`);
    const missing = await call(test, `/api/nothing/${SECRETS.sceneId}/here?q=${SECRETS.query}`);
    expect(missing.status).toBe(404);
    const invalid = await call(test, `/api/things/${SECRETS.sceneId}/validate`, json("POST", { note: SECRETS.body }));
    expect(invalid.status).toBe(422);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await call(test, `/api/things/${SECRETS.sceneId}/boom?q=${SECRETS.query}`);
    expect(failed.status).toBe(500);
    await call(test, "/api/redirect");

    const rows = await rollups();
    expect(rows.map((r) => [r.route, r.status_class, r.count])).toEqual([
      [UNMATCHED_ROUTE, "2xx", 2],
      [UNMATCHED_ROUTE, "3xx", 1],
      [UNMATCHED_ROUTE, "4xx", 2],
      [UNMATCHED_ROUTE, "5xx", 1],
    ]);
    for (const row of rows) {
      expect(row.minute).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
      expect(row.total_ms).toBeGreaterThanOrEqual(0);
      expect(row.max_ms).toBeLessThanOrEqual(row.total_ms);
    }

    // Every response carries the id, and so does every error body, alongside
    // what the body already had.
    for (const res of [ok, missing, invalid, failed]) expect(res.headers.get("x-correlation-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(await missing.json()).toEqual({ error: "Not found", correlationId: missing.headers.get("x-correlation-id") });
    expect(await invalid.json()).toEqual({
      error: "That does not validate",
      details: [{ field: "size" }],
      correlationId: invalid.headers.get("x-correlation-id"),
    });
    const failedBody = await failed.json();
    expect(failedBody).toEqual({ error: "Internal server error", correlationId: failed.headers.get("x-correlation-id") });
    expect(await ok.json()).toEqual({ id: SECRETS.sceneId });

    // The failing request is in that minute's error sample under the same id.
    const sample = await errorRows();
    expect(sample).toHaveLength(1);
    expect(sample[0]).toMatchObject({
      correlation_id: failed.headers.get("x-correlation-id"),
      route: UNMATCHED_ROUTE,
      status: 500,
      job_id: null,
      export_id: null,
    });
    expect(String(sample[0].at).slice(0, 16)).toBe(rows.find((r) => r.status_class === "5xx")!.minute);
  });

  it("stores no identifiers: by schema and by the values written", async () => {
    // The tables have nowhere to put a user, address, path, query or body.
    expect(await columns("request_rollups")).toEqual(["count", "max_ms", "minute", "route", "status_class", "total_ms"]);
    expect(await columns("request_errors")).toEqual([
      "at",
      "correlation_id",
      "duration_ms",
      "export_id",
      "job_id",
      "route",
      "status",
    ]);
    expect(await columns("auth_events")).toEqual(["count", "kind", "minute"]);

    // Real traffic from a signed-in user, with ids in paths, queries and bodies.
    const user = await registerUser("telemetry-user@example.test");
    const project = await requestAs(
      user,
      "/api/projects",
      json("POST", { title: SECRETS.body, category: "stage-design", chatType: "concept" }),
    );
    expect(project.status).toBe(201);
    const projectId = ((await project.json()) as { id: string }).id;
    await requestAs(user, `/api/projects/${projectId}?q=${SECRETS.query}`);
    await requestAs(user, `/api/projects/${SECRETS.sceneId}?q=${SECRETS.query}`);
    await requestAs(user, `/api/scenes/${SECRETS.sceneId}`);
    await request(`/api/scenes/${SECRETS.sceneId}?token=${SECRETS.query}`);
    await request("/api/auth/login", json("POST", { email: "telemetry-user@example.test", password: "wrong-password" }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const test = testApp();
    await call(test, `/api/things/${SECRETS.userId}/boom?q=${SECRETS.query}`, json("GET", undefined));
    await call(test, `/api/nothing/${SECRETS.userId}`);

    const tables = await Promise.all(
      ["request_rollups", "request_errors", "auth_events"].map(
        async (t) => (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results,
      ),
    );
    expect(tables[0].length).toBeGreaterThan(4);
    expect(tables[1]).toHaveLength(1);
    expect(tables[2].length).toBeGreaterThan(0);
    const dump = JSON.stringify(tables);
    for (const value of [
      ...Object.values(SECRETS),
      user.id,
      projectId,
      "telemetry-user@example.test",
      "example.test",
      "wrong-password",
      "?",
      "kaboom",
    ])
      expect(dump.includes(value), `telemetry stored "${value.slice(0, 16)}"`).toBe(false);
    // Routes are patterns from the route table, or the one shared fallback label.
    for (const row of tables[0] as unknown as Rollup[])
      expect(row.route === UNMATCHED_ROUTE || /^\/api(\/(:?[a-zA-Z-]+|\*))+$/.test(row.route), row.route).toBe(true);
    expect((tables[0] as unknown as Rollup[]).map((r) => r.route)).toContain("/api/projects");
  });

  it("accepts a bounded cf-ray and generates IDs for malformed input", async () => {
    const ray = "8f2a1b3c4d5e6f70-LHR";
    const first = await request("/api/auth/user", { headers: { "cf-ray": ray } });
    const second = await request("/api/auth/user", { headers: { "cf-ray": ray } });
    expect(first.status).toBe(401);
    const ids = [first, second].map((res) => res.headers.get("x-correlation-id"));
    expect(ids).toEqual([ray,ray]);
    expect(((await first.json()) as { correlationId: string }).correlationId).toBe(ids[0]);
    for (const value of ["<script>", "x", "a".repeat(200), "has space in it"]) {
      const res = await request("/api/auth/user", { headers: { "cf-ray": value } });
      expect(res.headers.get("x-correlation-id")).toMatch(UUID);
    }

    // Success responses get the header too, including ones built without c.json.
    const test = testApp();
    expect((await call(test, "/api/raw")).headers.get("x-correlation-id")).toMatch(UUID);
    const user = await registerUser("ray@example.test");
    expect((await requestAs(user, "/api/projects")).headers.get("x-correlation-id")).toMatch(UUID);
  });

  it("preserves JSON-RPC mandatory fields and carries correlation in error.data", async () => {
    const user = await registerUser("mcp-telemetry@example.test");
    const created = await requestAs(user, "/api/tokens", json("POST", { label: "Blender", clientKind: "blender" }));
    expect(created.status).toBe(201);
    const { token } = (await created.json()) as { token: string };

    const parse = await requestWithBearer(token, "/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(parse.status).toBe(400);
    expect(parse.headers.get("x-correlation-id")).toMatch(UUID);
    expect(await parse.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error",data:{correlationId:parse.headers.get("x-correlation-id")} } });

    const method=await requestWithBearer(token,"/api/mcp",json("POST",{jsonrpc:"2.0",id:"synthetic-rpc-id",method:"synthetic.unknown"}));
    expect(method.status).toBe(200);
    expect(await method.json()).toMatchObject({jsonrpc:"2.0",id:"synthetic-rpc-id",error:{code:-32601,data:{correlationId:method.headers.get("x-correlation-id")}}});

    // An error thrown on the endpoint (no credential) is not tagged either.
    const anonymous = await request("/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("x-correlation-id")).toMatch(UUID);
    expect(await anonymous.json()).toHaveProperty("correlationId",anonymous.headers.get("x-correlation-id"));
  });

  it("samples a real 500 with its correlation id and links the job or export by id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await registerUser("incident@example.test");
    // The projects query fails; sessions and telemetry still reach the real database.
    const res = await app.fetch(
      new Request("https://example.com/api/projects", {
        headers: { Cookie: user.cookie, "cf-connecting-ip": SECRETS.ip, "cf-ray": "7e1d9c0b8a7f6e5d-AMS" },
      }),
      { ...env, DB: failingDb(/FROM projects/) } as TestEnv,
    );
    await flushTelemetry();
    expect(res.status).toBe(500);
    const correlationId = res.headers.get("x-correlation-id");
    // The inbound ray id is not used, recorded or echoed.
    expect(correlationId).toBe("7e1d9c0b8a7f6e5d-AMS");
    expect(await res.json()).toEqual({ error: "Internal server error", correlationId });
    expect(await errorRows()).toEqual([
      expect.objectContaining({ correlation_id: correlationId, route: "/api/projects", status: 500 }),
    ]);
    expect(JSON.stringify(await errorRows())).toContain("7e1d9c0b8a7f6e5d");
    expect(await rollups()).toContainEqual(expect.objectContaining({ route: "/api/projects", status_class: "5xx", count: 1 }));

    const test = testApp();
    const job = await call(test, "/api/jobs/job-1a2b3c4d/boom");
    const exported = await call(test, "/api/exports/exp-9900ab/files/model/scene.glb");
    expect(exported.status).toBe(503);
    const rows = await errorRows();
    expect(rows.find((r) => r.correlation_id === job.headers.get("x-correlation-id"))).toMatchObject({
      route: "/api/jobs",
      job_id: null,
      export_id: null,
    });
    expect(rows.find((r) => r.correlation_id === exported.headers.get("x-correlation-id"))).toMatchObject({
      route: "/api/exports",
      status: 503,
      job_id: null,
      export_id: null,
    });

    // A path segment that does not look like an opaque id is not stored.
    for (const id of ["short", "has.dot.in.it", "a".repeat(65), "%3Cscript%3E-xyz"]) {
      const res = await call(test, `/api/jobs/${id}/boom`);
      expect(res.status).toBe(500);
      expect((await errorRows()).find((r) => r.correlation_id === res.headers.get("x-correlation-id"))).toMatchObject({
        job_id: null,
      });
    }
  });

  it("never fails or waits for a request when the telemetry write fails", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const user = await registerUser("resilient@example.test");
    await env.DB.prepare("DELETE FROM request_rollups").run();

    // Preparing the rollup statement throws.
    const broken = { ...env, DB: failingDb(/request_rollups|auth_events/) } as TestEnv;
    const res = await app.fetch(
      new Request("https://example.com/api/projects", { headers: { Cookie: user.cookie, "cf-connecting-ip": SECRETS.ip } }),
      broken,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(res.headers.get("x-correlation-id")).toBeTruthy();
    // A sign-in whose counter cannot be written still signs in.
    const login = await app.fetch(
      new Request("https://example.com/api/auth/login", {
        ...json("POST", { email: "resilient@example.test", password: "test-password-123" }),
        headers: { "Content-Type": "application/json", "cf-connecting-ip": SECRETS.ip },
      }),
      broken,
    );
    expect(login.status).toBe(200);

    // The write is accepted and then rejects, and never settles before the response.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") return async () => (await gate, Promise.reject(new Error("stub: D1 batch rejected")));
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const waited: Promise<unknown>[] = [];
    const answered = await app.fetch(
      new Request("https://example.com/api/projects", { headers: { Cookie: user.cookie, "cf-connecting-ip": SECRETS.ip } }),
      { ...env, DB: slow } as TestEnv,
      { waitUntil: (p: Promise<unknown>) => void waited.push(p), passThroughOnException() {} } as unknown as ExecutionContext,
    );
    // The response is complete while the write is still blocked...
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual([]);
    // ...it was handed to waitUntil, and its failure is swallowed, not thrown.
    expect(waited).toHaveLength(1);
    release();
    await expect(Promise.all(waited)).resolves.toBeDefined();
    await flushTelemetry();

    expect(await rollups()).toEqual([]);
    expect(warned).toHaveBeenCalled();
  });

  it("stops writing when the kill switch is set, and leaves health and upgrades out", async () => {
    const user = await registerUser("switch@example.test");
    await env.DB.batch([env.DB.prepare("DELETE FROM request_rollups"), env.DB.prepare("DELETE FROM auth_events")]);
    const off = { ...env, TELEMETRY: "off" } as TestEnv;
    const send = async (path: string, init: RequestInit, testEnv: TestEnv) => {
      const headers = new Headers(init.headers);
      headers.set("cf-connecting-ip", crypto.randomUUID());
      const res = await app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), testEnv);
      await flushTelemetry();
      return res;
    };

    const quiet = await send("/api/projects", { headers: { Cookie: user.cookie } }, off);
    expect(quiet.status).toBe(200);
    // The correlation id is still issued; only the writes stop.
    expect(quiet.headers.get("x-correlation-id")).toBeTruthy();
    const bad = await send("/api/auth/login", json("POST", { email: "switch@example.test", password: "nope" }), off);
    expect(bad.status).toBe(401);
    expect(((await bad.json()) as { correlationId: string }).correlationId).toBe(bad.headers.get("x-correlation-id"));
    expect(await rollups()).toEqual([]);
    expect((await env.DB.prepare("SELECT * FROM auth_events").all()).results).toEqual([]);

    // Switched back on without a deploy: the health check and a WebSocket
    // upgrade are not recorded, an ordinary request is.
    expect((await send("/api/health", {}, env)).status).toBe(200);
    await send("/api/scenes/scene-x/live", { headers: { Upgrade: "websocket" } }, env);
    expect((await rollups()).map((r) => [r.route, r.status_class, r.count])).toEqual([["/api/scenes", "4xx", 1]]);
    await send("/api/projects", { headers: { Cookie: user.cookie } }, env);
    expect((await rollups()).map((r) => [r.route, r.status_class, r.count])).toEqual([["/api/projects", "2xx", 1],["/api/scenes", "4xx", 1]]);
  });

  it("counts sign-in outcomes and rate-limit refusals without identifiers", async () => {
    await registerUser("counted@example.test");
    const login = (password: string, testEnv?: TestEnv) => {
      const init = json("POST", { email: "counted@example.test", password });
      return testEnv
        ? app.fetch(
            new Request("https://example.com/api/auth/login", {
              ...init,
              headers: { "Content-Type": "application/json", "cf-connecting-ip": SECRETS.ip },
            }),
            testEnv,
          )
        : request("/api/auth/login", init);
    };
    expect((await login("test-password-123")).status).toBe(200);
    expect((await login("wrong-one")).status).toBe(401);
    expect((await login("wrong-two")).status).toBe(401);
    expect((await request("/api/auth/login", json("POST", { email: "nobody@example.test", password: "x" }))).status).toBe(401);
    const refused = { limit: async () => ({ success: false }) };
    expect((await login("test-password-123", { ...env, RL_AUTH: refused } as TestEnv)).status).toBe(429);
    // The Google callback without a valid state is a failed Google sign-in.
    const google = { ...env, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" } as TestEnv;
    const callback = await app.fetch(
      new Request("https://example.com/api/auth/google/callback?code=x&state=forged", {
        headers: { "cf-connecting-ip": SECRETS.ip },
      }),
      google,
    );
    expect(callback.headers.get("location")).toBe("/login?error=google_failed");
    await flushTelemetry();

    const { results } = await env.DB.prepare(
      "SELECT kind, SUM(count) AS n FROM auth_events GROUP BY kind ORDER BY kind",
    ).all<{ kind: string; n: number }>();
    expect(results).toEqual([
      { kind: "rate_limited.RL_AUTH", n: 1 },
      { kind: "signin.failure.google", n: 1 },
      { kind: "signin.failure.password", n: 3 },
      // The registration and the one good login.
      { kind: "signin.success.password", n: 2 },
    ]);
    const dump = JSON.stringify((await env.DB.prepare("SELECT * FROM auth_events").all()).results);
    for (const value of ["counted", "example.test", SECRETS.ip, "wrong"]) expect(dump).not.toContain(value);
  });

  it("prunes rollups after the retention period and caps the error sample", async () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const rollup = (agoMs: number) =>
      env.DB.prepare(
        "INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms) VALUES (?, '/api/projects', '2xx', 1, 1, 1)",
      ).bind(minuteOf(now - agoMs));
    const event = (agoMs: number) =>
      env.DB.prepare("INSERT INTO auth_events (minute, kind, count) VALUES (?, 'signin.success.password', 1)").bind(
        minuteOf(now - agoMs),
      );
    await env.DB.batch([
      rollup((ROLLUP_RETENTION_DAYS + 1) * day),
      rollup(ROLLUP_RETENTION_DAYS * day + 5 * 60_000),
      rollup((ROLLUP_RETENTION_DAYS - 1) * day),
      rollup(60_000),
      event((ROLLUP_RETENTION_DAYS + 3) * day),
      event(day),
      ...Array.from({ length: ERROR_SAMPLE_LIMIT + 25 }, (_, i) =>
        env.DB.prepare(
          "INSERT INTO request_errors (correlation_id, at, route, status, duration_ms) VALUES (?, ?, '/api/projects', 500, 1)",
        ).bind(`corr-${String(i).padStart(4, "0")}`, new Date(now - (ERROR_SAMPLE_LIMIT + 25 - i) * 1000).toISOString()),
      ),
    ]);

    await pruneTelemetry(env, now);
    const n = async (table: string) =>
      (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
    expect(await n("request_rollups")).toBe(2);
    expect(await n("auth_events")).toBe(1);
    expect(await n("request_errors")).toBe(ERROR_SAMPLE_LIMIT);
    // The oldest samples went; the newest stayed.
    const oldest = await env.DB.prepare("SELECT MIN(correlation_id) AS id FROM request_errors").first<{ id: string }>();
    expect(oldest!.id).toBe("corr-0025");

    // It also runs on its own, riding on an ordinary request: at most once an
    // hour per isolate, so the second request below prunes nothing.
    await env.DB.batch([rollup((ROLLUP_RETENTION_DAYS + 2) * day), event((ROLLUP_RETENTION_DAYS + 2) * day)]);
    await request("/api/auth/user");
    expect(await n("auth_events")).toBe(1);
    expect((await rollups()).map((r) => r.route).sort()).toEqual(["/api/auth", "/api/projects", "/api/projects"]);
    await env.DB.batch([rollup((ROLLUP_RETENTION_DAYS + 2) * day)]);
    await request("/api/auth/user");
    expect(await n("request_rollups")).toBe(4);
  });
});
