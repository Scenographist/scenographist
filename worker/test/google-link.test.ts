/** #1259: an account registered on someone else's address is not still open to them once the owner links Google. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import app from "../index";
import { SESSION_COOKIE } from "../auth/session";
import { linkGoogle } from "../services/google-link";
import { json, registerUser, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";

const ADDRESS = "owner@example.test";
let first: TestUser, other: TestUser;
let outbox: { to: string; subject: string; text: string }[];
beforeEach(async () => {
  await resetDatabase();
  outbox = [];
  first = await registerUser(ADDRESS);
  other = await registerUser("other@example.test");
});
afterEach(() => vi.restoreAllMocks());

const settings = (extra: object = {}) => ({ ...env, GOOGLE_CLIENT_ID: "test-client-id", GOOGLE_CLIENT_SECRET: "test-client-secret", ...extra }) as unknown as typeof env;
/** Sign in through the real Google routes; only Google itself is answered here. */
async function google(profile: object, on = settings()) {
  const ip = crypto.randomUUID();
  const start = await app.fetch(new Request("https://example.com/api/auth/google", { headers: { "cf-connecting-ip": ip } }), on);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
    String(input instanceof Request ? input.url : input).startsWith("https://oauth2.googleapis.com/token")
      ? Response.json({ access_token: "stub" })
      : Response.json(profile));
  const waiting: Promise<unknown>[] = [];
  const res = await app.fetch(
    new Request(`https://example.com/api/auth/google/callback?code=stub&state=${state}`, {
      headers: { Cookie: start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), "cf-connecting-ip": ip },
    }),
    on,
    { waitUntil: (p: Promise<unknown>) => void waiting.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext,
  );
  outbound.mockRestore();
  await Promise.all(waiting);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? "";
  return { location: res.headers.get("location"), cookie };
}
const profile = (sub: string, email = ADDRESS, email_verified: unknown = true) => ({ sub, email, email_verified });
const connect = async (user: TestUser) =>
  ((await (await requestAs(user, "/api/tokens", json("POST", { label: "tool", clientKind: "blender" }))).json()) as { token: string }).token;
const tool = async (token: string) => (await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }))).status;
const session = async (cookie: string) => (await requestAs({ cookie } as TestUser, "/api/projects")).status;
const login = async (email: string) => (await requestAs({ cookie: "" } as TestUser, "/api/auth/login", json("POST", { email, password: "test-password-123" }))).status;
const rows = async (sql: string) => (await env.DB.prepare(sql).all()).results;

it("ends the earlier password, sessions, codes and tokens when the owner links Google, and nobody else's", async () => {
  const [theirs, others] = [await connect(first), await connect(other)];
  await env.DB.prepare("INSERT INTO oauth_refresh_tokens (token_hash, token_id, expires_at, created_at) SELECT 'r-' || user_id, id, '2099-01-01', '2026-01-01' FROM api_tokens").run();
  await env.DB.prepare(`INSERT INTO oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, resource, access, expires_at)
    SELECT 'c-' || id, id, 'x', 'x', 'x', 'x', 'x', 'read', '2099-01-01' FROM users`).run();
  const project = await requestAs(first, "/api/projects", json("POST", { title: "Kept", category: "stage-design", chatType: "concept" }));
  expect(project.status).toBeLessThan(300);
  expect([await login(ADDRESS), await session(first.cookie), await tool(theirs)]).toEqual([200, 200, 200]);

  const owner = await google(profile("sub-owner"));
  expect([owner.location, await session(owner.cookie)]).toEqual(["/dashboard", 200]);
  expect([await login(ADDRESS), await session(first.cookie), await tool(theirs)]).toEqual([401, 401, 401]);
  expect([await login("other@example.test"), await session(other.cookie), await tool(others)]).toEqual([200, 200, 200]);
  expect(await rows("SELECT token_hash FROM oauth_refresh_tokens WHERE used_at IS NULL")).toEqual([{ token_hash: `r-${other.id}` }]);
  expect(await rows("SELECT code_hash FROM oauth_codes")).toEqual([{ code_hash: `c-${other.id}` }]);
  // It is the same account: the work in it is still there.
  expect(await rows(`SELECT google_id FROM users WHERE id = '${first.id}'`)).toEqual([{ google_id: "sub-owner" }]);
  expect(await rows(`SELECT title FROM projects WHERE user_id = '${first.id}' AND title = 'Kept'`)).toHaveLength(1);

  // A later Google sign-in links nothing, so it ends nothing.
  const app2 = await connect({ ...first, cookie: owner.cookie });
  await google(profile("sub-owner"));
  expect([await session(owner.cookie), await tool(app2)]).toEqual([200, 200]);
});

it("changes nothing for an unverified address, or one linked to another Google account", async () => {
  await google(profile("sub-unverified", ADDRESS, "true"));
  expect([await login(ADDRESS), await session(first.cookie)]).toEqual([200, 200]);
  const owner = await google(profile("sub-owner"));
  const refused = await google(profile("sub-somebody-else"));
  expect(refused.cookie).toBe("");
  expect(await session(owner.cookie)).toBe(200);
  // Two links at the same moment: the one that comes second ends nothing.
  expect(await linkGoogle(env.DB, first.id, "sub-late", null)).toBe(false);
  expect(await session(owner.cookie)).toBe(200);
});

it("refuses a password sign-in that had already checked the password when the link was made", async () => {
  const prepare = (sql: string) => {
    const statement = env.DB.prepare(sql);
    if (!sql.startsWith("SELECT u.*")) return statement;
    return { bind: (...args: unknown[]) => ({ first: async () => {
      const row = await statement.bind(...args).first();
      expect(await linkGoogle(env.DB, first.id, "sub-owner", null)).toBe(true);
      return row;
    } }) };
  };
  const res = await app.fetch(
    new Request("https://example.com/api/auth/login", { ...json("POST", { email: ADDRESS, password: "test-password-123" }) }),
    settings({ DB: { prepare, batch: (all: D1PreparedStatement[]) => env.DB.batch(all) } }),
  );
  expect([res.status, res.headers.get("set-cookie")]).toEqual([401, null]);
  expect(await rows(`SELECT id FROM sessions WHERE user_id = '${first.id}'`)).toEqual([]);
});

it("links nothing and ends nothing if any part fails", async () => {
  await env.DB.prepare("CREATE TRIGGER refuse_link BEFORE UPDATE OF google_id ON users BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    await expect(linkGoogle(env.DB, first.id, "sub-owner", null)).rejects.toThrow();
  } finally {
    await env.DB.prepare("DROP TRIGGER refuse_link").run();
  }
  expect([await login(ADDRESS), await session(first.cookie)]).toEqual([200, 200]);
});

it("tells the account, and a failed notice does not stop the sign-in", async () => {
  const mail = (send: unknown) => settings({ AUTH_EMAIL: { send }, AUTH_EMAIL_FROM: "help@example.test" });
  await google(profile("sub-owner"), mail(async (m: (typeof outbox)[0]) => void outbox.push(m)));
  await google(profile("sub-owner"), mail(async (m: (typeof outbox)[0]) => void outbox.push(m)));
  expect(outbox).toMatchObject([{ to: ADDRESS, subject: "Your Scenographist account now signs in with Google" }]);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const second = await google(profile("sub-other", "other@example.test"), mail(async () => { throw new Error("rejected other@example.test"); }));
  expect(await session(second.cookie)).toBe(200);
  expect(logged.mock.calls).toEqual([["Google link notice was not sent"]]);
});
