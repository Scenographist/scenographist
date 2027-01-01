/** Hourly-job watch and service notices (#1323). Synthetic accounts only. */
import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
import type { Env } from "../env";
import { currentNotices } from "../services/admin/notices";
import { buildOverview } from "../services/admin/overview";
import { checkReadiness } from "../services/readiness";
import { SCHEDULED_TASKS, SCHEDULE_LATE_MS, scheduleReport, watched } from "../services/schedule";
import { MAINTENANCE_LEAD_MS } from "../../shared/service-notice";
import { TEST_ORIGIN, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

beforeEach(resetDatabase);
afterEach(() => { vi.restoreAllMocks(); });

const MINUTE = 60_000;
const at = (ms: number) => new Date(ms).toISOString();
const watchFrom = (ms: number) =>
  env.DB.prepare("UPDATE scheduled_runs SET watched_since = ? WHERE task = '*'").bind(at(ms)).run();

async function tick() {
  const ctx = createExecutionContext();
  worker.scheduled(createScheduledController({ scheduledTime: new Date(), cron: "17 * * * *" }), env as Env, ctx);
  await waitOnExecutionContext(ctx);
}

describe("the limit on reading notices", () => {
  const call = (path: string, limiter: (key: string) => boolean, init: RequestInit = {}) => {
    const limit = async ({ key }: { key: string }) => ({ success: limiter(key) });
    return worker.fetch(
      new Request(`${TEST_ORIGIN}${path}`, { ...init, headers: { "cf-connecting-ip": "198.51.100.41" } }),
      { ...env, RL_DEFAULT: { limit } } as unknown as Env,
      createExecutionContext(),
    );
  };

  it("does not spend the requests that sign-in and the account check need", async () => {
    const keys: string[] = [];
    const count = (key: string) => { keys.push(key); return true; };
    expect((await call("/api/notices", count)).status).toBe(200);
    expect((await call("/api/health", count)).status).toBe(200);
    expect(keys).toEqual(["RL_DEFAULT:notices:ip:198.51.100.41", "RL_DEFAULT:ip:198.51.100.41"]);
  });

  it("still refuses too many, whatever the method", async () => {
    const refuse = (key: string) => !key.includes(":notices:");
    expect((await call("/api/notices", refuse)).status).toBe(429);
    expect((await call("/api/notices", refuse, { method: "POST" })).status).toBe(429);
    expect((await call("/api/health", refuse)).status).toBe(200);
  });
});

describe("hourly jobs", () => {
  it("records every job of a real run", async () => {
    await watchFrom(0);
    expect((await scheduleReport(env)).every((t) => t.late)).toBe(true);
    await tick();
    const report = await scheduleReport(env);
    expect(report.map((t) => t.task)).toEqual([...SCHEDULED_TASKS]);
    for (const t of report) expect(t, t.task).toMatchObject({ late: false, lastFailedAt: null });
  });

  it("counts a deletion that could not be finished as a failed run", async () => {
    const user = await registerUser("sweep@example.test");
    await requestAs(user, "/api/projects", json("POST", { title: "Set", category: "stage-design", chatType: "concept" }));
    await env.DB.batch([
      env.DB.prepare("UPDATE projects SET updated_at = '2020-01-01T00:00:00.000Z', deleted_at = '2020-01-01T00:00:00.000Z'"),
      env.DB.prepare("CREATE TRIGGER keep_project BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'synthetic'); END"),
    ]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    try { await tick(); } finally { await env.DB.prepare("DROP TRIGGER keep_project").run(); }
    expect((await scheduleReport(env)).find((t) => t.task === "sweepDeleted")).toMatchObject({ lastOkAt: null, lastFailedAt: expect.any(String) });
  });

  it("allows a new database two hours before a job that never ran is late", async () => {
    const start = Date.now();
    await watchFrom(start);
    expect((await scheduleReport(env, start + SCHEDULE_LATE_MS)).some((t) => t.late)).toBe(false);
    expect((await scheduleReport(env, start + SCHEDULE_LATE_MS + 1)).every((t) => t.late)).toBe(true);
  });

  it("is late when nothing says since when to count", async () => {
    await env.DB.prepare("DELETE FROM scheduled_runs").run();
    try {
      expect((await scheduleReport(env)).every((t) => t.late)).toBe(true);
    } finally {
      await env.DB.prepare("INSERT INTO scheduled_runs (task, watched_since) VALUES ('*', ?)").bind(at(Date.now())).run();
    }
  });

  it("passes a job's error on, and does not count that run as working", async () => {
    await expect(watched(env, "recoverExports", async () => { throw new Error("synthetic"); })).rejects.toThrow("synthetic");
    const failed = (await scheduleReport(env)).find((t) => t.task === "recoverExports")!;
    expect(failed.lastOkAt).toBeNull();
    expect(failed.lastFailedAt).not.toBeNull();
    // It keeps failing: late once two hours have passed since the watch saw it.
    expect((await scheduleReport(env, Date.now() + SCHEDULE_LATE_MS + MINUTE)).find((t) => t.task === "recoverExports")!.late).toBe(true);
  });

  it("does not fail a job whose record cannot be written", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { DB: { prepare: () => { throw new Error("PRIVATE"); } } } as unknown as Env;
    await expect(watched(broken, "pruneTelemetry", async () => 7)).resolves.toBe(7);
    expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE");
  });

  it("shows a stopped schedule in the readiness check and the overview, apart from the database", async () => {
    await tick();
    expect((await checkReadiness(env as Env)).status).toBe("ok");
    expect((await buildOverview(env as Env)).sections.schedule).toMatchObject({ status: "ok" });
    await env.DB.prepare("UPDATE scheduled_runs SET last_ok_at = ? WHERE task = 'sweepRevocations'").bind(at(Date.now() - 3 * 60 * MINUTE)).run();
    const report = await checkReadiness(env as Env);
    expect(report.status).toBe("failed");
    expect(report.checks).toMatchObject({ database: { status: "ok" }, queue: { status: "ok" }, schedule: { status: "failed" } });
    const section = (await buildOverview(env as Env)).sections.schedule;
    expect(section).toMatchObject({ status: "degraded", reason: "1 hourly job(s) have not worked for over two hours" });
  });
});

describe("service notices", () => {
  let admin: TestUser;
  beforeEach(async () => { admin = await makeSuperAdmin(await registerUser("notice-admin@example.test"), "sub-notice-admin"); });

  const post = (body: object) => requestAs(admin, "/api/admin/notices", json("POST", { severity: "outage", area: "Exports", body: "Exports are slow.", ...body }));
  const anyone = async () => {
    const res = await worker.fetch(new Request(`${TEST_ORIGIN}/api/notices`), env as Env, createExecutionContext());
    expect(res.status).toBe(200);
    return ((await res.json()) as { notices: { id: string }[] }).notices;
  };
  const audit = async () =>
    (await env.DB.prepare("SELECT action, target, reason FROM admin_audit WHERE action LIKE 'notice.%' ORDER BY rowid").all()).results;

  it("is read by anyone while in force, without its author, and leaves an audit trail", async () => {
    const res = await post({});
    expect(res.status).toBe(201);
    const { notice } = (await res.json()) as { notice: { id: string } };
    const [seen] = await anyone();
    expect(Object.keys(seen).sort()).toEqual(["area", "body", "endsAt", "id", "severity", "startsAt"]);
    expect(JSON.stringify(seen)).not.toContain(admin.id);

    const end = () => requestAs(admin, `/api/admin/notices/${notice.id}/end`, json("POST", {}));
    expect((await end()).status).toBe(200);
    expect(await anyone()).toEqual([]);
    expect((await end()).status).toBe(409);
    expect(await audit()).toEqual([
      { action: "notice.post", target: notice.id, reason: "outage: Exports are slow." },
      { action: "notice.end", target: notice.id, reason: null },
    ]);
  });

  it("shows planned maintenance ahead of time, other planned notices only once they start, and drops what is over", async () => {
    const now = Date.now();
    const soon = at(now + 60 * MINUTE);
    const later = at(now + 120 * MINUTE);
    for (const [severity, startsAt] of [["maintenance", soon], ["info", soon], ["maintenance", at(now + MAINTENANCE_LEAD_MS + 60 * MINUTE)]] as const)
      expect((await post({ severity, startsAt, ...(startsAt === soon && { endsAt: later }) })).status).toBe(201);
    const severities = async (ms: number) => (await currentNotices(env, ms)).map((n) => [n.severity, n.startsAt === soon]);
    expect(await severities(now)).toEqual([["maintenance", true]]);
    expect(await severities(now + 61 * MINUTE)).toEqual([["maintenance", false], ["maintenance", true], ["info", true]]);
    expect(await severities(now + 120 * MINUTE)).toEqual([["maintenance", false]]);
  });

  it("puts the most severe first when there are more than fit", async () => {
    for (const severity of ["info", "info", "degraded", "outage", "maintenance"]) await post({ severity });
    expect((await currentNotices(env)).map((n) => n.severity)).toEqual(["outage", "degraded", "maintenance"]);
  });

  it.each([
    ["an address", { body: "Write to someone@example.test" }],
    ["no text", { body: "  " }],
    ["too much text", { body: "x".repeat(301) }],
    ["an unknown kind", { severity: "fine" }],
    ["an end before its start", { startsAt: "2030-01-02T00:00:00Z", endsAt: "2030-01-01T00:00:00Z" }],
    ["an end in the past", { startsAt: "2020-01-01T00:00:00Z", endsAt: "2020-01-02T00:00:00Z" }],
    ["a time that is not one", { startsAt: "tomorrow" }],
    ["an unknown field", { createdBy: "someone" }],
  ])("refuses %s and writes nothing", async (_what, body) => {
    expect((await post(body)).status).toBe(400);
    expect(await anyone()).toEqual([]);
    expect(await audit()).toEqual([]);
  });

  it("answers 404 for a notice that does not exist", async () => {
    expect((await requestAs(admin, "/api/admin/notices/missing/end", json("POST", {}))).status).toBe(404);
    expect(await audit()).toEqual([]);
  });
});
