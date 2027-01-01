// Who received what, and checking a receipt's digest without an account (#1097).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, request, requestAs } from "./helpers";
import { packageFixture, type PackageFixture } from "./package-fixture";
import { indexPending } from "../services/export/receipt-index";

let f: PackageFixture;
beforeEach(async () => { f = await packageFixture(); });
afterEach(() => { vi.restoreAllMocks(); delete env.PACKAGE_SHARING; });

type List = { complete: boolean; next: string | null; receipts: { packageId: string; sequence: number; recipient: string; digest: string; revokedAt: string | null; links: object[]; claims: object[] }[] };
const list = (query = "") => f.get<List>(`/api/projects/${f.scene.projectId}/receipts${query}`);
const verify = (digest: string) => request(`/api/receipt-verification?digest=${digest}`);
const claim = (path: string) => ({ aspect: "geometry", files: [path], receiver: { application: "Synthetic viewer", version: "1", environment: "test" }, test: "Opened it", result: "passed", observedLoss: "None", evidence: "software", reviewer: "Reviewer" });

it("lists who received what across a project's packages, with links and checks", async () => {
  const one = await f.pack(), two = await f.pack("engine"), a = await f.receipt(one, { recipient: "Workshop A" });
  await f.receipt(two, { recipient: "Studio B", purpose: "Import" });
  env.PACKAGE_SHARING = "on";
  await f.post(`/api/exports/${one}/links`, { expiresInHours: 1, recipient: "Site office" });
  await f.post(`/api/exports/${one}/receipts/1/claims`, claim(a.receipt.files[0].path));
  await f.post(`/api/exports/${two}/receipts/1/revoke`, { reason: "Wrong take" });
  const got = await list();
  expect(got).toMatchObject({ complete: true, next: null });
  expect(got.receipts).toHaveLength(2);
  expect(got.receipts.find((r) => r.packageId === one)).toMatchObject({
    recipient: "Workshop A", digest: a.digest, revokedAt: null, kind: "bim", scene: { id: f.scene.id },
    links: [{ recipient: "Site office", state: "active", downloads: 0 }], claims: [{ source: "owner", aspect: "geometry", result: "passed" }],
  });
  expect(got.receipts.find((r) => r.packageId === two)).toMatchObject({ recipient: "Studio B", revokedAt: expect.any(String), links: [], claims: [] });
  expect((await requestAs(f.other, `/api/projects/${f.scene.projectId}/receipts`)).status).toBe(404);
  await requestAs(f.user, `/api/scenes/${f.scene.id}`, { method: "DELETE" });
  expect((await list()).receipts).toEqual([]);
});

it("pages without repeating or losing a receipt", async () => {
  const id = await f.pack();
  await f.receipt(id);
  const add = env.DB.prepare("INSERT INTO package_receipts (package_id, sequence, digest, recipient, purpose, issued_at, file_digests) VALUES (?, ?, ?, 'Someone', 'Test', ?, '[]')");
  // Several in the same instant, across the page boundary.
  await env.DB.batch(Array.from({ length: 120 }, (_, i) => add.bind(id, i + 2, String(i).padStart(64, "0"), `2026-01-01T00:00:0${Math.floor(i / 60)}.000Z`)));
  const seen: number[] = [];
  let next: string | null = "", pages = 0;
  while (next !== null && pages++ < 5) {
    const page: List = await list(next ? `?before=${encodeURIComponent(next)}` : "");
    seen.push(...page.receipts.map((r) => r.sequence));
    next = page.next;
  }
  expect([pages, seen.length, new Set(seen).size]).toEqual([3, 121, 121]);
  expect((await requestAs(f.user, `/api/projects/${f.scene.projectId}/receipts?before=x`)).status).toBe(400);
});

describe("the index", () => {
  it("finds receipts made before it existed, and any whose rows failed", async () => {
    const id = await f.pack(), { digest } = await f.receipt(id);
    await env.DB.batch([env.DB.prepare("DELETE FROM package_receipts"), env.DB.prepare("UPDATE export_packages SET receipts_indexed_at = NULL")]);
    expect((await verify(digest)).status).toBe(404);
    expect(await indexPending(env)).toBe(true);
    expect((await verify(digest)).status).toBe(200);

    // The rows fail while a receipt is revoked: the revocation stands, and the next look finds it.
    const batch = vi.spyOn(env.DB, "batch").mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await f.post(`/api/exports/${id}/receipts/1/revoke`, { reason: "Wrong" })).status).toBe(200);
    batch.mockRestore();
    expect(await (await verify(digest)).json()).toMatchObject({ revoked: false });
    expect((await list()).receipts).toMatchObject([{ revokedAt: expect.any(String) }]);
  });

  it("reads no package to list or verify", async () => {
    const id = await f.pack(), { digest } = await f.receipt(id);
    const get = vi.spyOn(env.BUCKET, "get"), listed = vi.spyOn(env.BUCKET, "list");
    expect((await list()).receipts).toHaveLength(1);
    expect((await verify(digest)).status).toBe(200);
    expect([get.mock.calls.length, listed.mock.calls.length]).toEqual([0, 0]);
  });
});

it("answers digests and nothing private to somebody without an account", async () => {
  const id = await f.pack(), { digest, receipt } = await f.receipt(id, { recipient: "Private workshop", purpose: "Private purpose" });
  const res = await verify(digest), text = await res.clone().text();
  expect([res.status, await res.json()]).toEqual([200, { digest, revoked: false, files: receipt.files.map((x) => x.sha256) }]);
  for (const secret of ["Private", "SECRET", id, f.user.id, f.scene.id, receipt.files[0].path]) expect(text).not.toContain(secret);
  await f.post(`/api/exports/${id}/receipts/1/revoke`, { reason: "Private reason" });
  expect(await (await verify(digest)).json()).toEqual({ digest, revoked: true, files: receipt.files.map((x) => x.sha256) });
  expect((await verify("0".repeat(64))).status).toBe(404);
  for (const bad of ["", "abc", digest.toUpperCase(), `${digest}%25`]) expect((await verify(bad)).status).toBe(400);
  // Gone with its scene.
  await requestAs(f.user, `/api/scenes/${f.scene.id}`, { method: "DELETE" });
  expect((await verify(digest)).status).toBe(404);
});

it("stores an owner's check as an older release reads it", async () => {
  const id = await f.pack(), { receipt } = await f.receipt(id);
  await f.post(`/api/exports/${id}/receipts/1/claims`, claim(receipt.files[0].path));
  const stored = (await (await env.BUCKET.get(`${f.prefix(id)}receipts/000001/claims/000001.json`))!.json()) as object;
  expect(Object.keys(stored).sort()).toEqual(["basis", "recordedAt", "request"]);
});

it("takes an archived estimate off the list, keeps it readable, and puts it back", async () => {
  const path = `/api/projects/${f.scene.projectId}/estimates`;
  const terms = (label: string) => ({ version: 1, label, currency: "CAD", asOf: "2026-01-01", previousId: null, exchangeRates: [], lines: [{ id: "a", label: "Panel", clientLabel: null, quantity: "1", unit: "each", quote: null, leadDays: null, internalNote: "" }] });
  const save = async (label: string) => ((await (await f.post(path, terms(label))).json()) as { id: string }).id;
  const ids = async (query = "") => (await f.get<{ versions: { id: string }[] }>(path + query)).versions.map((v) => v.id).sort();
  const one = await save("One"), two = await save("Two"), both = [one, two].sort();
  expect(await ids()).toEqual(both);
  expect((await requestAs(f.other, `${path}/${one}/archive`, json("POST", {}))).status).toBe(404);
  expect((await f.post(`${path}/${"0".repeat(64)}/archive`, {})).status).toBe(404);
  for (let twice = 0; twice < 2; twice++) expect((await f.post(`${path}/${one}/archive`, {})).status).toBe(204);
  expect([await ids(), await ids("?archived=true")]).toEqual([[two], [one]]);
  expect((await requestAs(f.user, `${path}/${one}`)).status).toBe(200);
  expect((await requestAs(f.user, `${path}/${one}/archive`, { method: "DELETE" })).status).toBe(204);
  expect(await ids()).toEqual(both);
  // Saving the same version again also puts it back.
  await f.post(`${path}/${one}/archive`, {});
  await save("One");
  expect([await ids(), await ids("?archived=true")]).toEqual([both, []]);
});
