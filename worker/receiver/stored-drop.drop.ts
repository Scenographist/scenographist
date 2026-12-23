/**
 * Stored-retrieval drop for the #145/#148 receiver check. It is not part of the
 * worker suite (vitest.config.ts includes only *.test.ts). It runs only through
 * scripts/receiving/run_stored_publication.sh, which uses vitest.receiver.config.ts.
 *
 * Against local (disposable) D1, R2 and the real routes, it:
 *  1. builds a synthetic scene: a rotated, nonuniformly sized oak chair, a steel
 *     plinth, and a felt panel rotated about all three axes;
 *  2. freezes take A, builds its engine package (POST /api/scenes/:id/exports
 *     plus handleExportMessage, as the queue does), and reads its file list
 *     (GET /api/exports/:id), each file's own download link
 *     (GET /api/exports/:id/files/<path>) and its ZIP (GET /api/exports/:id/archive);
 *  3. edits the scene (swaps the chair's and plinth's materials, turns the panel,
 *     adds a riser), freezes take B and does the same, for the negative controls;
 *  4. exports take A again, after those live edits and take B: a second package
 *     of the same take, which must carry the same take and the same file bytes;
 *  5. publishes take A through POST /api/takes/:id/publication (#316) twice, and
 *     reads the drop the route serves (GET /api/takes/:id/publication/archive).
 *
 * The workerd runtime cannot write to the host, so the result goes out through
 * toMatchFileSnapshot, with -u, to worker/receiver/.out/stored-drop.json
 * (gitignored). The ZIP bytes are base64; nothing is re-rendered on the host.
 * Take, package and user ids are generated per run. The host check never relies
 * on them, only on the scene's own object and material ids.
 */
import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "../test/helpers";
import { createScene, edit, primitive } from "../test/scene-fixtures";
import { handleExportMessage } from "../services/export/handler";

const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

type TakeRow = { id: string; scene_id: string; number: number; name: string; scene_revision: number; created_at: string; snapshot: string };

async function freezeAndPackage(owner: TestUser, sceneId: string, name: string) {
  expect((await requestAs(owner, `/api/scenes/${sceneId}/takes`, json("POST", { name }))).status).toBe(201);
  const take = await env.DB.prepare(
    "SELECT id, scene_id, number, name, scene_revision, created_at, snapshot FROM takes WHERE scene_id = ? ORDER BY number DESC LIMIT 1",
  )
    .bind(sceneId)
    .first<TakeRow>();
  return packageTake(owner, take!);
}

/** One engine package for an existing take, through the same route and queue handler the app uses. */
async function packageTake(owner: TestUser, take: TakeRow) {
  const created = await requestAs(owner, `/api/scenes/${take.scene_id}/exports`, json("POST", { kind: "engine", options: { takeId: take.id } }));
  expect(created.status).toBe(202);
  const packageId = ((await created.json()) as { id: string }).id;
  const { results } = await env.DB.prepare("SELECT id FROM export_files WHERE package_id = ?").bind(packageId).all<{ id: string }>();
  for (const f of results) await handleExportMessage({ kind: "export", packageId, fileId: f.id }, env);
  await handleExportMessage({ kind: "export", packageId, final: true }, env);
  const listed = await requestAs(owner, `/api/exports/${packageId}`);
  expect(listed.status).toBe(200);
  const archive = await requestAs(owner, `/api/exports/${packageId}/archive`);
  expect(archive.status).toBe(200);
  const pkg = (await listed.json()) as { files: { path: string; url: string }[] };
  // Each file through its own download link, as the package view offers it.
  const downloads: Record<string, string> = {};
  for (const f of pkg.files) {
    const res = await requestAs(owner, f.url);
    expect(res.status).toBe(200);
    downloads[f.path] = b64(new Uint8Array(await res.arrayBuffer()));
  }
  return {
    packageId,
    take: { id: take.id, sceneId: take.scene_id, number: take.number, name: take.name, sceneRevision: take.scene_revision, createdAt: take.created_at },
    snapshot: JSON.parse(take.snapshot),
    package: pkg,
    downloads,
    archive: b64(new Uint8Array(await archive.arrayBuffer())),
  };
}

it("writes the stored-retrieval drop: two frozen takes, take A exported again, their file lists and archives", async () => {
  await resetDatabase();
  vi.spyOn(env.GENERATION_QUEUE, "sendBatch").mockResolvedValue({} as QueueSendBatchResponse);
  const owner = await registerUser("stored-drop@example.test");
  const sceneId = (await createScene(owner)).id;
  const ok = (res: Response) => expect(res.status).toBe(200);
  ok(
    await edit(owner, sceneId, [
      { type: "add", object: primitive("box", "chair", { name: "Chair", material: "oak", position: { x: 1.5, y: 0.8, z: -2 }, size: { width: 0.9, depth: 1.2, height: 0.9 }, rotation: { x: 0, y: 30, z: 10 } }) },
      { type: "add", object: primitive("box", "plinth", { name: "Plinth", material: "steel", position: { x: -3, y: 0.25, z: 1 }, size: { width: 2, depth: 1, height: 0.5 } }) },
      { type: "add", object: primitive("box", "panel", { name: "Panel", material: "felt", position: { x: 0.5, y: 1.4, z: 2.5 }, size: { width: 0.4, depth: 0.08, height: 2.2 }, rotation: { x: 20, y: -35, z: 50 } }) },
    ]),
  );
  const a = await freezeAndPackage(owner, sceneId, "Stored drop A");
  ok(
    await edit(owner, sceneId, [
      { type: "set material", id: "chair", material: "steel" },
      { type: "set material", id: "plinth", material: "oak" },
      { type: "rotate", id: "panel", rotation: { x: 20, y: -35, z: 60 } },
      { type: "add", object: primitive("box", "riser", { name: "Riser", material: "oak", position: { x: -3, y: 0.15, z: -1 }, size: { width: 2, depth: 1, height: 0.3 } }) },
    ]),
  );
  const b = await freezeAndPackage(owner, sceneId, "Stored drop B");
  // Take A exported again after the live edits and take B: a new package of the same take.
  const takeA = await env.DB.prepare("SELECT id, scene_id, number, name, scene_revision, created_at, snapshot FROM takes WHERE id = ?")
    .bind(a.take.id)
    .first<TakeRow>();
  const again = await packageTake(owner, takeA!);
  // #316: Publish take A through the route, twice; the drop is what the route stores and serves.
  const first = await requestAs(owner, `/api/takes/${a.take.id}/publication`, json("POST", {}));
  const second = await requestAs(owner, `/api/takes/${a.take.id}/publication`, json("POST", {}));
  const view = (await first.json()) as { status: string; publicationId: string; archiveUrl: string; packageId: string };
  const repeat = (await second.json()) as { status: string; publicationId: string };
  const archive = await requestAs(owner, view.archiveUrl);
  expect(archive.status).toBe(200);
  const published = {
    statuses: [first.status, second.status],
    status: [view.status, repeat.status],
    publicationId: [view.publicationId, repeat.publicationId],
    packageId: view.packageId,
    archive: b64(new Uint8Array(await archive.arrayBuffer())),
  };
  await expect(JSON.stringify({ ownerId: owner.id, a, b, again, published }, null, 1) + "\n").toMatchFileSnapshot("./.out/stored-drop.json");
});
