import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, request, requestAs, type TestUser, resetDatabase } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { registerAdapter, tripoSegmentation } from "../services/adapters";
import { handleGenerationBatch, type GenerationMessage } from "../queue";
import { priceTable } from "../services/pricing";
import { glbJson, glbParts } from "../../shared/glb-parts";
import { MAX_PARTS, placeParts, splitOps } from "../../shared/parts-split";
import type { Scene, SceneObject } from "../../shared/scene";
import invalidCases from "../../tests/fixtures/parts/invalid-cases.json";

/** A GLB with only a JSON chunk: nodes, meshes and POSITION accessors with min/max. */
export function makeGlb(parts: { name: string; min: number[]; max: number[]; t?: number[] }[], root = "Chair") {
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: root, children: parts.map((_, i) => i + 1) },
      ...parts.map((p, i) => ({ name: p.name, mesh: i, ...(p.t ? { translation: p.t } : {}) })),
    ],
    meshes: parts.map((p) => ({ name: `${p.name}-mesh`, primitives: [{ attributes: { POSITION: 0 } }] })).map((m, i) => ({
      ...m,
      primitives: [{ attributes: { POSITION: i } }],
    })),
    accessors: parts.map((p) => ({ componentType: 5126, count: 8, type: "VEC3", min: p.min, max: p.max })),
  };
  let text = JSON.stringify(gltf);
  while (text.length % 4) text += " ";
  const body = new TextEncoder().encode(text);
  const out = new Uint8Array(20 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, body.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(body, 20);
  return out;
}

const CHAIR = [
  { name: "Seat", min: [-0.5, 0.4, -0.5], max: [0.5, 0.5, 0.5] },
  { name: "Back", min: [-0.5, 0.5, 0.4], max: [0.5, 1.2, 0.5] },
  { name: "Legs", min: [-0.5, 0, -0.5], max: [0.5, 0.4, 0.5] },
];

let user: TestUser, other: TestUser, scene: Scene, sent: GenerationMessage[];
let tripo: { path: string; body: unknown }[];
let segmentStatus: string;
const restore: (() => void)[] = [];
const ASSET = () => `users/${user.id}/models/job-src.glb`;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("parts@example.test");
  other = await registerUser("parts-other@example.test");
  scene = await createScene(user, { title: "Café set" });
  await env.BUCKET.put(`users/${user.id}/models/job-src.glb`, makeGlb(CHAIR), { httpMetadata: { contentType: "model/gltf-binary" } });
  await edit(user, scene.id, [
    { type: "add", object: primitive("platform", "chair", { name: "Chair", asset: ASSET(), position: { x: 2, y: 0.6, z: 0 }, size: { width: 1, depth: 1, height: 1.2 } }) },
  ]);
  scene = await getScene(user, scene.id);
  sent = [];
  tripo = [];
  segmentStatus = "success";
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://openapi.tripo3d.ai/")) {
      const path = url.slice("https://openapi.tripo3d.ai".length);
      const body = init?.body instanceof FormData ? "form" : init?.body ? JSON.parse(String(init.body)) : null;
      tripo.push({ path, body });
      if (path === "/v3/files") return Response.json({ code: 0, data: { file_token: "ft-1" } });
      if (path === "/v3/models/import") return Response.json({ code: 0, data: { task_id: "imp-1" } });
      if (path === "/v3/mesh/segment") return Response.json({ code: 0, data: { task_id: "seg-1" } });
      if (path === "/v3/tasks/imp-1") return Response.json({ code: 0, data: { task_id: "imp-1", status: "success" } });
      if (path === "/v3/tasks/seg-1")
        return Response.json({
          code: 0,
          data: { task_id: "seg-1", status: segmentStatus, progress: 40, credits_consumed: 40, cost_amount: "0.40", currency: "USD", output: { model_url: "https://cdn.test/seg.glb" } },
        });
      return Response.json({ code: 1, message: "unknown" }, { status: 404 });
    }
    if (url === "https://cdn.test/seg.glb") {
      const bytes = makeGlb(CHAIR);
      return new Response(bytes, { headers: { "Content-Length": String(bytes.length) } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  delete (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY;
});

function configure() {
  (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY = "tsk-test";
  const row = { kind: "segmentation", provider: "tripo", quality: "draft" as const, credits: 3, minutes: 2 };
  priceTable.push(row);
  restore.push(() => void priceTable.splice(priceTable.indexOf(row), 1));
}
const split = (body: Record<string, unknown> = {}, as = user, objectId = "chair") =>
  requestAs(as, `/api/scenes/${scene.id}/objects/${objectId}/split`, json("POST", body));
async function run(message: GenerationMessage) {
  await handleGenerationBatch(
    {
      queue: "test",
      messages: [{ id: message.jobId, timestamp: new Date(), body: message, attempts: 1, ack() {}, retry() {} }],
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<GenerationMessage>,
    env,
  );
}
const poll = (jobId: string) => runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId)));
const partsOf = (s: Scene) => s.objects.filter((o) => o.kind === "part" && o.parentId === "chair");
const row = async (id: string) =>
  env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ?").bind(id).first<Record<string, unknown>>();

describe("GLB part reader", () => {
  it("reads names, mesh indices, parents and transformed bounds from the JSON chunk", () => {
    const parts = glbParts(glbJson(makeGlb([{ name: "Lamp", min: [0, 0, 0], max: [1, 2, 1], t: [10, 0, 0] }], "Desk")));
    expect(parts).toEqual([{ meshIndex: 0, name: "Lamp", parentName: "Desk", nodeIndex: 1, sourcePath: "/desk/lamp", min: [10, 0, 0], max: [11, 2, 1] }]);
    expect(() => glbJson(new Uint8Array(40))).toThrow(/not.*GLB/i);
  });

  it("places parts inside the object box the way the viewport fits the model", () => {
    const placed = placeParts({ position: { x: 2, y: 0.6, z: 0 }, size: { width: 1, depth: 1, height: 1.2 }, rotation: { x: 0, y: 0, z: 0 } }, glbParts(glbJson(makeGlb(CHAIR))));
    const seat = placed.find((p) => p.part.name === "Seat")!;
    expect(seat.position).toEqual({ x: 2, y: 0.45, z: 0 });
    expect(seat.size).toEqual({ width: 1, height: 0.1, depth: 1 });
    // Rotated 90° about Y: the back (at +z) moves to +x.
    const turned = placeParts({ position: { x: 0, y: 0.6, z: 0 }, size: { width: 1, depth: 1, height: 1.2 }, rotation: { x: 0, y: 90, z: 0 } }, glbParts(glbJson(makeGlb(CHAIR))));
    expect(turned.find((p) => p.part.name === "Back")!.position.x).toBeCloseTo(0.45, 4);
  });

  it("refuses an empty or oversized segmentation", () => {
    const chair = scene.objects.find((o) => o.id === "chair")!;
    expect(() => splitOps(scene.objects, chair, [], "k", String)).toThrow(/no parts/);
    const many = Array.from({ length: MAX_PARTS + 1 }, (_, i) => ({ meshIndex: i, name: `P${i}`, parentName: null, min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] }));
    expect(() => splitOps(scene.objects, chair, many, "k", String)).toThrow(/more than/);
  });
});

/** Leave a finished job as the release before #943 does when it stops there: still held, with no delivery record. */
async function heldByEarlierRelease(jobId: string, finish: () => Promise<unknown>) {
  const stub = env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId));
  const held = await runInDurableObject(stub, (_i, state) => state.storage.get("job"));
  await finish();
  await runInDurableObject(stub, async (_i, state) => {
    await state.storage.put("job", held);
    await state.storage.setAlarm(Date.now() + 60_000);
  });
  return () => runInDurableObject(stub, async (_i, state) => ({ job: await state.storage.get("job"), alarm: await state.storage.getAlarm() }));
}

describe("a split the release before #943 left held after it succeeded", () => {
  const start = async (deliver: boolean) => {
    configure();
    const { job } = (await (await split()).json()) as { job: { id: string } };
    await run(sent[0]);
    await poll(job.id);
    const undo = deliver ? () => {} : registerAdapter({ ...tripoSegmentation, finish: async () => {} });
    const state = await heldByEarlierRelease(job.id, () => poll(job.id));
    undo();
    expect(await row(job.id)).toMatchObject({ status: "succeeded" });
    return { job, state, saved: await row(job.id) };
  };

  it("puts the parts in the scene from the stored file, and the job stays succeeded", async () => {
    const { job, state, saved } = await start(false);
    expect(partsOf(await getScene(user, scene.id))).toHaveLength(0);
    await poll(job.id);
    const after = await getScene(user, scene.id);
    expect(after.objects.find((o) => o.id === "chair")!.asset).toBe(`users/${user.id}/models/${job.id}.glb`);
    expect(partsOf(after).map((p) => p.name)).toEqual(["Seat", "Back", "Legs"]);
    expect([await row(job.id), await state()]).toEqual([saved, { job: undefined, alarm: null }]);
  });

  it.each(["moved a part", "went back to the unsplit model"])("changes nothing when it had arrived and the person %s", async (what) => {
    const { job, state, saved } = await start(true);
    const [seat] = partsOf(await getScene(user, scene.id));
    const change = what === "moved a part"
      ? { type: "move" as const, id: seat.id, position: { ...seat.position, y: seat.position.y + 0.2 } }
      : { type: "set asset" as const, id: "chair", asset: ASSET() };
    expect((await edit(user, scene.id, [change])).status).toBe(200);
    const before = await getScene(user, scene.id);
    await poll(job.id);
    expect(await getScene(user, scene.id)).toEqual(before);
    expect([await row(job.id), await state()]).toEqual([saved, { job: undefined, alarm: null }]);
  });

  it("stays succeeded and tells the person why when its parts cannot be put in the scene", async () => {
    const { job, state, saved } = await start(false);
    const reason = "This was made, but it could not be put in the scene.";
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told: unknown[] = [], real = env.SCENE_GRAPH.get.bind(env.SCENE_GRAPH);
    vi.spyOn(env.SCENE_GRAPH, "get").mockImplementation((id) => {
      const stub = real(id);
      return { fetch: (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/notify")) told.push(JSON.parse(String(init!.body)));
        return stub.fetch(url, init);
      } } as unknown as ReturnType<typeof real>;
    });
    await env.BUCKET.delete(`users/${user.id}/models/${job.id}.glb`);
    for (let i = 0; i < 4; i++) await poll(job.id);
    expect([await row(job.id), told]).toEqual([saved, []]);
    // The reason must reach the row, so a database fault here means another try.
    const prepare = env.DB.prepare.bind(env.DB);
    const fault = vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.startsWith("UPDATE generation_jobs SET error")) throw new Error("D1 is away");
      return prepare(sql);
    });
    await poll(job.id);
    fault.mockRestore();
    expect([await row(job.id), told, (await state()).alarm]).toEqual([saved, [], expect.any(Number)]);
    await poll(job.id);
    expect(partsOf(await getScene(user, scene.id))).toHaveLength(0);
    const { jobs } = (await (await requestAs(user, `/api/scenes/${scene.id}/objects/chair/split/jobs`)).json()) as { jobs: unknown[] };
    expect(jobs[0]).toMatchObject({ id: job.id, status: "succeeded", error: reason });
    expect(told).toEqual([expect.objectContaining({ type: "job", jobId: job.id, status: "succeeded", error: reason })]);
    expect(await state()).toEqual({ job: expect.objectContaining({ jobId: job.id }), alarm: null });
    // The credit sweep arms it again: another failure is not told twice, and a delivery takes the reason away.
    const arm = () => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(job.id)).fetch("https://job/undelivered", { method: "POST" });
    await arm();
    await poll(job.id);
    expect(told).toHaveLength(1);
    await env.BUCKET.put(`users/${user.id}/models/${job.id}.glb`, makeGlb(CHAIR));
    await arm();
    await poll(job.id);
    expect(partsOf(await getScene(user, scene.id))).toHaveLength(3);
    expect([await row(job.id), await state()]).toEqual([{ ...saved, updated_at: expect.any(String) }, { job: undefined, alarm: null }]);
  });
});

describe("split into parts", () => {
  it("401 without a session, 404 for another user's scene, 400 for unknown fields", async () => {
    expect((await request(`/api/scenes/${scene.id}/objects/chair/split`, json("POST", {}))).status).toBe(401);
    expect((await split({}, other)).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}/objects/chair/split/estimate`)).status).toBe(404);
    configure();
    expect((await split({ granularity: "huge" })).status).toBe(400);
    expect((await split({ colour: "red" })).status).toBe(400);
    expect((await split({}, user, "nothing")).status).toBe(404);
  });

  it("refuses with 503 and writes nothing without the key or without a price row", async () => {
    let res = await split();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not configured/);
    (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY = "tsk-test";
    res = await split();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/no price/);
    const estimate = (await (await requestAs(user, `/api/scenes/${scene.id}/objects/chair/split/estimate`)).json()) as { unavailable: string; price: null };
    expect(estimate.price).toBeNull();
    expect(estimate.unavailable).toMatch(/no price/);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())!.n).toBe(0);
    expect(tripo).toHaveLength(0);
  });

  it("409 for an object without a GLB model", async () => {
    configure();
    await edit(user, scene.id, [{ type: "add", object: primitive("platform", "bare", { position: { x: -4, y: 0.5, z: 0 } }) }]);
    expect((await split({}, user, "bare")).status).toBe(409);
  });

  it("uploads, imports and segments, then writes the parts as visual-only nodes under the object", async () => {
    configure();
    const res = await split({ granularity: "detailed" });
    expect(res.status).toBe(202);
    const { job } = (await res.json()) as { job: { id: string; costCredits: number } };
    expect(job.costCredits).toBe(3);
    // A second click while it runs returns the same job instead of a new charge.
    const again = (await (await split()).json()) as { job: { id: string }; existing: boolean };
    expect(again).toMatchObject({ existing: true, job: { id: job.id } });
    expect(sent).toHaveLength(1);

    await run(sent[0]);
    expect(tripo.map((t) => t.path)).toEqual(["/v3/files", "/v3/models/import"]);
    expect(tripo[1].body).toEqual({ input: "ft-1" });
    await poll(job.id); // import done → segment
    expect(tripo.at(-1)).toEqual({
      path: "/v3/mesh/segment",
      body: { input: "imp-1", model: "v2.0-20260430", segmentation_granularity: "detailed" },
    });
    await poll(job.id); // segment done → store and write
    expect(await row(job.id)).toMatchObject({ status: "succeeded", kind: "segmentation", provider: "tripo" });

    const after = await getScene(user, scene.id);
    const chair = after.objects.find((o) => o.id === "chair")!;
    expect(chair.asset).toBe(`users/${user.id}/models/${job.id}.glb`);
    const parts = partsOf(after);
    expect(parts.map((p) => [p.name, (p.params as { meshRef: number }).meshRef, (p.params as { source: string }).source])).toEqual([
      ["Seat", "node:1", "automatic"],
      ["Back", "node:2", "automatic"],
      ["Legs", "node:3", "automatic"],
    ]);
    expect(parts.every((p) => (p as SceneObject & { provenance?: string }).provenance === "visual only")).toBe(true);
    expect(parts[0].notes).toBe("In Chair");
  });

  it("keeps an existing part's id, name, hidden state and material when its name matches", async () => {
    configure();
    await edit(user, scene.id, [
      {
        type: "add",
        object: {
          ...primitive("part", "seat-part", { parentId: "chair", name: "My seat" }),
          params: { name: "seat", meshRef: null, source: "manual", confidence: null, hidden: true, materialId: "oak" },
        },
      },
    ]);
    const { job } = (await (await split()).json()) as { job: { id: string } };
    await run(sent[0]);
    await poll(job.id);
    await poll(job.id);
    const parts = partsOf(await getScene(user, scene.id));
    expect(parts).toHaveLength(3);
    const seat = parts.find((p) => p.id === "seat-part")!;
    expect(seat.params).toEqual({ name: "seat", meshRef: "node:1", source: "automatic", confidence: null, hidden: true, materialId: "oak", sourceNodeIndex: 1, sourcePath: "/chair/seat" });
    expect(seat.name).toBe("My seat");
  });

  it("segments a Tripo-generated model by its task id, without uploading it", async () => {
    configure();
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, kind, status, prompt, provider, provider_job_id, r2_key, scene_id, object_id) VALUES ('job-src', ?, 'object', 'succeeded', 'chair', 'tripo', 'gen-7', ?, ?, 'chair')",
    )
      .bind(user.id, ASSET(), scene.id)
      .run();
    await split();
    await run(sent.at(-1)!);
    expect(tripo.map((t) => t.path)).toEqual(["/v3/mesh/segment"]);
    expect((tripo[0].body as { input: string }).input).toBe("gen-7");
  });

  it("fails the job on a provider failure and leaves the scene alone; retry makes a new row", async () => {
    configure();
    segmentStatus = "failed";
    const { job } = (await (await split()).json()) as { job: { id: string } };
    await run(sent[0]);
    await poll(job.id);
    await poll(job.id);
    expect(await row(job.id)).toMatchObject({ status: "failed" });
    expect(partsOf(await getScene(user, scene.id))).toHaveLength(0);
    const retry = await requestAs(user, `/api/jobs/${job.id}/retry`, { method: "POST" });
    expect(retry.status).toBe(202);
    expect(sent).toHaveLength(2);
    const jobs = (await (await requestAs(user, `/api/scenes/${scene.id}/objects/chair/split/jobs`)).json()) as { jobs: { status: string }[] };
    expect(jobs.jobs.map((j) => j.status)).toEqual(["queued"]);
  });

  it("does not write a malformed segmented file into the scene", async () => {
    configure();
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://cdn.test/seg.glb") return new Response("not a glb", { headers: { "Content-Length": "9" } });
      if (url.endsWith("/v3/files")) return Response.json({ code: 0, data: { file_token: "ft-1" } });
      if (url.endsWith("/v3/models/import")) return Response.json({ code: 0, data: { task_id: "imp-1" } });
      if (url.endsWith("/v3/mesh/segment")) return Response.json({ code: 0, data: { task_id: "seg-1" } });
      return Response.json({ code: 0, data: { task_id: "x", status: "success", output: { model_url: "https://cdn.test/seg.glb" } } });
    });
    const { job } = (await (await split()).json()) as { job: { id: string } };
    await run(sent[0]);
    await poll(job.id);
    await poll(job.id);
    expect(await row(job.id)).toMatchObject({ status: "failed" });
    const after = await getScene(user, scene.id);
    expect(after.objects.find((o) => o.id === "chair")!.asset).toBe(ASSET());
    expect(partsOf(after)).toHaveLength(0);
  });

  it("cancels a running split: the poller stops and nothing is written", async () => {
    configure();
    const { job } = (await (await split()).json()) as { job: { id: string } };
    await run(sent[0]);
    const cancel = await requestAs(user, `/api/scenes/${scene.id}/objects/chair/split/${job.id}/cancel`, { method: "POST" });
    expect(cancel.status).toBe(200);
    expect(await row(job.id)).toMatchObject({ status: "failed", error: "Cancelled" });
    await poll(job.id);
    expect(partsOf(await getScene(user, scene.id))).toHaveLength(0);
    expect((await requestAs(user, `/api/scenes/${scene.id}/objects/chair/split/${job.id}/cancel`, { method: "POST" })).status).toBe(409);
    expect((await requestAs(other, `/api/scenes/${scene.id}/objects/chair/split/${job.id}/cancel`, { method: "POST" })).status).toBe(404);
  });

  it("stops before a paid next stage when the object's model changed while the split ran", async () => {
    configure();
    const { job } = (await (await split()).json()) as { job: { id: string } };
    await run(sent[0]);
    const submitted=tripo.length;
    await env.BUCKET.put(`users/${user.id}/models/other.glb`, makeGlb(CHAIR));
    await edit(user, scene.id, [{ type: "set asset", id: "chair", asset: `users/${user.id}/models/other.glb` }]);
    await poll(job.id);
    await poll(job.id);
    expect(await row(job.id)).toMatchObject({ status: "failed", error: expect.stringMatching(/replaced/) });
    expect(tripo).toHaveLength(submitted);
    const after = await getScene(user, scene.id);
    expect(after.objects.find((o) => o.id === "chair")!.asset).toBe(`users/${user.id}/models/other.glb`);
    expect(partsOf(after)).toHaveLength(0);
  });
});

it("concurrent split submissions share one job and queue message", async()=>{
  configure();
  const responses=await Promise.all(Array.from({length:4},()=>split()));
  const jobs=await Promise.all(responses.map(async response=>{expect([200,202]).toContain(response.status);return (await response.json() as {job:{id:string}}).job.id;}));
  expect(new Set(jobs).size).toBe(1);expect(sent).toHaveLength(1);
});

it("rejects malformed external GLB before inserting or calling a provider",async()=>{
  configure();await env.BUCKET.put(ASSET(),new TextEncoder().encode("not glb"));
  expect((await split()).status).toBe(400);expect(sent).toHaveLength(0);expect(tripo).toHaveLength(0);
});
it.each(invalidCases)("refuses external geometry before enqueue: $name", async ({ glbBase64 }) => {
  configure();
  const bytes = Uint8Array.from(atob(glbBase64), c => c.charCodeAt(0));
  await env.BUCKET.put(ASSET(), bytes);
  const before = await getScene(user, scene.id);
  expect((await split()).status).toBe(400);
  expect(sent).toHaveLength(0);
  expect(tripo).toHaveLength(0);
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())!.n).toBe(0);
  expect(await getScene(user, scene.id)).toEqual(before);
});
it("rejects an external GLB with no mesh before enqueue", async () => {
  configure();
  await env.BUCKET.put(ASSET(), makeGlb([]));
  expect((await split()).status).toBe(400);
  expect(sent).toHaveLength(0);
  expect(tripo).toHaveLength(0);
});

it("refuses an oversized source without reading its body or starting a job", async () => {
  configure();
  const read = vi.fn(async () => { throw new Error("Oversized body must not be read"); });
  vi.spyOn(env.BUCKET, "get").mockResolvedValue({ size: 50 * 1024 * 1024 + 1, arrayBuffer: read } as never);
  expect((await split()).status).toBe(413);
  expect(read).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  expect(tripo).toHaveLength(0);
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())!.n).toBe(0);
});

it("fits nested-object parts to the latest pose when transforms change during a run", async () => {
  configure();
  await edit(user, scene.id, [
    { type: "add", object: primitive("box", "assembly", { position: { x: 2, y: 0.6, z: 0 }, size: { width: 1, height: 1.2, depth: 1 } }) },
    { type: "reparent", id: "chair", parentId: "assembly" },
  ]);
  const { job } = await (await split()).json() as { job: { id: string } };
  await run(sent[0]);
  expect((await edit(user, scene.id, [
    { type: "move", id: "chair", position: { x: -3, y: 1, z: 0 } },
    { type: "resize", id: "chair", size: { width: 2, height: 2, depth: 2 } },
    { type: "rotate", id: "chair", rotation: { x: 0, y: 90, z: 0 } },
  ])).status).toBe(200);
  await poll(job.id);
  await poll(job.id);
  expect(await row(job.id)).toMatchObject({ status: "succeeded" });
  const after = await getScene(user, scene.id);
  expect(after.objects.find(o => o.id === "chair")).toMatchObject({ parentId: "assembly", position: { x: -3, y: 1, z: 0 }, rotation: { x: 0, y: 90, z: 0 }, size: { width: 2, height: 2, depth: 2 } });
  const parts = partsOf(after);
  expect(parts.map(p => p.position)).toEqual([{ x: -3, y: 0.75, z: 0 }, { x: -2.25, y: 1.4167, z: 0 }, { x: -3, y: 0.3333, z: 0 }]);
  expect(parts.every(p => p.parentId === "chair" && p.provenance === "visual only")).toBe(true);
  expect(after.objects.find(o => o.id === "assembly")?.provenance).toBe("exact");
});

it.each(invalidCases)("rejects the entire provider result without scene writes: $name", async ({ glbBase64 }) => {
  configure();
  const bytes = Uint8Array.from(atob(glbBase64), c => c.charCodeAt(0));
  const original = vi.mocked(globalThis.fetch).getMockImplementation()!;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://cdn.test/seg.glb") return new Response(bytes, { headers: { "Content-Length": String(bytes.length) } });
    return original(input, init);
  });
  const before = await getScene(user, scene.id);
  const { job } = await (await split()).json() as { job: { id: string } };
  await run(sent[0]);
  await poll(job.id);
  await poll(job.id);
  expect(await row(job.id)).toMatchObject({ status: "failed" });
  expect(await getScene(user, scene.id)).toEqual(before);
});
it("reimports expired Tripo source tasks from owned R2 instead of using an expired ID",async()=>{
  configure();await env.DB.prepare("INSERT INTO generation_jobs (id,user_id,kind,status,prompt,provider,provider_job_id,r2_key,scene_id,object_id,finished_at) VALUES ('expired-src',?,'object','succeeded','chair','tripo','expired-7',?,?,'chair','2000-01-01T00:00:00Z')").bind(user.id,ASSET(),scene.id).run();
  await split();await run(sent[0]);expect(tripo.map(call=>call.path)).toEqual(["/v3/files","/v3/models/import"]);
});

it.each([
  ["old", "2000-01-01T00:00:00Z"],
  ["invalid", "not-a-date"],
  ["future", "2100-01-01T00:00:00Z"],
])("does not extend task-ID eligibility with a recent local completion and %s creation time", async (_label, createdAt) => {
  configure();
  await env.DB.prepare(
    "INSERT INTO generation_jobs (id,user_id,kind,status,prompt,provider,provider_job_id,r2_key,scene_id,object_id,created_at,finished_at) VALUES ('delayed-src',?,'object','succeeded','chair','tripo','old-remote-task',?,?,'chair',?,CURRENT_TIMESTAMP)",
  ).bind(user.id, ASSET(), scene.id, createdAt).run();
  expect((await split()).status).toBe(202);
  await run(sent[0]);
  expect(tripo.map(call => call.path)).toEqual(["/v3/files", "/v3/models/import"]);
  expect(tripo.some(call => call.path === "/v3/mesh/segment")).toBe(false);
});

async function queuedRecentTripoSource() {
  configure();
  await env.DB.prepare("INSERT INTO generation_jobs (id,user_id,kind,status,prompt,provider,provider_job_id,r2_key,scene_id,object_id,finished_at) VALUES ('queued-src',?,'object','succeeded','chair','tripo','recent-remote-task',?,?,'chair',CURRENT_TIMESTAMP)")
    .bind(user.id, ASSET(), scene.id).run();
  const res = await split();
  expect(res.status).toBe(202);
  expect((sent[0] as Extract<GenerationMessage, { kind: "segmentation" }>).request.sourceTaskId).toBe("recent-remote-task");
  return (await res.json() as { job: { id: string } }).job;
}
async function ageSource() {
  await env.DB.prepare("UPDATE generation_jobs SET created_at = '2000-01-01T00:00:00Z', finished_at = CURRENT_TIMESTAMP WHERE id = 'queued-src'").run();
}
it("rechecks the source task when a queued delivery reaches dispatch", async () => {
  await queuedRecentTripoSource();
  await ageSource();
  await run(sent[0]);
  expect(tripo.map(call => call.path)).toEqual(["/v3/files", "/v3/models/import"]);
  expect((sent[0] as Extract<GenerationMessage, { kind: "segmentation" }>).request.sourceTaskId).toBe("recent-remote-task");
});
it("loads a retained explicit modelKey once when falling back from an old task", async () => {
  const job = await queuedRecentTripoSource();
  await env.DB.prepare("UPDATE generation_jobs SET request_json = json_set(request_json, '$.modelKey', ?) WHERE id = ?").bind(ASSET(), job.id).run();
  await ageSource();
  const reads = vi.spyOn(env.BUCKET, "get");
  await run({ ...sent[0], modelKey: ASSET() } as Extract<GenerationMessage, { kind: "segmentation" }>);
  expect(reads.mock.calls.filter(args => args[0] === ASSET())).toHaveLength(1);
  expect(tripo.map(call => call.path)).toEqual(["/v3/files", "/v3/models/import"]);
});
it("refuses a queued fallback whose explicit backup differs from its source asset", async () => {
  const job = await queuedRecentTripoSource();
  await ageSource();
  await env.BUCKET.put(`users/${user.id}/models/different.glb`, makeGlb(CHAIR));
  await run({ ...sent[0], modelKey: `users/${user.id}/models/different.glb` } as Extract<GenerationMessage, { kind: "segmentation" }>);
  expect(await row(job.id)).toMatchObject({ status: "failed" });
  expect(tripo).toHaveLength(0);
});
it("rechecks cached task IDs when a failed split is manually retried", async () => {
  const job = await queuedRecentTripoSource();
  segmentStatus = "failed";
  await run(sent[0]);
  await poll(job.id);
  expect(await row(job.id)).toMatchObject({ status: "failed" });
  await ageSource();
  tripo.length = 0;
  expect((await requestAs(user, `/api/jobs/${job.id}/retry`, { method: "POST" })).status).toBe(202);
  await run(sent.at(-1)!);
  expect(tripo.map(call => call.path)).toEqual(["/v3/files", "/v3/models/import"]);
});
it("fails before provider dispatch when an aged task has no owned backup", async () => {
  const job = await queuedRecentTripoSource();
  const before = await getScene(user, scene.id);
  await ageSource();
  await env.BUCKET.delete(ASSET());
  await run(sent[0]);
  expect(await row(job.id)).toMatchObject({ status: "failed" });
  expect(tripo).toHaveLength(0);
  expect(await getScene(user, scene.id)).toEqual(before);
});
it.each(invalidCases)("refuses invalid queued backup before upload: $name", async ({ glbBase64 }) => {
  const job = await queuedRecentTripoSource();
  const before = await getScene(user, scene.id);
  await ageSource();
  await env.BUCKET.put(ASSET(), Uint8Array.from(atob(glbBase64), c => c.charCodeAt(0)));
  await run(sent[0]);
  expect(await row(job.id)).toMatchObject({ status: "failed" });
  expect(tripo).toHaveLength(0);
  expect(await getScene(user, scene.id)).toEqual(before);
});

it("records settled provider credits separately from the product quote",async()=>{
  configure();const {job}=await(await split()).json() as {job:{id:string}};await run(sent[0]);await poll(job.id);await poll(job.id);
  const accounting=await env.BUCKET.get(`users/${user.id}/models/${job.id}.accounting.json`);
  expect(await accounting!.json()).toMatchObject({providerCredits:40,amount:"0.40",currency:"USD"});
  expect((await row(job.id))!.cost_credits).toBe(3); // Explicit fixture product quote, not a production price.
});

it("rejects a replaced model before dispatching segmentation to a provider",async()=>{
  configure();const {job}=await (await split()).json() as {job:{id:string}};
  const asset=`users/${user.id}/models/replaced-before-run.glb`;
  await env.BUCKET.put(asset,makeGlb(CHAIR));
  await edit(user,scene.id,[{type:"set asset",id:"chair",asset}]);
  await run(sent[0]);expect(tripo).toHaveLength(0);
  expect(await row(job.id)).toMatchObject({status:"failed",error:expect.stringMatching(/replaced/)});
  expect((await getScene(user,scene.id)).objects.find(o=>o.id==="chair")!.asset).toBe(asset);
});
