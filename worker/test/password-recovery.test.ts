/** #844: password recovery with synthetic accounts and a mail stub. Nothing is sent. */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { hashToken } from "../auth/session";
import { codeChallenge } from "../auth/oauth";
import type { Env } from "../env";
import { exchangeCode, issueCode } from "../services/oauth";
import { sweepRevocations } from "../services/withdrawals";
import { beginSignIn } from "../services/sign-in-guard";
import { RESET_LIMIT, RESET_TTL_SECONDS } from "../services/password-recovery";
import { signInReturn } from "../../shared/sign-in-return";
import { TEST_ORIGIN, json, registerUser, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";

/** What registerUser signs up with; each use below is first shown to work. */
const OLD = "test-password-123";
const NEW = "a-different-passphrase";
const ORIGIN = "https://app.example.test";

type Mail = { to: string; from: string; subject: string; text: string };
let outbox: Mail[];
let mailer: ReturnType<typeof vi.fn>;
let configured: Env;

beforeEach(async () => {
  await resetDatabase();
  outbox = [];
  mailer = vi.fn(async (mail: Mail) => void outbox.push(mail));
  configured = withSettings({ AUTH_EMAIL: { send: mailer }, AUTH_EMAIL_FROM: "help@example.test", PUBLIC_ORIGIN: ORIGIN });
});

const withSettings = (extra: Partial<Record<keyof Env, unknown>>): Env =>
  Object.create(env, Object.fromEntries(Object.entries(extra).map(([k, value]) => [k, { value, enumerable: true }])));

async function call(path: string, body: unknown, { on = configured, ip = crypto.randomUUID(), headers = {} as Record<string, string> } = {}) {
  const ctx = createExecutionContext();
  const init = json("POST", body);
  const res = await app.fetch(
    new Request(`${TEST_ORIGIN}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), "cf-connecting-ip": ip, ...headers } }),
    on,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}
const forgot = (email: string, more: object = {}, opts = {}) => call("/api/auth/password/forgot", { email, ...more }, opts);
const reset = (token: string, password = NEW, opts = {}) => call("/api/auth/password/reset", { token, password }, opts);
const login = (email: string, password: string) => call("/api/auth/login", { email, password });
const link = (mail: Mail) => new URL(/https:\/\/\S+/.exec(mail.text)![0]);
const tokenOf = (mail: Mail) => link(mail).hash.replace("#reset=", "");
const signedIn = async (user: TestUser) => (await requestAs(user, "/api/auth/user")).status === 200;
/** The limiter counts per clock minute, so twelve requests that cross into the next one are not limited. */
const withinOneMinute = async () => {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 2_000) await new Promise((done) => setTimeout(done, left + 20));
};
const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())!.n;

describe("asking for a link", () => {
  it("answers the same for a password account, an unknown address and a Google-only account, and mails only the first", async () => {
    await registerUser("alice@example.com");
    await env.DB.prepare("INSERT INTO users (id, email, google_id, auth_provider) VALUES ('g', 'google@example.com', 'sub-1', 'google')").run();
    const answers = [];
    for (const email of ["Alice@Example.com", "nobody@example.com", "google@example.com"]) {
      const res = await forgot(email);
      answers.push([res.status, await res.text()]);
    }
    expect(answers[0][0]).toBe(202);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(outbox.map((m) => m.to)).toEqual(["alice@example.com"]);
    expect(await count("SELECT COUNT(*) AS n FROM password_resets")).toBe(1);
  });

  it("answers before the account is looked up or the mail is sent", async () => {
    await registerUser("alice@example.com");
    let release!: () => void;
    mailer.mockImplementation(() => new Promise<void>((done) => (release = done)));
    const ctx = createExecutionContext();
    const init = json("POST", { email: "alice@example.com" });
    const res = await app.fetch(new Request(`${TEST_ORIGIN}/api/auth/password/forgot`, init), configured, ctx);
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(mailer).toHaveBeenCalled());
    release();
    await waitOnExecutionContext(ctx);
  });

  it("keeps the token out of the server's reach: stored hashed, sent in the fragment of the configured origin", async () => {
    await registerUser("alice@example.com");
    await forgot("alice@example.com", {}, { headers: { Host: "attacker.test", "X-Forwarded-Host": "attacker.test" } });
    const url = link(outbox[0]);
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname + url.search).toBe("/login");
    const token = tokenOf(outbox[0]);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await env.DB.prepare("SELECT * FROM password_resets").first<Record<string, unknown>>();
    expect(row!.id).toBe(await hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("sends no more than three usable links at a time, and more once those expire", async () => {
    await registerUser("alice@example.com");
    await registerUser("bob@example.com");
    for (let i = 0; i < RESET_LIMIT + 2; i++) expect((await forgot("alice@example.com")).status).toBe(202);
    expect(outbox).toHaveLength(RESET_LIMIT);
    await forgot("bob@example.com");
    expect(outbox.at(-1)!.to).toBe("bob@example.com");
    // Someone else asked for all three. Once those links stop working, the owner can ask again at once.
    await env.DB.prepare("UPDATE password_resets SET created_at = created_at - ?1, expires_at = expires_at - ?1").bind(RESET_TTL_SECONDS).run();
    await forgot("alice@example.com");
    expect(outbox).toHaveLength(RESET_LIMIT + 2);
    expect((await reset(tokenOf(outbox.at(-1)!))).status).toBe(200);
    // Aged-out rows are gone, so the table does not grow.
    await env.DB.prepare("UPDATE password_resets SET created_at = created_at - 3601").run();
    await forgot("alice@example.com");
    expect(await count("SELECT COUNT(*) AS n FROM password_resets")).toBe(1);
  });

  it("limits one address the way sign-in does", async () => {
    await withinOneMinute();
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await forgot("nobody@example.com", {}, { ip: "198.51.100.7" })).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(202));
    expect(statuses.at(-1)).toBe(429);
  });

  it("forgets a link that could not be sent, and logs neither the address nor the token", async () => {
    await registerUser("alice@example.com");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mailer.mockImplementation(async (mail: Mail) => { throw new Error(`rejected ${mail.to} ${mail.text}`); });
    expect((await forgot("alice@example.com")).status).toBe(202);
    expect(await count("SELECT COUNT(*) AS n FROM password_resets")).toBe(0);
    expect(logged.mock.calls).toEqual([["Password recovery email was not sent"]]);
    logged.mockRestore();
  });

  it.each([
    ["no mail binding", { AUTH_EMAIL: undefined }],
    ["no sender address", { AUTH_EMAIL_FROM: undefined }],
    ["no public origin", { PUBLIC_ORIGIN: undefined }],
    ["an origin that is not https", { PUBLIC_ORIGIN: "http://app.example.test" }],
  ])("says recovery is not set up with %s, whoever asks", async (_name, missing) => {
    await registerUser("alice@example.com");
    const on = withSettings({ AUTH_EMAIL: { send: mailer }, AUTH_EMAIL_FROM: "help@example.test", PUBLIC_ORIGIN: ORIGIN, ...missing });
    for (const email of ["alice@example.com", "nobody@example.com"]) expect((await forgot(email, {}, { on })).status).toBe(503);
    expect(mailer).not.toHaveBeenCalled();
    expect(await count("SELECT COUNT(*) AS n FROM password_resets")).toBe(0);
  });
});

describe("where the link returns to", () => {
  it.each([
    [{ next: "oauth" }],
    [{ next: "checkout", tier: "studio" }],
    [{ next: "page", path: "/studio/scene-0f3c" }],
  ])("keeps %j", async (returnTo) => {
    await registerUser("alice@example.com");
    expect((await forgot("alice@example.com", { returnTo })).status).toBe(202);
    expect(signInReturn(link(outbox[0]).search)).toEqual(returnTo);
  });

  it.each([
    ["https://attacker.test/"], ["//attacker.test"], ["/\\attacker.test"], ["/studio/../api/logout"], ["/api/logout"],
    ["/login"], ["/studio/a?next=//x"], ["/studio/a\nhttps://attacker.test"], ["javascript:alert(1)"],
  ])("refuses %j and sends nothing", async (path) => {
    await registerUser("alice@example.com");
    expect((await forgot("alice@example.com", { returnTo: { next: "page", path } })).status).toBe(400);
    expect(mailer).not.toHaveBeenCalled();
    expect(signInReturn(`?${new URLSearchParams({ next: "page", path })}`)).toBeNull();
  });
});

describe("using a link", () => {
  it("changes the password once, ends every session and every other link, and signs nobody in", async () => {
    const alice = await registerUser("alice@example.com"), bob = await registerUser("bob@example.com");
    await forgot("alice@example.com");
    await forgot("alice@example.com");
    await forgot("bob@example.com");
    const [first, second, bobs] = outbox.map(tokenOf);
    expect((await login("alice@example.com", OLD)).status).toBe(200);
    const res = await reset(first);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/scenographist_session=;/);
    expect(await signedIn(alice)).toBe(false);
    expect(await signedIn(bob)).toBe(true);
    expect((await login("alice@example.com", OLD)).status).toBe(401);
    expect((await login("alice@example.com", NEW)).status).toBe(200);
    for (const token of [first, second]) expect((await reset(token, "third-password-here")).status).toBe(410);
    expect((await login("alice@example.com", NEW)).status).toBe(200);
    expect((await reset(bobs)).status).toBe(200);
  });

  it("lets the new password in at once when wrong ones had started a wait, on that account only (#1265)", async () => {
    await env.DB.prepare("DELETE FROM sign_in_failures").run();
    await registerUser("alice@example.com"); await registerUser("bob@example.com");
    // Counted as the sign-in route counts them, without checking twenty passwords; account-protection.test.ts sends the real requests.
    for (const email of ["alice@example.com", "bob@example.com"]) for (let i = 0; i < 10; i += 1) await beginSignIn(env.DB, email);
    await forgot("alice@example.com");
    expect((await reset("not-a-token")).status).toBe(410);
    expect((await login("alice@example.com", OLD)).status).toBe(429);
    expect((await reset(tokenOf(outbox[0]))).status).toBe(200);
    expect((await login("alice@example.com", NEW)).status).toBe(200);
    expect((await login("bob@example.com", OLD)).status).toBe(429);
  });

  it("ends the account's connected apps too, and nobody else's", async () => {
    const alice = await registerUser("alice@example.com"), bob = await registerUser("bob@example.com");
    const connect = async (user: TestUser) =>
      ((await (await requestAs(user, "/api/tokens", json("POST", { label: "tool", clientKind: "blender" }))).json()) as { token: string }).token;
    const works = async (token: string) =>
      (await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }))).status;
    const [hers, his] = [await connect(alice), await connect(bob)];
    expect([await works(hers), await works(his)]).toEqual([200, 200]);
    await env.DB.prepare("INSERT INTO oauth_refresh_tokens (token_hash, token_id, expires_at, created_at) SELECT 'r-' || user_id, id, '2099-01-01', '2026-01-01' FROM api_tokens").run();
    await env.DB.prepare(`INSERT INTO oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, resource, access, expires_at)
      SELECT 'c-' || id, id, 'x', 'x', 'x', 'x', 'x', 'read', '2099-01-01' FROM users`).run();
    await forgot("alice@example.com");
    expect((await reset(tokenOf(outbox[0]))).status).toBe(200);
    expect([await works(hers), await works(his)]).toEqual([401, 200]);
    expect(await env.DB.prepare("SELECT token_hash FROM oauth_refresh_tokens WHERE used_at IS NULL").all().then((r) => r.results)).toEqual([{ token_hash: `r-${bob.id}` }]);
    expect(await env.DB.prepare("SELECT code_hash FROM oauth_codes").all().then((r) => r.results)).toEqual([{ code_hash: `c-${bob.id}` }]);
  });

  it("lets exactly one of two simultaneous uses win", async () => {
    await registerUser("alice@example.com");
    await forgot("alice@example.com");
    const token = tokenOf(outbox[0]);
    const statuses = await Promise.all([reset(token, "password-from-one"), reset(token, "password-from-two")]).then((all) => all.map((r) => r.status));
    expect([...statuses].sort()).toEqual([200, 410]);
    const [won, lost] = statuses[0] === 200 ? ["password-from-one", "password-from-two"] : ["password-from-two", "password-from-one"];
    expect((await login("alice@example.com", won)).status).toBe(200);
    expect((await login("alice@example.com", lost)).status).toBe(401);
  });

  it("refuses a sign-in that checked the old password before the reset finished", async () => {
    await registerUser("alice@example.com");
    await forgot("alice@example.com");
    const token = tokenOf(outbox[0]);
    // The account row is read, the reset completes, and only then does the sign-in go on.
    const prepare = (sql: string) => {
      const statement = env.DB.prepare(sql);
      if (!sql.startsWith("SELECT u.*")) return statement;
      return { bind: (...args: unknown[]) => ({ first: async () => {
        const row = await statement.bind(...args).first();
        expect((await reset(token)).status).toBe(200);
        return row;
      } }) };
    };
    const on = withSettings({ DB: { prepare, batch: (all: D1PreparedStatement[]) => env.DB.batch(all) } });
    const res = await call("/api/auth/login", { email: "alice@example.com", password: OLD }, { on });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM sessions")).toBe(0);
  });

  // Each request has passed its sign-in or code check when the reset ends everything.
  const during = (marker: string, token: string) => {
    let done = false;
    const prepare = (sql: string) => {
      const real = env.DB.prepare(sql);
      if (!sql.includes(marker)) return real;
      return { bind: (...args: unknown[]) => {
        const bound = real.bind(...args);
        const first = async () => { if (!done) { done = true; expect((await reset(token)).status).toBe(200); } };
        return { run: async () => { await first(); return bound.run(); }, held: bound, first };
      } };
    };
    type Wrapped = { held?: D1PreparedStatement; first?: () => Promise<void> };
    const batch = async (all: Wrapped[]) => {
      for (const one of all) if (one.held) await one.first!();
      return env.DB.batch(all.map((one) => one.held ?? (one as unknown as D1PreparedStatement)));
    };
    return { on: withSettings({ DB: { prepare, batch } }), raced: () => done };
  };

  it("leaves no API token that was being made when the reset ended everything", async () => {
    const alice = await registerUser("alice@example.com");
    await forgot("alice@example.com");
    const { on, raced } = during("INSERT INTO api_tokens", tokenOf(outbox[0]));
    const res = await call("/api/tokens", { label: "tool", clientKind: "blender", allowSpending: true }, { on, headers: { Cookie: alice.cookie } });
    expect([raced(), res.status]).toEqual([true, 401]);
    expect(await count("SELECT COUNT(*) AS n FROM api_tokens")).toBe(0);
  });

  it("leaves no connector code or token that was being made when the reset ended everything", async () => {
    const alice = await registerUser("alice@example.com");
    const input = { userId: alice.id, sessionId: await hashToken(alice.cookie.split("=")[1]), clientId: "synthetic", clientName: "x",
      redirectUri: "https://client.example.test/cb", codeChallenge: await codeChallenge("v".repeat(43)), resource: `${TEST_ORIGIN}/api/mcp`, access: "read" as const, projectId: null };
    const code = await issueCode(env, input);
    await forgot("alice@example.com");
    const exchange = during("INSERT INTO api_tokens", tokenOf(outbox[0]));
    await expect(exchangeCode(exchange.on, { code, clientId: "synthetic", redirectUri: input.redirectUri, verifier: "v".repeat(43), resource: input.resource }))
      .rejects.toMatchObject({ code: "invalid_grant" });
    expect(exchange.raced()).toBe(true);
    expect(await count("SELECT COUNT(*) AS n FROM api_tokens")).toBe(0);
    await expect(issueCode(env, input)).rejects.toMatchObject({ status: 401 });
    expect(await count("SELECT COUNT(*) AS n FROM oauth_codes")).toBe(0);
  });

  it("tells the account that its password changed, and a failed notice does not undo the reset", async () => {
    await registerUser("alice@example.com");
    await forgot("alice@example.com");
    expect((await reset(tokenOf(outbox[0]))).status).toBe(200);
    expect(outbox[1]).toMatchObject({ to: "alice@example.com", subject: "Your Scenographist password was changed" });
    expect(outbox[1].text).not.toMatch(/#reset=|a-different-passphrase/);
    await forgot("alice@example.com");
    const token = tokenOf(outbox[2]);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mailer.mockRejectedValue(new Error("rejected alice@example.com"));
    expect((await reset(token, "third-password-here")).status).toBe(200);
    expect(logged.mock.calls).toEqual([["Password change notice was not sent"]]);
    logged.mockRestore();
    expect((await login("alice@example.com", "third-password-here")).status).toBe(200);
    expect((await reset("unknown")).status).toBe(410);
    expect(outbox).toHaveLength(3);
  });

  it("refuses an expired, unknown or stored-hash token without touching the account", async () => {
    const alice = await registerUser("alice@example.com");
    await forgot("alice@example.com");
    const token = tokenOf(outbox[0]);
    await env.DB.prepare("UPDATE password_resets SET expires_at = expires_at - ?").bind(RESET_TTL_SECONDS).run();
    for (const bad of [token, "unknown", await hashToken(token)]) expect((await reset(bad)).status).toBe(410);
    // The login page shows this sentence.
    expect(await (await reset(token)).json()).toMatchObject({ error: "This link has expired or was already used. Ask for a new one." });
    expect(await signedIn(alice)).toBe(true);
    expect((await login("alice@example.com", OLD)).status).toBe(200);
  });

  it("keeps the link usable after a password that is too short", async () => {
    await registerUser("alice@example.com");
    await forgot("alice@example.com");
    expect((await reset(tokenOf(outbox[0]), "short")).status).toBe(400);
    expect((await reset(tokenOf(outbox[0]))).status).toBe(200);
  });

  it("limits guesses from one address", async () => {
    await withinOneMinute();
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await reset(`guess-${i}`, NEW, { ip: "198.51.100.8" })).status);
    expect(statuses[0]).toBe(410);
    expect(statuses.at(-1)).toBe(429);
  });
});

it("the tokens a reset revokes reach the withdrawal record at the next hourly run (#548)", async () => {
  const user = await registerUser("alice@example.com");
  const { id } = (await (await requestAs(user, "/api/tokens", json("POST", { label: "tool", clientKind: "blender" }))).json()) as { id: string };
  await forgot("alice@example.com");
  expect((await reset(tokenOf(outbox[0]))).status).toBe(200);
  await sweepRevocations(withSettings({ WITHDRAWAL_RECORD: "on" }), Date.now());
  const { entries } = await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(user.id)).history();
  expect(entries.map((e) => `${e.change} ${e.kind} ${e.id}`)).toEqual([`withdrawn api-token ${id}`]);
});
