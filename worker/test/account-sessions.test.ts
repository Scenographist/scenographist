/** #1265: which sessions an account has, and ending the others. #1259, #1254: registering against a race. Common passwords. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SESSION_COOKIE } from "../auth/session";
import { isCommonPassword } from "../lib/common-passwords";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";

const PASSWORD = "test-password-123";
let user: TestUser, other: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("sessions@example.test"); other = await registerUser("sessions-other@example.test"); });
afterEach(() => env.DB.exec("DROP TRIGGER IF EXISTS linked_meanwhile"));

const post = (path: string, body: object) => request(path, { ...json("POST", body), headers: { "Content-Type": "application/json", "cf-connecting-ip": crypto.randomUUID() } });
const register = (email: string, password = PASSWORD) => post("/api/auth/register", { email, password });
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? "";
const login = async (email: string) => ({ cookie: cookieOf(await post("/api/auth/login", { email, password: PASSWORD })) }) as TestUser;
const list = async (as: TestUser) => ((await (await requestAs(as, "/api/account/sessions")).json()) as { sessions: { current: boolean; method: string }[] }).sessions;
const works = async (as: TestUser) => (await requestAs(as, "/api/projects")).status === 200;

it("lists this account's sessions without saying how to use them, and ends every other one", async () => {
  const [phone, laptop] = [await login("sessions@example.test"), await login("sessions@example.test")];
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('expired', ?, 1)").bind(user.id).run();
  const shown = await list(phone);
  expect(shown.map((s) => s.current)).toEqual([true, false, false]);
  expect(shown[0]).toEqual({ current: true, method: "password", signedInAt: expect.stringMatching(/^\d{4}-.*Z$/), expiresAt: expect.stringMatching(/^\d{4}-.*Z$/) });
  const stored = (await env.DB.prepare("SELECT id FROM sessions").all<{ id: string }>()).results;
  for (const { id } of stored) expect(JSON.stringify(shown)).not.toContain(id);

  const ended = await requestAs(phone, "/api/account/sessions/end-others", json("POST", {}));
  expect([ended.status, await ended.json()]).toEqual([200, { ended: 2 }]);
  expect([await works(phone), await works(laptop), await works(user), await works(other)]).toEqual([true, false, false, true]);
  expect(await list(phone)).toHaveLength(1);
  expect((await request("/api/account/sessions")).status).toBe(401);
});

it("leaves no session when Google was linked to the address while it was being registered (#1259)", async () => {
  await env.DB.exec("CREATE TRIGGER linked_meanwhile AFTER INSERT ON users BEGIN UPDATE users SET google_id = 'sub-owner', password_hash = NULL WHERE id = NEW.id; END");
  const res = await register("race@example.test");
  expect([res.status, cookieOf(res)]).toEqual([409, ""]);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'race@example.test'").first("n")).toBe(0);
});

it("makes one account when the same address is registered several times at once", async () => {
  const all = await Promise.all(["Twice@example.test", "twice@example.test", "TWICE@example.test"].map((email) => register(email)));
  expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'twice@example.test'").first("n")).toBe(1);
});

it("refuses a new password that attackers try first, and keeps an existing one working", async () => {
  for (const password of ["password", "Password1", "QWERTYUIOP", "iloveyou"]) {
    const res = await register("weak@example.test", password);
    expect([res.status, await res.json()], password).toEqual([400, expect.objectContaining({ error: expect.stringContaining("attackers try") })]);
  }
  expect((await post("/api/auth/password/reset", { token: "x", password: "password1" })).status).toBe(400);
  expect((await register("weak@example.test", "password-of-a-set-designer")).status).toBe(201);
  expect(isCommonPassword(PASSWORD)).toBe(false);
  // Signing in does not check it: nobody is locked out by this change.
  expect((await post("/api/auth/login", { email: "sessions@example.test", password: "password" })).status).toBe(401);
});
