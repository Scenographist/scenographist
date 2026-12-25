/**
 * #140 package link continuity. A copied per-file link, reopened later, must
 * still say which package it belongs to and why it cannot be served when the
 * file, its readiness state and the package state diverge: still exporting,
 * failed, cancelled, expired, or a path the package never had. Every such
 * answer stays 404 (the owner-only route's contract); only the message says
 * more. The raw archive URL keeps #260's deliberate preflight: HEAD checks
 * persisted metadata only, so an expired file shows up on the streamed GET.
 *
 * Fixture: a disposable local D1/R2 stage pack exported from a take, driven
 * through the real queue handler. No provider, device or receiver.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleExportMessage } from "../services/export/handler";
import { contributor } from "../services/export/registry";
import type { PackageReadiness } from "../services/export/readiness";

let owner: TestUser, stranger: TestUser, sceneId: string, takeId: string;
type FileRow = { id: string; path: string; r2_key: string; writer: string };

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("link-continuity@example.test");
  stranger = await registerUser("link-stranger@example.test");
  vi.spyOn(env.GENERATION_QUEUE, "sendBatch").mockResolvedValue({} as QueueSendBatchResponse);
  const project = (await (await requestAs(owner, "/api/projects", json("POST", { title: "Links", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
  sceneId = ((await (await requestAs(owner, `/api/projects/${project.id}/scenes`, json("POST", { title: "Link fixture" }))).json()) as { id: string }).id;
  const take = await requestAs(owner, `/api/scenes/${sceneId}/takes`, json("POST", { name: "Install pass" }));
  expect(take.status).toBeLessThan(300);
  takeId = ((await take.json()) as { id: string }).id;
});
afterEach(() => vi.restoreAllMocks());

async function create() {
  const res = await requestAs(owner, `/api/scenes/${sceneId}/exports`, json("POST", { kind: "stage", options: { takeId } }));
  expect(res.status).toBe(202);
  const id = ((await res.json()) as { id: string }).id;
  const files = (await env.DB.prepare("SELECT id, path, r2_key, writer FROM export_files WHERE package_id = ? ORDER BY path").bind(id).all<FileRow>()).results;
  expect(files.map((f) => f.path)).toEqual(["package-info.json", "stage/ground-plan.pdf", "stage/layout.dxf", "stage/section.pdf"]);
  // The drawings are what these tests write and open; the package details come last.
  return { id, files: [...files.slice(1), files[0]] };
}
const write = async (id: string, files: FileRow[]) => {
  for (const f of files) await handleExportMessage({ kind: "export", packageId: id, fileId: f.id }, env);
};
/** Opening a copied link: what the browser receives. */
async function open(id: string, path: string, who = owner) {
  const res = await requestAs(who, `/api/exports/${id}/files/${path}`);
  return { status: res.status, bytes: res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : null, error: res.status === 200 ? null : ((await res.json()) as { error: string }).error };
}
const readiness = async (id: string) => (await (await requestAs(owner, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
const state = async (id: string) => Object.fromEntries((await readiness(id)).files.map((f) => [f.path, f.state]));

describe("a copied file link explains itself in every package state (#140)", () => {
  it("still exporting: written files are served; the rest say they are not written yet", async () => {
    const { id, files } = await create();
    expect(await open(id, "stage/layout.dxf")).toMatchObject({ status: 404, error: `File not found: stage/layout.dxf in package ${id} is not written yet. Reload the package and try again.` });
    await write(id, files.slice(0, 1));
    expect((await open(id, "stage/ground-plan.pdf")).status).toBe(200);
    expect(await state(id)).toEqual({ "stage/ground-plan.pdf": "ready", "stage/layout.dxf": "pending", "stage/section.pdf": "pending", "package-info.json": "pending" });
    expect((await requestAs(owner, `/api/exports/${id}/archive`, { method: "HEAD" })).status).toBe(409);
  });

  it("ready: an ordinary retry of the same link returns the same stored bytes", async () => {
    const { id, files } = await create();
    await write(id, files);
    const first = await open(id, "stage/layout.dxf"), again = await open(id, "stage/layout.dxf");
    const stored = new Uint8Array(await (await env.BUCKET.get(files[1].r2_key))!.arrayBuffer());
    expect(first.bytes).toEqual(stored);
    expect(again.bytes).toEqual(stored);
    expect(await open(id, "stage/nope.dxf")).toMatchObject({ status: 404, error: `File not found: package ${id} has no file stage/nope.dxf.` });
    // Owner only: another account learns nothing about the package or its files.
    expect(await open(id, "stage/layout.dxf", stranger)).toMatchObject({ status: 404, error: "Package not found" });
  });

  it("partial failure: the failed file names its writer error, the written ones stay served, and a new export recovers", async () => {
    const { id, files } = await create();
    const writer = contributor(files[1].writer)!;
    const spy = vi.spyOn(writer, "write").mockRejectedValueOnce(new Error("synthetic transient"));
    await write(id, files);
    spy.mockRestore();
    expect(await open(id, "stage/layout.dxf")).toMatchObject({
      status: 404,
      error: `File not found: stage/layout.dxf in package ${id} could not be written (Could not write stage/layout.dxf: synthetic transient). Export again.`,
    });
    expect((await open(id, "stage/ground-plan.pdf")).status).toBe(200);
    expect((await requestAs(owner, `/api/exports/${id}/archive`)).status).toBe(409);
    // Writers are not retried in place; the retry is a new package of the same take.
    const next = await create();
    await write(next.id, next.files);
    // An intentional re-export of the same take is a new package: its own id, R2 prefix and links,
    // with the same frozen source as the failed one.
    expect(next.id).not.toBe(id);
    expect(next.files.every((f) => f.r2_key.includes(`/exports/${next.id}/`))).toBe(true);
    const [before, after] = [await readiness(id), await readiness(next.id)];
    expect(after.source).toEqual(before.source);
    expect((await open(next.id, "stage/layout.dxf")).status).toBe(200);
    expect((await readiness(next.id)).source.take).toMatchObject({ id: takeId, name: "Install pass", available: true });
    // The old link still names the old package, never the new one.
    expect((await open(id, "stage/layout.dxf")).error).toContain(`package ${id}`);
  });

  it("cancelled: files written before cancelling stay served; the rest say they were cancelled", async () => {
    const { id, files } = await create();
    await write(id, files.slice(0, 1));
    expect((await requestAs(owner, `/api/exports/${id}/cancel`, json("POST", {}))).status).toBe(200);
    expect((await open(id, "stage/ground-plan.pdf")).status).toBe(200);
    expect(await open(id, "stage/section.pdf")).toMatchObject({ status: 404, error: `File not found: stage/section.pdf in package ${id} was cancelled before it was written.` });
    expect(await state(id)).toMatchObject({ "stage/section.pdf": "cancelled" });
  });

  it("expired: the link, readiness and the streamed ZIP agree; HEAD keeps #260's metadata-only preflight", async () => {
    const { id, files } = await create();
    await write(id, files);
    await env.BUCKET.delete(files[0].r2_key);
    expect(await open(id, "stage/ground-plan.pdf")).toMatchObject({
      status: 404,
      error: `File not found: stage/ground-plan.pdf in package ${id} was written, but the stored file is no longer available; the download link has expired. Export again.`,
    });
    const r = await readiness(id);
    expect(r.files.find((f) => f.path === "stage/ground-plan.pdf")).toMatchObject({ state: "expired" });
    expect(r.source.take).toMatchObject({ id: takeId, name: "Install pass" });
    expect(r.ready).toBe(false);
    const head = await requestAs(owner, `/api/exports/${id}/archive`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Disposition")).toBe(`attachment; filename="scenographist-stage-${id}.zip"`);
    const zip = await requestAs(owner, `/api/exports/${id}/archive`);
    expect(zip.status).toBe(200);
    await expect(zip.arrayBuffer()).rejects.toThrow();
    // The other files of the package are still served whole.
    expect((await open(id, "stage/layout.dxf")).bytes).toEqual(new Uint8Array(await (await env.BUCKET.get(files[1].r2_key))!.arrayBuffer()));
  });
});
