/**
 * Take-scoped Publish (#316): the stored engine files of one frozen take are
 * sealed once; later publishes, downloads and retries read what was stored.
 */
import { env } from "cloudflare:test";
import { unzipSync, strFromU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { handleExportMessage } from "../services/export/handler";
import { sha256Hex } from "../../shared/export/take-publication";

type View = {
  status?: string;
  takeId: string;
  packageId: string;
  publicationId: string;
  digest: string;
  manifest: {
    source: Record<string, unknown>;
    files: { path: string; bytes: number; sha256: string }[];
    objects: { id: string; name: string; kind: string; fidelity: string }[];
    materials: { id: string }[];
  };
  receipt: Record<string, unknown>;
  files: { path: string; url: string }[];
  archiveUrl: string;
};

let owner: TestUser;
let sceneId: string;

async function freeze(name: string) {
  const res = await requestAs(owner, `/api/scenes/${sceneId}/takes`, json("POST", { name }));
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/** The take's engine package, built by the same route and queue handler the app uses. */
async function exportTake(takeId: string) {
  const created = await requestAs(owner, `/api/scenes/${sceneId}/exports`, json("POST", { kind: "engine", options: { takeId } }));
  expect(created.status).toBe(202);
  const packageId = ((await created.json()) as { id: string }).id;
  const { results } = await env.DB.prepare("SELECT id FROM export_files WHERE package_id = ?").bind(packageId).all<{ id: string }>();
  for (const f of results) await handleExportMessage({ kind: "export", packageId, fileId: f.id }, env);
  await handleExportMessage({ kind: "export", packageId, final: true }, env);
  return packageId;
}

const publish = (takeId: string, user = owner) => requestAs(user, `/api/takes/${takeId}/publication`, json("POST", {}));
const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer());
const rows = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM take_publications").first<{ n: number }>())!.n;
async function packageFile(packageId: string, path: string) {
  const res = await requestAs(owner, `/api/exports/${packageId}/files/${path}`);
  expect(res.status).toBe(200);
  return bytesOf(res);
}

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  await resetDatabase();
  vi.spyOn(env.GENERATION_QUEUE, "sendBatch").mockResolvedValue({} as QueueSendBatchResponse);
  owner = await registerUser("publish@example.test");
  sceneId = (await createScene(owner)).id;
  expect(
    (
      await edit(owner, sceneId, [
        { type: "add", object: primitive("box", "chair", { name: "Chair", material: "oak", position: { x: 1.5, y: 0.8, z: -2 }, size: { width: 0.9, depth: 1.2, height: 0.9 }, rotation: { x: 0, y: 30, z: 10 } }) },
        { type: "add", object: primitive("box", "plinth", { name: "Plinth", material: "steel", position: { x: -3, y: 0.25, z: 1 }, size: { width: 2, depth: 1, height: 0.5 } }) },
      ])
    ).status,
  ).toBe(200);
});

describe("POST /api/takes/:id/publication", () => {
  it("refuses a take with no finished engine package, and says what to do", async () => {
    const takeId = await freeze("Unexported");
    const res = await publish(takeId);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/no finished engine package\. Export the take \(engine\) first/);
    expect(await rows()).toBe(0);
  });

  it("seals the package's stored files once: the frozen take, its stored bytes, one receipt with no target", async () => {
    const takeId = await freeze("Publish me");
    const packageId = await exportTake(takeId);
    const take = (await env.DB.prepare("SELECT number, scene_revision, created_at FROM takes WHERE id = ?").bind(takeId).first<{ number: number; scene_revision: number; created_at: string }>())!;

    const res = await publish(takeId);
    expect(res.status).toBe(201);
    const pub = (await res.json()) as View;
    expect(pub.status).toBe("applied");
    expect(pub.packageId).toBe(packageId);
    expect(pub.publicationId).toBe(`pub_${pub.digest.slice(0, 24)}`);
    expect(pub.manifest.source).toMatchObject({ takeId, sceneId, takeNumber: take.number, takeName: "Publish me", sceneRevision: take.scene_revision, frozenAt: take.created_at });
    expect(pub.manifest.files.map((f) => f.path)).toEqual(["engine/scene.glb", "materials.json"]);
    // Every published file is the package's stored file, byte for byte.
    for (const f of pub.manifest.files) {
      const stored = await packageFile(packageId, f.path);
      const published = await bytesOf(await requestAs(owner, `/api/takes/${takeId}/publication/files/${f.path}`));
      expect(published).toEqual(stored);
      expect(await sha256Hex(published)).toBe(f.sha256);
    }
    expect(pub.receipt).toMatchObject({ connector: "frozen-takes", direction: "out", status: "applied", target: null, ownerId: owner.id });
    expect(pub.receipt.source).toMatchObject({ system: "scenographist-take", versionId: takeId, label: "Publish me" });
    expect(await rows()).toBe(1);
  });

  it("a second publish is unchanged: same publication, same receipt, no new row and no write", async () => {
    const takeId = await freeze("Twice");
    await exportTake(takeId);
    const first = (await (await publish(takeId)).json()) as View;
    const put = vi.spyOn(env.BUCKET, "put");
    const again = await publish(takeId);
    expect(again.status).toBe(200);
    const second = (await again.json()) as View;
    expect(second.status).toBe("unchanged");
    expect({ ...second, status: undefined }).toEqual({ ...first, status: undefined });
    expect(put).not.toHaveBeenCalled();
    expect(await rows()).toBe(1);
  });

  it("after live edits, a new package and lost package bytes, a retry still serves the first stored publication", async () => {
    const takeId = await freeze("Frozen");
    const packageId = await exportTake(takeId);
    const first = (await (await publish(takeId)).json()) as View;
    const archive = await bytesOf(await requestAs(owner, first.archiveUrl));
    // The live scene changes, the take is exported again, and the first package's bytes disappear.
    expect((await edit(owner, sceneId, [{ type: "set material", id: "chair", material: "steel" }, { type: "set material", id: "plinth", material: "oak" }])).status).toBe(200);
    await exportTake(takeId);
    const { results } = await env.DB.prepare("SELECT r2_key FROM export_files WHERE package_id = ?").bind(packageId).all<{ r2_key: string }>();
    for (const f of results) await env.BUCKET.delete(f.r2_key);

    const put = vi.spyOn(env.BUCKET, "put");
    const retry = (await (await publish(takeId)).json()) as View;
    expect(retry.status).toBe("unchanged");
    expect(retry.publicationId).toBe(first.publicationId);
    expect(retry.packageId).toBe(packageId);
    expect(await bytesOf(await requestAs(owner, first.archiveUrl))).toEqual(archive);
    expect(put).not.toHaveBeenCalled();
  });

  it("an interrupted download, retried, gives the same archive bytes; nothing is rendered or sealed again", async () => {
    const takeId = await freeze("Download");
    await exportTake(takeId);
    const pub = (await (await publish(takeId)).json()) as View;
    const put = vi.spyOn(env.BUCKET, "put");
    // Read one chunk, then drop the connection.
    const partial = await requestAs(owner, pub.archiveUrl);
    const reader = partial.body!.getReader();
    await reader.read();
    await reader.cancel();
    const head = await requestAs(owner, pub.archiveUrl, { method: "HEAD" });
    const a = await bytesOf(await requestAs(owner, pub.archiveUrl));
    const b = await bytesOf(await requestAs(owner, pub.archiveUrl));
    expect(a).toEqual(b);
    expect(a.byteLength).toBe(Number(head.headers.get("Content-Length")));
    expect(put).not.toHaveBeenCalled();
    // The drop layout the receiver checks: publication.json, receipt.json, files/.
    const entries = unzipSync(a);
    expect(Object.keys(entries).sort()).toEqual(["files/engine/scene.glb", "files/materials.json", "publication.json", "receipt.json"]);
    const drop = JSON.parse(strFromU8(entries["publication.json"]));
    expect(drop).toEqual({ publicationId: pub.publicationId, digest: pub.digest, manifest: pub.manifest });
    expect(JSON.parse(strFromU8(entries["receipt.json"]))).toEqual(pub.receipt);
    for (const f of pub.manifest.files) expect(await sha256Hex(entries[`files/${f.path}`])).toBe(f.sha256);
  });

  it("two concurrent publishes record one publication and one receipt", async () => {
    const takeId = await freeze("Race");
    await exportTake(takeId);
    const [x, y] = await Promise.all([publish(takeId), publish(takeId)]);
    const views = [(await x.json()) as View, (await y.json()) as View];
    expect(views.map((v) => v.status).sort()).toEqual(["applied", "unchanged"]);
    expect(views[0].publicationId).toBe(views[1].publicationId);
    expect(views[0].receipt).toEqual(views[1].receipt);
    expect(await rows()).toBe(1);
  });

  it("refuses when a listed file is not stored, naming the file", async () => {
    const takeId = await freeze("Missing");
    const packageId = await exportTake(takeId);
    const file = (await env.DB.prepare("SELECT r2_key FROM export_files WHERE package_id = ? AND path = 'materials.json'").bind(packageId).first<{ r2_key: string }>())!;
    await env.BUCKET.delete(file.r2_key);
    const res = await publish(takeId);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/^materials\.json is listed for take \d+ but package \S+ has not stored it/);
    expect(await rows()).toBe(0);
  });

  it("a queued or cancelled package is not used; the refusal writes nothing, and a finished package then publishes", async () => {
    const takeId = await freeze("Not ready");
    const put = vi.spyOn(env.BUCKET, "put");
    const queued = await requestAs(owner, `/api/scenes/${sceneId}/exports`, json("POST", { kind: "engine", options: { takeId } }));
    expect(queued.status).toBe(202);
    const queuedId = ((await queued.json()) as { id: string }).id;
    const notFinished = await publish(takeId);
    expect(notFinished.status).toBe(409);
    expect(((await notFinished.json()) as { error: string }).error).toMatch(/no finished engine package\. Export the take \(engine\) first/);
    expect((await requestAs(owner, `/api/exports/${queuedId}/cancel`, json("POST", {}))).status).toBe(200);
    expect((await publish(takeId)).status).toBe(409);
    expect(put).not.toHaveBeenCalled();
    expect(await rows()).toBe(0);

    const packageId = await exportTake(takeId);
    const res = await publish(takeId);
    expect(res.status).toBe(201);
    const pub = (await res.json()) as View;
    expect(pub.status).toBe("applied");
    expect(pub.packageId).toBe(packageId);
    expect(await rows()).toBe(1);
  });

  it("reading a publication writes nothing: view, file, archive and HEAD leave the row and the bucket as they were", async () => {
    const takeId = await freeze("Read only");
    await exportTake(takeId);
    expect((await publish(takeId)).status).toBe(201);
    const before = await env.DB.prepare("SELECT * FROM take_publications WHERE take_id = ?").bind(takeId).first();
    const put = vi.spyOn(env.BUCKET, "put");
    const del = vi.spyOn(env.BUCKET, "delete");
    const view = (await (await requestAs(owner, `/api/takes/${takeId}/publication`)).json()) as View;
    expect(view.receipt.target).toBeNull();
    for (const f of view.files) expect((await requestAs(owner, f.url)).status).toBe(200);
    expect((await requestAs(owner, view.archiveUrl)).status).toBe(200);
    expect((await requestAs(owner, view.archiveUrl, { method: "HEAD" })).status).toBe(200);
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(await env.DB.prepare("SELECT * FROM take_publications WHERE take_id = ?").bind(takeId).first()).toEqual(before);
    expect(await rows()).toBe(1);
  });

  it("a take of another user is not found, and an unpublished take has no publication", async () => {
    const takeId = await freeze("Mine");
    await exportTake(takeId);
    const other = await registerUser("other@example.test");
    expect((await publish(takeId, other)).status).toBe(404);
    expect((await requestAs(other, `/api/takes/${takeId}/publication`)).status).toBe(404);
    const unpublished = await requestAs(owner, `/api/takes/${takeId}/publication`);
    expect(unpublished.status).toBe(404);
    expect(((await unpublished.json()) as { error: string }).error).toMatch(/has not been published/);
  });
});

type Preview = {
  takeNumber: number;
  takeName: string;
  sceneRevision: number;
  frame: { units: string; upAxis: string };
  paths: string[];
  objects: { id: string; name: string; kind: string; fidelity: string }[];
  materials: { id: string; name: string }[];
  package: { id: string } | null;
  pendingPackage: { id: string; status: string } | null;
  published: { publicationId: string } | null;
  blocked: string | null;
};
const preview = async (takeId: string, user = owner) => {
  const res = await requestAs(user, `/api/takes/${takeId}/publication/preview`);
  return { status: res.status, body: (await res.json()) as Preview };
};

describe("GET /api/takes/:id/publication/preview", () => {
  it("shows what Publish would seal before anything is written, and says what is missing", async () => {
    const takeId = await freeze("Preview me");
    const put = vi.spyOn(env.BUCKET, "put");
    const before = await preview(takeId);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({
      takeNumber: expect.any(Number),
      takeName: "Preview me",
      frame: { units: "metres", upAxis: "Y" },
      paths: ["engine/scene.glb", "materials.json"],
      package: null,
      pendingPackage: null,
      published: null,
    });
    expect(before.body.objects.map((o) => o.name).sort()).toEqual(["Chair", "Plinth"]);
    expect(before.body.materials.length).toBeGreaterThan(0);
    expect(before.body.blocked).toMatch(/has no finished engine package\. Export the take \(engine\) first\./);

    const queued = await requestAs(owner, `/api/scenes/${sceneId}/exports`, json("POST", { kind: "engine", options: { takeId } }));
    const queuedId = ((await queued.json()) as { id: string }).id;
    const waiting = await preview(takeId);
    expect(waiting.body.pendingPackage).toEqual({ id: queuedId, status: "queued" });
    expect(waiting.body.blocked).toMatch(/engine export is queued\. Publish when it finishes\./);
    expect(put).not.toHaveBeenCalled();
    expect(await rows()).toBe(0);
  });

  it("names the finished package, then the stored publication, and agrees with what Publish seals", async () => {
    const takeId = await freeze("Ready");
    const packageId = await exportTake(takeId);
    const ready = await preview(takeId);
    expect(ready.body).toMatchObject({ package: { id: packageId }, pendingPackage: null, published: null, blocked: null });
    const pub = (await (await publish(takeId)).json()) as View;
    expect(ready.body.objects).toEqual(pub.manifest.objects.map(({ id, name, kind, fidelity }) => ({ id, name, kind, fidelity })));
    expect(ready.body.materials.map((m) => m.id)).toEqual(pub.manifest.materials.map((m) => m.id));
    expect(ready.body.paths).toEqual(pub.manifest.files.map((f) => f.path));
    const after = await preview(takeId);
    expect(after.body.published).toMatchObject({ publicationId: pub.publicationId });
    expect(after.body.blocked).toBeNull();
  });

  it("is the owner's only", async () => {
    const takeId = await freeze("Private");
    const other = await registerUser("peek@example.test");
    expect((await preview(takeId, other)).status).toBe(404);
  });
});
