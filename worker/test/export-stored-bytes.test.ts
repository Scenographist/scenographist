/**
 * #140 stored-file reliability, on top of #197's conditional R2 write, and the
 * #145 offline seal against the bytes that survive. Real entry points only:
 * POST /api/scenes/:id/exports, handleExportMessage, POST /api/exports/:id/cancel
 * and GET /api/exports/:id/archive, against local (disposable) D1 and R2.
 *
 * Cases #197's export-lifecycle tests do not cover:
 *  - a crash between the R2 put and the status update: the bytes are stored, the
 *    row stays `running`, and the redelivery renders different bytes (#246's
 *    finding that a redelivered running export re-renders and could overwrite);
 *  - cancellation after one file is complete, then reading the archive;
 *  - an interrupted ZIP read followed by a retry, with the archive's actual
 *    entries compared byte for byte with the stored objects;
 *  - sealing the #145 publication from the surviving R2 bytes.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerGlb } from "./fixtures/provider-assets";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { handleExportMessage } from "../services/export/handler";
import { contributor } from "../services/export/registry";
import { publishFrozenTake } from "../services/export/take-publication";
import { sha256Hex } from "../../shared/export/take-publication";
import type { Scene } from "../../shared/scene";

let owner: TestUser;
let sceneId: string;

interface FileRow {
  id: string;
  path: string;
  r2_key: string;
  status: string;
  size_bytes: number | null;
}

beforeEach(async () => {
  await resetDatabase();
  vi.spyOn(env.GENERATION_QUEUE, "sendBatch").mockResolvedValue({} as QueueSendBatchResponse);
  owner = await registerUser("stored-bytes@example.test");
  const scene = await createScene(owner);
  sceneId = scene.id;
  // A rotated, nonuniformly sized chair and a plinth with different materials.
  const res = await edit(owner, sceneId, [
    { type: "add", object: primitive("box", "chair", { name: "Chair", material: "oak", position: { x: 1.5, y: 0.8, z: -2 }, size: { width: 0.9, depth: 1.2, height: 0.9 }, rotation: { x: 0, y: 30, z: 10 } }) },
    { type: "add", object: primitive("box", "plinth", { name: "Plinth", material: "steel", position: { x: -3, y: 0.25, z: 1 }, size: { width: 2, depth: 1, height: 0.5 } }) },
  ]);
  if (res.status !== 200) throw new Error(await res.text());
});
afterEach(() => vi.restoreAllMocks());

async function createPackage(kind: string, options: Record<string, unknown> = {}) {
  const res = await requestAs(owner, `/api/scenes/${sceneId}/exports`, json("POST", { kind, options }));
  expect(res.status).toBe(202);
  const id = ((await res.json()) as { id: string }).id;
  const files = (await env.DB.prepare("SELECT id, path, r2_key, status, size_bytes FROM export_files WHERE package_id = ? ORDER BY path").bind(id).all<FileRow>()).results;
  return { id, files };
}
const row = (fileId: string) => env.DB.prepare("SELECT status, size_bytes, error FROM export_files WHERE id = ?").bind(fileId).first<{ status: string; size_bytes: number | null; error: string | null }>();
const stored = async (key: string) => {
  const object = await env.BUCKET.get(key);
  return object ? new Uint8Array(await object.arrayBuffer()) : null;
};
/**
 * The state a crash between the R2 put and the status update leaves: the object is stored, the
 * row still reads running, and so the package has not settled. The queue then redelivers.
 */
async function crashAfterPut(packageId: string, fileId: string) {
  await env.DB.batch([
    env.DB.prepare("UPDATE export_files SET status = 'running', size_bytes = NULL WHERE id = ?").bind(fileId),
    env.DB.prepare("UPDATE export_packages SET status = 'running', error = NULL WHERE id = ?").bind(packageId),
  ]);
}
const deliver = (packageId: string, fileId: string) => handleExportMessage({ kind: "export", packageId, fileId }, env);
const settle = (packageId: string) => handleExportMessage({ kind: "export", packageId, final: true }, env);

/** Entries of a store-only ZIP, read from its central directory (no Scenographist code). */
function unzip(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = zip.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("No end of central directory: the archive is incomplete");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error("Bad central directory entry");
    if (view.getUint16(p + 10, true) !== 0) throw new Error("Not a stored entry");
    const size = view.getUint32(p + 20, true);
    const nameLength = view.getUint16(p + 28, true), extra = view.getUint16(p + 30, true), comment = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLength));
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    out.set(name, zip.slice(dataStart, dataStart + size));
    p += 46 + nameLength + extra + comment;
  }
  return out;
}

describe("redelivery after a crash between the put and the status update", () => {
  it("keeps the first stored bytes and records their size when the redelivery renders different bytes", async () => {
    const { id, files } = await createPackage("engine");
    const glb = files.find((f) => f.path === "engine/scene.glb")!;
    await deliver(id, glb.id);
    const first = (await stored(glb.r2_key))!;
    expect(await row(glb.id)).toMatchObject({ status: "succeeded", size_bytes: first.byteLength });
    await crashAfterPut(id, glb.id);
    const writer = contributor("glb-engine")!;
    const other = providerGlb("a different render, e.g. from another runtime, with another length");
    vi.spyOn(writer, "write").mockResolvedValue(other);
    await deliver(id, glb.id);
    expect(await stored(glb.r2_key)).toEqual(first);
    expect(await row(glb.id)).toMatchObject({ status: "succeeded", size_bytes: first.byteLength, error: null });
  });

  it("does not re-render once a row is succeeded or failed", async () => {
    const { id, files } = await createPackage("engine");
    const [a, b] = files;
    await deliver(id, a.id);
    await env.DB.prepare("UPDATE export_files SET status = 'failed', error = 'synthetic' WHERE id = ?").bind(b.id).run();
    const write = vi.spyOn(contributor("glb-engine")!, "write");
    const manifest = vi.spyOn(contributor("engine-manifest")!, "write");
    await deliver(id, a.id);
    await deliver(id, b.id);
    expect(write).not.toHaveBeenCalled();
    expect(manifest).not.toHaveBeenCalled();
    expect(await row(b.id)).toMatchObject({ status: "failed", error: "synthetic" });
  });
});

describe("cancellation after one file is complete", () => {
  it("keeps the completed file's bytes and status, writes nothing more, and refuses a partial ZIP", async () => {
    const { id, files } = await createPackage("engine");
    expect(files.length).toBeGreaterThan(1);
    const [done, ...rest] = files;
    await deliver(id, done.id);
    const kept = (await stored(done.r2_key))!;
    expect((await requestAs(owner, `/api/exports/${id}/cancel`, json("POST", {}))).status).toBe(200);
    for (const f of rest) await deliver(id, f.id);
    await settle(id);
    expect(await stored(done.r2_key)).toEqual(kept);
    expect(await row(done.id)).toMatchObject({ status: "succeeded", size_bytes: kept.byteLength });
    for (const f of rest) {
      expect(await stored(f.r2_key)).toBeNull();
      expect((await row(f.id))?.status).toBe("failed");
    }
    // The completed file is still downloadable on its own, but the package is not a ZIP.
    const single = await requestAs(owner, `/api/exports/${id}/files/${done.path}`);
    expect(single.status).toBe(200);
    expect(new Uint8Array(await single.arrayBuffer())).toEqual(kept);
    expect((await requestAs(owner, `/api/exports/${id}/archive`)).status).toBe(409);
  });
});

describe("interrupted ZIP read and retry", () => {
  it("a retry after an interrupted read returns every stored file, byte for byte, and nothing else", async () => {
    const { id, files } = await createPackage("engine");
    for (const f of files) await deliver(id, f.id);
    await settle(id);
    // The first download is cut off after its first chunk.
    const interrupted = await requestAs(owner, `/api/exports/${id}/archive`);
    expect(interrupted.status).toBe(200);
    const declared = Number(interrupted.headers.get("Content-Length"));
    const reader = interrupted.body!.getReader();
    const partial = await reader.read();
    expect(partial.value!.byteLength).toBeLessThan(declared);
    await reader.cancel();
    // Nothing on the server changed because of it.
    for (const f of files) expect(await row(f.id)).toMatchObject({ status: "succeeded" });
    const retry = await requestAs(owner, `/api/exports/${id}/archive`);
    expect(retry.status).toBe(200);
    const zip = new Uint8Array(await retry.arrayBuffer());
    expect(zip.byteLength).toBe(declared);
    expect(Number(retry.headers.get("Content-Length"))).toBe(declared);
    const entries = unzip(zip);
    expect([...entries.keys()]).toEqual(files.map((f) => f.path));
    for (const f of files) {
      const bytes = (await stored(f.r2_key))!;
      expect(entries.get(f.path)).toEqual(bytes);
      expect((await row(f.id))?.size_bytes).toBe(bytes.byteLength);
    }
  });

  it("after a crash and redelivery, the archive carries the first stored bytes, not the redelivery's", async () => {
    const { id, files } = await createPackage("engine");
    const glb = files.find((f) => f.path === "engine/scene.glb")!;
    for (const f of files) await deliver(id, f.id);
    const first = (await stored(glb.r2_key))!;
    await crashAfterPut(id, glb.id);
    vi.spyOn(contributor("glb-engine")!, "write").mockResolvedValue(providerGlb("the redelivery"));
    await deliver(id, glb.id);
    await settle(id);
    const entries = unzip(new Uint8Array(await (await requestAs(owner, `/api/exports/${id}/archive`)).arrayBuffer()));
    expect(entries.get("engine/scene.glb")).toEqual(first);
  });
});

describe("#145 offline seal against the surviving R2 bytes", () => {
  it("seals what R2 holds after a redelivery, which matches a same-runtime render and differs from the lost render", async () => {
    expect((await requestAs(owner, `/api/scenes/${sceneId}/takes`, json("POST", { name: "Publish me" }))).status).toBe(201);
    const take = await env.DB.prepare("SELECT id, scene_id, number, name, scene_revision, created_at, snapshot FROM takes WHERE scene_id = ? ORDER BY number DESC LIMIT 1")
      .bind(sceneId)
      .first<{ id: string; scene_id: string; number: number; name: string; scene_revision: number; created_at: string; snapshot: string }>();
    const snapshot = JSON.parse(take!.snapshot) as Scene;
    expect(snapshot.objects.map((o) => o.id).sort()).toEqual(["chair", "plinth"]);
    const frozen = { id: take!.id, sceneId: take!.scene_id, number: take!.number, name: take!.name, sceneRevision: take!.scene_revision, createdAt: take!.created_at };

    const { id, files } = await createPackage("engine", { takeId: take!.id });
    // The publication reuses two of the package's files: the layout GLB and materials.json.
    const wanted = ["engine/scene.glb", "materials.json"];
    expect(files.map((f) => f.path)).toEqual(expect.arrayContaining(wanted));
    for (const f of files) await deliver(id, f.id);
    const glb = files.find((f) => f.path === "engine/scene.glb")!;
    // A crash after the put, then a redelivery that renders different bytes.
    await crashAfterPut(id, glb.id);
    const lostRender = new TextEncoder().encode("bytes the redelivery rendered");
    vi.spyOn(contributor("glb-engine")!, "write").mockResolvedValue(lostRender);
    await deliver(id, glb.id);
    vi.restoreAllMocks();

    const survivors: Record<string, Uint8Array> = {};
    for (const path of wanted) survivors[path] = (await stored(files.find((f) => f.path === path)!.r2_key))!;
    const sealed = await publishFrozenTake(frozen, snapshot, survivors);
    // Each listed hash is of the bytes R2 holds.
    for (const f of sealed.publication.manifest.files) expect(f.sha256).toBe(await sha256Hex(survivors[f.path]));
    // In the same runtime, the package's stored bytes are what the publisher renders from the take.
    const rendered = await publishFrozenTake(frozen, snapshot);
    expect(survivors["engine/scene.glb"]).toEqual(rendered.files["engine/scene.glb"]);
    expect(survivors["materials.json"]).toEqual(rendered.files["materials.json"]);
    expect(sealed.publication.digest).toBe(rendered.publication.digest);
    // Had the redelivery overwritten R2 (main before #197), the seal would name other bytes.
    const overwritten = await publishFrozenTake(frozen, snapshot, { ...survivors, "engine/scene.glb": lostRender });
    expect(overwritten.publication.digest).not.toBe(sealed.publication.digest);
  });
});
