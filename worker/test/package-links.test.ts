// Links that open one package without an account (#1096).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { unzipSync } from "fflate";
import app from "../index";
import { TEST_ORIGIN, json, requestAs } from "./helpers";
import { packageFixture, type PackageFixture } from "./package-fixture";
import { sweepExpiredPackages } from "../services/export/lifetime";
import { MAX_LINK_CLAIMS } from "../routes/package-links";
import { sweepRevocations } from "../services/withdrawals";

let f: PackageFixture, id: string;
beforeEach(async () => {
  f = await packageFixture();
  env.PACKAGE_SHARING = "on";
  id = await f.pack();
  await f.receipt(id);
});
afterEach(() => { vi.restoreAllMocks(); delete env.PACKAGE_SHARING; delete env.PACKAGE_RECIPIENT_CLAIMS; delete env.EXPORT_PACKAGE_LIFETIME_DAYS; env.WITHDRAWAL_RECORD = "off"; });

type Made = { link: { id: string; recipient: string; state: string }; token: string; path: string };
const create = (body: object = {}, pkg = id, as = f.user) => requestAs(as, `/api/exports/${pkg}/links`, json("POST", { expiresInHours: 24, ...body }));
const link = async (body: object = {}) => {
  const res = await create(body);
  expect(res.status).toBe(201);
  return (await res.json()) as Made;
};
/** No cookie at all: the recipient has no session. */
let calls = 0;
const open = (path: string, init: RequestInit = {}, on = env) => {
  const headers = new Headers(init.headers);
  // Another address each time, so the real limiter of the test runtime does not count these together.
  if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", `198.51.100.${++calls}`);
  return app.fetch(new Request(`${TEST_ORIGIN}/api/package-links/${path}`, { ...init, headers }), on);
};
const statuses = (token: string, file: string) => Promise.all([token, `${token}/archive`, `${token}/files/${file}`].map(async (p) => (await open(p)).status));
type Shown = { files: { path: string; bytes: number; sha256: string }[]; receipt: { digest: string } };
const list = () => f.get<{ available: boolean; links: { id: string; downloads: number; lastDownloadAt: string | null; state: string }[] }>(`/api/exports/${id}/links`);

it("lets a recipient with no session see and download the package, and counts it", async () => {
  const { token, link: made, path } = await link({ recipient: "Workshop B" });
  expect(path).toBe(`/package/${token}`);
  const res = await open(token), shown = (await res.json()) as Shown;
  expect([res.status, res.headers.get("Cache-Control"), res.headers.get("X-Content-Type-Options")]).toEqual([200, "private, no-store", "nosniff"]);
  expect((await list()).links[0]).toMatchObject({ downloads: 0, lastDownloadAt: null });
  const file = shown.files[0], got = await open(`${token}/files/${file.path}`), bytes = new Uint8Array(await got.arrayBuffer());
  expect([got.status, bytes.length, got.headers.get("Content-Disposition")]).toEqual([200, file.bytes, expect.stringMatching(/^attachment/)]);
  const zip = unzipSync(new Uint8Array(await (await open(`${token}/archive`)).arrayBuffer()));
  expect(Object.keys(zip).sort()).toEqual(shown.files.map((x) => x.path).sort());
  // Only looking, or asking for a file that is not there, is not a download.
  await open(`${token}/archive`, { method: "HEAD" });
  await (await open(`${token}/files/${file.path}`, { method: "HEAD" })).body?.cancel();
  expect((await open(`${token}/files/receipts/000001.json`)).status).toBe(404);
  expect((await open(`${token}/files/limitations.json`)).status).toBe(404);
  expect((await list()).links[0]).toMatchObject({ downloads: 2, lastDownloadAt: expect.any(String) });
  expect((await f.get<{ downloads: { path: string | null; at: string }[] }>(`/api/exports/${id}/links/${made.id}`)).downloads.map((d) => d.path).sort()).toEqual([null, file.path].sort());
});

it("shows the recipient nothing about the project, the scene or the account, and keeps no secret", async () => {
  const { token } = await link({ password: "opensesame" });
  const { grant } = (await (await open(`${token}/unlock`, json("POST", { password: "opensesame" }))).json()) as { grant: string };
  const res = await open(token, { headers: { "X-Package-Grant": grant } }), text = await res.text();
  expect(res.status).toBe(200);
  for (const secret of ["SECRET", f.user.id, f.user.email, f.scene.id, f.scene.projectId!, f.take, "users/"]) expect(text).not.toContain(secret);
  const rows = JSON.stringify((await env.DB.prepare("SELECT * FROM package_share_grants").all()).results) + JSON.stringify(await list());
  for (const secret of [token, "opensesame"]) expect(rows).not.toContain(secret);
  expect(JSON.stringify(await list())).not.toMatch(/hash/i);
});

it("gives one answer for every link that does not work", async () => {
  const { token, link: made } = await link(), file = ((await (await open(token)).json()) as Shown).files[0].path;
  const said = async (path: string) => { const { correlationId: _id, ...body } = (await (await open(path)).json()) as Record<string, unknown>; return body; };
  const unknown = await said("nothing-here"), dead = [404, 404, 404];
  const refused = async (what: string) => {
    expect(await statuses(token, file), what).toEqual(dead);
    expect(await said(token), what).toEqual(unknown);
    if (what !== "revoked") expect(await said(locked.token), what).toEqual(unknown);
    expect((await open(`${token}/unlock`, json("POST", { password: "x" }))).status, what).toBe(404);
  };
  const locked = await link({ password: "first-word" });
  const works = async () => expect(await statuses(token, file)).toEqual([200, 200, 200]);
  await works();
  env.PACKAGE_SHARING = undefined; await refused("turned off");
  env.PACKAGE_SHARING = "yes"; await refused("not exactly on");
  env.PACKAGE_SHARING = "on"; await works();
  const set = (sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values).run();
  const later = new Date(Date.now() + 3_600_000).toISOString(), past = "2026-01-01T00:00:00.000Z";
  await set("UPDATE package_share_grants SET expires_at = ?", past); await refused("expired");
  await set("UPDATE package_share_grants SET expires_at = ?", later); await works();
  await requestAs(f.user, `/api/scenes/${f.scene.id}`, { method: "DELETE" }); await refused("scene deleted");
  await requestAs(f.user, `/api/deleted/scenes/${f.scene.id}/restore`, json("POST", {})); await works();
  await set("INSERT INTO account_deletions (user_id, requested_at, delete_after) VALUES (?, ?, ?)", f.user.id, past, later); await refused("account leaving");
  await set("DELETE FROM account_deletions"); await works();
  await set("UPDATE export_packages SET expired_at = ?, expires_at = ?", past, past); await refused("package expired");
  await set("UPDATE export_packages SET expired_at = NULL, expires_at = NULL"); await works();
  // A file replaced by one of the same length no longer matches the receipt.
  const key = f.prefix(id) + file, before = new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer()), changed = before.slice();
  changed[0] ^= 1;
  await env.BUCKET.put(key, changed); await refused("files changed");
  await env.BUCKET.put(key, before); await works();
  expect((await requestAs(f.user, `/api/exports/${id}/links/${made.id}`, { method: "DELETE" })).status).toBe(200); await refused("revoked");
  const again = await link();
  await f.post(`/api/exports/${id}/receipts/1/revoke`, { reason: "Wrong" });
  expect(await statuses(again.token, file)).toEqual(dead);
});

it("refuses a download of a link revoked while the package was being read", async () => {
  const { token, link: made } = await link(), file = ((await (await open(token)).json()) as Shown).files[0].path;
  const get = env.BUCKET.get.bind(env.BUCKET);
  vi.spyOn(env.BUCKET, "get").mockImplementation((async (key: string, ...rest: []) => {
    if (key.endsWith(file)) await env.DB.prepare("UPDATE package_share_grants SET revoked_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(made.id).run();
    return get(key, ...rest);
  }) as never);
  expect((await open(`${token}/files/${file}`)).status).toBe(404);
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM package_downloads").first("n"))).toBe(0);
});

describe("a password", () => {
  it("is needed for everything, and a pass opens one link only", async () => {
    const one = await link({ password: "first-word" }), two = await link({ password: "second-word" });
    const res = await open(one.token);
    expect([res.status, await res.json()]).toMatchObject([401, { details: { passwordRequired: true } }]);
    expect(await statuses(one.token, "x")).toEqual([401, 401, 401]);
    expect((await open(`${one.token}/unlock`, json("POST", { password: "second-word" }))).status).toBe(401);
    const { grant } = (await (await open(`${one.token}/unlock`, json("POST", { password: "first-word" }))).json()) as { grant: string };
    expect((await open(`${one.token}/archive?grant=${encodeURIComponent(grant)}`)).status).toBe(200);
    expect((await open(`${two.token}?grant=${encodeURIComponent(grant)}`)).status).toBe(401);
  });

  it("can only be guessed a few times, by address and by link", async () => {
    const { token } = await link({ password: "first-word" }), counts = new Map<string, number>();
    const limited = Object.create(env, { RL_REVIEW_STRICT: { value: { limit: async ({ key }: { key: string }) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key)! <= 3 };
    } } } }) as typeof env;
    const guess = (ip: string, password = "wrong") => open(`${token}/unlock`, { ...json("POST", { password }), headers: { "Content-Type": "application/json", "cf-connecting-ip": ip } }, limited);
    const got = [];
    // Each guess from another address, so only the link's own count can stop them.
    for (let i = 0; i < 4; i++) got.push((await guess(`192.0.2.${i}`)).status);
    expect(got).toEqual([401, 401, 401, 429]);
    expect((await guess("192.0.2.9", "first-word")).status).toBe(429);
    // One address trying unknown links is stopped before anything is looked up.
    const unknown = [];
    for (let i = 0; i < 4; i++) unknown.push((await open(`missing-${i}/unlock`, { ...json("POST", { password: "x" }), headers: { "Content-Type": "application/json", "cf-connecting-ip": "192.0.2.50" } }, limited)).status);
    expect(unknown).toEqual([404, 404, 404, 429]);
  });
});

describe("a check recorded through a link", () => {
  const check = (files: string[], over: object = {}) => json("POST", {
    aspect: "geometry", files, receiver: { application: "Synthetic viewer", version: "1", environment: "test" }, test: "Opened it", result: "passed", observedLoss: "None", evidence: "software", reviewer: "Site office", ...over,
  });

  it("is refused until the owner turns it on, whatever else is on", async () => {
    const { token } = await link(), shown = (await (await open(token)).json()) as Shown & { mayRecordChecks: boolean };
    expect(shown.mayRecordChecks).toBe(false);
    expect((await open(`${token}/claims`, check([shown.files[0].path]))).status).toBe(404);
    env.PACKAGE_RECIPIENT_CLAIMS = "on";
    env.PACKAGE_SHARING = "off";
    expect((await open(`${token}/claims`, check([shown.files[0].path]))).status).toBe(404);
  });

  it("is stored as the recipient's, and never counts as a separate check", async () => {
    env.PACKAGE_RECIPIENT_CLAIMS = "on";
    const { token, link: made } = await link({ recipient: "Workshop B", password: "opensesame" }), files = [(await f.get<{ receipt: Shown }>(`/api/exports/${id}/receipts/1`)).receipt.files[0].path];
    expect((await open(`${token}/claims`, check(files))).status).toBe(401);
    const { grant } = (await (await open(`${token}/unlock`, json("POST", { password: "opensesame" }))).json()) as { grant: string };
    const at = `${token}/claims?grant=${encodeURIComponent(grant)}`;
    expect((await open(at, check(files, { source: "owner" }))).status).toBe(400);
    expect((await open(at, check(["not-in-it.txt"]))).status).toBe(400);
    const res = await open(at, check(files));
    expect([res.status, await res.json()]).toEqual([201, { source: "recipient", recordedAt: expect.any(String) }]);
    expect((await f.post(`/api/exports/${id}/receipts/1/claims`, JSON.parse(check(files).body as string))).status).toBe(201);
    const { claims } = await f.get<{ claims: { source: string; link?: object }[] }>(`/api/exports/${id}/receipts/1`);
    expect(claims.map((c) => [c.source, c.link])).toEqual([["recipient", { id: made.id, recipient: "Workshop B" }], ["owner", undefined]]);
    expect(await f.get(`/api/exports/${id}/validation`)).toMatchObject({ summary: { state: "not-yet" } });
  });

  it("can be recorded a limited number of times by one link", async () => {
    env.PACKAGE_RECIPIENT_CLAIMS = "on";
    const { token } = await link(), files = [((await (await open(token)).json()) as Shown).files[0].path];
    for (let i = 0; i < MAX_LINK_CLAIMS; i++) expect((await open(`${token}/claims`, check(files))).status).toBe(201);
    expect((await open(`${token}/claims`, check(files))).status).toBe(409);
    expect((await open(`${(await link()).token}/claims`, check(files))).status).toBe(201);
  });
});

describe("the owner", () => {
  it("cannot make a link while sharing is off, but can still list and revoke", async () => {
    const { link: made } = await link();
    delete env.PACKAGE_SHARING;
    expect((await create()).status).toBe(503);
    expect(await list()).toMatchObject({ available: false, links: [{ id: made.id }] });
    expect((await requestAs(f.user, `/api/exports/${id}/links/${made.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await list()).links[0].state).toBe("revoked");
  });

  it("has to say when it ends, and needs a current receipt", async () => {
    expect((await requestAs(f.user, `/api/exports/${id}/links`, json("POST", {}))).status).toBe(400);
    for (const bad of [{ expiresInHours: 0 }, { expiresInHours: 24 * 366 }, { password: "abc" }, { receipt: 9 }]) expect((await create(bad)).status).toBe(400);
    const bare = await f.pack();
    expect((await create({}, bare)).status).toBe(409);
    expect((await create({}, id, f.other)).status).toBe(404);
    const { link: made } = await link();
    expect((await requestAs(f.other, `/api/exports/${id}/links/${made.id}`, { method: "DELETE" })).status).toBe(404);
    // Another package of the same owner does not reach it either.
    expect((await requestAs(f.user, `/api/exports/${bare}/links/${made.id}`, { method: "DELETE" })).status).toBe(404);
  });

  it("is asked before a package with an open link is deleted, and it does not expire meanwhile", async () => {
    const { link: made } = await link();
    // Even when the receipt it stood on was revoked, somebody still holds the link.
    await f.post(`/api/exports/${id}/receipts/1/revoke`, { reason: "Replaced" });
    const del = (query = "") => requestAs(f.user, `/api/exports/${id}${query}`, { method: "DELETE" });
    expect(await (await del()).json()).toMatchObject({ error: expect.stringContaining("1 open link"), details: { reason: "package_in_use", receipts: 0, links: 1 } });
    await env.DB.prepare("UPDATE export_packages SET expires_at = '2026-01-01T00:00:00.000Z'").run();
    expect(await sweepExpiredPackages(env, Date.now())).toMatchObject({ held: 1, expired: 0 });
    await requestAs(f.user, `/api/exports/${id}/links/${made.id}`, { method: "DELETE" });
    expect((await del()).status).toBe(204);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM package_share_grants").first("n")).toBe(0);
  });

  it("has a revoked link written to the withdrawal record, also when only the hourly job can", async () => {
    env.WITHDRAWAL_RECORD = "on";
    const one = await link(), two = await link(), log = () => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(f.user.id)).history();
    await requestAs(f.user, `/api/exports/${id}/links/${one.link.id}`, { method: "DELETE" });
    expect((await log()).entries).toMatchObject([{ kind: "package-link", id: one.link.id }]);
    await env.DB.prepare("UPDATE package_share_grants SET revoked_at = ? WHERE id = ?").bind(new Date().toISOString(), two.link.id).run();
    await sweepRevocations(env, Date.now());
    expect((await log()).entries.map((e) => e.id).sort()).toEqual([one.link.id, two.link.id].sort());
  });
});
