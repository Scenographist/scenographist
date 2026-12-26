/** Pause switches and read-only mode (#1329). Synthetic accounts only; nothing is sent to a provider. */
import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../env";
import { SWITCH_PLANS } from "../../shared/service-switch";
import { assertGeneration, pausedBy, readSwitches } from "../services/switches";
import { TEST_ORIGIN, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

let admin: TestUser, user: TestUser;
beforeEach(async () => {
  await resetDatabase();
  admin = await registerUser("switch-admin@example.test");
  admin = await makeSuperAdmin(admin, "sub-switch-admin");
  user = await registerUser("switch-user@example.test");
});
const set = (body: object) => requestAs(admin, "/api/admin/switches", json("POST", { scope: "all", paused: true, ...body }));
const refused = async (res: Response) => ({ status: res.status, ...(await res.json() as { error: string; details?: { capability: string; reason: string } }) });
const project = (who: TestUser) => requestAs(who, "/api/projects", json("POST", { title: "Set", category: "stage-design", chatType: "concept" }));

describe("pause switches", () => {
  it("refuses a new checkout with the reason at the next request, and allows it again", async () => {
    const before = (await requestAs(user, "/api/stripe/checkout", json("POST", { priceId: "price_x" }))).status;
    expect((await set({ name: "checkout", reason: "Prices are being corrected." })).status).toBe(200);
    expect(await refused(await requestAs(user, "/api/stripe/checkout", json("POST", { priceId: "price_x" })))).toMatchObject({
      status: 503, error: "Checkout is paused. Prices are being corrected. Nothing was submitted or charged.", details: { capability: "checkout", reason: "paused" },
    });
    // Nothing else is touched.
    expect((await project(user)).status).toBe(201);
    expect((await set({ name: "checkout", paused: null })).status).toBe(200);
    const after = await requestAs(user, "/api/stripe/checkout", json("POST", { priceId: "price_x" }));
    expect(after.status).toBe(before);
    expect(await after.text()).not.toContain("paused");
  });

  it("can leave one account or one plan on while everyone else is paused", async () => {
    await set({ name: "generation" });
    await set({ name: "generation", scope: `account:${user.id}`, paused: false });
    await expect(assertGeneration(env, user.id, "meshy")).resolves.toBeUndefined();
    await expect(assertGeneration(env, admin.id, "meshy")).rejects.toMatchObject({ status: 503 });
    expect((await requestAs(admin, "/api/generate", json("POST", {}))).status).toBe(503);
    expect((await requestAs(user, "/api/generate", json("POST", {}))).status).toBe(400);
    await env.DB.prepare("UPDATE users SET subscription_tier = 'studio' WHERE id = ?").bind(admin.id).run();
    await set({ name: "generation", scope: "plan:studio", paused: false });
    await expect(assertGeneration(env, admin.id, "meshy")).resolves.toBeUndefined();
  });

  it("opens one new generator for one account only", async () => {
    await set({ name: "generation.tripo" });
    await set({ name: "generation.tripo", scope: `account:${user.id}`, paused: false });
    await expect(assertGeneration(env, user.id, "tripo")).resolves.toBeUndefined();
    await expect(assertGeneration(env, admin.id, "tripo")).rejects.toMatchObject({ status: 503 });
    await expect(assertGeneration(env, admin.id, "meshy")).resolves.toBeUndefined();
    // Being let into one generator does not lift a pause of all of them.
    await set({ name: "generation" });
    await expect(assertGeneration(env, user.id, "tripo")).rejects.toMatchObject({ status: 503 });
  });

  it("stops new accounts and leaves signing in alone", async () => {
    await set({ name: "sign_ups" });
    const body = { email: "new@example.test", password: "synthetic-password-1" };
    const res = await SELF.fetch(`${TEST_ORIGIN}/api/auth/register`, json("POST", body));
    expect(await refused(res)).toMatchObject({ status: 503, details: { reason: "paused" } });
    expect(await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(body.email).first()).toBeNull();
    expect((await SELF.fetch(`${TEST_ORIGIN}/api/auth/login`, json("POST", { email: "nobody@example.test", password: "wrong-password-1" }))).status).toBe(401);
  });

  it("refuses every write in read-only mode, keeps reads, says so in a notice, and can be ended", async () => {
    const made = await (await project(user)).json() as { id: string };
    const scene = await (await requestAs(user, `/api/projects/${made.id}/scenes`, json("POST", { title: "One" }))).json() as { id: string };
    await set({ name: "changes", reason: "A copy is being restored." });
    for (const [method, path] of [["POST", "/api/projects"], ["DELETE", `/api/projects/${made.id}`], ["PUT", `/api/projects/${made.id}/brief-draft`],
      ["POST", "/api/auth/register"], ["POST", "/api/stripe/webhook"], ["POST", "/api/stripe/checkout"], ["POST", `/api/scenes/${scene.id}/ops`]] as const)
      expect((await requestAs(user, path, json(method, {}))).status, path).toBe(503);
    expect((await requestAs(user, `/api/projects/${made.id}`)).status).toBe(200);
    expect((await requestAs(user, "/api/logout", json("POST", {}))).status).toBeLessThan(400);
    const { notices } = await (await SELF.fetch(`${TEST_ORIGIN}/api/notices`)).json() as { notices: { severity: string; body: string }[] };
    expect(notices).toMatchObject([{ severity: "maintenance", body: "You can open your work, but changes made now are not saved. A copy is being restored." }]);
    expect((await set({ name: "changes", paused: null })).status).toBe(200);
    expect((await project(admin)).status).toBe(201);
    expect(((await (await SELF.fetch(`${TEST_ORIGIN}/api/notices`)).json()) as { notices: unknown[] }).notices).toEqual([]);
  });

  it("stops edits sent over a socket that was open before the pause", async () => {
    const made = await (await project(user)).json() as { id: string };
    const scene = await (await requestAs(user, `/api/projects/${made.id}/scenes`, json("POST", { title: "One" }))).json() as { id: string };
    const { webSocket: ws } = await requestAs(user, `/api/scenes/${scene.id}/live`, { headers: { Upgrade: "websocket" } });
    const heard: string[] = [];
    ws!.accept();
    ws!.addEventListener("message", (e) => heard.push(String(e.data)));
    await set({ name: "changes" });
    ws!.send(JSON.stringify({ baseRevision: 0, operations: [] }));
    await expect.poll(() => heard.join(), { timeout: 5000 }).toContain("Saving changes is paused");
    ws!.close();
  });

  it("shows the pause in the capability answer, privately when it differs by person", async () => {
    const read = async (who?: TestUser) => {
      const res = who ? await requestAs(who, "/api/capabilities") : await SELF.fetch(`${TEST_ORIGIN}/api/capabilities`);
      const { capabilities } = await res.json() as { capabilities: { id: string; reason: string; state: string }[] };
      return { cache: res.headers.get("Cache-Control"), paused: capabilities.filter((c) => c.reason === "paused").length, on: capabilities.filter((c) => c.state === "available" && c.id.startsWith("generation")).length };
    };
    const open = await read();
    expect(open).toMatchObject({ paused: 0, cache: "public, max-age=30" });
    await set({ name: "generation" });
    const all = await read();
    expect(all).toMatchObject({ on: 0, cache: "public, max-age=30" });
    await set({ name: "generation", scope: `account:${user.id}`, paused: false });
    expect(await read(user)).toMatchObject({ on: open.on, paused: 0, cache: "private, no-store" });
    expect((await read(admin)).paused).toBe(all.paused);
  });

  it("records every change, and refuses a wrong one without storing anything", async () => {
    await set({ name: "checkout", reason: "Test." });
    await set({ name: "checkout", paused: null });
    expect((await set({ name: "checkout", paused: null })).status).toBe(404);
    for (const wrong of [{ name: "everything" }, { name: "generation.nobody" }, { name: "changes", scope: "plan:studio" }, { name: "sign_ups", scope: `account:${user.id}` },
      { name: "checkout", scope: "plan:gold" }, { name: "checkout", reason: "Ask someone@example.test" }]) expect((await set(wrong)).status, JSON.stringify(wrong)).toBe(400);
    expect((await set({ name: "checkout", scope: "account:missing" })).status).toBe(404);
    expect(await readSwitches(env)).toEqual([]);
    const { results } = await env.DB.prepare("SELECT target, reason FROM admin_audit WHERE action = 'switch.set' ORDER BY rowid").all();
    expect(results).toEqual([{ target: "checkout all", reason: "paused: Test." }, { target: "checkout all", reason: "removed" }]);
  });

  it("pauses nothing before its migration, and fails closed on any other database error", async () => {
    const failing = (message: string) => ({ DB: { prepare: () => ({ all: () => Promise.reject(new Error(message)) }) } }) as unknown as Env;
    expect(await readSwitches(failing("D1_ERROR: no such table: service_switches"))).toEqual([]);
    await expect(readSwitches(failing("D1_ERROR: timeout"))).rejects.toThrow("timeout");
  });

  it("knows the plans that accounts can have", async () => {
    const { sql } = (await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").first<{ sql: string }>())!;
    for (const plan of SWITCH_PLANS) expect(sql).toContain(`'${plan}'`);
    expect(pausedBy([], "checkout")).toBeUndefined();
  });
});
