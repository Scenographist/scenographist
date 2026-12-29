/**
 * Scenographist/model#425: what still works once a delivered package's
 * circumstances change. One take with a stored mesh is packaged, issued a
 * receipt, downloaded and shared on a guest link; then one thing happens, and
 * every way back to the files is tried again.
 *
 * Main records no rights, licence or expiry for a mesh, so nothing here says a
 * recipient may use one commercially.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { unzipSync } from "fflate";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene } from "./scene-fixtures";
import { obj } from "./lens-helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import { verifyPackageReceipt, type PackageReceipt } from "../../shared/export/package-receipt";
import type { Scene, SceneOp } from "../../shared/scene";

let user: TestUser, scene: Scene, take: string, mesh: string, queued: QueueBody[];
const ALL = ["engine/collision.glb", "engine/manifest.json", "engine/scene.glb", "models/deck.glb"];
const GONE = "1 generated object has no stored mesh and will export as a box only";
const run = async () => {
  while (queued.length) {
    const messages = queued.splice(0).map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
    await handleQueueBatch({ queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
  }
};
const post = (path: string, body: object) => requestAs(user, path, json("POST", body));
const receipt = (id: string, recipient = "Workshop") => post(`/api/exports/${id}/receipts`, { recipient, purpose: "Build the deck" });
const sql = (text: string, ...values: unknown[]) => env.DB.prepare(text).bind(...values).run();

/** The smallest valid GLB: a header and one JSON chunk. */
function emptyGlb() {
  const text = new TextEncoder().encode('{"asset":{"version":"2.0"}} '), out = new Uint8Array(20 + text.length), view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((value, i) => view.setUint32(i * 4, value, true));
  out.set(text, 20);
  return out;
}

async function unpack(id: string): Promise<Map<string, Uint8Array> | null> {
  const res = await requestAs(user, `/api/exports/${id}/archive`);
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  // A stored file that is gone breaks the ZIP off instead of leaving it out quietly.
  const bytes = await res.arrayBuffer().catch(() => null);
  return bytes && new Map(Object.entries(unzipSync(new Uint8Array(bytes))));
}
async function pack() {
  const res = await post(`/api/scenes/${scene.id}/exports`, { kind: "engine", options: { takeId: take } });
  const { id } = (await res.json()) as { id: string };
  await run();
  return { status: res.status, id };
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("handoff@example.test");
  await sql("UPDATE users SET subscription_tier = 'studio', subscription_status = 'active' WHERE id = ?", user.id);
  queued = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) queued.push(m.body as QueueBody);
    return {} as QueueSendBatchResponse;
  });
  scene = await createScene(user);
  const { provenance: _p, ...deck } = obj("deck", { name: "Deck", size: { width: 2, depth: 2, height: 1 }, position: { x: 0, y: 0.5, z: 0 } });
  expect((await edit(user, scene.id, [{ type: "add", object: deck } as SceneOp])).status).toBe(200);
  scene = await getScene(user, scene.id);
  take = ((await (await post(`/api/scenes/${scene.id}/takes`, { name: "Opening" })).json()) as { id: string }).id;
  mesh = `users/${user.id}/models/deck.glb`;
  await env.BUCKET.put(mesh, emptyGlb());
  await sql("UPDATE takes SET snapshot = json_set(snapshot, '$.objects[#-1].asset', ?) WHERE id = ?", mesh, take);
});
afterEach(() => vi.restoreAllMocks());

type Given = { id: string; link: string };
type Matrix = {
  /** Reading the old receipt: its state, or the refusal. */ old: string | number;
  /** Files in a second download; null when it is refused or breaks off. */ again: string[] | null;
  /** A receipt for another recipient from the same package. */ reissue: number;
  /** A new package from the same take. */ fresh: number;
  /** Guest link: the take, then the mesh by its key. */ guest: [number, number];
};
const untouched: Matrix = { old: "current", again: ALL, reissue: 201, fresh: 202, guest: [200, 200] };
const hidden: Matrix = { old: 404, again: null, reissue: 404, fresh: 404, guest: [404, 404] };
const cases: [string, (g: Given) => Promise<unknown>, Matrix][] = [
  ["nothing happens", async () => {}, untouched],
  ["the plan lapses", () => sql("UPDATE users SET subscription_tier = 'concept', subscription_status = 'canceled' WHERE id = ?", user.id), untouched],
  ["the owner's sessions end", () => sql("DELETE FROM sessions WHERE user_id = ?", user.id),
    { old: 401, again: null, reissue: 401, fresh: 401, guest: [200, 200] }],
  ["the guest link is revoked", async (g) => expect((await requestAs(user, `/api/review-links/${g.link}`, { method: "DELETE" })).status).toBe(204),
    { ...untouched, guest: [410, 410] }],
  ["the guest link expires", (g) => sql("UPDATE review_links SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", g.link),
    { ...untouched, guest: [410, 410] }],
  ["the project moves on", async () => expect((await edit(user, scene.id, [{ type: "move", id: "deck", position: { x: 3, y: 0.5, z: 0 } }])).status).toBe(200), untouched],
  ["a packaged file is no longer stored", async (g) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await env.BUCKET.delete((await env.DB.prepare("SELECT r2_key FROM export_files WHERE package_id = ? AND path = 'engine/scene.glb'").bind(g.id).first<string>("r2_key"))!);
  }, { ...untouched, old: "held", again: null, reissue: 409 }],
  ["the source mesh is no longer stored", () => env.BUCKET.delete(mesh), { ...untouched, guest: [200, 404] }],
  ["the scene is deleted", async () => expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: "DELETE" })).status).toBe(204), hidden],
  ["the project is deleted", async () => expect((await requestAs(user, `/api/projects/${scene.projectId}`, { method: "DELETE" })).status).toBe(204), hidden],
];

it.each(cases)("%s: old receipt, second download, reissue, new export and guest link", async (_name, happen, expected) => {
  const { id } = await pack(), copy = (await unpack(id))!;
  const issued = (await (await receipt(id)).json()) as { receipt: PackageReceipt; digest: string };
  const shared = (await (await post(`/api/scenes/${scene.id}/review-links`, { access: "view", takeId: take })).json()) as { token: string; link: { id: string } };
  await happen({ id, link: shared.link.id });

  const read = await requestAs(user, `/api/exports/${id}/receipts/1`), body = (await read.json()) as { state?: string };
  const again = await unpack(id), reissue = (await receipt(id, "Second workshop")).status, fresh = await pack();
  const guest = async (path: string) => {
    const res = await request(`/api/review/${shared.token}${path}`);
    await res.body?.cancel();
    return res.status;
  };
  expect({
    old: body.state ?? read.status, again: again && Array.from(again.keys()).sort(), reissue, fresh: fresh.status,
    guest: [await guest(""), await guest(`/assets/${mesh}`)],
  }).toEqual(expected);
  // A guest link never reaches the package itself.
  expect((await request(`/api/exports/${id}/archive`)).status).toBe(401);
  // Nothing reaches a copy that has left: it still checks against its receipt, whatever happened here.
  expect(await verifyPackageReceipt(issued.receipt, issued.digest, copy)).toMatchObject({ ok: true, problems: [] });
});

it.each([["stored", true], ["no longer stored", false]])("a new package names exactly the meshes it carries when one is %s", async (_name, stored) => {
  if (!stored) await env.BUCKET.delete(mesh);
  const { id } = await pack(), files = (await unpack(id))!;
  const manifest = JSON.parse(new TextDecoder().decode(files.get("engine/manifest.json"))) as Record<string, unknown> & { objects: { mesh: string | null; fbx: string | null; lods: string[] }[] };
  const named = [manifest.layout, manifest.collision, ...manifest.objects.flatMap((o) => [o.mesh, o.fbx, ...o.lods])].filter((p) => p !== null) as string[];
  expect(named.filter((p) => !files.has(p))).toEqual([]);
  expect(manifest.objects.map((o) => o.mesh)).toEqual([stored ? "models/deck.glb" : null]);
  // The omission is stated on the receipt, not only in the plan.
  const { receipt: made } = (await (await receipt(id)).json()) as { receipt: PackageReceipt };
  expect(made.limitations.includes(GONE)).toBe(!stored);
});
