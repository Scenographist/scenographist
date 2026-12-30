// #12: a World job's artifact lifecycle, from the job row to the bytes a
// reopened world loads. Synthetic World API and CDN doubles, local R2 only.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { providerGlb, providerSpz } from "./fixtures/provider-assets";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { registerAdapter, worldlabsWorld } from "../services/adapters";
import { overrideProvider } from "../services/providers";
import { handleGenerationBatch, type GenerationMessage } from "../queue";
import { blockoutLayout, layoutPrompt } from "../services/worldLayout";
import { defaultWorldParams } from "../../shared/world";
import type { Scene, SceneObject } from "../../shared/scene";
import type { GenerationJob } from "../../shared/dress";

let user: TestUser, scene: Scene, sent: GenerationMessage[], worldApi: { url: string; body: unknown }[];
let operation: Record<string, unknown> = {};
/** CDN paths that answer with a cut-off body (Content-Length larger than the bytes sent). */
let truncated: Set<string>;
const restore: (() => unknown)[] = [];

const done = (mesh: Record<string, string> | undefined) => ({
  operation_id: "op-1",
  done: true,
  response: {
    world_id: "w-1",
    assets: {
      splats: {
        spz_urls: { "500k": "https://cdn.test/w.500k.spz", full_res: "https://cdn.test/w.spz" },
        semantics_metadata: { metric_scale_factor: 1.25, ground_plane_offset: -0.3 },
      },
      ...(mesh ? { mesh } : {}),
    },
  },
});
const allOutputs = { collider_mesh_url: "https://cdn.test/collider.glb", full_res_mesh_url: "https://cdn.test/mesh.glb" };

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("lifecycle@example.test");
  scene = await createScene(user, { title: "Terrace" });
  await edit(user, scene.id, [
    { type: "add", object: primitive("platform", "terrace", { name: "Terrace deck", position: { x: 0, y: 0.5, z: 2 }, size: { width: 8, depth: 4, height: 1 } }) },
  ]);
  scene = await getScene(user, scene.id);
  sent = [];
  worldApi = [];
  truncated = new Set();
  operation = done(allOutputs);
  restore.push(overrideProvider("worldlabs", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "World Labs World API" }));
  (env as { WORLDLABS_API_KEY?: string }).WORLDLABS_API_KEY = "wlt-test";
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://api.worldlabs.ai/")) {
      worldApi.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith("worlds:generate")) return Response.json({ operation_id: "op-1", done: false });
      return Response.json(operation);
    }
    if (url.startsWith("https://cdn.test/")) {
      const bytes = url.endsWith(".spz") ? providerSpz() : providerGlb();
      const path = new URL(url).pathname;
      if (truncated.has(path))
        return new Response(bytes.slice(0, 8), { headers: { "Content-Length": String(bytes.length) } });
      return new Response(bytes, { headers: { "Content-Length": String(bytes.length) } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  delete (env as { WORLDLABS_API_KEY?: string }).WORLDLABS_API_KEY;
});

const create = (body: Record<string, unknown> = {}) =>
  requestAs(user, `/api/scenes/${scene.id}/worlds`, json("POST", { source: "text", prompt: "a city at dusk", quality: "draft", ...body }));
const rowOf = async (id: string) =>
  (await env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ?").bind(id).first<Record<string, unknown>>())!;
const rowCount = async () =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())!.n;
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
const stored = async (prefix: string) => (await env.BUCKET.list({ prefix })).objects.map((o) => o.key).sort();
const bytes = async (res: Response) => [...new Uint8Array(await res.arrayBuffer())];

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

describe("a World the release before #943 left held after it succeeded", () => {
  const start = async (deliver: boolean) => {
    const { job, world } = (await (await create()).json()) as { job: GenerationJob; world: SceneObject };
    await run(sent[0]);
    const undo = deliver ? () => {} : registerAdapter({ ...worldlabsWorld, finish: async () => {} });
    const state = await heldByEarlierRelease(job.id, () => complete(job.id));
    undo();
    expect((await rowOf(job.id)).status).toBe("succeeded");
    return { job, world, state, row: await rowOf(job.id), prefix: `users/${user.id}/worlds/${world.id}/${job.id}/` };
  };

  it("is put in the scene from its stored files, and the job stays succeeded", async () => {
    const { job, state, row, prefix } = await start(false), calls = worldApi.length;
    expect(worldOf(await getScene(user, scene.id)).params.state).toBe("queued");
    await complete(job.id);
    expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({
      state: "succeeded", error: null, splatKey: `${prefix}splat.spz`, splatFormat: "spz", colliderKey: `${prefix}collider.glb`, meshKey: `${prefix}mesh.glb`,
      byteSize: providerSpz().length, providerGroundOffset: null,
    });
    expect([await rowOf(job.id), await state(), worldApi.length]).toEqual([row, { job: undefined, alarm: null }, calls]);
  });

  it("keeps the placement a person set while it was held", async () => {
    const { job, world } = await start(false);
    const placement = { metricScale: 2, groundOffset: 0.5, flipY: false, yaw: 90 };
    const node = worldOf(await getScene(user, scene.id));
    expect((await edit(user, scene.id, [{ type: "set params", id: world.id, params: { ...node.params, ...placement } }])).status).toBe(200);
    await complete(job.id);
    expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({ state: "succeeded", providerGroundOffset: null, ...placement });
  });

  it("is left as the person changed it when it had already arrived", async () => {
    const { job, world, state, row } = await start(true);
    const node = worldOf(await getScene(user, scene.id));
    expect((await edit(user, scene.id, [{ type: "set params", id: world.id, params: { ...node.params, groundOffset: 0.5, exposure: 1 } }])).status).toBe(200);
    const before = await getScene(user, scene.id);
    await complete(job.id);
    expect(await getScene(user, scene.id)).toEqual(before);
    expect([await rowOf(job.id), await state()]).toEqual([row, { job: undefined, alarm: null }]);
  });

  it("leaves a newer World request alone", async () => {
    const { job, world, row } = await start(false);
    expect((await create({ worldId: world.id, prompt: "a harbour" })).status).toBe(202);
    const before = await getScene(user, scene.id);
    await complete(job.id);
    expect([await getScene(user, scene.id), await rowOf(job.id)]).toEqual([before, row]);
  });

  it("stays succeeded and says so in the scene when it cannot be put there", async () => {
    const { job, state, row, prefix } = await start(false);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await env.BUCKET.delete(`${prefix}splat.spz`);
    for (let i = 0; i < 4; i++) await complete(job.id);
    expect(worldOf(await getScene(user, scene.id)).params.state).toBe("queued");
    expect((await state()).alarm).not.toBeNull();
    await complete(job.id);
    expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({ state: "failed", error: "This was made, but it could not be put in the scene." });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("succeeded, but its result is not in the scene"));
    expect([await rowOf(job.id), await state()]).toEqual([
      { ...row, error: "This was made, but it could not be put in the scene.", updated_at: expect.any(String) },
      { job: expect.objectContaining({ jobId: job.id }), alarm: null },
    ]);
  });
});

describe("World job lifecycle (#12)", () => {
  it("reports a splat-only result as ready without a collider or mesh, and a reopened world loads exactly the stored splat", async () => {
    operation = done(undefined);
    const { job, world } = (await (await create()).json()) as { job: GenerationJob; world: SceneObject };
    await run(sent[0]);
    await complete(job.id);
    const prefix = `users/${user.id}/worlds/${world.id}/${job.id}/`;
    const row = await rowOf(job.id);
    expect(row).toMatchObject({ status: "succeeded", r2_key: `${prefix}splat.spz`, cost_credits: 13 });
    expect(JSON.parse(String(row.output_keys))).toEqual([`${prefix}splat.spz`]);
    expect(await stored(prefix)).toEqual([`${prefix}splat.spz`]);

    // Reopen: a fresh read of the saved scene, then the keys it names.
    const node = worldOf(await getScene(user, scene.id));
    expect(node.provenance).toBe("visual only");
    expect(node.params).toMatchObject({
      state: "succeeded",
      error: null,
      splatKey: `${prefix}splat.spz`,
      colliderKey: null,
      meshKey: null,
      byteSize: providerSpz().length,
      metricScale: 1.25,
      groundOffset: -0.3,
      providerGroundOffset: -0.3,
      flipY: true,
    });
    const whole = await requestAs(user, `/api/assets/${node.params.splatKey}`);
    expect(whole.status).toBe(200);
    expect(await bytes(whole)).toEqual([...providerSpz()]);
    const ranged = await requestAs(user, `/api/assets/${node.params.splatKey}`, { headers: { Range: "bytes=0-3" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("Content-Range")).toBe(`bytes 0-3/${providerSpz().length}`);
    expect(await bytes(ranged)).toEqual([...providerSpz().slice(0, 4)]);
  });

  it("serves every key of a full result byte-for-byte after reopening", async () => {
    const { job, world } = (await (await create()).json()) as { job: GenerationJob; world: SceneObject };
    await run(sent[0]);
    await complete(job.id);
    const prefix = `users/${user.id}/worlds/${world.id}/${job.id}/`;
    const node = worldOf(await getScene(user, scene.id));
    expect(JSON.parse(String((await rowOf(job.id)).output_keys))).toEqual([node.params.splatKey, node.params.colliderKey, node.params.meshKey]);
    expect(await stored(prefix)).toEqual([`${prefix}collider.glb`, `${prefix}mesh.glb`, `${prefix}splat.spz`]);
    expect(await bytes(await requestAs(user, `/api/assets/${node.params.splatKey}`))).toEqual([...providerSpz()]);
    for (const key of [node.params.colliderKey, node.params.meshKey])
      expect(await bytes(await requestAs(user, `/api/assets/${key}`))).toEqual([...providerGlb()]);
  });

  it("fails the whole job when an optional output is cut off, so no partial result is reported ready", async () => {
    truncated.add("/collider.glb");
    const { job, world } = (await (await create()).json()) as { job: GenerationJob; world: SceneObject };
    await run(sent[0]);
    await complete(job.id);
    const prefix = `users/${user.id}/worlds/${world.id}/${job.id}/`;
    const row = await rowOf(job.id);
    expect(row).toMatchObject({ status: "failed", error: "Could not store the generated files", output_keys: "[]", r2_key: null });
    const node = worldOf(await getScene(user, scene.id));
    expect(node.provenance).toBe("visual only");
    expect(node.params).toMatchObject({ state: "failed", error: "Could not store the generated files", splatKey: null, colliderKey: null, meshKey: null });
    // The cut-off collider was never kept, and the splat copied before it is
    // removed because no row or node names it (#547).
    expect(await stored(prefix)).toEqual([]);
    // A later alarm cannot revive it.
    await complete(job.id);
    expect((await rowOf(job.id)).status).toBe("failed");
  });

  it("settles a completion once: repeated alarms and a redelivered queue message change nothing", async () => {
    const { job } = (await (await create()).json()) as { job: GenerationJob };
    await run(sent[0]);
    await complete(job.id);
    const row = await rowOf(job.id);
    const saved = await getScene(user, scene.id);
    const calls = worldApi.length;
    expect(await complete(job.id)).toBe(false);
    await run(sent[0]);
    expect(worldApi.length).toBe(calls);
    expect(await rowOf(job.id)).toEqual(row);
    expect(await rowCount()).toBe(1);
    const after = await getScene(user, scene.id);
    expect(after.revision).toBe(saved.revision);
    expect(worldOf(after).params).toEqual(worldOf(saved).params);
  });

  it("retries a failed From-blockout job once at the same quote, resending the original layout, and only the retry's keys become ready", async () => {
    const original = layoutPrompt(blockoutLayout(scene), "a rooftop at dusk");
    expect(original).toContain("Terrace deck (platform) at 0, 0.5, 2; 8 × 4 × 1.");
    const { job, world } = (await (await create({ source: "blockout", prompt: "a rooftop at dusk", quality: "final" })).json()) as {
      job: GenerationJob;
      world: SceneObject;
    };
    expect((await rowOf(job.id)).cost_credits).toBe(124);
    await run(sent[0]);
    expect((worldApi[0].body as { world_prompt: { text_prompt: string } }).world_prompt.text_prompt).toBe(original);
    operation = { operation_id: "op-1", done: true, error: { message: "Provider overloaded" } };
    await complete(job.id);
    expect(worldOf(await getScene(user, scene.id)).params).toMatchObject({ state: "failed", error: "Provider overloaded", splatKey: null });

    // The box moves after the failure; the retry replays the recorded request.
    await edit(user, scene.id, [{ type: "move", id: "terrace", position: { x: 3, y: 0.5, z: 2 } }]);
    const retried = await requestAs(user, `/api/jobs/${job.id}/retry`, json("POST", {}));
    expect(retried.status).toBe(202);
    const next = (await retried.json()) as GenerationJob;
    expect((await requestAs(user, `/api/jobs/${job.id}/retry`, json("POST", {}))).status).toBe(409);
    expect(await rowCount()).toBe(2);
    const old = await rowOf(job.id);
    expect(old).toMatchObject({ status: "failed", superseded_by: next.id, output_keys: "[]" });
    const fresh = await rowOf(next.id);
    expect(fresh).toMatchObject({ status: "queued", retry_of: job.id, quality: "final", cost_credits: old.cost_credits, object_id: world.id });
    expect(JSON.parse(String(fresh.request_json))).toEqual(JSON.parse(String(old.request_json)));

    operation = done(allOutputs);
    await run(sent[1]);
    const generates = worldApi.filter((c) => c.url.endsWith("worlds:generate"));
    expect(generates).toHaveLength(2);
    expect((generates[1].body as { world_prompt: { text_prompt: string } }).world_prompt.text_prompt).toBe(original);
    await complete(next.id);
    const prefix = `users/${user.id}/worlds/${world.id}/${next.id}/`;
    expect(await rowOf(next.id)).toMatchObject({ status: "succeeded", r2_key: `${prefix}splat.spz` });
    const node = worldOf(await getScene(user, scene.id));
    expect(node.provenance).toBe("visual only");
    expect(node.params).toMatchObject({
      state: "succeeded",
      error: null,
      quality: "final",
      splatKey: `${prefix}splat.spz`,
      colliderKey: `${prefix}collider.glb`,
      meshKey: `${prefix}mesh.glb`,
    });
    expect(await stored(`users/${user.id}/worlds/${world.id}/${job.id}/`)).toEqual([]);
  });
});
