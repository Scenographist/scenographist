/**
 * #134 brief-draft lifecycle around a discard: a save racing a discard, a stale
 * tab after a discard and a re-create, and a refused save retried validly.
 * Synthetic text and synthetic PNG bytes only; no model or provider is called.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expireDeleted, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import type { BriefDraft } from "../../shared/brief-draft";

const png = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);
let owner: TestUser, projectId: string;
const url = () => `/api/projects/${projectId}/brief-draft`;

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("draft-lifecycle@example.test");
  const res = await requestAs(owner, "/api/projects", json("POST", { title: "Synthetic hall", category: "stage-design", chatType: "concept" }));
  projectId = ((await res.json()) as { id: string }).id;
});
afterEach(() => vi.restoreAllMocks());

const body = (baseVersion: number, mutationId: string, extra: Record<string, unknown> = {}) => ({
  baseVersion, mutationId, brief: "Synthetic brief", discipline: "stage", references: [],
  fields: { audience: "Synthetic audience", units: "m" }, ...extra,
});
async function put(b: unknown) {
  const res = await requestAs(owner, url(), json("PUT", b));
  return { status: res.status, body: (await res.json()) as any };
}
const discard = async (version: number) => (await requestAs(owner, `${url()}?version=${version}`, { method: "DELETE" })).status;
async function get() {
  const res = await requestAs(owner, url());
  return { status: res.status, draft: res.status === 200 ? ((await res.json()) as BriefDraft) : null };
}

describe("a discard racing a save from the same version", () => {
  it("never acknowledges a save that the discard then removes", async () => {
    expect((await put(body(0, "mut-create"))).status).toBe(201);
    // Tab B's save lands between tab A's discard reading version 1 and removing it.
    // The race is injected at the discard's first write to R2, whatever it is.
    let raced: { status: number; body: any } | undefined, armed = false;
    const race = async () => { if (armed) { armed = false; raced = await put(body(1, "mut-tab-b", { brief: "Saved by tab B" })); } };
    const del = env.BUCKET.delete.bind(env.BUCKET), write = env.BUCKET.put.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "delete").mockImplementation(async (...args: Parameters<typeof del>) => { await race(); return del(...args); });
    vi.spyOn(env.BUCKET, "put").mockImplementation(async (...args: Parameters<typeof write>) => { await race(); return write(...args); });
    armed = true;
    const discarded = await discard(1);
    expect(raced).toBeDefined();
    const after = await get();
    // Whichever wins, an acknowledged save is never silently gone.
    if (raced!.status === 200) {
      expect(discarded).toBe(409);
      expect(after.draft).toMatchObject({ brief: "Saved by tab B", version: 2 });
    } else {
      expect(raced!.status).toBe(409);
      expect(discarded).toBe(204);
      expect(after.status).toBe(404);
    }
  });
});

describe("a stale tab after a discard and a fresh draft", () => {
  it("refuses a save and a discard based on the discarded draft's version", async () => {
    const old = await put(body(0, "mut-old-draft"));
    expect(old).toMatchObject({ status: 201, body: { draft: { version: 1 } } });
    expect(await discard(1)).toBe(204);
    const fresh = await put(body(0, "mut-new-draft", { brief: "A new draft after the discard" }));
    expect(fresh.status).toBe(201);
    // Tab A still holds the discarded draft at version 1.
    const stale = await put(body(1, "mut-stale-tab", { brief: "Stale tab text" }));
    expect(stale.status).toBe(409);
    expect(stale.body.details.draft).toMatchObject({ brief: "A new draft after the discard", version: fresh.body.draft.version });
    expect(await discard(1)).toBe(409);
    expect((await get()).draft).toMatchObject({ brief: "A new draft after the discard", fields: { audience: "Synthetic audience", units: "m" } });
    // The fresh draft's own lost acknowledgement still replays once.
    expect((await put(body(0, "mut-new-draft", { brief: "A new draft after the discard" }))).body).toMatchObject({ replayed: true, draft: { version: fresh.body.draft.version } });
    // A second create from a tab that never saw the fresh draft is stale.
    expect((await put(body(0, "mut-other-create"))).status).toBe(409);
  });
});

describe("a refused save followed by a valid retry", () => {
  it("stores nothing for the refusal and applies the corrected save once", async () => {
    expect((await put(body(0, "mut-create"))).status).toBe(201);
    // Not a breakdown reference (bad signature): refused, nothing written.
    const bad = await requestAs(owner, "/api/assets", { method: "POST", body: new Uint8Array([1, 2, 3, 4]), headers: { "Content-Type": "image/png" } });
    const badKey = bad.status === 201 ? ((await bad.json()) as { key: string }).key : `users/${owner.id}/2026-01-01/asset-missing.png`;
    const refused = await put(body(1, "mut-edit", { brief: "Edited", references: [{ kind: "asset", key: badKey }] }));
    expect(refused.status).toBe(400);
    expect((await get()).draft).toMatchObject({ version: 1, brief: "Synthetic brief", references: [] });
    // The same mutation, corrected, is a first write (not a replay) and lands once.
    const ok = await requestAs(owner, "/api/assets", { method: "POST", body: png, headers: { "Content-Type": "image/png" } });
    const key = ((await ok.json()) as { key: string }).key;
    const saved = await put(body(1, "mut-edit", { brief: "Edited", references: [{ kind: "asset", key }] }));
    expect(saved).toMatchObject({ status: 200, body: { replayed: false, draft: { version: 2, brief: "Edited" } } });
    const again = await put(body(1, "mut-edit", { brief: "Edited", references: [{ kind: "asset", key }] }));
    expect(again.body).toMatchObject({ replayed: true, draft: { version: 2 } });
    expect((await get()).draft).toMatchObject({ version: 2, references: [{ status: "ready", key }], fields: { audience: "Synthetic audience", units: "m" } });
  });
});

describe("a draft stored before the discard marker, carried forward", () => {
  const key = () => `users/${owner.id}/projects/${projectId}/brief-draft.json`;
  const raw = async () => (await env.BUCKET.get(key()))?.json<Record<string, unknown>>() ?? null;

  it("reads, replays, discards and re-creates without losing or reviving content", async () => {
    // Exactly what the previous Worker wrote: no `base`, no `discarded`.
    await env.BUCKET.put(key(), JSON.stringify({
      mutationId: "mut-legacy-save", brief: "Legacy brief", discipline: "stage", references: [],
      fields: { audience: "Legacy audience" }, version: 4, updatedAt: "2026-12-01T00:00:00.000Z",
    }));
    expect((await get()).draft).toMatchObject({ version: 4, brief: "Legacy brief", fields: { audience: "Legacy audience" } });
    // A retry of the save that wrote it (from version 3) still replays.
    expect((await put(body(3, "mut-legacy-save", { brief: "Legacy brief" }))).body).toMatchObject({ replayed: true, draft: { version: 4 } });
    // An acknowledged edit, then a stale discard and a stale save from version 4.
    const edit = await put(body(4, "mut-after-legacy", { brief: "Edited after the upgrade" }));
    expect(edit).toMatchObject({ status: 200, body: { draft: { version: 5 } } });
    expect(await raw()).toMatchObject({ base: 4, version: 5 });
    expect(await discard(4)).toBe(409);
    expect((await put(body(4, "mut-stale-legacy", { brief: "Stale" }))).status).toBe(409);
    expect((await get()).draft).toMatchObject({ version: 5, brief: "Edited after the upgrade" });
    // The discard keeps no draft content, only the count.
    expect(await discard(5)).toBe(204);
    expect(await raw()).toEqual({ discarded: true, version: 6, mutationId: "", updatedAt: expect.any(String), brief: "", discipline: null, references: [], fields: {} });
    expect((await get()).status).toBe(404);
    expect(await discard(5)).toBe(204); // a retried discard
    const again = await put(body(0, "mut-recreate-after", { brief: "Fresh" }));
    expect(again).toMatchObject({ status: 201, body: { replayed: false, draft: { version: 7, brief: "Fresh" } } });
    expect((await get()).draft).not.toHaveProperty("discarded");
    // Deleting the project removes the draft object entirely.
    expect((await requestAs(owner, `/api/projects/${projectId}`, { method: "DELETE" })).status).toBeLessThan(300);
    await expireDeleted();
    expect(await env.BUCKET.head(key())).toBeNull();
  });

  it("keeps a discard and a stale tab in one project away from a second project's draft", async () => {
    const res = await requestAs(owner, "/api/projects", json("POST", { title: "Second synthetic hall", category: "stage-design", chatType: "concept" }));
    const second = ((await res.json()) as { id: string }).id;
    const at = (p: string) => `/api/projects/${p}/brief-draft`;
    expect((await put(body(0, "mut-first-project", { brief: "First project draft" }))).status).toBe(201);
    expect(await discard(1)).toBe(204);
    // The second project's first draft is also version 1; the first project's
    // stale tab (version 1) must not reach it, and the discarded text never shows there.
    expect((await requestAs(owner, at(second), json("PUT", body(0, "mut-second-project", { brief: "Second project draft" })))).status).toBe(201);
    expect((await put(body(1, "mut-stale-first", { brief: "Stale first project text" }))).status).toBe(409);
    expect(await discard(1)).toBe(204); // already discarded here; nothing else touched
    const other = (await (await requestAs(owner, at(second))).json()) as BriefDraft;
    expect(other).toMatchObject({ projectId: second, version: 1, brief: "Second project draft" });
    expect((await get()).status).toBe(404);
  });
});
