/**
 * #1372: a queue message is data, not proof. One that mixes one user's job with
 * another's scene, object or file is dropped before any provider call or write,
 * and a replayed one changes nothing. Providers are stand-ins; nothing leaves.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pricePictures } from "./fixtures/picture-prices";
import { registerUser, requestAs, json, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { handleQueueBatch, type GenerationMessage, type GenerationRequest, type QueueBody } from "../queue";
import { overrideProvider } from "../services/providers";
import { insertJob, SCENE_GONE } from "../services/jobs";
import { priceTable } from "../services/pricing";
import { userRoot } from "../lib/storage-keys";

const SETTINGS = { TRIPO_API_KEY: "synthetic", WORLDLABS_API_KEY: "synthetic", SAM3D_API_KEY: "synthetic", SAM3D_ENDPOINT: "https://api.runpod.ai/v2/synthetic", PUBLIC_ORIGIN: "https://app.example.test" };
let alice: TestUser, bob: TestUser, calls: string[], sent: GenerationMessage[], restore: (() => unknown)[];
let scenes: { alice: string; bob: string; bobOther: string };

async function deliver(body: QueueBody, attempts = 1) {
  const outcome: string[] = [];
  await handleQueueBatch({ queue: "test", ackAll() {}, retryAll() {}, messages: [{
    id: "m", timestamp: new Date(), body, attempts, ack: () => outcome.push("ack"), retry: () => outcome.push("retry"),
  }] } as unknown as MessageBatch<QueueBody>, env);
  return outcome;
}
const tables = ["generation_jobs", "export_packages", "export_files", "export_dispatches", "scenes"];
async function stored() {
  const rows = await Promise.all(tables.map(async (t) => (await env.DB.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()).results));
  return { rows, objects: (await env.BUCKET.list()).objects.map((o) => `${o.key} ${o.etag}`) };
}
const image = (user: TestUser) => `${userRoot(user.id)}2026-01-01/asset-one.png`;
const model = (user: TestUser) => `${userRoot(user.id)}models/one.glb`;

beforeEach(async () => {
  await resetDatabase();
  calls = []; sent = []; restore = [];
  Object.assign(env, SETTINGS);
  for (const id of ["tripo", "worldlabs", "sam3d"] as const)
    restore.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-23", doc: id }));
  restore.push(pricePictures());
  // Test prices: these two kinds have none until the owner approves one.
  for (const [kind, provider] of [["segmentation", "tripo"], ["image_layout", "sam3d"]]) {
    const price = { kind, provider, quality: "draft" as const, credits: 1, minutes: 1 };
    priceTable.push(price);
    restore.push(() => priceTable.splice(priceTable.indexOf(price), 1));
  }
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as GenerationMessage); return undefined as never; });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    calls.push(new URL(input instanceof Request ? input.url : String(input)).hostname);
    return Response.json({ code: 0, data: { task_id: "remote" }, id: "remote", operation_id: "remote" });
  });
  alice = await registerUser("queue-a@example.test");
  bob = await registerUser("queue-b@example.test");
  const make = async (user: TestUser) => {
    const scene = await createScene(user);
    expect((await edit(user, scene.id, [
      { type: "add", object: primitive("platform", "deck") },
      { type: "add", object: primitive("column", "statue", { position: { x: 6, y: 1.5, z: 0 }, asset: model(user) }) },
    ])).status).toBe(200);
    return scene.id;
  };
  for (const user of [alice, bob]) {
    await env.BUCKET.put(image(user), new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "image/png" } });
    await env.BUCKET.put(model(user), new Uint8Array([4, 5, 6]));
  }
  scenes = { alice: await make(alice), bob: await make(bob), bobOther: await make(bob) };
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  for (const name of Object.keys(SETTINGS)) delete (env as unknown as Record<string, unknown>)[name];
});

/** Bob's own valid request of each kind that names a scene. */
const requests = (): Record<string, Record<string, unknown>> => ({
  object: { kind: "object", provider: "tripo", userId: bob.id, prompt: "A deck", quality: "draft", sceneId: scenes.bob, objectId: "deck", referenceKey: image(bob) },
  world: { kind: "world", provider: "worldlabs", userId: bob.id, prompt: "A hall", quality: "draft", sceneId: scenes.bob, objectId: "deck", request: { source: "image" }, referenceKey: image(bob) },
  segmentation: { kind: "segmentation", provider: "tripo", userId: bob.id, prompt: "", quality: "draft", sceneId: scenes.bob, objectId: "statue", request: { assetKey: model(bob), granularity: "simple" }, modelKey: model(bob) },
  image_layout: { kind: "image_layout", provider: "sam3d", userId: bob.id, prompt: "", sceneId: scenes.bob, request: { assetKey: image(bob), scale: 1 }, referenceKey: image(bob), quality: "draft" },
});
const queueJob = async (request: Record<string, unknown>) => {
  const { sceneId, objectId } = request as { sceneId: string; objectId?: string };
  const { id } = await insertJob(env, { userId: bob.id, sceneId, objectId, request: request as unknown as GenerationRequest });
  return { id, message: sent.find((m) => m.jobId === id)! };
};

describe.each(["object", "world", "segmentation", "image_layout"])("a forged %s message", (kind) => {
  it("is dropped with no provider call and no write, and the real job still waits", async () => {
    const { message } = await queueJob(requests()[kind]);
    const forged: [string, Record<string, unknown>][] = [
      ["another user's scene", { sceneId: scenes.alice }],
      ["another scene of the same user", { sceneId: scenes.bobOther }],
      ["no scene", { sceneId: null }],
      ["another user's account", { userId: alice.id }],
      ["another user's account and scene", { userId: alice.id, sceneId: scenes.alice }],
      ["another user's image", { referenceKey: image(alice) }],
      ["an image reached through its own folder", { referenceKey: `${userRoot(bob.id)}../${alice.id}/2026-01-01/asset-one.png` }],
      ["another user's model", { modelKey: model(alice) }],
      ["another user's source file", { request: { ...("request" in message ? message.request : {}), assetKey: model(alice) } }],
      ["a job that does not exist", { jobId: "job-none" }],
    ];
    if ("objectId" in message) forged.push(["another object", { objectId: message.objectId === "deck" ? "statue" : "deck" }]);
    const before = await stored(), queued = sent.length;
    for (const [what, change] of forged)
      for (const attempts of [1, 3]) {
        expect(await deliver({ ...message, ...change } as unknown as QueueBody, attempts), what).toEqual(["ack"]);
        expect(calls, what).toEqual([]);
        expect(await stored(), what).toEqual(before);
      }
    expect(sent).toHaveLength(queued);
  });
});

it("control: the unchanged message reaches the provider once, and a replay does nothing", async () => {
  const { id, message } = await queueJob(requests().object);
  expect(await deliver(message)).toEqual(["ack"]);
  expect(calls.length).toBeGreaterThan(0);
  expect(await env.DB.prepare("SELECT status, provider_job_id FROM generation_jobs WHERE id = ?").bind(id).first()).toEqual({ status: "running", provider_job_id: "remote" });
  const before = await stored(), made = calls.length;
  for (const attempts of [1, 2, 3, 9]) expect(await deliver(message, attempts)).toEqual(["ack"]);
  expect(calls).toHaveLength(made);
  expect(await stored()).toEqual(before);
});

it("ends a job whose own stored request names another user's file, without a call", async () => {
  const { id, message } = await queueJob({ ...requests().object, referenceKey: image(alice) });
  expect(await deliver(message)).toEqual(["ack"]);
  expect(calls).toEqual([]);
  expect(await env.DB.prepare("SELECT status, error, provider_job_id FROM generation_jobs WHERE id = ?").bind(id).first())
    .toEqual({ status: "failed", error: "Every file must belong to the job owner", provider_job_id: null });
});

describe.each(["object", "world", "segmentation", "image_layout"])("a %s job whose scene was deleted for good", (kind) => {
  const jobs = async () => (await env.DB.prepare("SELECT * FROM generation_jobs ORDER BY rowid").all()).results;

  it("ends when its message arrives, with a reason and no provider call", async () => {
    const { id, message } = await queueJob(requests()[kind]);
    await env.DB.prepare("DELETE FROM scenes WHERE id = ?").bind(scenes.bob).run();
    const queued = sent.length;
    expect(await deliver(message)).toEqual(["ack"]);
    expect(calls).toEqual([]);
    expect(sent).toHaveLength(queued);
    expect(await env.DB.prepare("SELECT status, error, provider_job_id, started_at FROM generation_jobs WHERE id = ?").bind(id).first())
      .toEqual({ status: "failed", error: SCENE_GONE, provider_job_id: null, started_at: null });
  });

  it("is not ended by a message that names another scene", async () => {
    const { message } = await queueJob(requests()[kind]);
    await env.DB.prepare("DELETE FROM scenes WHERE id = ?").bind(scenes.bob).run();
    const before = await jobs();
    for (const sceneId of [scenes.alice, scenes.bobOther])
      expect(await deliver({ ...message, sceneId } as unknown as QueueBody, 3)).toEqual(["ack"]);
    expect(calls).toEqual([]);
    expect(await jobs()).toEqual(before);
  });

  it("cannot be retried, and refusing changes nothing", async () => {
    const { id } = await queueJob(requests()[kind]);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', error = 'Provider error' WHERE id = ?").bind(id).run();
    await env.DB.prepare("DELETE FROM scenes WHERE id = ?").bind(scenes.bob).run();
    const before = await jobs(), queued = sent.length;
    const res = await requestAs(bob, `/api/jobs/${id}/retry`, json("POST", {}));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: SCENE_GONE });
    expect(await jobs()).toEqual(before);
    expect(sent).toHaveLength(queued);
  });

  it("control: is retried while its scene exists", async () => {
    const { id } = await queueJob(requests()[kind]);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', error = 'Provider error' WHERE id = ?").bind(id).run();
    expect((await requestAs(bob, `/api/jobs/${id}/retry`, json("POST", {}))).status).toBe(202);
    expect(await jobs()).toHaveLength(2);
  });
});

it("drops a package message that names another package's file", async () => {
  const bodies: QueueBody[] = [];
  vi.mocked(env.GENERATION_QUEUE.send).mockImplementation(async (body) => { bodies.push(body as QueueBody); return undefined as never; });
  vi.spyOn(env.GENERATION_QUEUE, "sendBatch").mockImplementation(async (batch) => { for (const m of batch) bodies.push(m.body as QueueBody); return undefined as never; });
  const pack = async (user: TestUser, scene: string) => {
    const res = await requestAs(user, `/api/scenes/${scene}/exports`, json("POST", { kind: "engine", options: { target: "ue5" } }));
    expect(res.status).toBe(202);
    return ((await res.json()) as { id: string }).id;
  };
  const a = await pack(alice, scenes.alice), b = await pack(bob, scenes.bob);
  const files = bodies.filter((m) => "fileId" in m) as { packageId: string; fileId: string }[];
  const fileOf = (id: string) => files.find((m) => m.packageId === id)!;
  const before = await stored();
  for (const [packageId, fileId] of [[b, fileOf(a).fileId], [a, fileOf(b).fileId], ["exp-none", fileOf(a).fileId]])
    for (const attempts of [1, 3]) expect(await deliver({ ...fileOf(b), packageId, fileId } as unknown as QueueBody, attempts)).toEqual(["ack"]);
  expect(await stored()).toEqual(before);
});
