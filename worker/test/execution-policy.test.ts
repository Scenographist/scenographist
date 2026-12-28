/**
 * #372: with the first-party policy on, no path from a request, queue message,
 * retry, replay, poll or cancel reaches a hosted provider, and none leaves a
 * job, a quote or a reservation behind. Every provider is configured with a
 * synthetic key and every call is counted, so a missing key cannot pass for a
 * refusal. The controls run the same paths with the policy off.
 */
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { handleQueueBatch, type GenerationMessage, type QueueBody } from "../queue";
import { allAdapters } from "../services/adapters";
import { overrideProvider, type ProviderId } from "../services/providers";
import { executionRefused, HOSTED_OFF, HOSTED_OFF_RUNNING } from "../services/executionPolicy";
import { insertJob } from "../services/jobs";
import { priceTable, spendCeiling } from "../services/pricing";
import type { Scene } from "../../shared/scene";

const SETTINGS = {
  MESHY_API_KEY: "synthetic", TRIPO_API_KEY: "synthetic", WORLDLABS_API_KEY: "synthetic",
  SAM3D_API_KEY: "synthetic", SAM3D_ENDPOINT: "https://api.runpod.ai/v2/synthetic", PUBLIC_ORIGIN: "https://app.example.test",
};
const originalAi = env.AI;
let user: TestUser, scene: Scene, calls: string[], sent: GenerationMessage[], restore: (() => unknown)[];

const policy = (value?: string) => {
  if (value === undefined) delete env.EXECUTION_POLICY;
  else env.EXECUTION_POLICY = value;
};
const jobRows = async () => (await env.DB.prepare(
  "SELECT id,status,error,cost_credits,provider_job_id FROM generation_jobs ORDER BY created_at,id").all<{
    id: string; status: string; error: string | null; cost_credits: number | null; provider_job_id: string | null }>()).results;
const reservations = () => env.DB.prepare("SELECT count(*) AS n FROM workspace_credit_reservations").first<number>("n");
const stub = (id: string) => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id));
const objectRequest = (provider: ProviderId = "tripo") => ({
  kind: "object" as const, provider, userId: user.id, prompt: "Synthetic", quality: "draft" as const,
  sceneId: scene.id, objectId: "deck",
});
const queueObject = (provider?: ProviderId) =>
  insertJob(env, { userId: user.id, sceneId: scene.id, objectId: "deck", request: objectRequest(provider) });

async function deliver(body: GenerationMessage, attempts: number) {
  const outcome: string[] = [];
  await handleQueueBatch({
    queue: "test", ackAll() {}, retryAll() {},
    messages: [{ id: body.jobId, timestamp: new Date(), body, attempts,
      ack: () => outcome.push("ack"), retry: () => outcome.push("retry") }],
  } as unknown as MessageBatch<QueueBody>, env);
  return outcome;
}

beforeEach(async () => {
  await resetDatabase();
  calls = []; sent = []; restore = [];
  Object.assign(env, SETTINGS);
  // Terms are not what stops these calls: clear every provider for the test.
  for (const id of ["meshy", "tripo", "worldlabs", "sam3d"] as const)
    restore.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-23", doc: id }));
  user = await registerUser("policy@example.test");
  scene = await createScene(user);
  expect((await edit(user, scene.id, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  scene = await getScene(user, scene.id);
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    calls.push(new URL(input instanceof Request ? input.url : String(input)).hostname);
    return Response.json({ code: 0, data: { task_id: "remote-task" }, result: "remote-task" });
  });
  env.AI = { run: async () => { calls.push("workers-ai"); throw new Error("Synthetic model failure"); } } as unknown as typeof env.AI;
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  for (const name of Object.keys(SETTINGS)) delete (env as unknown as Record<string, unknown>)[name];
  env.AI = originalAi;
  policy();
});

it("closes on any value it does not recognise, and refuses every registered adapter", () => {
  for (const value of [undefined, "", "hosted-legacy"])
    for (const a of allAdapters()) expect(executionRefused({ EXECUTION_POLICY: value }, a.provider)).toBe(false);
  for (const value of ["first-party-only", "hosted", "HOSTED-LEGACY", "off"])
    for (const a of [...allAdapters().map(a => a.provider), "workersai", "workersai-vision", "unknown"])
      expect(executionRefused({ EXECUTION_POLICY: value }, a)).toBe(true);
});

/** Every signed-in request that can start hosted work. */
async function submissions(confirmed = false) {
  const projectId = scene.projectId;
  const chat = (await (await requestAs(user, `/api/projects/${projectId}/chats`, json("POST", { title: "Synthetic" }))).json()) as { id: string };
  const image = `users/${user.id}/reference.png`, model = `users/${user.id}/model.glb`;
  await env.BUCKET.put(image, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  expect((await edit(user, scene.id, [{ type: "add", object: { ...primitive("column", "dressed", { position: { x: 6, y: 1.5, z: 0 } }), asset: model } }])).status).toBe(200);
  const post = (path: string, body: unknown) => () => requestAs(user, path, json("POST", body));
  const confirm = () => (confirmed ? { confirm: { credits: 1, operationId: crypto.randomUUID() } } : {});
  const generate = { prompt: "Synthetic", projectId };
  const iterate = { projectId, basePrompt: "Synthetic", changes: "Taller" };
  const dress = { objectId: "deck", quality: "draft" };
  return {
    "generate image": post("/api/generate", { ...generate, mode: "Image", ...confirm() }),
    "generate 3D": post("/api/generate", { ...generate, mode: "3D" }),
    "generate CAD": post("/api/generate", { ...generate, mode: "CAD" }),
    "iterate image": post("/api/iterate", { ...iterate, mode: "Image" }),
    "iterate 3D": post("/api/iterate", { ...iterate, mode: "3D" }),
    "chat message": post(`/api/chats/${chat.id}/messages`, { content: "Synthetic", ...confirm() }),
    "dress with Tripo": post(`/api/scenes/${scene.id}/dress`, { ...dress, provider: "tripo" }),
    "dress with Meshy": post(`/api/scenes/${scene.id}/dress`, { ...dress, provider: "meshy" }),
    "dress several": post(`/api/scenes/${scene.id}/dress-all`, { objects: [{ ...dress, provider: "tripo" }] }),
    "world": post(`/api/scenes/${scene.id}/worlds`, { source: "text", prompt: "Synthetic", quality: "draft" }),
    "split into parts": post(`/api/scenes/${scene.id}/objects/dressed/split`, { granularity: "simple" }),
    "image to layout": post(`/api/scenes/${scene.id}/image-layouts`, { assetKey: image }),
    "brief breakdown": post("/api/breakdowns", { projectId, brief: "A synthetic brief with a raised platform and two columns.", discipline: "stage", referenceKeys: [] }),
    "command rail": post(`/api/scenes/${scene.id}/commands/propose`, { instruction: "Make the scene feel more hopeful" }),
  };
}

it("refuses every submission with no call, job, message or reservation", async () => {
  policy("first-party-only");
  const seen: Record<string, number> = {};
  for (const [name, send] of Object.entries(await submissions())) {
    const res = await send(), text = await res.text();
    seen[name] = res.status;
    expect(calls, name).toEqual([]);
    expect(await jobRows(), name).toEqual([]);
    // Fixed rules answer a command; this one they do not read, so nothing is proposed.
    if (name === "command rail") expect(JSON.parse(text), name).toMatchObject({ reader: "rules", reason: "not-read", rows: [] });
    else expect(text, name).toContain("runtime_not_permitted");
  }
  // A 4xx here would mean the request never reached the gate.
  const { "command rail": command, ...refused } = seen;
  expect(command).toBe(200);
  expect(new Set(Object.values(refused)), JSON.stringify(refused)).toEqual(new Set([503]));
  expect(sent).toEqual([]);
  expect(await reservations()).toBe(0);
  // A refused world leaves no half-made node in the scene.
  expect((await getScene(user, scene.id)).objects.filter(o => o.kind === "world")).toEqual([]);
});

it("control: with the policy off, the same submissions call a model or queue a job", async () => {
  // Synthetic price, ceiling and balance: the image routes need all three (#838, #547).
  priceTable.push({ kind: "image", provider: "workersai", quality: "draft", credits: 1, minutes: 1 });
  spendCeiling.approved = { accountCredits: 10, totalCredits: 10, days: 30 };
  restore.push(() => { priceTable.pop(); spendCeiling.approved = null; });
  await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 2000000)").bind(user.id).run();
  const send = await submissions(true);
  for (const name of ["generate image", "chat message"] as const) {
    calls = [];
    await send[name]();
    expect(calls, name).toContain("workers-ai");
  }
  for (const name of ["dress with Tripo", "world"] as const) {
    const before = (await jobRows()).length;
    const res = await send[name]();
    expect(res.status, `${name}: ${await res.text()}`).toBe(202);
    expect((await jobRows()).length, name).toBe(before + 1);
  }
});

it.each([["first delivery", 1], ["last attempt", 3], ["dead-letter replay", 9]] as const)(
  "ends a job queued before the switch on %s, without a call or a charge", async (_name, attempts) => {
    const job = await queueObject();
    expect(job.costCredits).toBeGreaterThan(0);
    policy("first-party-only");
    expect(await deliver(sent[0], attempts)).toEqual(["ack"]);
    // A duplicate of the same message changes nothing.
    expect(await deliver(sent[0], attempts)).toEqual(["ack"]);
    expect(await jobRows()).toEqual([{ id: job.id, status: "failed", error: HOSTED_OFF, cost_credits: null, provider_job_id: null }]);
    expect(sent).toHaveLength(1);
    // The durable enqueue recovery sees an ended row and sends nothing.
    await runDurableObjectAlarm(stub(job.id));
    expect(sent).toHaveLength(1);
    expect(calls).toEqual([]);
  });

it("control: with the policy off, the same message is submitted to the provider", async () => {
  await queueObject();
  await deliver(sent[0], 1);
  expect(calls).toEqual(["openapi.tripo3d.ai"]);
});

it("refuses to retry or regenerate an ended hosted job and leaves it untouched", async () => {
  const job = await queueObject();
  await env.DB.prepare("UPDATE generation_jobs SET status='failed', error='Synthetic' WHERE id=?").bind(job.id).run();
  const before = await jobRows();
  policy("first-party-only");
  for (const action of ["retry", "regenerate"])
    expect((await requestAs(user, `/api/jobs/${job.id}/${action}`, json("POST", {}))).status).toBe(503);
  expect(await jobRows()).toEqual(before);
  expect(sent).toHaveLength(1);
  expect(calls).toEqual([]);
});

it("stops polling a job the provider had accepted and keeps its evidence for reconciliation", async () => {
  const job = await queueObject();
  await deliver(sent[0], 1);
  const [running] = await jobRows();
  expect(running).toMatchObject({ status: "running", provider_job_id: "remote-task" });
  calls = [];
  policy("first-party-only");
  await runDurableObjectAlarm(stub(job.id));
  expect(await jobRows()).toEqual([{ ...running, status: "failed", error: HOSTED_OFF_RUNNING }]);
  expect(await env.DB.prepare("SELECT status_reason FROM generation_jobs WHERE id=?").bind(job.id).first("status_reason")).toBe("provider-outcome-unknown");
  // A late wake-up or delivery cannot publish a result or poll again.
  await runDurableObjectAlarm(stub(job.id));
  await deliver(sent[0], 2);
  expect(await jobRows()).toEqual([{ ...running, status: "failed", error: HOSTED_OFF_RUNNING }]);
  expect(calls).toEqual([]);
});

it("cancels an accepted job here without calling the provider, and keeps its quote", async () => {
  const job = await queueObject();
  await deliver(sent[0], 1);
  const [running] = await jobRows();
  calls = [];
  policy("first-party-only");
  expect((await requestAs(user, `/api/jobs/${job.id}/cancel`, json("POST", {}))).status).toBe(200);
  expect(await jobRows()).toEqual([{ ...running, status: "cancelled" }]);
  expect(calls).toEqual([]);
});

it("reports each hosted capability as not run here, without naming a provider", async () => {
  policy("first-party-only");
  const text = await (await request("/api/capabilities")).text();
  const rows = (JSON.parse(text) as { capabilities: { id: string; area: string; state: string; reason: string; message: string }[] }).capabilities;
  const hosted = rows.filter(r => (r.area === "generation" && r.id !== "generation.video") || (r.area === "analysis" && r.id !== "analysis.commands"));
  expect(hosted.length).toBeGreaterThan(5);
  for (const row of hosted) expect(row).toMatchObject({ state: "disabled", reason: "runtime_not_permitted" });
  // Written changes are read by fixed rules here, not by a hosted model.
  expect(rows.find(r => r.id === "analysis.commands")).toMatchObject({ state: "available", reason: "ok" });
  expect(rows.find(r => r.area === "sign-in")?.reason).not.toBe("runtime_not_permitted");
});
