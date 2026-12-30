/** Pause switches and read-only mode (#1329). Synthetic accounts only; nothing is sent to a provider. */
import { SELF, createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../env";
import { PLAN_IDS } from "../../shared/plans";
import { createApp, jobServices } from "../index";
import { assertGeneration, pausedBy, readSwitches } from "../services/switches";
import { edit, primitive } from "./scene-fixtures";
import { TEST_ORIGIN, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const app = createApp(undefined, jobServices);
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
      status: 503, error: "Checkout is paused. Prices are being corrected. Nothing was sent or charged.", details: { capability: "checkout", reason: "paused" },
    });
    expect(await refused(await requestAs(user, "/api/billing/credits/top-up", json("POST", {})))).toMatchObject({ status: 503, details: { capability: "checkout", reason: "paused" } });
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

  it("counts a plan an operator gave, until it ends", async () => {
    await set({ name: "generation", scope: "plan:studio" });
    const give = (ends: number) => env.DB.prepare(
      "INSERT INTO plan_overrides (id, user_id, plan, reason, granted_by, created_at, expires_at) VALUES (?, ?, 'studio', 'synthetic', ?, 1, ?)",
    ).bind(crypto.randomUUID(), user.id, admin.id, ends).run();
    const second = Math.floor(Date.now() / 1000);
    await give(second - 1);
    await expect(assertGeneration(env, user.id, "meshy")).resolves.toBeUndefined();
    expect((await requestAs(user, "/api/generate", json("POST", {}))).status).toBe(400);
    await give(second + 3600);
    await expect(assertGeneration(env, user.id, "meshy")).rejects.toMatchObject({ status: 503 });
    expect((await requestAs(user, "/api/generate", json("POST", {}))).status).toBe(503);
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

  it("pauses one generator before it has done anything", async () => {
    const calls: string[] = [];
    // The test configuration has no provider keys; this one stands in for them.
    const configured = { ...env, MESHY_API_KEY: "synthetic", WORLDLABS_API_KEY: "synthetic" } as unknown as Env;
    const send = (path: string, body: unknown) => {
      const init = json("POST", body), headers = new Headers(init.headers);
      headers.set("Cookie", user.cookie);
      headers.set("Origin", TEST_ORIGIN);
      return app.fetch(new Request(`${TEST_ORIGIN}${path}`, { ...init, headers }), configured, createExecutionContext());
    };
    const ai = vi.spyOn(env.AI, "run").mockImplementation((async (model: string) => { calls.push(model); return { response: "", image: btoa("x") }; }) as never);
    try {
      const made = await (await project(user)).json() as { id: string };
      const scene = await (await requestAs(user, `/api/projects/${made.id}/scenes`, json("POST", { title: "One" }))).json() as { id: string };
      const chat = await (await requestAs(user, `/api/projects/${made.id}/chats`, json("POST", {}))).json() as { id: string };
      await set({ name: "generation.workersai" });
      const image = { prompt: "A chair", mode: "Image" };
      for (const [path, body] of [["/api/generate", image], ["/api/iterate", { projectId: made.id, basePrompt: "A chair", changes: "Red" }], [`/api/chats/${chat.id}/messages`, { content: "A chair" }],
        ["/api/breakdowns", {}], [`/api/scenes/${scene.id}/commands/propose`, {}]] as const)
        expect(await refused(await requestAs(user, path, json("POST", body))), path).toMatchObject({ status: 503, details: { capability: "generation.workersai", reason: "paused" } });
      // Drafts written by hand and other generators are not Workers AI.
      expect((await requestAs(user, "/api/breakdowns/manual", json("POST", {}))).status).toBe(400);
      expect(await (await send("/api/generate", { ...image, mode: "3D" })).text()).not.toContain("paused");
      expect(calls).toEqual([]);

      await set({ name: "generation.workersai", paused: null });
      await set({ name: "generation.meshy" });
      await set({ name: "generation.worldlabs" });
      await edit(user, scene.id, [{ type: "add", object: primitive("column", "chair", { name: "Chair" }) }]);
      const read = async () => await (await requestAs(user, `/api/scenes/${scene.id}`)).json() as { revision: number; objects: unknown[] };
      const before = await read();
      expect(await refused(await send(`/api/scenes/${scene.id}/worlds`, { source: "text", prompt: "A forest", quality: "draft" }))).toMatchObject({ status: 503, details: { reason: "paused" } });
      const objects = [{ objectId: "chair", quality: "draft", provider: "meshy" }];
      for (const [path, body] of [["dress", objects[0]], ["dress-all", { objects }]] as const)
        expect(await refused(await send(`/api/scenes/${scene.id}/${path}`, body)), path).toMatchObject({ status: 503, details: { capability: "generation.meshy", reason: "paused" } });
      expect(calls).toEqual([]);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first("n")).toBe(0);
      const after = await read();
      expect([after.revision, after.objects.length]).toEqual([before.revision, before.objects.length]);
    } finally { ai.mockRestore(); }
  });

  it("retries the failed jobs of the generators that still run", async () => {
    const made = await (await project(user)).json() as { id: string };
    const scene = await (await requestAs(user, `/api/projects/${made.id}/scenes`, json("POST", { title: "One" }))).json() as { id: string };
    const at = new Date().toISOString();
    for (const provider of ["meshy", "tripo"])
      await env.DB.prepare(`INSERT INTO generation_jobs (id, user_id, project_id, scene_id, kind, status, prompt, provider, request_json, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, 'object', 'failed', 'A chair', ?1, ?5, ?6, ?6)`)
        .bind(provider, user.id, made.id, scene.id, JSON.stringify({ kind: "object", provider, quality: "draft", userId: user.id, sceneId: scene.id, objectId: "x", prompt: "A chair" }), at).run();
    await set({ name: "generation.meshy" });
    const init = json("POST", {}), headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    headers.set("Origin", TEST_ORIGIN);
    const res = await app.fetch(new Request(`${TEST_ORIGIN}/api/scenes/${scene.id}/jobs/retry-failed`, { ...init, headers }),
      { ...env, MESHY_API_KEY: "synthetic", TRIPO_API_KEY: "synthetic" } as unknown as Env, createExecutionContext());
    expect(await res.json()).toMatchObject({ retried: ["tripo"], skipped: [{ id: "meshy", reason: expect.stringContaining("paused") }] });
  });

  it("lets render machines deliver, and browsers ask first, in read-only mode", async () => {
    await set({ name: "changes" });
    for (const [method, path] of [["PUT", "/api/host-files/wrong/x"], ["POST", "/api/fleet/v1/heartbeat"], ["OPTIONS", "/api/oauth/token"]])
      expect(await (await SELF.fetch(`${TEST_ORIGIN}${path}`, { method })).text(), path).not.toContain("paused");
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
    for (const plan of PLAN_IDS) expect(sql).toContain(`'${plan}'`);
    expect(pausedBy([], "checkout")).toBeUndefined();
  });
});
