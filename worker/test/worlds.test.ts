import { env, runDurableObjectAlarm } from "cloudflare:test";
import { drawingDocument, withDrawing } from "../../shared/drawing/document";
import { providerGlb, providerSpz } from "./fixtures/provider-assets";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pricePictures } from "./fixtures/picture-prices";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { updateWorldNode } from "../services/adapters";
import { overrideProvider } from "../services/providers";
import { handleGenerationBatch, type GenerationMessage } from "../queue";
import { priceFor } from "../services/pricing";
import { blockoutLayout, layoutPrompt } from "../services/worldLayout";
import { pickSplat } from "../services/worldlabs";
import { defaultWorldParams, MAX_SPLAT_BYTES, worldLoad, PHONE_POINT_BUDGET } from "../../shared/world";
import type { Scene, SceneObject } from "../../shared/scene";
import type { GenerationJob } from "../../shared/dress";

let user: TestUser, other: TestUser, scene: Scene, sent: GenerationMessage[], worldApi: { body: unknown }[];
const restore: (() => unknown)[] = [];
let operation: Record<string, unknown> = {};

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("world@example.test");
  other = await registerUser("other@example.test");
  scene = await createScene(user, { title: "Skyline terrace lounge" });
  await edit(user, scene.id, [
    { type: "add", object: primitive("platform", "terrace", { name: "Terrace deck", position: { x: 0, y: 0.5, z: 2 }, size: { width: 8, depth: 4, height: 1 } }) },
    { type: "add", object: primitive("figure", "figure", { position: { x: 5, y: 0.875, z: 5 } }) },
  ]);
  scene = await getScene(user, scene.id);
  sent = [];
  worldApi = [];
  operation = {
    operation_id: "op-1",
    done: true,
    response: {
      world_id: "w-1",
      assets: {
        splats: { spz_urls: { "100k": "https://cdn.test/w.100k.spz", "500k": "https://cdn.test/w.500k.spz", full_res: "https://cdn.test/w.spz" } },
        mesh: { collider_mesh_url: "https://cdn.test/collider.glb", full_res_mesh_url: "https://cdn.test/mesh.glb" },
        thumbnail_url: "https://cdn.test/thumb.png",
      },
    },
  };
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://api.worldlabs.ai/")) {
      worldApi.push({ body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith("worlds:generate")) return Response.json({ operation_id: "op-1", done: false });
      return Response.json(operation);
    }
    if (url.startsWith("https://cdn.test/")){
      const bytes=url.endsWith(".spz")?providerSpz():providerGlb();
      return new Response(bytes,{headers:{"Content-Length":String(bytes.length)}});
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  delete (env as { WORLDLABS_API_KEY?: string }).WORLDLABS_API_KEY;
  delete (env as { MESHY_API_KEY?: string }).MESHY_API_KEY;
});

function configure() {
  restore.push(overrideProvider("worldlabs", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "World Labs World API" }));
  (env as { WORLDLABS_API_KEY?: string }).WORLDLABS_API_KEY = "wlt-test";
}
const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
const create = (body: Record<string, unknown>, as = user) =>
  requestAs(as, `/api/scenes/${scene.id}/worlds`, json("POST", { source: "text", prompt: "a city at dusk", quality: "draft", ...body }));
const jobRows = async () =>
  (await env.DB.prepare("SELECT * FROM generation_jobs ORDER BY created_at").all<Record<string, unknown>>()).results;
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
const complete = (jobId: string) => runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId)));
const worldOf = (s: Scene) => s.objects.find((o) => o.kind === "world") as SceneObject & { params: ReturnType<typeof defaultWorldParams> };

describe("world routes", () => {
  it("401 without a session, 404 for another user's scene, 400 for unknown fields or source", async () => {
    expect((await request(`/api/scenes/${scene.id}/worlds`, json("POST", { source: "text", prompt: "x", quality: "draft" }))).status).toBe(401);
    expect((await request(`/api/scenes/${scene.id}/worlds/estimate`)).status).toBe(401);
    expect((await request(`/api/worlds/scans/upload?filename=a.spz`, { method: "PUT", body: "x" })).status).toBe(401);
    expect((await create({}, other)).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}/worlds/estimate`)).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}/worlds/scans`, json("POST", { key: `users/${other.id}/worlds/scans/a.spz` }))).status).toBe(404);
    expect((await create({ colour: "red" })).status).toBe(400);
    expect((await create({ source: "video" })).status).toBe(400);
    expect((await create({ source: "scan" })).status).toBe(400);
    expect((await create({ source: "image" })).status).toBe(400);
  });

  it("returns 503 'not configured' without the World API key, whether or not MESHY_API_KEY is set", async () => {
    (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = "meshy";
    restore.push(overrideProvider("worldlabs", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "World Labs World API" }));
    for (const meshy of ["meshy", undefined]) {
      (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = meshy;
      const res = await create({});
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toMatch(/not configured/);
    }
    expect(await jobRows()).toHaveLength(0);
    expect(worldOf(await getScene(user, scene.id))).toBeUndefined();
  });

  it("refuses while the provider's register row is unconfirmed, even with the key", async () => {
    restore.push(overrideProvider("worldlabs", { termsStatus: "unconfirmed", checkedOn: "2026-12-04", doc: "World Labs World API" }));
    (env as { WORLDLABS_API_KEY?: string }).WORLDLABS_API_KEY = "wlt-test";
    const res = await create({});
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not cleared/);
    expect(await jobRows()).toHaveLength(0);
  });

  it("estimates Draft and Final from the price table, with no provider call", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/worlds/estimate`);
    const body = (await res.json()) as { draft: { credits: number; usd: number }; final: { credits: number; usd: number } };
    expect(body.draft.credits).toBe(priceFor("world", "worldlabs", "draft").credits);
    expect(body.final.credits).toBe(priceFor("world", "worldlabs", "final").credits);
    expect(body.final.usd).toBe(2.48);
    expect(worldApi).toHaveLength(0);
  });
});

describe("generation", () => {
  it.each([true,false])("keeps a newer world request when an older result succeeds=%s",async(success)=>{
    configure();
    const first=await (await create({})).json() as {job:GenerationJob;world:SceneObject};
    await run(sent[0]);
    await create({worldId:first.world.id,prompt:"A newer request"});
    if(!success)operation={operation_id:"op-1",done:true,error:{message:"Old failure"}};
    await complete(first.job.id);
    const current=worldOf(await getScene(user,scene.id));
    expect(current.params).toMatchObject({state:"queued",prompt:"A newer request",error:null,splatKey:null});
  });
  it("creates one job of kind world, then stores splat, collider and mesh and writes the node", async () => {
    configure();
    const res = await create({});
    expect(res.status).toBe(202);
    const { job, world } = (await res.json()) as { job: GenerationJob; world: SceneObject };
    expect(world).toMatchObject({ kind: "world", group: "world", provenance: "visual only" });
    let rows = await jobRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "world", provider: "worldlabs", scene_id: scene.id, object_id: world.id, quality: "draft", cost_credits: 13, status: "queued" });
    expect(sent).toHaveLength(1);
    expect(worldApi).toHaveLength(0);

    await run(sent[0]);
    expect(worldApi[0].body).toMatchObject({ world_prompt: { type: "text", text_prompt: "a city at dusk" }, model: "marble-1.0-draft" });
    expect((await jobRows())[0].status).toBe("running");
    await complete(job.id);
    rows = await jobRows();
    expect(rows[0].status).toBe("succeeded");
    const prefix = `users/${user.id}/worlds/${world.id}/${job.id}/`;
    expect(JSON.parse(String(rows[0].output_keys))).toEqual([`${prefix}splat.spz`, `${prefix}collider.glb`, `${prefix}mesh.glb`]);
    expect(rows[0].r2_key).toBe(`${prefix}splat.spz`);
    const node = worldOf(await getScene(user, scene.id));
    expect(node.params).toMatchObject({
      state: "succeeded",
      splatKey: `${prefix}splat.spz`,
      splatFormat: "spz",
      colliderKey: `${prefix}collider.glb`,
      meshKey: `${prefix}mesh.glb`,
      pointCount: 1, // Stored bytes win over the provider's advertised 500k tier.
      byteSize: providerSpz().length,
    });
    expect(node.status).toBe("draft");
    expect(node.provenance).toBe("visual only");
    // Job states are read from the rows.
    const listed = (await (await requestAs(user, `/api/scenes/${scene.id}/jobs`)).json()) as { jobs: GenerationJob[] };
    expect(listed.jobs.map((j) => [j.kind, j.status])).toEqual([["world", "succeeded"]]);
  });

  it("stores the provider's reason on failure, and retry creates a new row", async () => {
    configure();
    const { job } = (await (await create({})).json()) as { job: GenerationJob };
    operation = { operation_id: "op-1", done: true, error: { message: "Prompt was flagged by the safety filter" } };
    await run(sent[0]);
    await complete(job.id);
    const failed = (await jobRows())[0];
    expect(failed).toMatchObject({ status: "failed", error: "Prompt was flagged by the safety filter" });
    expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({ state: "failed", error: "Prompt was flagged by the safety filter" });
    const retried = await requestAs(user, `/api/jobs/${job.id}/retry`, json("POST", {}));
    expect(retried.status).toBe(202);
    expect(await jobRows()).toHaveLength(2);
    expect((await jobRows()).find((r) => r.id === job.id)!.superseded_by).toBe(((await retried.json()) as GenerationJob).id);
  });

  it("From blockout sends the scene's current object boxes as the layout", async () => {
    configure();
    await edit(user, scene.id, [{ type: "move", id: "terrace", position: { x: 1, y: 0.5, z: 2 } }]);
    const res = await create({ source: "blockout", prompt: "a rooftop at dusk" });
    expect(res.status).toBe(202);
    await run(sent[0]);
    const prompt = (worldApi[0].body as { world_prompt: { text_prompt: string } }).world_prompt.text_prompt;
    expect(prompt).toContain("a rooftop at dusk");
    expect(prompt).toContain("Terrace deck (platform) at 1, 0.5, 2; 8 × 4 × 1.");
    expect(prompt).not.toContain("figure");
  });

  it("sends an image or panorama as inline base64 with is_pano", async () => {
    configure();
    restore.push(pricePictures());
    const key = `users/${user.id}/ref/pano.jpg`;
    await env.BUCKET.put(key, new Uint8Array([0xff, 0xd8, 0xff]), { httpMetadata: { contentType: "image/jpeg" } });
    expect((await create({ source: "panorama", prompt: undefined, referenceKey: key })).status).toBe(202);
    await run(sent[0]);
    expect(worldApi[0].body).toMatchObject({
      world_prompt: { type: "image", is_pano: true, image_prompt: { source: "data_base64", extension: "jpg" } },
    });
    expect((await create({ source: "image", referenceKey: `users/${other.id}/x.jpg` })).status).toBe(400);
  });

  it("sends a drawing as its picture, without its strokes, and sends nothing when they cannot be taken out (#1231)", async () => {
    configure();
    restore.push(pricePictures());
    const key = `users/${user.id}/ref/sketch.png`, drawn = withDrawing(PIXEL, drawingDocument([], null))!;
    await env.BUCKET.put(key, drawn, { httpMetadata: { contentType: "image/png" } });
    expect((await create({ source: "image", referenceKey: key })).status).toBe(202);
    await run(sent[0]);
    expect(worldApi[0].body).toMatchObject({ world_prompt: { image_prompt: { data_base64: btoa(String.fromCharCode(...PIXEL)) } } });
    await env.BUCKET.put(key, drawn.slice(0, -12), { httpMetadata: { contentType: "image/png" } });
    expect((await create({ source: "image", referenceKey: key })).status).toBe(202);
    const calls = worldApi.length;
    await run(sent[1]);
    expect(worldApi).toHaveLength(calls);
  });
});

describe("worlds in the scene", () => {
  it("a world added by a client op comes back 'visual only' and needs no bounds or overlap room", async () => {
    const res = await edit(user, scene.id, [
      {
        type: "add",
        object: {
          ...primitive("platform", "city"),
          kind: "world",
          group: "world",
          params: defaultWorldParams(),
          position: { x: 0, y: 50, z: 0 },
          size: { width: 400, depth: 400, height: 100 },
        },
      },
    ]);
    expect(res.status).toBe(200);
    expect(worldOf(await getScene(user, scene.id)).provenance).toBe("visual only");
    // Another user's file keys cannot be pointed at.
    const node = worldOf(await getScene(user, scene.id));
    const stolen = await edit(user, scene.id, [{ type: "set params", id: node.id, params: { ...node.params, splatKey: `users/${other.id}/w.spz` } }]);
    expect(stolen.status).toBe(400);
  });
});

describe("scan upload", () => {
  const put = (filename: string, body: BodyInit, headers: Record<string, string> = {}) =>
    requestAs(user, `/api/worlds/scans/upload?filename=${filename}`, { method: "PUT", body, headers });

  it("streams a splat to R2, registers it with capture date and location, and serves ranges", async () => {
    const bytes = new Uint8Array(1024).map((_, i) => i % 256);
    const res = await put("lounge.splat", bytes, { "Content-Length": "1024" });
    expect(res.status).toBe(201);
    const { key, size } = (await res.json()) as { key: string; size: number };
    expect(key).toMatch(new RegExp(`^users/${user.id}/worlds/scans/.+\\.splat$`));
    expect(size).toBe(1024);
    const scan = await requestAs(user, `/api/scenes/${scene.id}/worlds/scans`, json("POST", { key, name: "Terrace scan", capturedAt: "2026-11-30", location: "Rooftop, Lisbon" }));
    expect(scan.status).toBe(201);
    const node = (await scan.json()) as SceneObject;
    expect(node).toMatchObject({ name: "Terrace scan", provenance: "visual only" });
    expect(node.params).toMatchObject({ source: "scan", state: "succeeded", splatKey: key, byteSize: 1024, capturedAt: "2026-11-30", location: "Rooftop, Lisbon" });
    expect(await jobRows()).toHaveLength(0);

    const ranged = await requestAs(user, `/api/assets/${key}`, { headers: { Range: "bytes=10-19" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("Content-Range")).toBe("bytes 10-19/1024");
    expect([...new Uint8Array(await ranged.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect((await requestAs(other, `/api/assets/${key}`)).status).toBe(403);
    expect((await requestAs(user, `/api/scenes/${scene.id}/worlds/scans`, json("POST", { key: `users/${user.id}/models/x.spz` }))).status).toBe(400);
  });

  it("refuses a file above the recorded limit with the limit in the message", async () => {
    const res = await put("big.ply", "x", { "Content-Length": String(MAX_SPLAT_BYTES + 1) });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe("Splat files can be at most 100 MB");
    expect((await put("notes.txt", "x", { "Content-Length": "1" })).status).toBe(400);
  });
});

describe("pure world modules", () => {
  it("lays out visible boxes in metres, without figures, openings or worlds", () => {
    const layout = blockoutLayout(scene);
    expect(layout.boxes).toEqual([
      { name: "Terrace deck", kind: "platform", position: { x: 0, y: 0.5, z: 2 }, size: { width: 8, depth: 4, height: 1 }, rotationY: 0 },
    ]);
    expect(layoutPrompt(layout, null, 200).length).toBeLessThanOrEqual(200);
  });

  it("picks the Draft tier and holds worlds to the point budgets", () => {
    expect(pickSplat({ full_res: "f", "500k": "m" }, "draft")).toMatchObject({ url: "m", pointCount: 500_000 });
    expect(pickSplat({ full_res: "f", "500k": "m" }, "final")).toMatchObject({ url: "f", pointCount: null });
    expect(worldLoad(500_000, "desktop", "draft").mode).toBe("full");
    expect(worldLoad(500_000, "phone", "draft").mode).toBe("reduced");
    expect(worldLoad(2_000_000, "phone", "final")).toMatchObject({ mode: "not-loaded", budget: PHONE_POINT_BUDGET });
    expect(worldLoad(PHONE_POINT_BUDGET * 2, "phone", "draft")).toMatchObject({ mode: "reduced", lodScale: 0.5 });
  });
});

it("does not submit a queued world after a newer request replaced it",async()=>{
  configure();const first=await (await create({})).json() as {job:GenerationJob;world:SceneObject};
  await create({worldId:first.world.id,prompt:"Only submit the current request"});
  await run(sent[0]);expect(worldApi).toHaveLength(0);
  expect((await jobRows()).find(row=>row.id===first.job.id)).toMatchObject({status:"failed",error:expect.stringMatching(/superseded/)});
  expect(worldOf(await getScene(user,scene.id)).params).toMatchObject({state:"queued",error:null,prompt:"Only submit the current request"});
});

it("applies the current tagged world when concurrent inserts commit in the opposite order", async () => {
  configure();
  const old = (await (await create({})).json()) as {
    job: GenerationJob;
    world: SceneObject;
  };
  const current = (await (
    await create({ worldId: old.world.id, prompt: "Current scene request" })
  ).json()) as { job: GenerationJob; world: SceneObject };
  // Model a creation that committed its scene tag first but inserted its D1
  // row last. Request identity, rather than row insertion order, is decisive.
  await env.DB.prepare(
    "UPDATE generation_jobs SET rowid = 1000000 WHERE id = ?",
  )
    .bind(old.job.id)
    .run();
  await run(sent[1]);
  await complete(current.job.id);
  expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({
    state: "succeeded",
    error: null,
    generationTag: current.world.params.generationTag,
    prompt: "Current scene request",
  });
  await run(sent[0]);
  expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({
    state: "succeeded",
    error: null,
    generationTag: current.world.params.generationTag,
  });
});
it("ignores an earlier creation failure after the scene acquired a newer generation tag", async () => {
  configure();
  const old = (await (await create({})).json()) as {
    job: GenerationJob;
    world: SceneObject;
  };
  const current = (await (
    await create({ worldId: old.world.id, prompt: "Keep the new request" })
  ).json()) as { job: GenerationJob; world: SceneObject };
  await updateWorldNode(env, user.id, scene.id, old.world.id, {
    generationTag: old.world.params.generationTag as string,
    state: "failed",
    error: "Earlier creation failed",
  });
  expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({
    state: "queued",
    error: null,
    generationTag: current.world.params.generationTag,
    prompt: "Keep the new request",
  });
});
it("retains the latest-job fallback for historical worlds without generation tags", async () => {
  configure();
  const old = (await (await create({})).json()) as {
    job: GenerationJob;
    world: SceneObject;
  };
  const current = (await (await create({ worldId: old.world.id, prompt: "Another city" })).json()) as {
    job: GenerationJob;
    world: SceneObject;
  };
  const node = worldOf(await getScene(user, scene.id));
  await edit(user, scene.id, [
    {
      type: "set params",
      id: node.id,
      params: { ...node.params, generationTag: null },
    },
  ]);
  for (const job of [old.job, current.job]) {
    const row = await env.DB.prepare(
      "SELECT request_json FROM generation_jobs WHERE id = ?",
    )
      .bind(job.id)
      .first<{ request_json: string }>();
    const stored = JSON.parse(row!.request_json);
    delete stored.request.generationTag;
    await env.DB.prepare(
      "UPDATE generation_jobs SET request_json = ? WHERE id = ?",
    )
      .bind(JSON.stringify(stored), job.id)
      .run();
  }
  await updateWorldNode(
    env,
    user.id,
    scene.id,
    node.id,
    { state: "failed", error: "Obsolete" },
    undefined,
    old.job.id,
  );
  expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({
    state: "queued",
    error: null,
    generationTag: null,
  });
  await updateWorldNode(
    env,
    user.id,
    scene.id,
    node.id,
    { state: "failed", error: "Current" },
    undefined,
    current.job.id,
  );
  expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({
    state: "failed",
    error: "Current",
    generationTag: null,
  });
});
