/** One account with a scene, a saved take and real packages of it, for the handoff tests. */
import { vi, expect } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene } from "./scene-fixtures";
import { obj } from "./lens-helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { Scene, SceneOp } from "../../shared/scene";

export async function packageFixture() {
  await resetDatabase();
  const user = await registerUser("packages@example.test"), other = await registerUser("packages-other@example.test");
  const queued: QueueBody[] = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) queued.push(m.body as QueueBody);
    return {} as QueueSendBatchResponse;
  });
  let scene: Scene = await createScene(user, { title: "SECRET scene title" });
  const { provenance: _p, ...deck } = obj("deck", { name: "Deck", size: { width: 2, depth: 2, height: 1 }, position: { x: 0, y: 0.5, z: 0 } });
  expect((await edit(user, scene.id, [{ type: "add", object: deck } as SceneOp])).status).toBe(200);
  scene = await getScene(user, scene.id);
  const post = (path: string, body: object, as: TestUser = user) => requestAs(as, path, json("POST", body));
  const take = ((await (await post(`/api/scenes/${scene.id}/takes`, { name: "SECRET take name" })).json()) as { id: string }).id;
  const run = async () => {
    while (queued.length) {
      const messages = queued.splice(0).map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
      await handleQueueBatch({ queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
    }
  };
  const pack = async (kind = "bim", write = true, options: object = kind === "engine" ? { takeId: take, target: "ue5" } : { takeId: take }) => {
    const res = await post(`/api/scenes/${scene.id}/exports`, { kind, options });
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    if (write) await run();
    return id;
  };
  const receipt = async (id: string, over: object = {}) => {
    const res = await post(`/api/exports/${id}/receipts`, { recipient: "Workshop", purpose: "Set out walls", ...over });
    expect([200, 201]).toContain(res.status);
    return (await res.json()) as { receipt: import("../../shared/export/package-receipt").PackageReceipt; digest: string };
  };
  const get = async <T>(path: string, as: TestUser = user) => (await (await requestAs(as, path)).json()) as T;
  const prefix = (id: string) => `users/${user.id}/exports/${id}/`;
  const stored = async (id: string) => (await env.BUCKET.list({ prefix: prefix(id) })).objects.map((o) => o.key.slice(prefix(id).length)).sort();
  const row = (id: string) => env.DB.prepare("SELECT * FROM export_packages WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return { user, other, scene, take, queued, run, post, pack, receipt, get, prefix, stored, row };
}
export type PackageFixture = Awaited<ReturnType<typeof packageFixture>>;
