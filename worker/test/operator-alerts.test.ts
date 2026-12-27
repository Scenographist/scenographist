/** Operator alerts (#1123). The destination is a stub; nothing leaves this process. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { sendAlerts } from "../services/admin/alerts";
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
