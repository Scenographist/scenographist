/** #580: an admin ends everything a person is signed in with. */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import worker from "../index";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { endUserAccess } from "../services/admin/grants";
import { reserveWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";
import { adminActor, googleSessionFor, json, makeSuperAdmin, registerUser, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";

let admin: TestUser, leaver: TestUser, other: TestUser;
beforeEach(async () => {
  await resetDatabase();
  admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
  leaver = await registerUser("leaver@example.test");
  other = await registerUser("other@example.test");
});
const REASON = "Left the company";
const end = (who: TestUser, id: string, body: unknown = { reason: REASON }) => requestAs(who, `/api/admin/users/${id}/end-access`, json("POST", body));
const connect = async (user: TestUser) =>
  ((await (await requestAs(user, "/api/tokens", json("POST", { label: "tool", clientKind: "blender" }))).json()) as { token: string }).token;
const app = async (token: string) => (await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }))).status;
const session = async (user: TestUser) => (await requestAs(user, "/api/projects")).status;
const rows = async (sql: string) => (await env.DB.prepare(sql).all()).results;
const audit = () => rows("SELECT actor_user_id, target, reason, outcome FROM admin_audit WHERE action = 'admin.end-access'");

it("ends the person's sessions, apps, refresh tokens and codes at the next request, and nobody else's", async () => {
  const [theirs, others] = [await connect(leaver), await connect(other)];
  await env.DB.prepare("INSERT INTO oauth_refresh_tokens (token_hash, token_id, expires_at, created_at) SELECT 'r-' || user_id, id, '2099-01-01', '2026-01-01' FROM api_tokens").run();
  await env.DB.prepare(`INSERT INTO oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, resource, access, expires_at)
    SELECT 'c-' || id, id, 'x', 'x', 'x', 'x', 'x', 'read', '2099-01-01' FROM users WHERE id <> '${admin.id}'`).run();
  expect([await session(leaver), await app(theirs), await session(other), await app(others)]).toEqual([200, 200, 200, 200]);
  const res = await end(admin, leaver.id);
  expect([res.status, await res.json()]).toEqual([200, { ended: { userId: leaver.id, sessionsEnded: 1, appsEnded: 1 } }]);
  expect([await session(leaver), await app(theirs), await session(other), await app(others)]).toEqual([401, 401, 200, 200]);
  expect(await rows("SELECT token_hash FROM oauth_refresh_tokens WHERE used_at IS NULL")).toEqual([{ token_hash: `r-${other.id}` }]);
  expect(await rows("SELECT code_hash FROM oauth_codes")).toEqual([{ code_hash: `c-${other.id}` }]);
  expect(await audit()).toEqual([{ actor_user_id: admin.id, target: leaver.id, reason: REASON, outcome: "success" }]);
});

it("is not a ban: the account can sign in again, and ending it twice is harmless", async () => {
  await end(admin, leaver.id);
  expect(await (await end(admin, leaver.id)).json()).toMatchObject({ ended: { sessionsEnded: 0, appsEnded: 0 } });
  expect((await requestAs(leaver, "/api/auth/login", json("POST", { email: "leaver@example.test", password: "test-password-123" }))).status).toBe(200);
});

it("refuses an ordinary user, a missing or private reason and an unknown person", async () => {
  expect((await end(other, leaver.id)).status).toBe(403);
  expect((await end(admin, leaver.id, {})).status).toBe(400);
  expect((await end(admin, leaver.id, { reason: "asked by leaver@example.test" })).status).toBe(400);
  expect((await end(admin, "nobody")).status).toBe(404);
  expect(await session(leaver)).toBe(200);
  expect(await audit()).toEqual([{ actor_user_id: admin.id, target: "(unknown user)", reason: REASON, outcome: "refused" }]);
});

it("does nothing for an admin whose access was revoked after the request was let in", async () => {
  const actor = await adminActor(admin, "another-subject");
  await expect(endUserAccess(env, actor, leaver.id, REASON)).rejects.toMatchObject({ status: 403 });
  expect(await session(leaver)).toBe(200);
  expect(await audit()).toMatchObject([{ outcome: "refused" }]);
});

/** Send a request whose body arrives only after `between` has run: the gate has let it in by then. */
async function whileHeld(who: TestUser, path: string, body: object, between: () => Promise<unknown>, extra: Record<string, string> = {}) {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter(), text = new TextEncoder().encode(JSON.stringify(body));
  const ctx = createExecutionContext();
  const answer = worker.fetch(new Request(`https://example.com${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.com", Cookie: who.cookie, ...extra }, body: readable,
  }), env, ctx);
  await writer.write(text.slice(0, 1));
  await between();
  await writer.write(text.slice(1));
  await writer.close();
  const res = await answer;
  await waitOnExecutionContext(ctx);
  return res.status;
}

describe("a request let in just before the person's access ended", () => {
  const second = async () => makeSuperAdmin(await registerUser("second@example.test"), "sub-second");
  const google = () => googleSessionFor(other, "sub-other");

  it.each([
    ["give admin access", "/api/admin/grants", () => ({ userId: other.id, reason: REASON })],
    ["end someone's access", () => `/api/admin/users/${other.id}/end-access`, () => ({ reason: REASON })],
    ["take admin access away", () => `/api/admin/grants/${admin.id}/revoke`, () => ({ reason: REASON })],
  ])("cannot %s, though the admin keeps their grant", async (_, path, body) => {
    const ended = await second();
    await google();
    const status = await whileHeld(ended, typeof path === "string" ? path : path(), body(), async () =>
      expect((await end(admin, ended.id)).status).toBe(200));
    expect(status).toBe(403);
    expect(await rows("SELECT user_id FROM admin_grants WHERE revoked_at IS NULL ORDER BY user_id")).toEqual([admin.id, ended.id].sort().map((user_id) => ({ user_id })));
    expect(await session(other)).toBe(200);
    expect(await rows(`SELECT outcome FROM admin_audit WHERE actor_user_id = '${ended.id}'`)).toEqual([{ outcome: "refused" }]);
  });

  it("cannot settle credits that an unknown outcome left reserved", async () => {
    const ended = await second(), jobId = "image:synthetic-operation";
    await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 10)").bind(other.id).run();
    expect(await reserveWorkspaceCredits(env.DB, other.id, jobId, { id: "generation.image", version: "3:x", capMicrocredits: 5 })).toBe("reserved");
    await env.DB.prepare("UPDATE workspace_credit_reservations SET created_at = created_at - 3600").run();
    const body = { userId: other.id, jobId, outcome: "delivered", evidence: "Checked the provider log" };
    expect(await whileHeld(ended, "/api/admin/credits/settle", body, () => end(admin, ended.id))).toBe(403);
    expect(await workspaceCreditBalance(env.DB, other.id)).toEqual({ available: 5, reserved: 5, spent: 0 });
    expect(await rows(`SELECT outcome FROM admin_audit WHERE actor_user_id = '${ended.id}'`)).toEqual([{ outcome: "refused" }]);
    expect(await whileHeld(admin, "/api/admin/credits/settle", body, async () => {})).toBe(200);
  });

  it("cannot start copying worlds", async () => {
    const settings = env as unknown as Record<string, string | undefined>;
    settings.WORLD_COPY_MAX_BYTES = "1000";
    try {
      const ended = await second();
      const { digest } = (await (await requestAs(admin, "/api/admin/world-copies")).json()) as { digest: string };
      const body = { digest, reason: "Owner approved on the issue" };
      expect(await whileHeld(ended, "/api/admin/world-copies", body, () => end(admin, ended.id))).toBe(403);
      expect(await rows(`SELECT outcome FROM admin_audit WHERE actor_user_id = '${ended.id}'`)).toEqual([{ outcome: "refused" }]);
      expect(await whileHeld(admin, "/api/admin/world-copies", body, async () => {})).toBe(200);
    } finally {
      delete settings.WORLD_COPY_MAX_BYTES;
    }
  });

  it("cannot give admin access once their session has run out", async () => {
    const late = await second();
    await google();
    const grant = (between: () => Promise<unknown>) => whileHeld(late, "/api/admin/grants", { userId: other.id, reason: REASON }, between);
    expect(await grant(() => env.DB.prepare("UPDATE sessions SET expires_at = unixepoch() - 1 WHERE user_id = ?").bind(late.id).run())).toBe(403);
    expect(await rows(`SELECT id FROM admin_grants WHERE user_id = '${other.id}'`)).toEqual([]);
    await env.DB.prepare("UPDATE sessions SET expires_at = unixepoch() + 3600 WHERE user_id = ?").bind(late.id).run();
    expect(await grant(async () => {})).toBe(201);
  });

  it("cannot make a review link", async () => {
    const project = (await (await requestAs(leaver, "/api/projects", json("POST", { title: "P", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
    const scene = (await (await requestAs(leaver, `/api/projects/${project.id}/scenes`, json("POST", { title: "S" }))).json()) as { id: string };
    const path = `/api/scenes/${scene.id}/review-links`;
    expect(await whileHeld(leaver, path, { access: "view" }, async () => {})).toBe(201);
    expect(await whileHeld(leaver, path, { access: "view" }, () => end(admin, leaver.id))).toBe(401);
    expect(await rows("SELECT count(*) AS n FROM review_links")).toEqual([{ n: 1 }]);
  });

  it("cannot make a review link with a request that can be repeated", async () => {
    const project = (await (await requestAs(leaver, "/api/projects", json("POST", { title: "P", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
    const scene = (await (await requestAs(leaver, `/api/projects/${project.id}/scenes`, json("POST", { title: "S" }))).json()) as { id: string };
    const path = `/api/scenes/${scene.id}/review-links`;
    expect(await whileHeld(leaver, path, { access: "view" }, async () => {}, { "Idempotency-Key": "first-request" })).toBe(201);
    expect(await whileHeld(leaver, path, { access: "view" }, () => end(admin, leaver.id), { "Idempotency-Key": "second-request" })).toBe(401);
    expect(await rows("SELECT count(*) AS n FROM review_links")).toEqual([{ n: 1 }]);
  });
});

it("lets an admin end their own access, all of it, with its audit row", async () => {
  const token = await connect(admin);
  expect(await (await end(admin, admin.id)).json()).toEqual({ ended: { userId: admin.id, sessionsEnded: 2, appsEnded: 1 } });
  expect([await session(admin), await app(token)]).toEqual([401, 401]);
  expect(await audit()).toMatchObject([{ actor_user_id: admin.id, target: admin.id, outcome: "success" }]);
});

it("gives no admin access if its audit row cannot be written", async () => {
  await googleSessionFor(other, "sub-other");
  await env.DB.prepare("CREATE TRIGGER refuse_audit BEFORE INSERT ON admin_audit WHEN NEW.action = 'admin.grant' BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await requestAs(admin, "/api/admin/grants", json("POST", { userId: other.id, reason: REASON }))).status).toBe(500);
    expect(await rows(`SELECT id FROM admin_grants WHERE user_id = '${other.id}'`)).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    await env.DB.prepare("DROP TRIGGER refuse_audit").run();
  }
});

it("ends nothing if the audit row cannot be written", async () => {
  await env.DB.prepare("CREATE TRIGGER refuse_audit BEFORE INSERT ON admin_audit WHEN NEW.action = 'admin.end-access' BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await end(admin, leaver.id)).status).toBe(500);
    expect(await session(leaver)).toBe(200);
  } finally {
    vi.restoreAllMocks();
    await env.DB.prepare("DROP TRIGGER refuse_audit").run();
  }
});
