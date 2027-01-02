/** #580: a missing rate limiter in production, and the optional storage limit per account. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import app from "../index";
import type { Env } from "../env";
import { TEST_ORIGIN, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

beforeEach(resetDatabase);
const withSettings = (extra: Partial<Record<keyof Env, unknown>>): Env =>
  Object.create(env, Object.fromEntries(Object.entries(extra).map(([k, value]) => [k, { value, enumerable: true }])));

const login = (on: Env) =>
  app.fetch(new Request(`${TEST_ORIGIN}/api/auth/login`, json("POST", { email: "nobody@example.com", password: "wrong-password" })), on);

it("refuses when a limiter is not bound, except in development and tests (#1271)", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await login(withSettings({ ENVIRONMENT: "production", RL_AUTH: undefined }))).status).toBe(503);
  expect(logged).toHaveBeenCalledWith("Rate limiter RL_AUTH is not bound");
  for (const ENVIRONMENT of ["preview", "staging", "", undefined])
    expect((await login(withSettings({ ENVIRONMENT, RL_AUTH: undefined }))).status, String(ENVIRONMENT)).toBe(503);
  logged.mockRestore();
  expect((await login(withSettings({ ENVIRONMENT: "development", RL_AUTH: undefined }))).status).toBe(401);
  expect((await login(withSettings({ ENVIRONMENT: "production" }))).status).toBe(401);
  expect((await login(withSettings({ RL_AUTH: undefined }))).status).toBe(401);
});

it("stops one address that tries many review links, before any link is looked up (#1271)", async () => {
  const used = new Map<string, number>(), lookups = vi.fn();
  const on = withSettings({
    RL_REVIEW_ASSETS: { limit: async ({ key }: { key: string }) => { const n = (used.get(key) ?? 0) + 1; used.set(key, n); return { success: n <= 3 }; } },
    DB: new Proxy(env.DB, { get: (db, name) => {
      const value = Reflect.get(db, name);
      if (name !== "prepare") return typeof value === "function" ? value.bind(db) : value;
      return (sql: string) => { if (/FROM review_links/.test(sql)) lookups(); return db.prepare(sql); };
    } }),
  });
  const open = (path: string, ip: string) =>
    app.fetch(new Request(`${TEST_ORIGIN}/api/review/${path}`, { headers: { "cf-connecting-ip": ip } }), on);
  for (const link of ["a", "b", "c"]) expect((await open(link, "198.51.100.61")).status).toBe(404);
  expect(lookups).toHaveBeenCalledTimes(3);
  const refused = await open("d", "198.51.100.61");
  expect(refused.status).toBe(429);
  expect(refused.headers.get("Retry-After")).toBe("60");
  expect(lookups).toHaveBeenCalledTimes(3);
  // Files are counted apart, and so is another address.
  expect((await open("d/assets/x.glb", "198.51.100.61")).status).toBe(404);
  expect((await open("d", "198.51.100.62")).status).toBe(404);
});

const LIMIT = 1000;
const stored = async (user: TestUser) =>
  (await env.BUCKET.list()).objects.filter((o) => o.key.includes(user.id)).reduce((sum, o) => sum + o.size, 0);
const bytes = (size: number, fill: number) => new Uint8Array(size).fill(fill);
const send = (user: TestUser, path: string, method: string, body: Uint8Array, on: Env) =>
  app.fetch(new Request(TEST_ORIGIN + path, { method, body, headers: {
    Cookie: user.cookie, "Content-Type": "application/octet-stream", "Content-Length": String(body.byteLength), "X-Filename": "a.bin" } }), on);
async function projectOf(user: TestUser) {
  const res = await requestAs(user, "/api/projects", json("POST", { title: "Synthetic", category: "stage-design", chatType: "concept" }));
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

it("stops every upload route at the account's limit, and counts nobody else's files", async () => {
  const alice = await registerUser("alice@example.com"), bob = await registerUser("bob@example.com");
  const files = `/api/projects/${await projectOf(alice)}/files`;
  const bobs = `/api/projects/${await projectOf(bob)}/files`;
  const on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT) });
  expect((await send(alice, files, "POST", bytes(600, 1), on)).status).toBe(201);
  for (const [path, method] of [[files, "POST"], ["/api/assets", "POST"], ["/api/worlds/scans/upload?filename=a.ply", "PUT"]]) {
    const res = await send(alice, path, method, bytes(401, 2), on);
    expect(res.status, path).toBe(413);
    expect(await res.json()).toMatchObject({ details: { reason: "plan_limit", entitlement: "storage.bytes", limit: LIMIT } });
  }
  expect(await stored(alice)).toBe(600);
  // The same file again stores nothing new, so it is still answered.
  expect((await send(alice, files, "POST", bytes(600, 1), on)).status).toBe(200);
  expect((await send(alice, files, "POST", bytes(400, 3), on)).status).toBe(201);
  expect((await send(bob, bobs, "POST", bytes(LIMIT, 4), on)).status).toBe(201);
});

it.each(["", "0", "-5", "1e9", "ten"])("refuses uploads when the limit is set to %j", async (value) => {
  const alice = await registerUser("alice@example.com");
  const files = `/api/projects/${await projectOf(alice)}/files`;
  expect((await send(alice, files, "POST", bytes(10, 1), withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: value }))).status).toBe(503);
  expect(await stored(alice)).toBe(0);
  expect((await send(alice, files, "POST", bytes(10, 1), env as Env)).status).toBe(201);
});

it("counts past the first page of a listing", async () => {
  const alice = await registerUser("alice@example.com");
  const files = `/api/projects/${await projectOf(alice)}/files`;
  const pages = [{ objects: [{ size: 600 }], truncated: true, cursor: "next" }, { objects: [{ size: 300 }], truncated: false }];
  const list = vi.fn(async ({ prefix, cursor }: { prefix: string; cursor?: string }) =>
    prefix.startsWith("users/") ? pages[cursor ? 1 : 0] : { objects: [], truncated: false });
  const BUCKET = { list, head: async () => null, put: vi.fn() };
  const on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT), BUCKET });
  expect((await send(alice, files, "POST", bytes(101, 1), on)).status).toBe(413);
  expect(list).toHaveBeenCalledTimes(2);
  expect(BUCKET.put).not.toHaveBeenCalled();
});

it("covers saved estimates, and still answers a version that is already saved", async () => {
  const alice = await registerUser("alice@example.com");
  const path = `/api/projects/${await projectOf(alice)}/estimates`;
  const estimate = (label: string) => ({ version: 1, label, currency: "CAD", asOf: "2026-01-01", previousId: null, exchangeRates: [], lines: [{
    id: "a", label: "Item", clientLabel: "Item", quantity: "1", unit: "each", quote: null, leadDays: null, internalNote: "" }] });
  const save = (body: unknown, on: Env) => {
    const init = json("POST", body);
    return app.fetch(new Request(TEST_ORIGIN + path, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: alice.cookie } }), on);
  };
  expect((await save(estimate("First"), env as Env)).status).toBe(201);
  const on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(await stored(alice)) });
  expect((await save(estimate("First"), on)).status).toBe(200);
  expect((await save(estimate("Other"), on)).status).toBe(413);
});
