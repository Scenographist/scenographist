/**
 * #1372: a planted-marker test. One user fills an account with their own marker
 * in every text and file, and another then does exactly the same work with the
 * same object ids. Nothing the second user is shown, stores or sends to a model
 * or a provider may carry the first one's marker, account or file names.
 *
 * Both run the same function, so each check is first shown to find the marker
 * in its own user's record. Models and providers are stand-ins; nothing leaves.
 * It reads bytes as they are, so text inside a compressed PDF is not seen.
 */
import { env } from "cloudflare:test";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { pricePictures } from "./fixtures/picture-prices";
import app from "../index";
import { answerWithModel } from "../services/sessionContext";
import { handleQueueBatch, type QueueBody } from "../queue";
import { flushTelemetry } from "../middleware/telemetry";
import { ALL_USERS, estimateRoot, userRoot } from "../lib/storage-keys";
import { overrideProvider } from "../services/providers";
import { assistanceModels, overrideAssistanceModel, overrideRuntimePolicy, workersAiAllowedPolicy } from "../services/assistanceModels";
import breakdowns from "../../evals/breakdown/cases.json";
import { priceTable, spendCeiling } from "../services/pricing";
import { PACK_KINDS } from "../services/export/registry";
import { calibratedPhotoPng } from "./fixtures/calibrated-photo";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { TEST_ORIGIN, json, registerUser, resetDatabase, type TestUser, fundWallet } from "./helpers";

const SETTINGS = {
  MESHY_API_KEY: "synthetic", TRIPO_API_KEY: "synthetic", WORLDLABS_API_KEY: "synthetic",
  SAM3D_API_KEY: "synthetic", SAM3D_ENDPOINT: "https://api.runpod.ai/v2/synthetic", PUBLIC_ORIGIN: "https://app.example.test",
};
const LIMITERS = ["RL_AUTH", "RL_GENERATION", "RL_DEFAULT", "RL_REVIEW", "RL_REVIEW_STRICT", "RL_REVIEW_ASSETS", "RL_MCP"];
const unlimited = Object.create(env, Object.fromEntries(LIMITERS.map((name) => [name, { value: undefined }]))) as typeof env;
const latin = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder("latin1").decode(bytes);

/** What one user was shown and what was sent for them, as text. */
interface Seen { responses: string[]; modelInputs: string[]; providerInputs: string[]; queue: string[] }
let seen: Seen, queued: QueueBody[] = [];
const restore: (() => unknown)[] = [];
const originalAi = env.AI;

const PNG = Uint8Array.from(atob(calibratedPhotoPng), (c) => c.charCodeAt(0));
/** The same picture with a text chunk before its end, so the bytes are marked too. */
function markedPng(mark: string) {
  const text = new TextEncoder().encode(`Comment\0${mark}`), chunk = new Uint8Array(12 + text.length), view = new DataView(chunk.buffer);
  view.setUint32(0, text.length);
  chunk.set(new TextEncoder().encode("tEXt"), 4);
  chunk.set(text, 8);
  let crc = ~0;
  for (const byte of chunk.subarray(4, 8 + text.length)) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
  view.setUint32(8 + text.length, ~crc >>> 0);
  return new Uint8Array([...PNG.subarray(0, -12), ...chunk, ...PNG.subarray(-12)]);
}
/** A model file of one triangle, named with the marker. */
function markedGlb(mark: string) {
  const points = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  let text = JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: mark, mesh: 0 }],
    meshes: [{ name: mark, primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }],
  });
  text += " ".repeat((4 - text.length % 4) % 4);
  const out = new Uint8Array(12 + 8 + text.length + 8 + 36), view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true);
  view.setUint32(12, text.length, true); view.setUint32(16, 0x4e4f534a, true); out.set(new TextEncoder().encode(text), 20);
  view.setUint32(20 + text.length, 36, true); view.setUint32(24 + text.length, 0x004e4942, true); out.set(new Uint8Array(points.buffer), 28 + text.length);
  return out;
}

/** Sends as this user and keeps the whole answer. */
async function call(user: TestUser | null, path: string, init: RequestInit = {}, status = 200) {
  const headers = new Headers(init.headers);
  if (user) headers.set("Cookie", user.cookie);
  const res = await app.fetch(new Request(TEST_ORIGIN + path, { ...init, headers }), unlimited);
  const body = await res.arrayBuffer();
  await flushTelemetry();
  const text = latin(body);
  seen.responses.push(`${path} ${JSON.stringify([...res.headers])} ${text}`);
  expect(res.status, `${path}: ${text.slice(0, 300)}`).toBe(status);
  return (res.headers.get("content-type")?.includes("json") ? JSON.parse(new TextDecoder().decode(body)) : null) as any;
}
async function runQueue() {
  while (queued.length) {
    const messages = queued.splice(0).map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
    await handleQueueBatch({ queue: "test", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
  }
}

/** Everything a user can make, generate and export today, all of it marked. */
async function work(user: TestUser, mark: string): Promise<Seen> {
  seen = { responses: [], modelInputs: [], providerInputs: [], queue: [] };
  const post = (path: string, body: unknown, status = 200) => call(user, path, json("POST", body), status);
  const scene = await createScene(user, { title: mark }), project = scene.projectId, own = `/api/scenes/${scene.id}`;
  const mesh = `${userRoot(user.id)}models/statue.glb`;
  await env.BUCKET.put(mesh, markedGlb(mark), { httpMetadata: { contentType: "model/gltf-binary" }, customMetadata: { userId: user.id } });
  expect((await edit(user, scene.id, [
    { type: "add", object: primitive("platform", "deck", { name: `${mark} deck`, notes: mark, material: mark }) },
    { type: "add", object: primitive("column", "statue", { name: `${mark} statue`, position: { x: 6, y: 1.5, z: 0 }, asset: mesh }) },
  ])).status).toBe(200);

  // Files and text around the scene.
  const png = markedPng(mark);
  const image = await call(user, "/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: png }, 201);
  const file = await call(user, `/api/projects/${project}/files`, { method: "POST", headers: { "Content-Type": "image/png", "X-Filename": `${mark}.png` }, body: png }, 201);
  await call(user, `/api/projects/${project}/brief-draft`, json("PUT", { baseVersion: 0, mutationId: "draft-one", brief: mark, discipline: "stage", references: [{ kind: "file", fileId: file.id }] }), 201);
  await post("/api/tasks", { title: mark, projectId: project }, 201);
  const chat = await post(`/api/projects/${project}/chats`, { title: mark }, 201);

  // Every path that reads this user's words or files into a model.
  // A message makes an image, which needs a synthetic price and balance (#838).
  await fundWallet(user.id, 10000000);
  for (const n of [1, 2]) await post(`/api/chats/${chat.id}/messages`, { content: `${mark} message ${n}`, confirm: { credits: 1, operationId: crypto.randomUUID() } }, 201);
  await post("/api/generate", { prompt: mark, projectId: project, mode: "Image", confirm: { credits: 1, operationId: crypto.randomUUID() } }, 200);
  await post("/api/iterate", { projectId: project, basePrompt: mark, changes: `${mark} taller`, mode: "Image", confirm: { credits: 1, operationId: crypto.randomUUID() } }, 200);
  for (const referenceKeys of [[], [image.key]])
    await post("/api/breakdowns", { projectId: project, brief: `${mark}: a raised oak platform, two tall columns and a painted wall for the opening scene.`, discipline: "stage", referenceKeys }, 201);
  await post(`${own}/commands/propose`, { instruction: `Make ${mark} feel more hopeful` }, 200);

  // A work session: what its context gives a model (#1377). No model answers in one yet, so a stand-in is asked.
  const { session } = await post("/api/sessions", { operationId: crypto.randomUUID(), projectId: project, sceneId: scene.id, title: mark }, 201);
  await post(`/api/sessions/${session.id}/pins`, { id: crypto.randomUUID(), text: mark }, 201);
  await answerWithModel(env, user.id, session.id, { operationId: crypto.randomUUID(), text: `${mark}: how wide is it?`, mentions: ["deck"], selection: [] }, async (documents) => {
    seen.modelInputs.push(documents.map((d) => d.text).join(""));
    return { text: mark, inputTokens: 1, outputTokens: 1 };
  });
  await call(user, `/api/sessions/${session.id}/context`);
  await call(user, `/api/sessions/${session.id}/messages`);

  // Every path that sends them to a generation provider.
  await post("/api/generate", { prompt: mark, projectId: project, mode: "3D" }, 503); // Not offered: it has no price (#838).
  await runQueue();
  for (const provider of ["tripo", "meshy"]) {
    await post(`${own}/dress`, { objectId: "deck", quality: "draft", provider, prompt: mark, referenceKey: provider === "meshy" ? image.key : null }, 202);
    await runQueue();
    await settle(user);
  }
  for (const world of [{ source: "text", prompt: mark }, { source: "image", prompt: mark, referenceKey: image.key }]) {
    await post(`${own}/worlds`, { ...world, quality: "draft" }, 202);
    await runQueue();
    await settle(user);
  }
  await post(`${own}/objects/statue/split`, { granularity: "simple" }, 202);
  await runQueue();
  await settle(user);
  await post(`${own}/image-layouts`, { assetKey: image.key }, 202);
  await runQueue();
  await settle(user);

  // Every way out: packages, publication, review link, build sheet, connected tools.
  const take = await post(`${own}/takes`, { name: mark }, 201);
  for (const kind of PACK_KINDS) {
    const made = await post(`${own}/exports`, { kind, options: { takeId: take.id, ...(kind === "engine" ? { target: "ue5" } : {}) } }, 202);
    await runQueue();
    const done = await call(user, `/api/exports/${made.id}`);
    expect(done.status, `${kind}: ${JSON.stringify(done).slice(0, 400)}`).toBe("succeeded");
    await call(user, `/api/exports/${made.id}/archive`);
  }
  await post(`/api/takes/${take.id}/publication`, {}, 201);
  await call(user, `/api/takes/${take.id}/publication/archive`);
  const link = await post(`${own}/review-links`, { access: "comment", takeId: take.id }, 201);
  await call(null, `/api/review/${link.token}`);
  await call(user, `${own}/objects/deck/build-sheet`);
  await call(user, `${own}/objects/deck/build-sheet.pdf`);
  const token = await post("/api/tokens", { label: mark, clientKind: "other", sceneId: scene.id }, 201);
  await call(null, "/api/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_scene", arguments: { sceneId: scene.id } } }),
  });

  // And the lists.
  await getScene(user, scene.id);
  for (const path of ["/api/projects", "/api/tasks", "/api/tokens", "/api/generate/jobs", "/api/deleted", `${own}/jobs`, `${own}/takes`, `${own}/export-history`,
    `/api/projects/${project}/files`, `/api/projects/${project}/chats`, `/api/chats/${chat.id}/messages`, `/api/generate/jobs?q=${mark}`])
    await call(user, path);
  return seen;
}
/** Ends running jobs, so that the limit of four at once does not stop the next. */
const settle = (user: TestUser) => env.DB.prepare("UPDATE generation_jobs SET status = 'failed' WHERE user_id = ? AND status = 'running'").bind(user.id).run();

/** Every stored object of one user, name and bytes, and every row that carries their id. */
async function storedFor(user: TestUser) {
  const objects: string[] = [];
  for (const prefix of [userRoot(user.id), estimateRoot(user.id)]) {
    let cursor: string | undefined;
    do {
      const page = await env.BUCKET.list({ prefix, cursor });
      for (const { key } of page.objects) {
        const object = (await env.BUCKET.get(key))!;
        objects.push(`${key} ${JSON.stringify([object.customMetadata, object.httpMetadata])} ${latin(await object.arrayBuffer())}`);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  const { results: tables } = await env.DB.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string; sql: string }>();
  const rows: string[] = [];
  for (const { name, sql } of tables) if (/^\s*"?user_id"? /m.test(sql))
    for (const row of (await env.DB.prepare(`SELECT * FROM "${name}" WHERE user_id = ?`).bind(user.id).all()).results) rows.push(`${name} ${JSON.stringify(row)}`);
  return { objects, rows };
}

const A = "PLANTED-MARKER-ALPHA", B = "PLANTED-MARKER-BRAVO";
let alice: TestUser, bob: TestUser;
let of: Record<"alice" | "bob", Seen & { objects: string[]; rows: string[] }>;

beforeAll(async () => {
  await resetDatabase();
  Object.assign(env, SETTINGS);
  for (const id of ["meshy", "tripo", "worldlabs", "sam3d", "workersai", "workersai-vision"] as const)
    restore.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-23", doc: id }));
  // The models are refused today; allow them here, so that what they would be sent is seen.
  restore.push(overrideRuntimePolicy(workersAiAllowedPolicy), ...assistanceModels.map((m) => overrideAssistanceModel({ ...m, status: "available", retiredOn: null })));
  // Test prices and spend ceiling: the owner has approved none.
  spendCeiling.approved = { accountCredits: 1000, totalCredits: 1000, days: 30 };
  restore.push(() => { spendCeiling.approved = null; }, pricePictures());
  for (const [kind, provider] of [["segmentation", "tripo"], ["image_layout", "sam3d"], ["image", "workersai"]]) {
    const price = { kind, provider, quality: "draft" as const, credits: 1, minutes: 1 };
    priceTable.push(price);
    restore.push(() => priceTable.splice(priceTable.indexOf(price), 1));
  }
  const queue = env.GENERATION_QUEUE as unknown as Queue<QueueBody>;
  const keep = (body: QueueBody) => { queued.push(body); seen.queue.push(JSON.stringify(body)); };
  vi.spyOn(queue, "send").mockImplementation(async (body) => { keep(body); return undefined as never; });
  vi.spyOn(queue, "sendBatch").mockImplementation(async (messages) => { for (const m of messages) keep(m.body as QueueBody); return undefined as never; });
  // A chat model that repeats what it was given: a leak into a prompt would also reach the answer.
  env.AI = { run: async (_model: string, input: unknown) => {
    const text = JSON.stringify(input);
    seen.modelInputs.push(text);
    if (text.includes("by calling tools")) return { response: { calls: [{ tool: "move", input: { id: "deck", position: { x: 1, y: 0.5, z: 0 } } }], ambiguity: null } };
    if (/"guided_json"|"response_format"/.test(text)) return { response: breakdowns[0].response };
    return { response: text.slice(0, 4000), image: calibratedPhotoPng };
  } } as unknown as typeof env.AI;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = latin(await new Response(input instanceof Request ? input.body : init?.body).arrayBuffer());
    // An image goes out as base64, and a signed link carries its file name so: read both back.
    const inline = [...body.matchAll(/(?:base64,|host-files\/)([\w+/=-]+)/g)].map((m) => atob(m[1].replace(/-/g, "+").replace(/_/g, "/"))).join(" ");
    seen.providerInputs.push(`${url} ${body} ${inline}`);
    return Response.json({ code: 0, data: { task_id: "remote", file_token: "remote" }, result: "remote", id: "remote", operation_id: "remote", media_asset: { media_asset_id: "remote" }, upload_info: { upload_url: "https://upload.example.test/x", upload_method: "PUT", required_headers: {} } });
  });
  alice = await registerUser("alpha-marker@example.test");
  bob = await registerUser("bravo-marker@example.test");
  const first = await work(alice, A);
  const second = await work(bob, B);
  of = { alice: { ...first, ...await storedFor(alice) }, bob: { ...second, ...await storedFor(bob) } };
}, 120_000);
afterAll(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  for (const name of Object.keys(SETTINGS)) delete (env as unknown as Record<string, unknown>)[name];
  env.AI = originalAi;
});

it.each(["responses", "modelInputs", "providerInputs", "queue", "objects", "rows"] as const)("%s: each user's own marker is found, the other's never", (kind) => {
  const has = (list: string[], ...needles: string[]) => list.filter((text) => needles.some((n) => text.includes(n))).map((text) => text.slice(0, 200));
  expect(has(of.alice[kind], A).length, "control: the first user's record").toBeGreaterThan(0);
  expect(has(of.bob[kind], B).length, "control: the second user's record").toBeGreaterThan(0);
  expect(has(of.bob[kind], A, alice.id, alice.email)).toEqual([]);
  expect(has(of.alice[kind], B, bob.id, bob.email)).toEqual([]);
});

it("reached every model, provider and kind of package", () => {
  const hosts = new Set(of.bob.providerInputs.map((text) => new URL(text.split(" ")[0]).hostname));
  expect([...hosts].sort()).toEqual(expect.arrayContaining(["api.meshy.ai", "api.runpod.ai", "api.worldlabs.ai", "openapi.tripo3d.ai"]));
  expect(of.bob.modelInputs.length).toBeGreaterThanOrEqual(7);
  const kinds = of.bob.rows.filter((r) => r.startsWith("export_packages ")).map((r) => JSON.parse(r.slice(r.indexOf("{"))).kind);
  expect(kinds.sort()).toEqual([...PACK_KINDS].sort());
});

it("stored nothing outside the two users' own folders", async () => {
  const { objects } = await env.BUCKET.list();
  expect(objects.map((o) => o.key).filter((key) => ![alice, bob].some((u) => key.startsWith(userRoot(u.id)) || key.startsWith(estimateRoot(u.id))))).toEqual([]);
  expect((await env.BUCKET.list({ prefix: ALL_USERS })).objects.length).toBeGreaterThan(0);
});
