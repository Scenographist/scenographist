/** #580: an admin ends everything a person is signed in with. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { endUserAccess } from "../services/admin/grants";
import { json, makeSuperAdmin, registerUser, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";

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
  const actor = { userId: admin.id, googleSub: "another-subject" };
  await expect(endUserAccess(env, actor, leaver.id, REASON)).rejects.toMatchObject({ status: 403 });
  expect(await session(leaver)).toBe(200);
  expect(await audit()).toMatchObject([{ outcome: "refused" }]);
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
