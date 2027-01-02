// Deleting a package and letting one expire (#1098).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, requestAs } from "./helpers";
import { packageFixture, type PackageFixture } from "./package-fixture";
import { packageLifetimeDays, sweepExpiredPackages } from "../services/export/lifetime";
import { recoveryReport } from "../services/recovery/consistency";

const DAY = 86_400_000;
let f: PackageFixture;
beforeEach(async () => { f = await packageFixture(); });
afterEach(() => {
  vi.restoreAllMocks();
  env.WITHDRAWAL_RECORD = "off";
  delete env.EXPORT_PACKAGE_LIFETIME_DAYS;
  delete env.ACCOUNT_STORAGE_LIMIT_BYTES;
});
const del = (id: string, query = "", as = f.user) => requestAs(as, `/api/exports/${id}${query}`, { method: "DELETE" });
type Status = { status: string; expiry: { at: string | null; expired: boolean; held: boolean }; files: { url: string | null }[] };
const status = (id: string) => f.get<Status>(`/api/exports/${id}`);

describe("deleting", () => {
  it("removes the rows and every stored file, and frees them from the storage limit", async () => {
    const id = await f.pack();
    expect(await f.stored(id)).toContain("limitations.json");
    const used = (await env.BUCKET.list({ prefix: `users/${f.user.id}/` })).objects.reduce((n, o) => n + o.size, 0);
    const png = new Uint8Array(2000);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    env.ACCOUNT_STORAGE_LIMIT_BYTES = String(used + 1000);
    const upload = () => requestAs(f.user, `/api/projects/${f.scene.projectId}/files`, { method: "POST", headers: { "Content-Type": "image/png", "X-Filename": "a.png" }, body: png });
    expect((await upload()).status).toBe(413);
    expect((await del(id)).status).toBe(204);
    expect((await upload()).status).toBe(201);
    expect([await f.stored(id), await f.row(id)]).toEqual([[], null]);
    expect(await env.DB.prepare("SELECT COUNT(*) FROM export_files WHERE package_id = ?").bind(id).first("COUNT(*)")).toBe(0);
    expect((await del(id)).status).toBe(404);
  });

  it("is the owner's alone, and refuses a package that is still being written", async () => {
    const id = await f.pack("bim", false);
    expect((await del(id, "?confirm=true", f.other)).status).toBe(404);
    expect((await del(id, "?confirm=true")).status).toBe(409);
    await f.run();
    expect((await del(id)).status).toBe(204);
  });

  it("asks before deleting a package with a current receipt, and not once it is revoked", async () => {
    const id = await f.pack();
    await f.receipt(id);
    const res = await del(id);
    expect([res.status, await res.json()]).toMatchObject([409, { details: { reason: "package_in_use", receipts: 1, links: 0 } }]);
    expect(await f.stored(id)).toContain("receipts/000001.json");
    await f.post(`/api/exports/${id}/receipts/1/revoke`, { reason: "Wrong version" });
    expect((await del(id)).status).toBe(204);
    const second = await f.pack();
    await f.receipt(second);
    expect((await del(second, "?confirm=true")).status).toBe(204);
    expect(await f.stored(second)).toEqual([]);
  });

  it("is written to the withdrawal record, and deletes nothing when that cannot be", async () => {
    env.WITHDRAWAL_RECORD = "on";
    const id = await f.pack();
    const spy = vi.spyOn(env.WITHDRAWAL_LOG, "get").mockImplementation(() => { throw new Error("unavailable"); });
    expect((await del(id)).status).toBe(503);
    expect(await f.stored(id)).not.toEqual([]);
    spy.mockRestore();
    expect((await del(id)).status).toBe(204);
    const { entries } = await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(f.user.id)).history();
    expect(entries).toMatchObject([{ kind: "export-package", id, change: "withdrawn", settledAt: expect.any(String) }]);
  });

  it("stays listed when storage fails half way, and a repeat finishes it", async () => {
    const id = await f.pack();
    vi.spyOn(env.BUCKET, "delete").mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await del(id)).status).toBe(500);
    expect(await f.row(id)).not.toBeNull();
    expect((await del(id)).status).toBe(204);
    expect(await f.stored(id)).toEqual([]);
  });

  it("leaves nothing behind when a late writer stores a file of a deleted package", async () => {
    const id = await f.pack("bim", false), put = env.BUCKET.put.bind(env.BUCKET);
    let once = true;
    vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<typeof put>) => {
      if (once) {
        once = false;
        expect((await f.post(`/api/exports/${id}/cancel`, {})).status).toBe(200);
        expect((await del(id)).status).toBe(204);
      }
      return put(...args);
    }) as never);
    await f.run();
    expect(once).toBe(false);
    expect(await f.stored(id)).toEqual([]);
  });
});

describe("expiry", () => {
  it("is off until a whole number of days is set", async () => {
    for (const bad of [undefined, "", "0", "-1", "1.5", "soon", "999999"]) expect(packageLifetimeDays({ EXPORT_PACKAGE_LIFETIME_DAYS: bad })).toBeNull();
    const id = await f.pack();
    expect((await status(id)).expiry).toEqual({ at: null, expired: false, held: false });
    expect(await sweepExpiredPackages(env, Date.now() + 10_000 * DAY)).toEqual({ expired: 0, held: 0, failed: 0 });
    // Setting it later dates new packages only.
    env.EXPORT_PACKAGE_LIFETIME_DAYS = "30";
    expect((await status(id)).expiry.at).toBeNull();
  });

  it("reads expired, with its date, in status, readiness and history, and serves nothing", async () => {
    env.EXPORT_PACKAGE_LIFETIME_DAYS = "30";
    const id = await f.pack(), file = (await status(id)).files[0].url!;
    const at = (await status(id)).expiry.at!;
    expect(Date.parse(at) - Date.parse((await f.row(id))!.created_at as string)).toBe(30 * DAY);
    const past = new Date(Date.now() - DAY).toISOString();
    await env.DB.prepare("UPDATE export_packages SET expires_at = ? WHERE id = ?").bind(past, id).run();
    const check = async () => {
      const expiry = { at: past, expired: true, held: false };
      expect(await status(id)).toMatchObject({ status: "succeeded", expiry });
      expect((await status(id)).files.every((x) => x.url === null)).toBe(true);
      const ready = await f.get<{ ready: boolean; expiry: object; blockers: string[]; files: { state: string }[] }>(`/api/exports/${id}/readiness`);
      expect(ready).toMatchObject({ ready: false, expiry, blockers: [`This package expired on ${past.slice(0, 10)} and its files are gone. Export again.`] });
      expect(ready.files.every((x) => x.state === "expired")).toBe(true);
      expect((await f.get<{ packages: object[] }>(`/api/scenes/${f.scene.id}/export-history`)).packages).toMatchObject([{ id, expiry }]);
      const gone = await requestAs(f.user, file);
      expect([gone.status, await gone.text()]).toEqual([404, expect.stringContaining(`expired on ${past.slice(0, 10)}`)]);
      expect((await requestAs(f.user, `/api/exports/${id}/archive`)).status).toBe(409);
    };
    // Before the hourly job has run, and after it.
    await check();
    expect(await f.stored(id)).not.toEqual([]);
    expect(await sweepExpiredPackages(env, Date.now())).toEqual({ expired: 1, held: 0, failed: 0 });
    expect(await f.stored(id)).toEqual([]);
    await check();
    // Running it again finds nothing to do and changes nothing.
    const before = await f.row(id);
    expect(await sweepExpiredPackages(env, Date.now() + DAY)).toEqual({ expired: 0, held: 0, failed: 0 });
    expect(await f.row(id)).toEqual(before);
    expect((await recoveryReport(env)).missing.find((m) => m.source === "export_files")).toMatchObject({ rowsWithMissingObjects: 0 });
  });

  it("finishes an interrupted run, and keeps a package with a current receipt or a deleted scene", async () => {
    env.EXPORT_PACKAGE_LIFETIME_DAYS = "1";
    const id = await f.pack(), later = Date.now() + 2 * DAY;
    await f.receipt(id);
    expect(await sweepExpiredPackages(env, later)).toEqual({ expired: 0, held: 1, failed: 0 });
    await env.DB.prepare("UPDATE export_packages SET expires_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(id).run();
    expect((await status(id)).expiry).toMatchObject({ expired: false, held: true });
    await f.post(`/api/exports/${id}/receipts/1/revoke`, { reason: "Replaced" });
    expect((await requestAs(f.user, `/api/scenes/${f.scene.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await sweepExpiredPackages(env, later)).toEqual({ expired: 0, held: 0, failed: 0 });
    expect((await requestAs(f.user, `/api/deleted/scenes/${f.scene.id}/restore`, json("POST", {}))).status).toBe(204);
    vi.spyOn(env.BUCKET, "delete").mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sweepExpiredPackages(env, later)).toEqual({ expired: 0, held: 0, failed: 1 });
    expect((await status(id)).expiry.expired).toBe(true);
    expect(await sweepExpiredPackages(env, later)).toEqual({ expired: 1, held: 0, failed: 0 });
    // The revoked receipt is still the record of what was once handed over.
    expect((await f.stored(id)).every((k) => k.startsWith("receipts/"))).toBe(true);
    expect((await f.get<{ receipts: object[] }>(`/api/exports/${id}/receipts`)).receipts).toHaveLength(1);
  });
});
