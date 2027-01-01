/**
 * #360, #547: a World or a split is charged once, and only when its result is in
 * the scene. Charging is on with synthetic prices, a synthetic ceiling and
 * stand-in providers; nothing is paid.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ageReservations, expireDeleted, fundWallet, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { providerGlb, providerSpz } from "./fixtures/provider-assets";
import { makeGlb } from "./fixtures/parts-glb";
import { proposeCadPart } from "../../shared/cad-part";
import type { CadApplyReceipt } from "../../shared/native-cad/saved";
import { handleGenerationBatch, type GenerationMessage } from "../queue";
import { reconcileCredits } from "../services/credit-ledger";
import { returnJobCredits, sweepJobCredits } from "../services/job-credits";
import { priceTable, spendCeiling, studioJobs, type PriceRow } from "../services/pricing";
import { writeScene } from "../services/scene";
import { overrideProvider } from "../services/providers";
import { workspaceCreditBalance } from "../services/workspace-credits";
import { MAX_SCENE_LOG, type Scene, type SceneObject } from "../../shared/scene";

const WORLD = 13_000_000, SPLIT = 3_000_000, FUNDED = 100_000_000, HOUR = 3_600_000;
const NOT_PLACED = "This was made, but it could not be put in the scene.";
const CHAIR = [
  { name: "Seat", min: [-0.5, 0.4, -0.5], max: [0.5, 0.5, 0.5] },
  { name: "Legs", min: [-0.5, 0, -0.5], max: [0.5, 0.4, 0.5] },
];
let user: TestUser, sceneId: string, sent: GenerationMessage[], ready: boolean;
/** Runs while a finished file is being copied, after the last look at the scene. */
let whileCopying: (() => Promise<unknown>) | undefined;
const undo: (() => unknown)[] = [];
const settings = env as unknown as Record<string, string | undefined>;

const free = { available: FUNDED, reserved: 0, spent: 0 };
const held = (price: number) => ({ available: FUNDED - price, reserved: price, spent: 0 });
const paid = (price: number) => ({ available: FUNDED - price, reserved: 0, spent: price });
const balance = () => workspaceCreditBalance(env.DB, user.id);
const fund = (amount: number) => fundWallet(user.id, amount);
const incurred = (id: string) => env.DB.prepare("SELECT incurred_microcredits AS n FROM workspace_credit_reservations WHERE job_id = ?").bind(id).first<number>("n");
const count = async (table: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n"))!;
const row = (id: string) => env.DB.prepare("SELECT status, error, r2_key, output_keys FROM generation_jobs WHERE id = ?").bind(id).first<{ status: string; error: string | null; r2_key: string | null; output_keys: string }>();
const files = async (id: string) => (await env.BUCKET.list({ prefix: `users/${user.id}/` })).objects.filter((o) => o.key.includes(id));
const alarm = (id: string) => runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id)));
const sweep = () => sweepJobCredits(env, Date.now() + HOUR);
const scene = () => getScene(user, sceneId);
const object = async (id: string) => (await scene()).objects.find((o) => o.id === id)!;
const partsOf = (s: Scene) => s.objects.filter((o) => o.kind === "part");
const change = async (...ops: unknown[]) => expect((await edit(user, sceneId, ops)).status).toBe(200);
const setParams = async (id: string, params: object) => change({ type: "set params", id, params: { ...(await object(id)).params, ...params } });
const lock = (id: string) => ({ type: "set locked", id, locked: true });
const lockStructure = { type: "set scene setting", key: "blockout", value: { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 } };

async function deliver(message = sent.at(-1)!) {
  await handleGenerationBatch({ messages: [{ id: message.jobId, timestamp: new Date(), body: message, attempts: 1, ack() {}, retry() {} }] } as unknown as MessageBatch<GenerationMessage>, env);
}
const ask = (body: object = {}) => requestAs(user, `/api/scenes/${sceneId}/worlds`, json("POST", { source: "text", prompt: "a city at dusk", quality: "draft", prices: [{ credits: 13, provider: "worldlabs" }], ...body }));
/** A World the provider has accepted. */
async function world(body: object = {}) {
  const res = await ask(body);
  expect(res.status).toBe(202);
  const made = (await res.json()) as { job: { id: string }; world: SceneObject };
  await deliver();
  return { id: made.job.id, worldId: made.world.id };
}
/** A split whose last stage the provider is running. */
async function split() {
  const res = await requestAs(user, `/api/scenes/${sceneId}/objects/chair/split`, json("POST", { prices: [{ credits: SPLIT / 1_000_000, provider: "tripo" }] }));
  expect(res.status).toBe(202);
  const { id } = ((await res.json()) as { job: { id: string } }).job;
  await deliver();
  await alarm(id);
  return id;
}
/** Answer some of the scene's requests differently. `real` sends the request on. */
function sceneAnswers(handle: (path: string, real: () => Promise<Response>) => Promise<Response>) {
  const get = env.SCENE_GRAPH.get.bind(env.SCENE_GRAPH);
  const spy = vi.spyOn(env.SCENE_GRAPH, "get").mockImplementation((id) => {
    const stub = get(id);
    return { fetch: (input: RequestInfo, init?: RequestInit) =>
      handle(new URL(input instanceof Request ? input.url : String(input)).pathname, () => stub.fetch(input, init) as unknown as Promise<Response>) } as never;
  });
  return () => spy.mockRestore();
}
const silent = () => Response.json({ error: "Scene write failed" }, { status: 500 });
const generated = async (real: () => Promise<Response>, path: string) => (path === "/ops" ? silent() : real());

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("delivery-credits@example.test");
  sceneId = (await createScene(user)).id;
  const model = `users/${user.id}/models/source.glb`;
  await env.BUCKET.put(model, makeGlb(CHAIR), { httpMetadata: { contentType: "model/gltf-binary" } });
  await change({ type: "add", object: primitive("platform", "chair", { asset: model, position: { x: 2, y: 0.6, z: 0 }, size: { width: 1, depth: 1, height: 1.2 } }) });
  await fund(FUNDED);
  sent = [];
  ready = true;
  whileCopying = undefined;
  const price: PriceRow = { kind: "segmentation", provider: "tripo", quality: "draft", credits: 3, minutes: 1 };
  priceTable.push(price);
  studioJobs.charge = true;
  spendCeiling.approved = { accountCredits: 500, totalCredits: 500, days: 30 };
  undo.push(() => { studioJobs.charge = false; spendCeiling.approved = null; priceTable.splice(priceTable.indexOf(price), 1); });
  for (const id of ["tripo", "worldlabs"] as const) undo.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-27", doc: id }));
  settings.TRIPO_API_KEY = settings.WORLDLABS_API_KEY = "synthetic";
  undo.push(() => { delete settings.TRIPO_API_KEY; delete settings.WORLDLABS_API_KEY; });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as GenerationMessage); return undefined as never; });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    const task = (data: object) => Response.json({ code: 0, data });
    if (url.endsWith("worlds:generate")) return Response.json({ operation_id: "op", done: false });
    if (url.startsWith("https://api.worldlabs.ai/"))
      return Response.json(ready ? { operation_id: "op", done: true, response: { world_id: "w", assets: {
        splats: { spz_urls: { "500k": "https://cdn.test/w.spz" }, semantics_metadata: { metric_scale_factor: 1.25, ground_plane_offset: -0.3 } },
        mesh: { collider_mesh_url: "https://cdn.test/collider.glb" } } } } : { operation_id: "op", done: false });
    if (url.endsWith("/v3/files")) return task({ file_token: "file" });
    if (url.endsWith("/v3/models/import")) return task({ task_id: "import" });
    if (url.endsWith("/v3/mesh/segment")) return task({ task_id: "segment" });
    if (url.includes("/v3/tasks/")) return task({ task_id: "t", status: "success", output: { model_url: "https://cdn.test/parts.glb" } });
    if (!url.startsWith("https://cdn.test/")) throw new Error(`Unexpected fetch ${url}`);
    const run = whileCopying;
    whileCopying = undefined;
    await run?.();
    const bytes = url.endsWith("w.spz") ? providerSpz() : url.endsWith("parts.glb") ? makeGlb(CHAIR) : providerGlb();
    return new Response(bytes, { headers: { "Content-Length": String(bytes.length) } });
  });
});
afterEach(() => { vi.restoreAllMocks(); while (undo.length) undo.pop()!(); });

describe("a lock set while the result is being made", () => {
  it.each(["the World", "the structure"])("still delivers a World and charges it once, when %s is locked", async (what) => {
    const { id, worldId } = await world();
    await change(what === "the World" ? lock(worldId) : lockStructure);
    await alarm(id);
    const node = await object(worldId);
    expect(node.params).toMatchObject({ state: "succeeded", splatKey: (await row(id))!.r2_key, metricScale: 1.25 });
    expect([(await row(id))!.status, await balance()]).toEqual(["succeeded", paid(WORLD)]);
    // The lock is still on: a person's own edit is refused as before.
    expect(node.locked).toBe(what === "the World");
    expect((await edit(user, sceneId, [{ type: "move", id: worldId, position: { x: 1, y: 1, z: 1 } }])).status).toBe(422);
    await sweep(); await alarm(id);
    expect(await balance()).toEqual(paid(WORLD));
  });

  it("still delivers a split and charges it once, and leaves a locked part where it is", async () => {
    await alarm(await split());
    const [seat] = partsOf(await scene());
    const position = { ...seat.position, x: 5 };
    await change({ type: "move", id: seat.id, position }, lock(seat.id), lockStructure);
    const second = await split();
    await alarm(second);
    const after = await scene();
    expect(after.objects.find((o) => o.id === "chair")!.asset).toBe((await row(second))!.r2_key);
    expect(after.objects.find((o) => o.id === seat.id)).toMatchObject({ position, locked: true, params: { meshRef: "node:1" } });
    expect((after.settings.blockout as { structureLocked: boolean }).structureLocked).toBe(true);
    expect(await balance()).toEqual(paid(SPLIT * 2));
  });
});

describe("a World removed or replaced while it is being made", () => {
  const stop = async (how: string, worldId: string) => {
    if (how === "removed") return change({ type: "remove", id: worldId });
    expect((await ask({ worldId, prompt: "a harbour" })).status).toBe(202);
  };

  it.each(["removed", "replaced"])("is not charged, kept or held once the provider has answered, when %s", async (how) => {
    const { id, worldId } = await world();
    ready = false;
    await stop(how, worldId);
    const before = await scene(), other = how === "replaced" ? WORLD : 0;
    // The provider is still working, so the outcome is not known yet.
    await alarm(id);
    expect([(await row(id))!.status, (await balance())!.reserved]).toEqual(["running", WORLD + other]);
    ready = true;
    await alarm(id);
    expect(await row(id)).toMatchObject({ status: "failed", r2_key: null, output_keys: "[]" });
    // The provider did the work, so it counts towards the ceiling.
    expect([await balance(), await incurred(id)]).toEqual([other ? held(other) : free, WORLD]);
    expect([await files(id), await scene()]).toEqual([[], before]);
    if (!other) return;
    const newer = sent.at(-1)!;
    await deliver(newer); await alarm(newer.jobId);
    expect([(await object(worldId)).params.state, await balance()]).toEqual(["succeeded", paid(WORLD)]);
  });

  it.each(["removed", "replaced"])("leaves no file and no charge when it is %s at the last moment", async (how) => {
    const { id, worldId } = await world();
    whileCopying = () => stop(how, worldId);
    await alarm(id);
    expect(await row(id)).toMatchObject({ status: "failed", r2_key: null, output_keys: "[]" });
    expect([await files(id), await incurred(id), (await balance())!.spent]).toEqual([[], WORLD, 0]);
    expect((await balance())!.reserved).toBe(how === "replaced" ? WORLD : 0);
    if (how === "replaced") expect((await object(worldId)).params).toMatchObject({ state: "queued", prompt: "a harbour" });
  });

  it("leaves no file and no charge for a split whose model was replaced at the last moment", async () => {
    const id = await split(), asset = `users/${user.id}/models/other.glb`;
    whileCopying = () => change({ type: "set asset", id: "chair", asset });
    await alarm(id);
    expect(await row(id)).toMatchObject({ status: "failed", r2_key: null });
    expect([await files(id), await balance(), await incurred(id)]).toEqual([[], free, SPLIT]);
    expect([(await object("chair")).asset, partsOf(await scene()).length]).toEqual([asset, 0]);
  });
});

describe("a refused World request", () => {
  it("changes nothing in the scene, and the World that is being made is finished and charged", async () => {
    const { id, worldId } = await world(), before = await scene();
    await fund(WORLD);
    const answers = await Promise.all([ask({ worldId, prompt: "a desert" }), ask({ worldId, prompt: "a harbour" }), ask()]);
    expect(answers.map((r) => r.status)).toEqual([402, 402, 402]);
    // The same request again is no new one: it finds the World that is being made.
    expect(((await (await ask({ worldId })).json()) as { job: { id: string } }).job.id).toBe(id);
    expect([await scene(), await count("generation_jobs"), await count("workspace_credit_reservations")]).toEqual([before, 1, 1]);
    await alarm(id);
    expect((await object(worldId)).params).toMatchObject({ state: "succeeded", prompt: "a city at dusk" });
    expect((await balance())!.spent).toBe(WORLD);
  });

  it.each(["for a World", "for a new World"])("puts the scene back when the job cannot be saved, %s", async (what) => {
    const { id, worldId } = await world(), before = (await scene()).objects;
    await env.DB.prepare("CREATE TRIGGER refuse_job BEFORE INSERT ON generation_jobs BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    try { expect((await ask({ prompt: "a harbour", ...(what === "for a World" ? { worldId } : {}) })).status).toBe(500); }
    finally { await env.DB.prepare("DROP TRIGGER refuse_job").run(); }
    expect([(await scene()).objects, await balance()]).toEqual([before, held(WORLD)]);
    await alarm(id);
    expect([(await object(worldId)).params.state, await balance()]).toEqual(["succeeded", paid(WORLD)]);
  });

  it("puts the scene back when other edits land at the same moment", async () => {
    const { id, worldId } = await world(), before = (await object(worldId)).params;
    let writes = 0, busy = false;
    const again = sceneAnswers(async (path, real) => {
      // The first write is the request itself; the next two take it back.
      if (path !== "/ops" || busy || ++writes === 1 || writes > 3) return real();
      busy = true;
      await change({ type: "move", id: "chair", position: { x: 2 + writes, y: 0.6, z: 0 } });
      busy = false;
      return real();
    });
    await env.DB.prepare("CREATE TRIGGER refuse_job BEFORE INSERT ON generation_jobs BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
    try { expect((await ask({ worldId, prompt: "a harbour" })).status).toBe(500); }
    finally { await env.DB.prepare("DROP TRIGGER refuse_job").run(); again(); }
    expect([writes, (await object(worldId)).params, (await object("chair")).position.x]).toEqual([4, before, 5]);
    await alarm(id);
    expect([(await object(worldId)).params.state, await balance()]).toEqual(["succeeded", paid(WORLD)]);
  });

  it("holds credits only for the requests that were accepted, when several arrive at once", async () => {
    const answers = await Promise.all(Array.from({ length: 4 }, (_, i) => ask({ prompt: `City ${i}` })));
    const accepted = answers.filter((r) => r.status === 202).length;
    expect(accepted).toBeGreaterThan(0);
    expect((await scene()).objects.filter((o) => o.kind === "world")).toHaveLength(accepted);
    expect([await count("generation_jobs"), await balance()]).toEqual([accepted, held(WORLD * accepted)]);
  });
});

describe("a scene that does not take the result at once", () => {
  it.each(["World", "split"])("means another try for a %s that is ready, and one charge once it is there", async (kind) => {
    const id = kind === "World" ? (await world()).id : await split(), price = kind === "World" ? WORLD : SPLIT;
    const again = sceneAnswers((path, real) => generated(real, path));
    await alarm(id);
    await sweep();
    expect([(await row(id))!.status, await balance()]).toEqual(["succeeded", held(price)]);
    again();
    await alarm(id);
    const { r2_key } = (await row(id))!;
    expect(JSON.stringify(await scene())).toContain(r2_key);
    expect([(await row(id))!.status, await balance()]).toEqual(["succeeded", paid(price)]);
    await sweep(); await alarm(id);
    expect(await balance()).toEqual(paid(price));
  });

  it("does not stop a World or a split that is still being made", async () => {
    const { id } = await world(), parts = await split();
    const again = sceneAnswers(async () => silent());
    await alarm(id); await alarm(parts);
    again();
    expect([(await row(id))!.status, (await row(parts))!.status, await balance()]).toEqual(["running", "running", held(WORLD + SPLIT)]);
    await alarm(id); await alarm(parts);
    expect(await balance()).toEqual(paid(WORLD + SPLIT));
  });

  it.each(["World", "split"])("means another try for a %s when other edits land at the same moment", async (kind) => {
    const { id, worldId } = kind === "World" ? await world() : { id: await split(), worldId: "" };
    const price = kind === "World" ? WORLD : SPLIT;
    let edits = 0, busy = false;
    const again = sceneAnswers(async (path, real) => {
      if (path !== "/ops" || busy) return real();
      busy = true;
      await change({ type: "move", id: "chair", position: { x: 2 + ++edits / 10, y: 0.6, z: 0 } });
      busy = false;
      return real();
    });
    await alarm(id);
    again();
    expect([edits, await balance()]).toEqual([2, held(price)]);
    await alarm(id);
    expect([(await object("chair")).position.x, await balance()]).toEqual([2.2, paid(price)]);
    if (worldId) expect((await object(worldId)).params.state).toBe("succeeded");
    else expect(partsOf(await scene())).toHaveLength(2);
  });

  it("charges two results that arrive together with a person's edits once each, and only when all are in the scene", async () => {
    const { id, worldId } = await world(), parts = await split();
    await Promise.all([alarm(id), alarm(parts), ...[1, 2, 3].map((x) => edit(user, sceneId, [{ type: "move", id: "chair", position: { x, y: 0.6, z: 0 } }]))]);
    for (let i = 0; i < 3; i++) { await sweep(); await alarm(id); await alarm(parts); }
    expect([(await object(worldId)).params.state, partsOf(await scene()).length, await balance()]).toEqual(["succeeded", 2, paid(WORLD + SPLIT)]);
  });
});

/** The scene saves the result, and its answer is lost. */
const answerLost = () => sceneAnswers(async (path, real) => { const res = await real(); return path === "/ops" ? silent() : res; });
/** More edits than the scene's history keeps, none of them to a World or a part. */
async function manyEdits() {
  // Straight to the scene: the route allows fewer edits a minute.
  let { revision } = await scene();
  for (let i = 0; i <= MAX_SCENE_LOG; i++)
    expect((await writeScene(env, user.id, sceneId, { baseRevision: revision++, ops: [{ type: "move", id: "chair", position: { x: 2, y: 0.6, z: i % 2 } }] }, "client", "drawn")).status).toBe(200);
}

describe("a repeated delivery", () => {
  it("leaves a World as the person changed it after it had arrived, and charges once", async () => {
    const { id, worldId } = await world(), again = answerLost();
    await alarm(id);
    again();
    expect(await balance()).toEqual(held(WORLD));
    await setParams(worldId, { groundOffset: 0.5, metricScale: 2, clip: null });
    const before = await scene();
    await alarm(id);
    expect([await scene(), await balance()]).toEqual([before, paid(WORLD)]);
  });

  it("charges a World that had arrived and was then removed, and does not bring it back", async () => {
    const { id, worldId } = await world(), again = answerLost();
    await alarm(id);
    again();
    await change({ type: "remove", id: worldId });
    const before = await scene();
    await alarm(id);
    expect([await scene(), await balance()]).toEqual([before, paid(WORLD)]);
  });

  it("keeps the placement a person set since, and takes the rest from the provider", async () => {
    const { id, worldId } = await world(), again = sceneAnswers((path, real) => generated(real, path));
    await alarm(id);
    again();
    await setParams(worldId, { groundOffset: 0.5, exposure: 1 });
    await alarm(id);
    expect((await object(worldId)).params).toMatchObject({ state: "succeeded", groundOffset: 0.5, exposure: 1, metricScale: 1.25, flipY: true, providerGroundOffset: -0.3 });
    expect(await balance()).toEqual(paid(WORLD));
  });

  it("keeps a part where the person put it since", async () => {
    await alarm(await split());
    const [seat, legs] = partsOf(await scene());
    const id = await split(), again = sceneAnswers((path, real) => generated(real, path));
    await alarm(id);
    again();
    const position = { ...seat.position, x: 5 };
    await change({ type: "move", id: seat.id, position });
    await alarm(id);
    expect([(await object(seat.id)).position, (await object(legs.id)).position]).toEqual([position, legs.position]);
    expect([(await object("chair")).asset, await balance()]).toEqual([(await row(id))!.r2_key, paid(SPLIT * 2)]);
  });
});

describe("a repeated delivery after more edits than the history keeps", () => {
  it("keeps the placement a person set for a World, and fills in what nobody set", async () => {
    const { id, worldId } = await world(), again = sceneAnswers((path, real) => generated(real, path));
    await alarm(id);
    again();
    await setParams(worldId, { groundOffset: 0.5 });
    await manyEdits();
    await alarm(id);
    expect((await object(worldId)).params).toMatchObject({ state: "succeeded", groundOffset: 0.5, metricScale: 1.25, providerGroundOffset: -0.3 });
    expect(await balance()).toEqual(paid(WORLD));
  }, 60_000);

  it("keeps a part where the person put it", async () => {
    await alarm(await split());
    const [seat] = partsOf(await scene());
    const id = await split(), again = sceneAnswers((path, real) => generated(real, path));
    await alarm(id);
    again();
    const position = { ...seat.position, x: 5 };
    await change({ type: "move", id: seat.id, position });
    await manyEdits();
    await alarm(id);
    expect([(await object(seat.id)).position, (await object("chair")).asset, await balance()]).toEqual([position, (await row(id))!.r2_key, paid(SPLIT * 2)]);
  }, 60_000);

  it("keeps the files of a World that had arrived and is only in a take", async () => {
    const { id, worldId } = await world(), again = answerLost();
    await alarm(id);
    again();
    expect((await requestAs(user, `/api/scenes/${sceneId}/takes`, json("POST", { name: "With the city" }))).status).toBe(201);
    await change({ type: "remove", id: worldId });
    await manyEdits();
    await alarm(id);
    expect([await env.BUCKET.head((await row(id))!.r2_key!), await balance()]).toEqual([expect.anything(), paid(WORLD)]);
  }, 60_000);
});

describe("a scene that is deleted before its result is settled", () => {
  const remove = async () => expect((await requestAs(user, `/api/scenes/${sceneId}`, { method: "DELETE" })).status).toBe(204);
  const restore = async () => expect((await requestAs(user, `/api/deleted/scenes/${sceneId}/restore`, { method: "POST" })).status).toBe(204);
  /** The scene does not take the result, and is deleted before the next try. */
  const missed = async (id: string) => {
    const again = sceneAnswers((path, real) => generated(real, path));
    await alarm(id);
    again();
    await remove();
  };
  const made = async (kind: string) => (kind === "World" ? (await world()).id : split());
  const price = (kind: string) => (kind === "World" ? WORLD : SPLIT);

  it.each(["World", "split"])("keeps the files of a %s that had arrived, and charges it once", async (kind) => {
    const id = await made(kind), again = answerLost();
    await alarm(id);
    again();
    await remove();
    await alarm(id); await alarm(id);
    await restore();
    const { status, r2_key } = (await row(id))!;
    expect(JSON.stringify(await scene())).toContain(r2_key);
    expect([status, await env.BUCKET.head(r2_key!), await balance()]).toEqual(["succeeded", expect.anything(), paid(price(kind))]);
  });

  it.each(["World", "split"])("puts a %s that had not arrived in the scene once it is restored", async (kind) => {
    const id = await made(kind);
    await missed(id);
    for (let i = 0; i < 8; i++) await alarm(id);
    expect([await row(id), await balance()]).toEqual([expect.objectContaining({ status: "succeeded", error: null }), held(price(kind))]);
    await restore();
    await alarm(id);
    expect(JSON.stringify(await scene())).toContain((await row(id))!.r2_key);
    expect(await balance()).toEqual(paid(price(kind)));
  });

  it("charges nothing and keeps no file when the scene is deleted for good", async () => {
    const { id } = await world();
    await missed(id);
    await alarm(id);
    await expireDeleted();
    await alarm(id);
    expect([await row(id), await files(id), await balance(), await incurred(id)]).toEqual([expect.objectContaining({ status: "failed", r2_key: null }), [], free, WORLD]);
  });
});

describe("a split the scene can never take", () => {
  it("is refused for a CAD part before anything is reserved", async () => {
    const { revision } = await scene();
    const applied = await requestAs(user, `/api/scenes/${sceneId}/cad-parts/apply`, json("POST", { operationId: "panel", baseRevision: revision, spec: proposeCadPart("panel width 2000mm depth 10cm height 1m") }));
    expect(applied.status).toBe(200);
    const { objectId } = (await applied.json()) as CadApplyReceipt;
    const route = `/api/scenes/${sceneId}/objects/${objectId}/split`;
    expect((await requestAs(user, route, json("POST", {}))).status).toBe(400);
    expect(await (await requestAs(user, `${route}/estimate`)).json()).toMatchObject({ unavailable: expect.stringContaining("CAD part") });
    expect([await count("generation_jobs"), await balance()]).toEqual([0, free]);
  });

  it("ends without a charge or a file when the scene refuses it and nobody edited", async () => {
    const id = await split();
    const again = sceneAnswers(async (path, real) => (path === "/ops" ? Response.json({ error: "Not this object" }, { status: 409 }) : real()));
    await alarm(id);
    again();
    expect([await row(id), await files(id), await balance(), await incurred(id)]).toEqual([expect.objectContaining({ status: "failed", r2_key: null }), [], free, SPLIT]);
  });
});

const DAY = 24 * HOUR;
const stub = (id: string) => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id));
type Kept = { notPlacedSince?: number; waitingSince?: number; returning?: boolean };
const kept = (id: string) => runInDurableObject(stub(id), async (_i, state) => (await state.storage.get<Kept>("job"))!);
/** Let the job's own clock run: everything it noted was this much earlier. */
const pass = (id: string, ms: number) => runInDurableObject(stub(id), async (_i, state) => {
  const job = (await state.storage.get<Kept>("job"))!;
  if (job.notPlacedSince) job.notPlacedSince -= ms;
  if (job.waitingSince) job.waitingSince -= ms;
  await state.storage.put("job", job);
});
/** One hourly sweep and the try it starts. */
const hourly = async (id: string) => { await sweep(); await alarm(id); };

describe("a result reported as not in the scene", () => {
  const reported = async (earlierRelease = false) => {
    const made = await world(), again = sceneAnswers((path, real) => generated(real, path));
    await alarm(made.id);
    // An earlier release kept no record of what it had to deliver.
    if (earlierRelease) await runInDurableObject(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(made.id)), async (_i, state) => {
      const { finishing: _finishing, ...job } = (await state.storage.get<Record<string, unknown>>("job"))!;
      await state.storage.put("job", job);
    });
    for (let i = 0; i < 4; i++) await alarm(made.id);
    again();
    expect([await row(made.id), await balance()]).toEqual([expect.objectContaining({ status: "succeeded", error: NOT_PLACED }), held(WORLD)]);
    return made;
  };

  it("is still delivered by the hourly sweep, and charged then", async () => {
    const { id, worldId } = await reported();
    await sweep(); await alarm(id);
    expect([(await object(worldId)).params.state, (await row(id))!.error, await balance()]).toEqual(["succeeded", null, paid(WORLD)]);
  });

  it.each([false, true])("is never charged once its World was replaced, and an admin sees why its credits are held (left by an earlier release: %s)", async (earlier) => {
    const { id, worldId } = await reported(earlier);
    const { id: newer } = await world({ worldId, prompt: "a harbour" });
    await alarm(newer);
    const before = await scene(), both = { available: FUNDED - WORLD * 2, reserved: WORLD, spent: WORLD };
    for (let i = 0; i < 3; i++) { await sweep(); await alarm(id); }
    expect([await scene(), await balance(), (await row(id))!.error]).toEqual([before, both, NOT_PLACED]);
    // Its files are not removed: what happens with it is for an admin to settle.
    expect(await files(id)).not.toEqual([]);
    const admin = await makeSuperAdmin(await registerUser("delivery-admin@example.test"), "sub-admin");
    await ageReservations(7200);
    const list = await (await requestAs(admin, "/api/admin/credits/held")).json();
    expect(list).toMatchObject({ count: 1, items: [{ jobId: id, reserved: WORLD, notPlaced: true }] });
  });

  const admin = async () => {
    await ageReservations(7200);
    const who = await makeSuperAdmin(await registerUser("return-admin@example.test"), "sub-return");
    return {
      item: async () => ((await (await requestAs(who, "/api/admin/credits/held")).json()) as { items: { returnsAt?: string | null; returnPaused?: boolean }[] }).items[0],
      settle: (id: string, outcome: string) => requestAs(who, "/api/admin/credits/settle", json("POST", { userId: user.id, jobId: id, outcome, evidence: "Checked the provider log" })),
    };
  };
  const RETURNED = { status: "failed", error: expect.stringContaining("its credits were returned"), r2_key: null, output_keys: "[]" };
  const blocked = () => sceneAnswers((path, real) => generated(real, path));

  it.each([false, true])("gives the credits back after 7 days of failed tries, once, and keeps no file (left by an earlier release: %s)", async (earlier) => {
    const { id, worldId } = await reported(earlier), again = blocked(), { item } = await admin();
    const due = (await kept(id)).notPlacedSince! + 7 * DAY;
    expect(await item()).toMatchObject({ returnsAt: new Date(due).toISOString(), returnPaused: false });
    await pass(id, 7 * DAY - HOUR);
    await hourly(id); await alarm(id);
    expect([(await row(id))!.status, await balance(), (await files(id)).length > 0]).toEqual(["succeeded", held(WORLD), true]);
    await pass(id, HOUR);
    // The last try, and then the return.
    await hourly(id);
    expect([(await row(id))!.status, await balance()]).toEqual(["succeeded", held(WORLD)]);
    again();
    await Promise.all([alarm(id), sweep(), sweep()]);
    expect([await row(id), await files(id), await balance(), await incurred(id)]).toEqual([RETURNED, [], free, WORLD]);
    await hourly(id);
    expect([await balance(), await incurred(id), (await object(worldId)).params.state, await item()]).toEqual([free, WORLD, "failed", undefined]);
    expect(await runInDurableObject(stub(id), async (_i, state) => [...(await state.storage.list()).keys()])).toEqual([]);
    // The ledger has one row for it, a release, and agrees with the totals.
    expect((await env.DB.prepare("SELECT kind, microcredits FROM credit_ledger WHERE job_id = ?").bind(id).all()).results).toEqual([{ kind: "release", microcredits: 0 }]);
    expect((await reconcileCredits(env.DB)).differences).toEqual([]);
  });

  it("gives the credits back for a World that was replaced, and leaves the new one alone", async () => {
    const { id, worldId } = await reported();
    await alarm((await world({ worldId, prompt: "a harbour" })).id);
    const before = await scene();
    await pass(id, 7 * DAY);
    await hourly(id); await alarm(id);
    expect([await row(id), await files(id), await balance(), await incurred(id), await scene()]).toEqual([RETURNED, [], paid(WORLD), WORLD, before]);
  });

  it("charges the last try when it succeeds", async () => {
    const { id, worldId } = await reported();
    await pass(id, 8 * DAY);
    await hourly(id);
    expect([(await object(worldId)).params.state, await balance()]).toEqual(["succeeded", paid(WORLD)]);
  });

  it("charges the last try when it arrived and its answer was lost, also when the person undid it since", async () => {
    const { id, worldId } = await reported(), again = answerLost();
    await pass(id, 8 * DAY);
    await hourly(id);
    again();
    expect(await balance()).toEqual(held(WORLD));
    await change({ type: "remove", id: worldId });
    await hourly(id);
    expect([(await row(id))!.status, (await files(id)).length > 0, await balance()]).toEqual(["succeeded", true, paid(WORLD)]);
  });

  it("charges a last try whose write reached the scene only after the job had looked", async () => {
    const { id } = await reported(), again = blocked();
    await pass(id, 7 * DAY);
    await hourly(id);
    again();
    expect((await kept(id)).returning).toBe(true);
    await env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.reference', ?) WHERE id = ?").bind((await row(id))!.r2_key, sceneId).run();
    await alarm(id);
    expect([(await row(id))!.status, (await files(id)).length > 0, await balance()]).toEqual(["succeeded", true, paid(WORLD)]);
  });

  it.each(["take", "other scene"])("never gives them back, or removes a file, when it is in a %s", async (where) => {
    const { id } = await reported(), key = (await row(id))!.r2_key!, { item, settle } = await admin();
    if (where === "take") {
      expect((await requestAs(user, `/api/scenes/${sceneId}/takes`, json("POST", {}))).status).toBe(201);
      await env.DB.prepare("UPDATE takes SET snapshot = json_set(snapshot, '$.settings.reference', ?)").bind(key).run();
    } else await env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.reference', ?), deleted_at = ? WHERE id = ?")
      .bind(key, new Date().toISOString(), (await createScene(user)).id).run();
    const again = blocked();
    await pass(id, 30 * DAY);
    await hourly(id); await alarm(id);
    again();
    expect([(await row(id))!.status, await env.BUCKET.head(key)]).toEqual(["succeeded", expect.anything()]);
    if (where !== "take") expect(await item()).toMatchObject({ notPlaced: true, waits: null, returnsAt: null });
    // In a take of its own scene it had arrived, and is charged. Anywhere else an admin decides.
    expect(await balance()).toEqual(where === "take" ? paid(WORLD) : held(WORLD));
    expect((await settle(id, "delivered")).status).toBe(where === "take" ? 409 : 200);
    expect(await balance()).toEqual(paid(WORLD));
  });

  it("cannot be settled while it can still reach its own scene, also when it is in another one, and is charged once when it does", async () => {
    const { id, worldId } = await reported(), { item, settle } = await admin();
    await env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.reference', ?) WHERE id = ?").bind((await row(id))!.r2_key, (await createScene(user)).id).run();
    const until = new Date((await kept(id)).notPlacedSince! + 8 * DAY).toISOString();
    expect(await item()).toMatchObject({ waits: { reason: "used-elsewhere", until }, returnsAt: null, returnPaused: false });
    // Restoring its scene would deliver it too.
    expect((await requestAs(user, `/api/scenes/${sceneId}`, { method: "DELETE" })).status).toBe(204);
    expect(await item()).toMatchObject({ waits: { reason: "scene-deleted", until: null }, returnsAt: null, returnPaused: false });
    expect((await settle(id, "made-not-delivered")).status).toBe(409);
    expect((await requestAs(user, `/api/deleted/scenes/${sceneId}/restore`, { method: "POST" })).status).toBe(204);
    await sweep();
    expect((await settle(id, "made-not-delivered")).status).toBe(409);
    await alarm(id);
    expect([(await object(worldId)).params.state, (await row(id))!.error, await balance()]).toEqual(["succeeded", null, paid(WORLD)]);
  });

  it("does not count the time in Recently deleted, and still delivers after a restore", async () => {
    const { id, worldId } = await reported(), { item, settle } = await admin();
    await pass(id, 6 * DAY);
    expect((await requestAs(user, `/api/scenes/${sceneId}`, { method: "DELETE" })).status).toBe(204);
    await hourly(id);
    await pass(id, 20 * DAY);
    await hourly(id); await alarm(id);
    expect([(await row(id))!.status, await balance(), await item()]).toEqual(["succeeded", held(WORLD), expect.objectContaining({ returnsAt: null, returnPaused: true, waits: { reason: "scene-deleted", until: null } })]);
    expect((await settle(id, "made-not-delivered")).status).toBe(409);
    expect((await requestAs(user, `/api/deleted/scenes/${sceneId}/restore`, { method: "POST" })).status).toBe(204);
    // About one day is left, not none.
    const left = (at: number) => Math.round((at - Date.now()) / HOUR);
    expect(left(Date.parse((await item()).returnsAt!))).toBe(24);
    const again = blocked();
    await hourly(id); await alarm(id);
    again();
    expect([left((await kept(id)).notPlacedSince! + 7 * DAY), await balance()]).toEqual([24, held(WORLD)]);
    await hourly(id);
    expect([(await object(worldId)).params.state, await balance()]).toEqual(["succeeded", paid(WORLD)]);
  });

  it("gives nothing back when the scene was deleted after the last try", async () => {
    const { id } = await reported(), again = blocked();
    await pass(id, 7 * DAY);
    await hourly(id);
    again();
    expect((await kept(id)).returning).toBe(true);
    expect((await requestAs(user, `/api/scenes/${sceneId}`, { method: "DELETE" })).status).toBe(204);
    await alarm(id);
    expect([(await row(id))!.status, (await files(id)).length > 0, await balance()]).toEqual(["succeeded", true, held(WORLD)]);
  });

  it.each(["delivered", "made-not-delivered"])("has one settlement when an admin says %s at the moment the credits go back", async (outcome) => {
    const { id } = await reported(), again = blocked(), { settle } = await admin();
    await pass(id, 7 * DAY);
    await hourly(id);
    const [answer] = await Promise.all([settle(id, outcome), alarm(id), sweep()]);
    await sweep(); await alarm(id);
    again();
    const charged = answer.ok && outcome === "delivered";
    expect([200, 409]).toContain(answer.status);
    expect([await balance(), await incurred(id)]).toEqual([charged ? paid(WORLD) : free, WORLD]);
    // Whoever settled: a charged result keeps its files, a returned one has none.
    expect([(await row(id))!.status, (await files(id)).length > 0]).toEqual(answer.ok ? ["succeeded", true] : ["failed", false]);
  });

  it("lets an admin settle only a day after the credits should have gone back, and changes nothing afterwards", async () => {
    const { id } = await reported(), again = blocked(), { item, settle } = await admin();
    const until = new Date((await kept(id)).notPlacedSince! + 8 * DAY).toISOString();
    expect(await item()).toMatchObject({ waits: { reason: "placing", until } });
    const early = await settle(id, "delivered");
    expect([early.status, await early.json()]).toEqual([409, expect.objectContaining({ error: expect.stringContaining(until), details: { reason: "placing", until } })]);
    await pass(id, 8 * DAY);
    expect((await settle(id, "delivered")).status).toBe(200);
    await runInDurableObject(stub(id), (_i, state) => state.storage.setAlarm(Date.now() + HOUR));
    await alarm(id);
    again();
    expect([await alarm(id), (await row(id))!.status, (await files(id)).length > 0, await balance()]).toEqual([false, "succeeded", true, paid(WORLD)]);
  });

  it("gives nothing back for a job that is still being made, or that was charged", async () => {
    const { id } = await world();
    expect([await returnJobCredits(env, user.id, id, "synthetic"), (await row(id))!.status, await balance()]).toEqual([false, "running", held(WORLD)]);
    await alarm(id);
    expect([await returnJobCredits(env, user.id, id, "synthetic"), (await row(id))!.status, await balance()]).toEqual([false, "succeeded", paid(WORLD)]);
  });

  it("removes the files and settles once when the answer to the settlement is lost", async () => {
    const { id } = await reported(), again = blocked();
    await pass(id, 7 * DAY);
    await hourly(id);
    const batch = env.DB.batch.bind(env.DB);
    const lost = vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => { await batch(statements); throw new Error("The answer was lost"); });
    await alarm(id);
    lost.mockRestore();
    expect([await row(id), await balance()]).toEqual([RETURNED, free]);
    await alarm(id); await alarm(id);
    again();
    expect([await files(id), await balance(), await incurred(id), await alarm(id)]).toEqual([[], free, WORLD, false]);
  });
});
