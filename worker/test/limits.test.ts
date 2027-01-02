/** #580: a missing rate limiter in production, and the optional storage limit per account. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import app from "../index";
import type { Env } from "../env";
import { quarantinePrefix } from "../services/project-quarantine";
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
  const pages = [{ objects: [{ key: "users/a/x", size: 600 }], truncated: true, cursor: "next" }, { objects: [{ key: "users/a/y", size: 300 }], truncated: false }];
  const list = vi.fn(async ({ prefix, cursor }: { prefix: string; cursor?: string }) =>
    prefix.startsWith("users/") ? pages[cursor ? 1 : 0] : { objects: [], truncated: false });
  const BUCKET = { list, head: async () => null, put: vi.fn() };
  const on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT), BUCKET });
  expect((await send(alice, files, "POST", bytes(101, 1), on)).status).toBe(413);
  // Two pages of the account's files, one of its estimates and one of its private copies.
  expect(list).toHaveBeenCalledTimes(4);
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

it("shows the same figure and limit that decide an upload", async () => {
  const alice = await registerUser("alice@example.com"), project = await projectOf(alice);
  const files = `/api/projects/${project}/files`, on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT) });
  const status = async (where: Env) => (await (await app.fetch(new Request(`${TEST_ORIGIN}/api/account/storage`, { headers: { Cookie: alice.cookie } }), where)).json()) as Record<string, unknown>;
  await send(alice, files, "POST", bytes(100, 1), on);
  for (const [path, size] of [["worlds/scans/a.ply", 20], ["2026-01-02/asset.png", 3], ["exports/p/a.glb", 40], ["models/j.glb", 50], ["worlds/n/j/splat.spz", 6], [`projects/${project}/cad/a.glb`, 7], ["new-folder/a", 8]] as const)
    await env.BUCKET.put(`users/${alice.id}/${path}`, bytes(size, 1));
  await env.BUCKET.put(`project-estimates/${alice.id}/${project}/a`, bytes(9, 1));
  const shown = await status(on);
  expect(shown).toEqual({ usedBytes: 243, uploadingBytes: 0, limitBytes: LIMIT, asOf: expect.any(String),
    byCategory: { uploads: 120, images: 3, exports: 40, generated: 63, estimates: 9, other: 8 } });
  expect(await status(env as Env)).toMatchObject({ usedBytes: 243, limitBytes: null });
  expect((await send(alice, files, "POST", bytes(LIMIT - 243 + 1, 2), on)).status).toBe(413);
  expect((await send(alice, files, "POST", bytes(LIMIT - 243, 2), on)).status).toBe(201);
  expect(await status(on)).toMatchObject({ usedBytes: LIMIT });
});

it("never passes the limit with several uploads at once, and gives the room back", async () => {
  const alice = await registerUser("alice@example.com"), bob = await registerUser("bob@example.com");
  const files = `/api/projects/${await projectOf(alice)}/files`, on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT) });
  const statuses = (await Promise.all(Array.from({ length: 8 }, (_, i) => send(alice, files, "POST", bytes(400, i + 1), on)))).map((r) => r.status);
  expect(statuses.filter((s) => s === 201).length).toBeGreaterThan(0);
  expect(new Set(statuses)).toEqual(new Set([201, 413]));
  expect(await stored(alice)).toBeLessThanOrEqual(LIMIT);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM storage_holds").first("n")).toBe(0);
  // Room held by someone else, or by an upload that was cut off long ago, does not count.
  await env.DB.batch([env.DB.prepare("INSERT INTO storage_holds (user_id, bytes, expires_at) VALUES (?, 1000, 9999999999)").bind(alice.id), env.DB.prepare("INSERT INTO storage_holds (user_id, bytes, expires_at) VALUES (?, 1000, 1)").bind(bob.id)]);
  const bobs = `/api/projects/${await projectOf(bob)}/files`;
  expect((await send(bob, bobs, "POST", bytes(LIMIT, 1), on)).status).toBe(201);
  expect((await send(alice, files, "POST", bytes(1, 99), on)).status).toBe(413);
});

it("lets a file that fits through next to one that is refused, and says when another upload is in the way", async () => {
  const alice = await registerUser("alice@example.com"), files = `/api/projects/${await projectOf(alice)}/files`;
  const on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT) });
  const status = async () => (await (await app.fetch(new Request(`${TEST_ORIGIN}/api/account/storage`, { headers: { Cookie: alice.cookie } }), on)).json()) as Record<string, unknown>;
  // Larger than everything the account may store. It takes the room only while it is looked at.
  const [large, small] = await Promise.all([send(alice, files, "POST", bytes(LIMIT + 1, 1), on), send(alice, files, "POST", bytes(100, 2), on)]);
  expect([large.status, small.status]).toEqual([413, 201]);
  // One that is about to be refused itself: its room is free again a moment later.
  const hold = await env.DB.prepare("INSERT INTO storage_holds (user_id, bytes, expires_at) VALUES (?, 850, 9999999999) RETURNING id").bind(alice.id).first<number>("id");
  expect(await status()).toMatchObject({ usedBytes: 100, uploadingBytes: 850 });
  const freed = new Promise((done) => setTimeout(done, 200)).then(() => env.DB.prepare("DELETE FROM storage_holds WHERE id = ?").bind(hold).run());
  expect((await send(alice, files, "POST", bytes(200, 3), on)).status).toBe(201);
  await freed;
  // One that goes on.
  await env.DB.prepare("INSERT INTO storage_holds (user_id, bytes, expires_at) VALUES (?, 700, 9999999999)").bind(alice.id).run();
  const waiting = await send(alice, files, "POST", bytes(100, 4), on);
  expect([waiting.status, ((await waiting.json()) as { error: string }).error]).toEqual([413, expect.stringContaining("Another upload")]);
  const full = await send(alice, files, "POST", bytes(800, 5), on);
  expect(((await full.json()) as { error: string }).error).toContain("Delete files");
});

it("answers the same file sent twice at once with the one that was stored", async () => {
  const alice = await registerUser("alice@example.com"), files = `/api/projects/${await projectOf(alice)}/files`;
  const on = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT) });
  const both = await Promise.all([1, 2].map(() => send(alice, files, "POST", bytes(600, 1), on)));
  expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
  expect(await stored(alice)).toBe(600);
});

it("gives the room back when the file cannot be stored", async () => {
  const alice = await registerUser("alice@example.com"), files = `/api/projects/${await projectOf(alice)}/files`;
  const BUCKET = { list: async () => ({ objects: [], truncated: false }), head: async () => null, put: async () => { throw new Error("synthetic"); } };
  expect((await send(alice, files, "POST", bytes(10, 1), withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT), BUCKET }))).status).toBe(500);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM storage_holds").first("n")).toBe(0);
});

it("counts private copies of uploads in the figure and the limit, but not an earlier try of the same file (#363)", async () => {
  const alice = await registerUser("alice@example.com"), bob = await registerUser("bob@example.com");
  const files = `/api/projects/${await projectOf(alice)}/files`;
  // Refused copies are kept, so each different file takes its own room.
  const refusing = withSettings({ ACCOUNT_STORAGE_LIMIT_BYTES: String(LIMIT), FILE_SCANNING: "required", FILE_SCANNER_ID: "synthetic-scanner-1",
    FILE_SCANNER: { fetch: async () => Response.json({ contentValid: true, clean: false, verifier: "synthetic-scanner-1" }) } });
  const held = async (who: TestUser) => (await env.BUCKET.list({ prefix: await quarantinePrefix(who.id) })).objects.reduce((sum, o) => sum + o.size, 0);
  expect((await send(alice, files, "POST", bytes(600, 1), refusing)).status).toBe(422);
  expect(await held(alice)).toBe(600);
  const { usedBytes, byCategory } = (await (await app.fetch(new Request(`${TEST_ORIGIN}/api/account/storage`, { headers: { Cookie: alice.cookie } }), refusing)).json()) as { usedBytes: number; byCategory: { uploads: number } };
  expect([usedBytes, byCategory.uploads]).toEqual([600, 600]);
  expect((await send(alice, files, "POST", bytes(600, 1), refusing)).status).toBe(422);
  expect((await send(alice, files, "POST", bytes(401, 2), refusing)).status).toBe(413);
  expect((await send(bob, `/api/projects/${await projectOf(bob)}/files`, "POST", bytes(401, 2), refusing)).status).toBe(422);
  expect([await held(alice), await held(bob)]).toEqual([600, 401]);
});
