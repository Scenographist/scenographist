import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { SceneGraph } from "../durable/SceneGraph";
import { sceneRequest, writeScene } from "../services/scene";
import { bytes, MAX_SCENE_LOG_BYTES, type SceneLog, type SceneOp } from "../../shared/scene";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";

beforeEach(resetDatabase);

it("serialises competing HTTP and service batches at one base revision", async () => {
  const user = await registerUser("race@example.test");
  const scene = await createScene(user);
  const op = (name: string): SceneOp => ({ type: "add", object: primitive("box", name) });
  const responses = await Promise.all([
    requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops: [op("http")] })),
    writeScene(env, user.id, scene.id, { baseRevision: scene.revision, ops: [op("service")] }, "service", "drawn"),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  const saved = await getScene(user, scene.id);
  expect(saved.revision).toBe(scene.revision + 1);
  expect(saved.objects).toHaveLength(1);
  const log = await (await sceneRequest(env, user.id, scene.id, `/log?since=${scene.revision}`)).json() as SceneLog[];
  expect(log).toHaveLength(1);
  expect(log[0].revision).toBe(saved.revision);
});

it("recovers the accepted document and log after cache loss and eviction", async () => {
  const user = await registerUser("recover@example.test");
  const scene = await createScene(user);
  const accepted = await edit(user, scene.id, [{ type: "add", object: primitive("box", "saved") }]);
  const saved = await accepted.json();
  const stub = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
  await runInDurableObject(stub, async (_instance, state) => { await state.storage.deleteAll(); });
  await evictDurableObject(stub);
  expect(await getScene(user, scene.id)).toEqual(saved);
  const log = await (await sceneRequest(env, user.id, scene.id, `/log?since=${scene.revision}`)).json() as SceneLog[];
  expect(log[0].ops[0]).toMatchObject({ type: "add", object: { id: "saved" } });
});

it("refuses duplicate replacement ids and oversized replacements without changing revision", async () => {
  const user = await registerUser("replace@example.test");
  const scene = await createScene(user);
  await edit(user, scene.id, [{ type: "add", object: primitive("box", "a") }]);
  const saved = await getScene(user, scene.id);
  const { provenance: _p, ...object } = saved.objects[0];
  for (const [objects, code] of [
    [[object, object], "duplicate-id"],
    [Array.from({ length: 501 }, (_, i) => ({ ...object, id: `box-${i}` })), "object-count"],
  ] as const) {
    const response = await requestAs(user, `/api/scenes/${scene.id}`, json("PUT", { baseRevision: saved.revision, objects }));
    expect(response.status).toBe(422);
    expect((await response.json() as { details: { code: string }[] }).details.some((v) => v.code === code)).toBe(true);
    expect(await getScene(user, scene.id)).toEqual(saved);
  }
});

it("rejects malformed socket JSON and accepts a valid batch on the same connection", async () => {
  const user = await registerUser("socket-json@example.test");
  const scene = await createScene(user);
  const response = await requestAs(user, `/api/scenes/${scene.id}/live`, { headers: { Upgrade: "websocket" } });
  const ws = response.webSocket!;
  ws.accept();
  const nextMessage = () => new Promise<any>((resolve) => ws.addEventListener("message", (e) => resolve(JSON.parse(e.data as string)), { once: true }));
  try {
    const rejected = nextMessage();
    ws.send("{broken");
    expect(await rejected).toMatchObject({ status: 400, error: { error: "Invalid JSON operation batch" } });
    expect((await getScene(user, scene.id)).revision).toBe(scene.revision);
    const accepted = nextMessage();
    ws.send(JSON.stringify({ baseRevision: scene.revision, ops: [{ type: "add", object: primitive("box", "valid") }] }));
    expect(await accepted).toMatchObject({ revision: scene.revision + 1 });
  } finally { ws.close(1000); }
});

it("retains a contiguous history within its byte budget", async () => {
  const user = await registerUser("history-bytes@example.test");
  const scene = await createScene(user);
  await edit(user, scene.id, [{ type: "add", object: primitive("box", "a") }]);
  for (let i = 0; i < 6; i++) {
    const ops: SceneOp[] = Array.from({ length: 120 }, () => ({ type: "set notes", id: "a", notes: `${i}-${"é".repeat(990)}` }));
    expect((await writeScene(env, user.id, scene.id, { baseRevision: scene.revision + 1 + i, ops }, "bytes", "drawn")).status).toBe(200);
  }
  const log = await (await sceneRequest(env, user.id, scene.id, "/log?since=0")).json() as SceneLog[];
  expect(log.reduce((sum, e) => sum + bytes(e), 0)).toBeLessThanOrEqual(MAX_SCENE_LOG_BYTES);
  expect(log.length).toBeLessThan(6);
  expect(log.at(-1)?.revision).toBe(scene.revision + 7);
  expect(log.every((e, i) => !i || e.revision === log[i - 1].revision + 1)).toBe(true);
});

it("never reports a failed retention read after committing the scene", async () => {
  const user = await registerUser("retention-failure@example.test");
  const scene = await createScene(user);
  // Inject an unavailable history read, using real D1 for all other operations.
  // This used to happen after DB.batch, so callers saw 500 for an accepted edit.
  const db = {
    prepare(sql: string) {
      if (sql.startsWith("SELECT revision,entry FROM scene_operations")) throw new Error("D1 temporarily unavailable");
      return env.DB.prepare(sql);
    },
    batch: env.DB.batch.bind(env.DB),
  } as D1Database;
  const state = {
    blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn(),
    getWebSockets: () => [],
    storage: { put: async () => {} },
  } as unknown as DurableObjectState;
  const graph = new SceneGraph(state, { ...env, DB: db });
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await graph.fetch(new Request("https://scene/ops", {
      method: "POST",
      headers: { "X-Scene-Id": scene.id, "X-User-Id": user.id },
      body: JSON.stringify({ baseRevision: scene.revision, ops: [{ type: "add", object: primitive("box", "a") }] }),
    }));
    expect(response.status).toBe(500);
    expect(await getScene(user, scene.id)).toEqual(scene);
  } finally { consoleError.mockRestore(); }
});

it("validates a full 500-object scene with rotated world-space boxes", async () => {
  const { applyOps, validateScene } = await import("../../shared/scene");
  const user = await registerUser("large-scene@example.test");
  const scene = await createScene(user, { bounds: { width: 100, depth: 80, height: 12 } });
  const ops: SceneOp[] = Array.from({ length: 500 }, (_, i) => ({
    type: "add",
    object: primitive("box", `box-${i}`, {
      position: { x: -48 + (i % 25) * 4, y: 1, z: -38 + Math.floor(i / 25) * 4 },
      size: { width: 1, depth: 1, height: 2 },
      rotation: { x: 0, y: 45, z: 0 },
    }),
  }));
  const next = applyOps(scene, ops);
  expect(validateScene(next)).toEqual([]);
  const response = await writeScene(env, user.id, scene.id, { baseRevision: scene.revision, ops }, "large-scene", "drawn");
  expect(response.status).toBe(200);
  expect((await getScene(user, scene.id)).objects).toHaveLength(500);
});
