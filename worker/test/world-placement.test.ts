/**
 * World layer (#12): point counts read from stored splat headers, placement
 * from the World API's semantics_metadata, and the world runs route.
 */
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { providerGlb, providerSpz } from "./fixtures/provider-assets";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, getScene } from "./scene-fixtures";
import { overrideProvider } from "../services/providers";
import { handleGenerationBatch, type GenerationMessage } from "../queue";
import { plyPointCount, splatPointCount, spzPointCount, storedPointCount } from "../services/splatHeader";
import { defaultWorldParams, newWorldObject, worldFrame, worldParamsSchema } from "../../shared/world";
import type { Scene, SceneObject } from "../../shared/scene";
import type { GenerationJob } from "../../shared/dress";

/** An SPZ header: magic NGSP, version 2, numPoints, sh 0, fractional 12, flags 0, reserved. */
function spzHeader(points: number) {
  const raw = new Uint8Array(16 + 64);
  const view = new DataView(raw.buffer);
  view.setUint32(0, 0x5053474e, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, points, true);
  raw[12] = 0;
  raw[13] = 12;
  return raw;
}
async function gzip(bytes: Uint8Array) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const ply = (points: number) =>
  new TextEncoder().encode(
    `ply\nformat binary_little_endian 1.0\nelement vertex ${points}\nproperty float x\nproperty float y\nproperty float z\nproperty float opacity\nproperty float scale_0\nproperty float scale_1\nproperty float scale_2\nproperty float rot_0\nproperty float rot_1\nproperty float rot_2\nproperty float rot_3\nproperty float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\nend_header\n`,
  );

let user: TestUser, scene: Scene, sent: GenerationMessage[];
const restore: (() => unknown)[] = [];
let spzBody: Uint8Array;
let semantics: Record<string, unknown> | undefined;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("place@example.test");
  scene = await createScene(user, { title: "Skyline terrace lounge" });
  sent = [];
  semantics = { metric_scale_factor: 1.8, ground_plane_offset: -0.6 };
  spzBody = providerSpz(1_234_567);
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("worlds:generate")) return Response.json({ operation_id: "op-1", done: false });
    if (url.startsWith("https://api.worldlabs.ai/"))
      return Response.json({
        operation_id: "op-1",
        done: true,
        cost: { total_credits: 1580, line_items: [] },
        response: {
          world_id: "w-1",
          assets: {
            // Only the full-resolution tier: its point count comes from the file.
            splats: { spz_urls: { full_res: "https://cdn.test/w.spz" }, ...(semantics ? { semantics_metadata: semantics } : {}) },
            mesh: { collider_mesh_url: "https://cdn.test/collider.glb" },
          },
        },
      });
    if (url === "https://cdn.test/w.spz")
      return new Response(spzBody, { headers: { "Content-Length": String(spzBody.length) } });
    if (url.startsWith("https://cdn.test/")){
      const bytes=providerGlb();return new Response(bytes,{headers:{"Content-Length":String(bytes.length)}});
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
  restore.push(overrideProvider("worldlabs", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "World Labs World API" }));
  (env as { WORLDLABS_API_KEY?: string }).WORLDLABS_API_KEY = "wlt-test";
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  delete (env as { WORLDLABS_API_KEY?: string }).WORLDLABS_API_KEY;
});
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
async function generateFinal() {
  const res = await requestAs(user, `/api/scenes/${scene.id}/worlds`, json("POST", { source: "text", prompt: "a city at dusk", quality: "final" }));
  expect(res.status).toBe(202);
  const { job, world } = (await res.json()) as { job: GenerationJob; world: SceneObject };
  await run(sent[0]);
  await runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(job.id)));
  const node = (await getScene(user, scene.id)).objects.find((o) => o.id === world.id)!;
  return { job, node: node as SceneObject & { params: ReturnType<typeof defaultWorldParams> } };
}

it("reads point counts from PLY, SPZ (gzip or plain) and SPLAT headers", async () => {
  expect(plyPointCount(ply(42))).toBe(42);
  expect(plyPointCount(new TextEncoder().encode("not a ply"))).toBeNull();
  expect(await spzPointCount(await gzip(spzHeader(7)))).toBe(7);
  expect(await spzPointCount(spzHeader(9))).toBe(9);
  expect(await spzPointCount(new Uint8Array([1, 2, 3]))).toBeNull();
  expect(await splatPointCount(new Uint8Array(0), "splat", 32 * 10)).toBe(10);
  expect(await splatPointCount(new Uint8Array(0), "splat", 33)).toBeNull();
  expect(await splatPointCount(new Uint8Array(0), "ksplat", 100)).toBeNull();
  // Only the first bytes are read from R2.
  await env.BUCKET.put("users/u/worlds/scans/a.ply", new Uint8Array([...ply(5), ...new Uint8Array(200_000)]));
  expect(await storedPointCount(env, "users/u/worlds/scans/a.ply")).toBe(5);
  expect(await storedPointCount(env, "users/u/worlds/scans/missing.ply")).toBeNull();
});

it("stores the World API's metric scale and ground offset, and the file's point count for full resolution", async () => {
  const { job, node } = await generateFinal();
  expect(node.params).toMatchObject({
    state: "succeeded",
    splatFormat: "spz",
    pointCount: 1_234_567,
    metricScale: 1.8,
    groundOffset: -0.6,
    providerGroundOffset: -0.6,
    flipY: true,
  });
  expect(worldFrame(node.params)).toEqual({ scale: 1.8, groundOffset: -0.6, flipX: Math.PI, yaw: 0 });
  const accountingKey = `users/${user.id}/worlds/${node.id}/${job.id}/accounting.json`;
  const accounting = await env.BUCKET.get(accountingKey);
  expect(await accounting!.json()).toMatchObject({ providerCredits: 1580, unit: "World API credits" });
  const runs = (await (await requestAs(user, `/api/scenes/${scene.id}/worlds/${node.id}/jobs`)).json()) as GenerationJob[];
  expect(runs.map((r) => [r.id, r.kind, r.status])).toEqual([[job.id, "world", "succeeded"]]);
  const stranger = await registerUser("stranger@example.test");
  expect((await requestAs(stranger, `/api/scenes/${scene.id}/worlds/${node.id}/jobs`)).status).toBe(404);
});

it("ignores missing or absurd semantics instead of guessing", async () => {
  semantics = { metric_scale_factor: -3, ground_plane_offset: "x" };
  const { node } = await generateFinal();
  expect(node.params.metricScale).toBeNull();
  expect(node.params.groundOffset).toBeNull();
  expect(node.params.providerGroundOffset).toBeNull();
  expect(worldFrame(node.params)).toEqual({ scale: 1, groundOffset: 0, flipX: Math.PI, yaw: 0 });
});

it("counts a scan's points from its header over the client's number, and keeps flipY off when asked", async () => {
  const body = ply(321);
  const put = await requestAs(user, `/api/worlds/scans/upload?filename=lobby.ply`, {
    method: "PUT",
    body,
    headers: { "Content-Length": String(body.length) },
  });
  const { key } = (await put.json()) as { key: string };
  const res = await requestAs(user, `/api/scenes/${scene.id}/worlds/scans`, json("POST", { key, pointCount: 99, flipY: false }));
  expect(res.status).toBe(201);
  const node = (await res.json()) as SceneObject;
  expect(node.params).toMatchObject({ pointCount: 321, flipY: false });
  expect((await requestAs(user, `/api/scenes/${scene.id}/worlds/scans`, json("POST", { key, flipY: "yes" }))).status).toBe(400);
});

it("accepts a world stored before the placement fields, and the Outliner's added world", async () => {
  const legacy = newWorldObject("world-old", scene.bounds, "Old world", defaultWorldParams());
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops: [{ type: "add", object: legacy }] }));
  expect(res.status).toBe(200);
  const node = ((await res.json()) as Scene).objects.find((o) => o.id === "world-old")!;
  expect(node.provenance).toBe("visual only");
  expect(node.params).not.toHaveProperty("metricScale");
  expect(worldFrame(node.params as never)).toEqual({ scale: 1, groundOffset: 0, flipX: Math.PI, yaw: 0 });
});

it("loads a world saved before yaw with yaw 0 and its offset unchanged, and validates yaw (#162)", async () => {
  // Stored before #162: a ground offset, no yaw, no providerGroundOffset.
  const legacyParams = defaultWorldParams({ state: "succeeded", groundOffset: -0.42, metricScale: 1.5 });
  expect(worldParamsSchema.parse(legacyParams)).toEqual(legacyParams);
  const legacy = newWorldObject("world-legacy", scene.bounds, "Legacy", legacyParams);
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops: [{ type: "add", object: legacy }] }));
  expect(res.status).toBe(200);
  const node = (await getScene(user, scene.id)).objects.find((o) => o.id === "world-legacy")!;
  expect(node.params).not.toHaveProperty("yaw");
  expect(node.params).not.toHaveProperty("providerGroundOffset");
  expect(worldFrame(node.params as never)).toEqual({ scale: 1.5, groundOffset: -0.42, flipX: Math.PI, yaw: 0 });
  const revision = (await getScene(user, scene.id)).revision;
  for (const yaw of [400, -361, "90"]) {
    const bad = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: revision, ops: [{ type: "set params", id: node.id, params: { ...node.params, yaw } }] }));
    expect(bad.status).toBe(400);
  }
  const ok = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: revision, ops: [{ type: "set params", id: node.id, params: { ...node.params, yaw: 90 } }] }));
  expect(ok.status).toBe(200);
  expect(worldFrame((await getScene(user, scene.id)).objects.find((o) => o.id === node.id)!.params as never).yaw).toBeCloseTo(Math.PI / 2);
});

it("keeps the provider's ground offset through user edits, so Align ground restores it (#162)", async () => {
  semantics = { metric_scale_factor: 1, ground_plane_offset: -0.42 };
  const { node } = await generateFinal();
  expect(node.params).toMatchObject({ groundOffset: -0.42, providerGroundOffset: -0.42 });
  const edit = async (change: Record<string, unknown>) => {
    const current = await getScene(user, scene.id);
    const target = current.objects.find((o) => o.id === node.id)!;
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
      baseRevision: current.revision,
      ops: [{ type: "set params", id: node.id, params: { ...target.params, ...change } }],
    }));
    expect(res.status).toBe(200);
    return (await getScene(user, scene.id)).objects.find((o) => o.id === node.id)!.params as typeof node.params;
  };
  // The user edits the ground offset and also tries to overwrite the provider value.
  let params = await edit({ groundOffset: 0.3, providerGroundOffset: 5, yaw: 90 });
  expect(params).toMatchObject({ groundOffset: 0.3, providerGroundOffset: -0.42, yaw: 90 });
  params = await edit({ providerGroundOffset: null });
  expect(params.providerGroundOffset).toBe(-0.42);
  // Align ground: the client writes the stored provider value back.
  params = await edit({ groundOffset: params.providerGroundOffset });
  expect(params.groundOffset).toBe(-0.42);
  expect(worldFrame(params)).toEqual({ scale: 1, groundOffset: -0.42, flipX: Math.PI, yaw: Math.PI / 2 });
});

it("keeps the provider's ground offset through a scene replacement and a remove + add in one batch (#162)", async () => {
  semantics = { metric_scale_factor: 1, ground_plane_offset: -0.42 };
  const { node } = await generateFinal();
  const stored = async () =>
    (await getScene(user, scene.id)).objects.find((o) => o.id === node.id)!.params as typeof node.params;
  // PUT /api/scenes/:id (source "replace") may not write the provider value.
  let current = await getScene(user, scene.id);
  const objects = current.objects.map(({ provenance: _p, ...o }) =>
    o.id === node.id ? { ...o, params: { ...o.params, groundOffset: 0.3, providerGroundOffset: 7 } } : o,
  );
  const put = await requestAs(user, `/api/scenes/${scene.id}`, json("PUT", { baseRevision: current.revision, objects }));
  expect(put.status).toBe(200);
  expect(await stored()).toMatchObject({ groundOffset: 0.3, providerGroundOffset: -0.42 });
  // Nor may a remove + add of the same world id in one /ops batch.
  current = await getScene(user, scene.id);
  const world = current.objects.find((o) => o.id === node.id)!;
  const { provenance: _p, ...input } = world;
  const ops = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
    baseRevision: current.revision,
    ops: [{ type: "remove", id: node.id }, { type: "add", object: { ...input, params: { ...world.params, providerGroundOffset: 9 } } }],
  }));
  expect(ops.status).toBe(200);
  expect((await stored()).providerGroundOffset).toBe(-0.42);
  // A brand-new world added by the user gets no provider value.
  current = await getScene(user, scene.id);
  const fresh = newWorldObject("world-fresh", scene.bounds, "Fresh", { ...defaultWorldParams(), providerGroundOffset: 3 } as never);
  const add = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: current.revision, ops: [{ type: "add", object: fresh }] }));
  expect(add.status).toBe(200);
  expect((await getScene(user, scene.id)).objects.find((o) => o.id === "world-fresh")!.params).not.toHaveProperty("providerGroundOffset");
});

it("restores the provider's ground offset with a take restore (#162)", async () => {
  semantics = { metric_scale_factor: 1, ground_plane_offset: -0.42 };
  const { node } = await generateFinal();
  const saved = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", {}));
  expect(saved.status).toBe(201);
  const take = (await saved.json()) as { id: string };
  const current = await getScene(user, scene.id);
  const removed = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: current.revision, ops: [{ type: "remove", id: node.id }] }));
  expect(removed.status).toBe(200);
  expect((await requestAs(user, `/api/takes/${take.id}/restore`, json("POST", {}))).status).toBe(200);
  const back = (await getScene(user, scene.id)).objects.find((o) => o.id === node.id)!;
  expect(back.params).toMatchObject({ groundOffset: -0.42, providerGroundOffset: -0.42 });
});

it("drops the World API ground when a scan replaces a generated world (#162)", async () => {
  semantics = { metric_scale_factor: 1, ground_plane_offset: -0.42 };
  const { node } = await generateFinal();
  const body = ply(321);
  const put = await requestAs(user, `/api/worlds/scans/upload?filename=lobby.ply`, {
    method: "PUT",
    body,
    headers: { "Content-Length": String(body.length) },
  });
  const { key } = (await put.json()) as { key: string };
  const res = await requestAs(user, `/api/scenes/${scene.id}/worlds/scans`, json("POST", { key, worldId: node.id }));
  expect(res.status).toBe(201);
  const scan = (await getScene(user, scene.id)).objects.find((o) => o.id === node.id)!;
  expect(scan.params).toMatchObject({ source: "scan", providerGroundOffset: null });
});

it("restores a scan's user placement, yaw, flip and clip box exactly from a take, for both flip conventions (#12)", async () => {
  for (const flipY of [false, true]) {
    const target = await createScene(user, { title: `Take restore, flipY ${flipY}` });
    const body = ply(321);
    const put = await requestAs(user, `/api/worlds/scans/upload?filename=hall.ply`, { method: "PUT", body, headers: { "Content-Length": String(body.length) } });
    expect(put.status).toBe(201);
    const { key } = (await put.json()) as { key: string };
    const added = await requestAs(user, `/api/scenes/${target.id}/worlds/scans`, json("POST", { key, flipY }));
    expect(added.status).toBe(201);
    const world = (await added.json()) as SceneObject;
    const setParams = async (change: Record<string, unknown>) => {
      const current = await getScene(user, target.id);
      const node = current.objects.find((o) => o.id === world.id)!;
      const res = await requestAs(user, `/api/scenes/${target.id}/ops`, json("POST", {
        baseRevision: current.revision, ops: [{ type: "set params", id: world.id, params: { ...node.params, ...change } }],
      }));
      expect(res.status).toBe(200);
    };
    const placed = { metricScale: 1.5, groundOffset: -0.42, yaw: 90, clip: { centre: { x: 1, y: 0.5, z: -2 }, size: { width: 6, depth: 4, height: 3 } } };
    await setParams(placed);
    const saved = (await getScene(user, target.id)).objects.find((o) => o.id === world.id)!;
    const take = await requestAs(user, `/api/scenes/${target.id}/takes`, json("POST", {}));
    expect(take.status).toBe(201);
    const { id: takeId } = (await take.json()) as { id: string };
    // The user moves on: another yaw, offset, scale, the other flip and a different clip box.
    await setParams({ metricScale: 1, groundOffset: 0.3, yaw: -90, flipY: !flipY, clip: { centre: { x: 0, y: 0, z: 0 }, size: { width: 1, depth: 1, height: 1 } } });
    const before = await getScene(user, target.id);
    expect((await requestAs(user, `/api/takes/${takeId}/restore`, json("POST", {}))).status).toBe(200);
    const after = await getScene(user, target.id);
    expect(after.revision).toBeGreaterThan(before.revision);
    const back = after.objects.find((o) => o.id === world.id)!;
    expect(back.params).toEqual(saved.params);
    expect(back.params).toMatchObject({ ...placed, flipY, pointCount: 321 });
    expect(back.params).not.toHaveProperty("providerGroundOffset"); // a scan has no provider baseline
    expect(back.provenance).toBe("visual only");
    // Hand-computed frame: scale 1.5, ground -0.42 m, upright flip π only with flipY, yaw 90° = π/2.
    const frame = worldFrame(back.params as never);
    expect(frame).toMatchObject({ scale: 1.5, groundOffset: -0.42, flipX: flipY ? Math.PI : 0 });
    expect(frame.yaw).toBeCloseTo(Math.PI / 2, 12);
  }
});
