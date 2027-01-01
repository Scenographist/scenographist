/** The walk-through behind docs/service-incidents.md (#1326). Made-up data; nothing leaves this process. */
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { createApp, jobServices } from "../index";
import type { GenerationMessage } from "../queue";
import { READINESS_HEADER } from "../services/readiness";
import { registerAdapter } from "../services/adapters";
import { getJob, insertJob } from "../services/jobs";
import { TEST_ORIGIN, json, makeSuperAdmin, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";

const SECRET = "synthetic-readiness-secret-0123456789";
let admin: TestUser, user: TestUser, sent: GenerationMessage[], restore: () => void;
beforeEach(async () => {
  await resetDatabase();
  admin = await makeSuperAdmin(await registerUser("incident-admin@example.test"), "sub-incident-admin");
  user = await registerUser("incident-user@example.test");
  sent = [];
  env.TRIPO_API_KEY = "mock";
  restore = registerAdapter({
    kind: "prompt", provider: "tripo", secret: "TRIPO_API_KEY",
    start: async () => { throw new Error("no provider in a rehearsal"); }, poll: async () => ({ status: "running", progress: 0 }),
  });
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as GenerationMessage); return undefined as never; });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { restore(); delete env.TRIPO_API_KEY; vi.restoreAllMocks(); });

const waiting = () => insertJob(env, { userId: user.id, request: { kind: "prompt", provider: "tripo", userId: user.id, prompt: "a chair" } });
const databaseAway = () => vi.spyOn(env.DB, "prepare").mockImplementation(() => { throw new Error("D1 is away"); });
const ask = async (path: string) => {
  const res = await createApp(undefined, jobServices).fetch(
    new Request(`${TEST_ORIGIN}${path}`, { headers: { [READINESS_HEADER]: SECRET } }), { ...env, READINESS_SECRET: SECRET } as unknown as Env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
  return { status: res.status, body: await res.json() as { checks: Record<string, { status: string }> } };
};

it("database down: the check names it, and a waiting job is sent by itself afterwards", async () => {
  const job = await waiting();
  const stub = env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(job.id));
  sent = [];
  const away = databaseAway();
  expect((await ask("/api/health")).status).toBe(200);
  const down = await ask("/api/ready");
  expect(down.status).toBe(503);
  expect(down.body.checks).toMatchObject({ database: { status: "failed" }, storage: { status: "ok" }, queue: { status: "ok" } });
  await runDurableObjectAlarm(stub);
  away.mockRestore();
  expect((await ask("/api/ready")).body.checks.database.status).toBe("ok");
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(sent).toHaveLength(1);
});

it("queue stuck: the console says so, a pause refuses new work with the reason, and the waiting job is kept", async () => {
  const job = await waiting();
  await env.DB.prepare("UPDATE generation_jobs SET created_at = ? WHERE id = ?").bind(new Date(Date.now() - 3 * 3_600_000).toISOString(), job.id).run();
  expect(await (await requestAs(admin, "/api/admin/overview")).text()).toMatch(/oldest queued generation work has waited over/);
  expect((await requestAs(admin, "/api/admin/switches", json("POST", { name: "generation", scope: "all", paused: true, reason: "Jobs are waiting too long." }))).status).toBe(200);
  const refused = await requestAs(user, "/api/generate", json("POST", {}));
  expect(refused.status).toBe(503);
  expect(await refused.text()).toContain("Jobs are waiting too long.");
  expect((await getJob(env, user.id, job.id))?.status).toBe("queued");
});

it("payment messages: a wrong secret is refused, an outage makes Stripe retry, and a repeat is acted on once", async () => {
  const body = JSON.stringify({ id: "evt_rehearsal", object: "event", livemode: false, created: 1_800_000_000, type: "invoice.created", data: { object: { id: "in_rehearsal", object: "invoice" } } });
  const deliver = async (secret: string) => {
    const time = Math.floor(Date.now() / 1000), text = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", text.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, text.encode(`${time}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const res = await request("/api/stripe/webhook", { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": `t=${time},v1=${mac}` }, body });
    return { status: res.status, body: await res.json() };
  };
  expect((await deliver("whsec_wrong_secret")).status).toBe(400);
  const away = databaseAway();
  expect((await deliver("whsec_test_secret")).status).toBeGreaterThanOrEqual(500);
  away.mockRestore();
  expect(await deliver("whsec_test_secret")).toEqual({ status: 200, body: { received: true } });
  expect(await deliver("whsec_test_secret")).toEqual({ status: 200, body: { received: true, duplicate: true } });
});
