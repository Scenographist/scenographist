/**
 * Safeguards from the unpushed review-fix commit d798402 (docs/super-admin.md,
 * "Restored from the unpushed review fixes"). Each test here fails on main as
 * it stood after the #166 merge and passes with the restoration:
 *
 *  - /api/auth/user's isSuperAdmin agrees with requireSuperAdmin when the
 *    request carries an Authorization header.
 *  - An owner-cancelled export (#160, cancelled_at set, status kept 'failed')
 *    is counted as cancelled, never as a failure.
 *  - Generation jobs in #159's blocked / interrupted / cancelled statuses are
 *    counted separately, and interrupted jobs degrade the queue section.
 *  - Telemetry D1 writes are coalesced: one batch in flight per binding, so a
 *    flood of anonymous requests cannot drive one D1 write per request.
 *
 * Every address is synthetic (example.test).
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { flushTelemetry } from "../middleware/telemetry";
import { makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

type TestEnv = typeof env;

beforeEach(resetDatabase);
afterEach(() => {
  vi.restoreAllMocks();
});

const HOUR = 60 * 60 * 1000;
const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString();

describe("/api/auth/user isSuperAdmin", () => {
  it("is false when an Authorization header is present, as requireSuperAdmin refuses that request", async () => {
    const admin = await makeSuperAdmin(await registerUser("flag-admin@example.test"), "sub-flag-admin");
    const flag = async (headers: Record<string, string> = {}) => {
      const res = await requestAs(admin, "/api/auth/user", { headers });
      expect(res.status).toBe(200);
      return ((await res.json()) as { isSuperAdmin: boolean }).isSuperAdmin;
    };

    expect(await flag()).toBe(true);
    expect((await requestAs(admin, "/api/admin/overview")).status).toBe(200);

    for (const authorization of ["Bearer sgt_not-a-real-token", "Basic Zm9vOmJhcg==", "anything"]) {
      expect(await flag({ Authorization: authorization }), authorization).toBe(false);
      // The flag and the boundary agree for the very same request.
      expect(
        (await requestAs(admin, "/api/admin/overview", { headers: { Authorization: authorization } })).status,
        authorization,
      ).toBe(403);
    }
  });
});

describe("overview stopped statuses", () => {
  let admin: TestUser;
  let owner: TestUser;
  let sceneId: string;

  beforeEach(async () => {
    admin = await makeSuperAdmin(await registerUser("stopped-admin@example.test"), "sub-stopped-admin");
    owner = await registerUser("stopped-owner@example.test");
    sceneId = (await createScene(owner)).id;
  });

  const overview = async () => {
    const res = await requestAs(admin, "/api/admin/overview");
    expect(res.status).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (await res.json()) as { contractVersion: number; sections: Record<string, any> };
  };
  const exportRow = (id: string, status: string, cancelledAgo: number | null) =>
    env.DB.prepare(
      `INSERT INTO export_packages (id, user_id, scene_id, kind, snapshot, status, r2_prefix, created_at, updated_at, cancelled_at)
       VALUES (?, ?, ?, 'stage', '{}', ?, 'users/x/', ?, ?, ?)`,
    ).bind(id, owner.id, sceneId, status, iso(2 * HOUR), iso(HOUR), cancelledAgo === null ? null : iso(cancelledAgo));
  const job = (id: string, status: string) =>
    env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, kind, status, prompt, created_at, updated_at, finished_at)
       VALUES (?, ?, 'object', ?, 'stopped', ?, ?, ?)`,
    ).bind(id, owner.id, status, iso(2 * HOUR), iso(HOUR), iso(HOUR));

  it("counts an owner-cancelled export as cancelled, not failed", async () => {
    await env.DB.batch([exportRow("exp-cancel01", "failed", HOUR)]);
    let s = (await overview()).sections;
    expect(s.exports.status).toBe("ok");
    expect(s.exports.reason).toBeNull();
    expect(s.exports.data).toMatchObject({ failedLast24h: 0, cancelledLast24h: 1, recentFailures: [] });
    expect(s.queue.data.workloads[1]).toMatchObject({
      workload: "export",
      failedLast24h: 0,
      cancelledLast24h: 1,
      blockedLast24h: null,
      interruptedLast24h: null,
    });

    // A real failure beside it is still a failure, and the only one listed.
    await env.DB.batch([exportRow("exp-failed01", "failed", null)]);
    s = (await overview()).sections;
    expect(s.exports.status).toBe("degraded");
    expect(s.exports.reason).toBe("1 export(s) failed in the last 24 hours");
    expect(s.exports.data).toMatchObject({ failedLast24h: 1, cancelledLast24h: 1 });
    expect(s.exports.data.recentFailures.map((f: { packageId: string }) => f.packageId)).toEqual(["exp-failed01"]);
  });

  it("reports a cancelled export as 'cancelled' in the incident drill-down", async () => {
    await env.DB.batch([
      exportRow("exp-cancel02", "failed", HOUR),
      env.DB.prepare(
        `INSERT INTO request_errors (correlation_id, at, route, status, duration_ms, job_id, export_id)
         VALUES ('corr-cancelled', ?, '/api/exports', 500, 12, NULL, 'exp-cancel02')`,
      ).bind(iso(HOUR)),
    ]);
    const res = await requestAs(admin, "/api/admin/incidents/corr-cancelled");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { export: unknown }).export).toEqual({
      id: "exp-cancel02",
      kind: "stage",
      status: "cancelled",
    });
  });

  it("counts blocked, interrupted and cancelled generation jobs separately; interrupted degrades the queue", async () => {
    await env.DB.batch([job("job-blocked", "blocked"), job("job-cancelled", "cancelled")]);
    let s = (await overview()).sections;
    // Blocked jobs never started and cancelled ones were the owner's choice.
    expect(s.queue.status).toBe("ok");
    expect(s.queue.data.workloads[0]).toMatchObject({
      workload: "generation",
      failedLast24h: 0,
      succeededLast24h: 0,
      blockedLast24h: 1,
      interruptedLast24h: 0,
      cancelledLast24h: 1,
    });

    await env.DB.batch([job("job-interrupted", "interrupted")]);
    s = (await overview()).sections;
    expect(s.queue.status).toBe("degraded");
    expect(s.queue.reason).toBe("1 generation job(s) interrupted in the last 24 hours");
    expect(s.queue.data.workloads[0]).toMatchObject({
      failedLast24h: 0,
      blockedLast24h: 1,
      interruptedLast24h: 1,
      cancelledLast24h: 1,
    });
  });
});

describe("telemetry write coalescing", () => {
  it("keeps one D1 batch in flight however many anonymous requests arrive, and loses none of them", async () => {
    let batches = 0;
    let gated = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // A distinct binding object, so this test has its own buffer; every call
    // goes to the real D1 after the gate.
    const counted = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch")
          return async (statements: D1PreparedStatement[]) => {
            batches++;
            if (gated) await gate;
            return target.batch(statements);
          };
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const testEnv = { ...env, DB: counted } as TestEnv;
    const anonymous = () =>
      app.fetch(
        new Request("https://example.com/api/projects", { headers: { "cf-connecting-ip": crypto.randomUUID() } }),
        testEnv,
      );

    // Warm up: lets the hourly prune ride on this write, not on the ones counted below.
    expect((await anonymous()).status).toBe(401);
    await flushTelemetry();
    const total = async () =>
      (await env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM request_rollups").first<{ n: number }>())!.n;
    expect(await total()).toBe(1);

    batches = 0;
    gated = true;
    for (let i = 0; i < 50; i++) expect((await anonymous()).status).toBe(401);
    // Fifty responses, one write in flight: the rest wait in memory.
    expect(batches).toBe(1);

    release();
    await flushTelemetry();
    // The in-flight batch and one more carrying the other 49 requests.
    expect(batches).toBe(2);
    expect(await total()).toBe(51);
  });

  it("leaves nothing in memory when requests keep arriving through a flush's last permitted batch", async () => {
    // Every batch waits for the test to release it, until `open` is set.
    const gates: Array<() => void> = [];
    let open = true;
    const stepped = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch")
          return async (statements: D1PreparedStatement[]) => {
            if (!open) await new Promise<void>((resolve) => gates.push(resolve));
            return target.batch(statements);
          };
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const testEnv = { ...env, DB: stepped } as TestEnv;
    const anonymous = () =>
      app.fetch(
        new Request("https://example.com/api/projects", { headers: { "cf-connecting-ip": crypto.randomUUID() } }),
        testEnv,
      );
    const total = async () =>
      (await env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM request_rollups").first<{ n: number }>())!.n;

    // Warm up ungated, so the hourly prune is not part of the rounds below.
    expect((await anonymous()).status).toBe(401);
    await flushTelemetry();
    expect(await total()).toBe(1);

    open = false;
    expect((await anonymous()).status).toBe(401);
    expect(gates.length).toBe(1); // Round 1 of this flush is in flight.
    // One more request during each of the flush's 8 permitted batches.
    for (let round = 1; round <= 8; round++) {
      expect((await anonymous()).status).toBe(401);
      if (round === 8) break;
      gates.shift()!();
      await vi.waitFor(() => expect(gates.length).toBe(1));
    }
    // The request that arrived during the last permitted batch started the
    // next flush in its own request rather than waiting for a later one.
    expect(gates.length).toBe(2);

    open = true;
    for (const release of gates.splice(0)) release();
    await flushTelemetry();
    expect(await total()).toBe(10);
  });
});
