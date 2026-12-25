/** Taking away admin access ends every session and connector or API token that person has. */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import app from "../index";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { codeChallenge, randomToken } from "../auth/oauth";
import { hashToken } from "../auth/session";
import { revokeAdmin } from "../services/admin/grants";
import { exchangeCode, refreshGrant } from "../services/oauth";
import { json, makeSuperAdmin, registerUser, request, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";

const CLIENT = "https://client.example.test/oauth/client.json";
const REDIRECT = "http://127.0.0.1:33418/callback";
const RESOURCE = "https://example.com/api/mcp";
let admin: TestUser, operator: TestUser, password: TestUser, bystander: TestUser;

beforeEach(async () => {
  await resetDatabase();
  admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
  password = await registerUser("operator@example.test");
  operator = await makeSuperAdmin(password, "sub-operator");
  bystander = await registerUser("bystander@example.test");
});
afterEach(() => { env.WITHDRAWAL_RECORD = "off"; vi.restoreAllMocks(); });

const apiToken = async (who: TestUser) => {
  const res = await requestAs(who, "/api/tokens", json("POST", { label: "tool", clientKind: "blender" }));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; token: string };
};
async function code(who: TestUser) {
  const value = randomToken(), verifier = randomToken(48);
  await env.DB.prepare(
    `INSERT INTO oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, resource, access, expires_at)
     VALUES (?, ?, ?, 'Synthetic client', ?, ?, ?, 'read', ?)`,
  ).bind(await hashToken(value), who.id, CLIENT, REDIRECT, await codeChallenge(verifier), RESOURCE, new Date(Date.now() + 60_000).toISOString()).run();
  return { code: value, clientId: CLIENT, redirectUri: REDIRECT, verifier, resource: RESOURCE };
}
const revoke = (who = operator) => requestAs(admin, `/api/admin/grants/${who.id}/revoke`, json("POST", { reason: "Left the team" }));
const signedIn = async (who: TestUser) => (await requestAs(who, "/api/auth/user")).status;
const mcp = async (token: string) => (await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }))).status;
const rows = (table: string, where: string, id: string) =>
  env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).bind(id).first<number>("n");
const actor = () => ({ userId: admin.id, googleSub: "sub-admin" });

it("ends every session, API token, connector and pending connection, and nobody else's", async () => {
  const own = await apiToken(operator), theirs = await apiToken(bystander);
  const connector = await exchangeCode(env, await code(operator));
  const theirConnector = await exchangeCode(env, await code(bystander));
  const pending = await code(operator);
  for (const token of [own.token, connector.access_token, theirs.token, theirConnector.access_token]) expect(await mcp(token)).toBe(200);
  for (const who of [operator, password, bystander, admin]) expect(await signedIn(who)).toBe(200);

  expect((await revoke()).status).toBe(200);

  expect([await signedIn(operator), await signedIn(password)]).toEqual([401, 401]);
  expect([await mcp(own.token), await mcp(connector.access_token)]).toEqual([401, 401]);
  await expect(refreshGrant(env, { refreshToken: connector.refresh_token, clientId: CLIENT })).rejects.toThrow();
  expect(await rows("oauth_refresh_tokens r JOIN api_tokens t ON t.id = r.token_id", "t.user_id = ? AND r.used_at IS NULL", operator.id)).toBe(0);
  await expect(exchangeCode(env, pending)).rejects.toThrow();

  expect([await signedIn(admin), await signedIn(bystander)]).toEqual([200, 200]);
  expect([await mcp(theirs.token), await mcp(theirConnector.access_token)]).toEqual([200, 200]);
  await expect(refreshGrant(env, { refreshToken: theirConnector.refresh_token, clientId: CLIENT })).resolves.toBeTruthy();

  // The account stays: the person can sign in again, without admin access.
  const login = await request("/api/auth/login", json("POST", { email: "operator@example.test", password: "test-password-123" }));
  expect(login.status).toBe(200);
  expect(((await login.json()) as { isSuperAdmin?: boolean }).isSuperAdmin).not.toBe(true);
});

it("keeps the time a token was revoked earlier", async () => {
  const old = await apiToken(operator);
  await env.DB.prepare("UPDATE api_tokens SET revoked_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(old.id).run();
  expect((await revoke()).status).toBe(200);
  expect(await env.DB.prepare("SELECT revoked_at FROM api_tokens WHERE id = ?").bind(old.id).first("revoked_at")).toBe("2020-01-01T00:00:00.000Z");
});

it("ends nothing when the revocation is refused", async () => {
  const own = await apiToken(admin), other = await apiToken(bystander);
  const waiting = await code(admin);
  // Not an operator: nothing to revoke, so their access is untouched.
  expect((await revoke(bystander)).status).toBe(404);
  expect([await signedIn(bystander), await mcp(other.token)]).toEqual([200, 200]);
  // The last usable grant.
  expect((await revoke()).status).toBe(200);
  expect((await revoke(admin)).status).toBe(409);
  expect([await signedIn(admin), await mcp(own.token)]).toEqual([200, 200]);
  await expect(exchangeCode(env, waiting)).resolves.toBeTruthy();
  // An actor who has lost their own access.
  await expect(revokeAdmin(env, { userId: operator.id, googleSub: "sub-operator" }, admin.id, "late")).rejects.toMatchObject({ status: 403 });
  expect(await signedIn(admin)).toBe(200);
});

it("changes nothing at all when ending the sessions fails", async () => {
  const own = await apiToken(operator);
  await env.DB.prepare("CREATE TRIGGER fail_signout BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END").run();
  try {
    await expect(revokeAdmin(env, actor(), operator.id, "left")).rejects.toThrow(/synthetic failure/);
  } finally {
    await env.DB.prepare("DROP TRIGGER fail_signout").run();
  }
  expect((await requestAs(operator, "/api/admin/grants")).status).toBe(200);
  expect(await mcp(own.token)).toBe(200);
  expect(await rows("admin_audit", "action = 'admin.revoke' AND target = ?", operator.id)).toBe(0);
});

it("issues no token to a connection that was finishing while access was taken away", async () => {
  const pending = await code(operator);
  let interrupted = false;
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (!interrupted) {
            interrupted = true;
            await revokeAdmin(env, actor(), operator.id, "left");
          }
          return db.batch(statements);
        };
      const value = Reflect.get(db, key);
      return typeof value === "function" ? value.bind(db) : value;
    },
  });
  await expect(exchangeCode({ ...env, DB }, pending)).rejects.toMatchObject({ code: "invalid_grant" });
  expect(interrupted).toBe(true);
  expect(await rows("api_tokens", "user_id = ?", operator.id)).toBe(0);
});

it("saves no API token whose request had passed the session check when access was taken away", async () => {
  let interrupted = false;
  const prepare = (sql: string) => {
    const statement = env.DB.prepare(sql);
    if (!sql.startsWith("INSERT INTO api_tokens")) return statement;
    return { bind: (...args: unknown[]) => ({
      run: async () => {
        interrupted = true;
        await revokeAdmin(env, actor(), operator.id, "left");
        return statement.bind(...args).run();
      },
    }) };
  };
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request("https://example.com/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://example.com", Cookie: operator.cookie },
      body: JSON.stringify({ label: "tool", clientKind: "blender" }),
    }),
    { ...env, DB: { prepare, batch: env.DB.batch.bind(env.DB) } as unknown as D1Database },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  expect([interrupted, res.status]).toEqual([true, 401]);
  expect(await rows("api_tokens", "user_id = ?", operator.id)).toBe(0);
});

it("records the revoked tokens with the revoked admin access", async () => {
  const own = await apiToken(operator);
  env.WITHDRAWAL_RECORD = "on";
  expect((await revoke()).status).toBe(200);
  const { entries } = await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(operator.id)).history();
  expect(entries.map((e) => e.kind).sort()).toEqual(["admin-grant", "api-token"]);
  expect(entries.find((e) => e.kind === "api-token")?.id).toBe(own.id);
});
