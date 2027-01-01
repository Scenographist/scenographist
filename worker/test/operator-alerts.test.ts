/** Operator alerts (#1123). The destination is a stub; nothing leaves this process. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { sendAlerts } from "../services/admin/alerts";
import { buildOverview } from "../services/admin/overview";
import { checkReadiness } from "../services/readiness";
import { SCHEDULED_TASKS, watched } from "../services/schedule";
import { makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const TO = "https://hooks.example.test/private-token";
const on = (over: object = {}) => ({ ...env, ALERT_WEBHOOK_URL: TO, ...over }) as unknown as Env;
let sent: string[], answer: () => Response, user: TestUser;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("alerts-user@example.test");
  sent = []; answer = () => new Response("ok");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(String(input)).toBe(TO);
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    sent.push((JSON.parse(init!.body as string) as { text: string }).text);
    return answer();
  });
  for (const task of SCHEDULED_TASKS) await watched(env, task, async () => {});
});
afterEach(() => vi.restoreAllMocks());

const letter = () => env.DB.prepare("INSERT INTO dead_letters (message_id, kind, target_id, recorded_at) VALUES ('m1', 'export', 'private-package', ?)").bind(new Date().toISOString()).run();
/** Tell what this test environment starts with, so that each test sees only its own change. */
const settle = async () => { await sendAlerts(on()); sent = []; };

it("sends one change once and its recovery once, without ids", async () => {
  await settle();
  await sendAlerts(on());
  expect(sent).toEqual([]);
  await letter();
  await sendAlerts(on()); await sendAlerts(on());
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/^Scenographist \w+: the operations console changed\.\n- queue: degraded \(.+\)$/);
  expect(sent[0]).not.toMatch(/private|m1|@/);
  await env.DB.prepare("DELETE FROM dead_letters").run();
  await sendAlerts(on()); await sendAlerts(on());
  expect(sent).toHaveLength(2);
  expect(sent[1]).toContain("- queue: ok again");
});

it("tells of a second kind of problem in a section that was already degraded, but not of a higher count", async () => {
  await settle();
  await letter();
  await sendAlerts(on());
  await env.DB.prepare("INSERT INTO dead_letters (message_id, kind, target_id, recorded_at) VALUES ('m2', 'export', 'p', ?)").bind(new Date().toISOString()).run();
  await sendAlerts(on());
  expect(sent).toHaveLength(1);
  const old = new Date(Date.now() - 3_600_000).toISOString();
  await env.DB.prepare("INSERT INTO generation_jobs (id, user_id, kind, status, prompt, created_at, updated_at) VALUES ('j', ?, 'object', 'queued', 'x', ?, ?)").bind(user.id, old, old).run();
  await sendAlerts(on());
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatch(/oldest queued generation work has waited.*; 2 queue message/);
});

it("says nothing about a quiet hour, a rate-limited sign-in, or its own failed run", async () => {
  const minute = (ago: number) => new Date(Date.now() - ago * 60_000).toISOString().slice(0, 16);
  const rollup = (at: string) => env.DB.prepare("INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms) VALUES (?, '/api/projects', '2xx', 1, 1, 1)").bind(at).run();
  await rollup(minute(1));
  await settle();
  await env.DB.prepare("DELETE FROM request_rollups").run();
  await rollup(minute(300));
  await env.DB.prepare("UPDATE scheduled_runs SET last_failed_at = ? WHERE task = 'sendAlerts'").bind(new Date(Date.now() + 1000).toISOString()).run();
  const { sections } = await buildOverview(env as Env);
  expect(sections.api.reason).toContain("no telemetry");
  expect(sections.schedule.status).toBe("degraded");
  await sendAlerts(on());
  expect(sent).toEqual([]);
});

it("does not call a quiet hour a recovery, and names a job that failed beside its own", async () => {
  const minute = (ago: number) => new Date(Date.now() - ago * 60_000).toISOString().slice(0, 16);
  const rollup = (at: string, kind: string) => env.DB.prepare("INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms) VALUES (?, '/api/projects', ?, 1, 1, 1)").bind(at, kind).run();
  await rollup(minute(1), "2xx"); await settle();
  await rollup(minute(1), "5xx"); await sendAlerts(on());
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("- api: degraded (1 server error(s)");
  await env.DB.prepare("DELETE FROM request_rollups").run();
  await rollup(minute(300), "2xx");
  await sendAlerts(on());
  expect(sent).toHaveLength(1);
  await env.DB.prepare("UPDATE scheduled_runs SET last_ok_at = '2026-01-01T00:00:00.000Z' WHERE task = 'sendAlerts'").run();
  await env.DB.prepare("UPDATE scheduled_runs SET last_failed_at = ? WHERE task = 'recoverExports'").bind(new Date(Date.now() + 1000).toISOString()).run();
  await sendAlerts(on());
  expect(sent[1]).toMatch(/- schedule: degraded \(1 hourly job\(s\) failed on the last run\)$/);
});

it("does not fail the readiness check when alerts cannot be sent", async () => {
  await env.DB.prepare("UPDATE scheduled_runs SET last_ok_at = '2026-01-01T00:00:00.000Z' WHERE task = 'sendAlerts'").run();
  expect((await checkReadiness(env as Env)).checks.schedule.status).toBe("ok");
});

it("sends and remembers nothing without a destination, so turning it on tells what is wrong now", async () => {
  await letter();
  await sendAlerts(env as Env);
  expect(sent).toEqual([]);
  expect((await env.DB.prepare("SELECT * FROM alert_state").all()).results).toEqual([]);
  await sendAlerts(on());
  expect(sent[0]).toContain("- queue: degraded");
});

it("sends the change again when it was not accepted, and never shows the address", async () => {
  await settle();
  await letter();
  for (const failure of [() => new Response("", { status: 500 }), () => new Response("", { status: 302, headers: { Location: "https://elsewhere.example.test" } }), () => { throw new Error(`failed for ${TO}`); }]) {
    answer = failure;
    await expect(sendAlerts(on())).rejects.toThrow(/^The alert was not accepted$/);
  }
  answer = () => new Response("ok");
  sent = [];
  await sendAlerts(on());
  expect(sent).toHaveLength(1);
});

it("says every hour that the database cannot be read", async () => {
  const away = on({ DB: { prepare() { throw new Error("D1 is away"); } } });
  await expect(sendAlerts(away)).rejects.toThrow("could not be read");
  await expect(sendAlerts(away)).rejects.toThrow("could not be read");
  expect(sent).toEqual(Array(2).fill(`Scenographist ${env.ENVIRONMENT}: the database could not be read.`));
});

it.each(["http://hooks.example.test/x", "not an address", "https://name:word@hooks.example.test/"])("refuses %s as a destination", async (address) => {
  await expect(sendAlerts(on({ ALERT_WEBHOOK_URL: address }))).rejects.toThrow("not an https address");
  expect(sent).toEqual([]);
});

it("shows the console whether alerting is on, and only to an operator", async () => {
  expect((await requestAs(user, "/api/admin/overview")).status).toBe(403);
  const admin = await makeSuperAdmin(await registerUser("alerts-admin@example.test"), "sub-alerts-admin");
  expect(await (await requestAs(admin, "/api/admin/overview")).json()).toMatchObject({ alerting: "off" });
});
