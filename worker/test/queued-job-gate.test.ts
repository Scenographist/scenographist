/**
 * A job already in the queue is refused when it is about to be sent, unless it
 * has an approved price and reserved credits (#943 review). Rows are written by
 * hand, as an earlier release or a dead-letter replay leaves them. Runs with the
 * committed setting; prices are switched on only where a test says so. Providers
 * are stand-ins.
 */
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { pricePictures } from "./fixtures/picture-prices";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { handleQueueBatch, type GenerationRequest, type QueueBody } from "../queue";
import { findAdapter, registerAdapter } from "../services/adapters";
import { NO_PRICE, NO_RESERVATION } from "../services/job-credits";
import { insertJob, retryJob } from "../services/jobs";
import { SubmissionBusy, SubmissionUnknown } from "../lib/providerHttp";
import { priceTable, spendCeiling, studioJobs, type PriceRow } from "../services/pricing";
import { overrideProvider } from "../services/providers";
import { workspaceCreditBalance } from "../services/workspace-credits";
import { defaultWorldParams, newWorldObject } from "../../shared/world";
import { userRoot } from "../lib/storage-keys";

const SETTINGS = { MESHY_API_KEY: "synthetic", TRIPO_API_KEY: "synthetic", WORLDLABS_API_KEY: "synthetic", SAM3D_API_KEY: "synthetic", SAM3D_ENDPOINT: "https://api.runpod.ai/v2/synthetic", PUBLIC_ORIGIN: "https://app.example.test" };
const FUNDED = 500_000_000, FREE = { available: FUNDED, reserved: 0, spent: 0 };
// No price is approved for these two; the synthetic ones exist only in the tests that add them.
const LATER: PriceRow[] = [["segmentation", "tripo"], ["image_layout", "sam3d"]].map(([kind, provider]) => ({ kind, provider, quality: "draft", credits: 3, minutes: 1 }));
let user: TestUser, sceneId: string, image: string, model: string, sent: QueueBody[];
const undo: (() => unknown)[] = [];
const start = vi.fn();

const stub = (id: string) => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id));
const row = (id: string) => env.DB.prepare("SELECT status, error, status_reason, cost_credits, started_at, provider_job_id FROM generation_jobs WHERE id = ?").bind(id).first();
const refused = (error: string) => ({ status: "failed", error, status_reason: null, cost_credits: null, started_at: null, provider_job_id: null });
const reservations = () => env.DB.prepare("SELECT count(*) AS n FROM workspace_credit_reservations").first<number>("n");
async function deliver(body: QueueBody, attempts = 1) {
  const outcome: string[] = [];
  await handleQueueBatch({ queue: "test", ackAll() {}, retryAll() {}, messages: [{
    id: "m", timestamp: new Date(), body, attempts, ack: () => outcome.push("ack"), retry: () => outcome.push("retry"),
  }] } as unknown as MessageBatch<QueueBody>, env);
  return outcome;
}
/** One valid request of each kind that can be on the queue. */
function requestOf(kind: string, provider: string, quality: string | null): GenerationRequest {
  const base = { kind, provider, userId: user.id, prompt: "Synthetic", ...(quality ? { quality } : {}) };
  return ({
    prompt: base,
    object: { ...base, sceneId, objectId: "deck" },
    world: { ...base, sceneId, objectId: "world", request: { source: "text", textPrompt: "Synthetic" } },
    segmentation: { ...base, sceneId, objectId: "deck", request: { assetKey: model, granularity: "simple" } },
    image_layout: { ...base, sceneId, request: { assetKey: image, scale: 1 }, referenceKey: image },
  } as Record<string, unknown>)[kind] as GenerationRequest;
}
/** A row as an earlier release wrote it, without a reservation. */
async function queued(kind: string, provider: string, quality: string | null, cost: number | null) {
  const request = requestOf(kind, provider, quality), jobId = `old-${kind}`;
  const { sceneId: scene = null, objectId = null } = request as { sceneId?: string; objectId?: string };
  await env.DB.prepare(
    `INSERT INTO generation_jobs (id, user_id, kind, status, prompt, refined_prompt, provider, scene_id, object_id, quality, cost_credits, request_json, created_at, updated_at)
     VALUES (?, ?, ?, 'queued', 'p', 'p', ?, ?, ?, ?, ?, ?, '2026-01-01', '2026-01-01')`,
  ).bind(jobId, user.id, kind, provider, scene, objectId, quality, cost, JSON.stringify(request)).run();
  return { jobId, message: { ...request, jobId } as QueueBody };
}
async function recover(jobId: string) {
  await stub(jobId).fetch("https://do/enqueue", { method: "POST", body: JSON.stringify({ jobId, userId: user.id }) });
  expect(await runDurableObjectAlarm(stub(jobId))).toBe(true);
}
function approve(...rows: PriceRow[]) {
  studioJobs.approved = true;
  spendCeiling.approved = { accountCredits: 500, totalCredits: 500, days: 30 };
  priceTable.push(...rows);
  undo.push(() => { spendCeiling.approved = null; for (const r of rows) if (priceTable.includes(r)) priceTable.splice(priceTable.indexOf(r), 1); });
}

beforeEach(async () => {
  await resetDatabase();
  studioJobs.approved = false;
  studioJobs.charge = true;
  undo.push(() => { studioJobs.approved = true; studioJobs.charge = false; });
  Object.assign(env, SETTINGS);
  user = await registerUser("queued-gate@example.test");
  image = `${userRoot(user.id)}2026-01-01/one.png`;
  model = `${userRoot(user.id)}models/one.glb`;
  sceneId = (await createScene(user)).id;
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck", { asset: model }) }])).status).toBe(200);
  const world = newWorldObject("world", { width: 10, depth: 10, height: 5 }, "World", defaultWorldParams({ state: "queued" }));
  expect((await edit(user, sceneId, [{ type: "add", object: world }])).status).toBe(200);
  await env.BUCKET.put(image, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, ?)").bind(user.id, FUNDED).run();
  start.mockReset().mockResolvedValue({ taskId: "remote", stage: "task", quality: null });
  for (const [kind, provider] of [["prompt", "meshy"], ["object", "meshy"], ["object", "tripo"], ["world", "worldlabs"], ["segmentation", "tripo"], ["image_layout", "sam3d"]])
    undo.push(registerAdapter({ ...findAdapter(kind, provider)!, start }));
  for (const id of ["tripo", "worldlabs", "sam3d"] as const)
    undo.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-27", doc: id }));
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as QueueBody); return undefined as never; });
  vi.spyOn(env.GENERATION_QUEUE, "sendBatch").mockImplementation(async (batch) => { for (const m of batch) sent.push(m.body as QueueBody); return undefined as never; });
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("nothing may be sent"));
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  while (undo.length) undo.pop()!();
  for (const name of Object.keys(SETTINGS)) delete (env as unknown as Record<string, unknown>)[name];
});

describe.each<[string, string, string | null, number | null]>([
  ["prompt", "meshy", null, null],
  ["object", "tripo", "draft", 5],
  ["object", "meshy", "final", 30],
  ["world", "worldlabs", "draft", 13],
  ["segmentation", "tripo", "draft", 3],
  ["image_layout", "sam3d", null, null],
])("an old %s job on %s (%s) with no approved price", (kind, provider, quality, cost) => {
  const ended = async (jobId: string) => {
    expect(start).not.toHaveBeenCalled();
    expect([await row(jobId), await reservations(), await workspaceCreditBalance(env.DB, user.id)]).toEqual([refused(NO_PRICE), 0, FREE]);
    if (kind === "world")
      expect((await getScene(user, sceneId)).objects.find((o) => o.id === "world")!.params).toMatchObject({ state: "failed", error: NO_PRICE });
  };

  it("is refused on its first delivery, also with every slot in use, and a dead-letter replay changes nothing", async () => {
    const { jobId, message } = await queued(kind, provider, quality, cost);
    for (let i = 0; i < 4; i++)
      await env.DB.prepare("INSERT INTO generation_jobs (id, user_id, kind, status, prompt, provider) VALUES (?, ?, 'object', 'running', 'p', 'tripo')").bind(`busy-${i}`, user.id).run();
    expect(await deliver(message)).toEqual(["ack"]);
    await ended(jobId);
    const before = await env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ?").bind(jobId).first();
    expect(await deliver(message, 9)).toEqual(["ack"]);
    expect(await env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ?").bind(jobId).first()).toEqual(before);
    expect(sent).toEqual([]);
  });

  it("is refused by enqueue recovery, without queueing it again", async () => {
    const { jobId } = await queued(kind, provider, quality, cost);
    await recover(jobId);
    await ended(jobId);
    expect(sent).toEqual([]);
    expect(await runDurableObjectAlarm(stub(jobId))).toBe(false);
  });
});

it("tells the person why in the job itself", async () => {
  const { jobId, message } = await queued("prompt", "meshy", null, null);
  await deliver(message);
  expect(await (await requestAs(user, `/api/generate/jobs/${jobId}`)).json()).toMatchObject({ status: "failed", error: NO_PRICE });
  await expect(retryJob(env, user.id, jobId)).rejects.toMatchObject({ status: 409 });
});

it("refuses to retry an old layout without a price, and writes no new job", async () => {
  const { jobId, message } = await queued("image_layout", "sam3d", null, null);
  await deliver(message);
  await expect(retryJob(env, user.id, jobId)).rejects.toMatchObject({ status: 503, details: { reason: "price_missing" } });
  expect(await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first("n")).toBe(1);
});

it("still refuses 3D from a prompt, and a job that reserved nothing, once prices are approved", async () => {
  approve();
  const prompt = await queued("prompt", "meshy", null, null);
  await deliver(prompt.message);
  expect(await row(prompt.jobId)).toEqual(refused(NO_PRICE));
  const object = await queued("object", "tripo", "draft", 5);
  await deliver(object.message, 3);
  expect(await row(object.jobId)).toEqual(refused(NO_RESERVATION));
  const world = await queued("world", "worldlabs", "draft", 13);
  await recover(world.jobId);
  expect(await row(world.jobId)).toEqual(refused(NO_RESERVATION));
  expect([start.mock.calls.length, sent, await workspaceCreditBalance(env.DB, user.id)]).toEqual([0, [], FREE]);
});

it("returns the reserved credits when the price is withdrawn while a job waits", async () => {
  approve();
  for (const how of ["queue", "recovery"]) {
    studioJobs.approved = true;
    const job = await insertJob(env, { userId: user.id, sceneId, objectId: "deck", request: requestOf("object", "tripo", "draft") });
    expect((await workspaceCreditBalance(env.DB, user.id))!.reserved).toBe(5_000_000);
    studioJobs.approved = false;
    if (how === "queue") await deliver(sent.pop()!); else await recover(job.id);
    expect([how, await row(job.id), await workspaceCreditBalance(env.DB, user.id)]).toEqual([how, refused(NO_PRICE), FREE]);
  }
  expect(start).not.toHaveBeenCalled();
});

describe("what works today keeps working", () => {
  // Every row of the price table that goes through the queue. Breakdowns do not: their route calls the model itself.
  const priced = [...priceTable.filter((r) => findAdapter(r.kind, r.provider)), ...LATER];

  it("covers every priced kind that uses the queue", () => {
    expect(priced.map((r) => `${r.kind} ${r.provider} ${r.quality}`)).toEqual([
      "object meshy draft", "object meshy final", "object tripo draft", "object tripo final",
      "world worldlabs draft", "world worldlabs final", "segmentation tripo draft", "image_layout sam3d draft",
    ]);
    expect(priceTable.filter((r) => !findAdapter(r.kind, r.provider)).map((r) => r.kind)).toEqual(["breakdown", "breakdown"]);
  });

  it.each(priced)("sends $kind on $provider ($quality) once when its price is approved and reserved, also after recovery", async ({ kind, provider, quality, credits }) => {
    approve(...LATER);
    // A split reads its model from storage unless a recent provider task made it.
    if (kind === "segmentation")
      await env.DB.prepare("INSERT INTO generation_jobs (id, user_id, kind, status, prompt, provider, provider_job_id, r2_key, scene_id, object_id) VALUES ('source', ?, 'object', 'succeeded', 'p', 'tripo', 'made', ?, ?, 'deck')").bind(user.id, model, sceneId).run();
    const request = requestOf(kind, provider, quality) as GenerationRequest & { objectId?: string };
    const job = await insertJob(env, { userId: user.id, sceneId, objectId: request.objectId, request });
    // Enqueue recovery sends the same message again; only one of the two starts.
    expect(await runDurableObjectAlarm(stub(job.id))).toBe(true);
    expect(sent).toEqual([{ ...request, jobId: job.id }, { ...request, jobId: job.id }]);
    for (const message of sent) expect(await deliver(message)).toEqual(["ack"]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(await row(job.id)).toMatchObject({ status: "running", error: null, provider_job_id: "remote", cost_credits: credits });
    expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: FUNDED - credits * 1_000_000, reserved: credits * 1_000_000, spent: 0 });
  });

  it("still makes an export package, which is free, with no price approved", async () => {
    const res = await requestAs(user, `/api/scenes/${sceneId}/exports`, json("POST", { kind: "engine", options: { target: "ue5" } }));
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    while (sent.length) expect(await deliver(sent.shift()!)).toEqual(["ack"]);
    expect(await env.DB.prepare("SELECT status FROM export_packages WHERE id = ?").bind(id).first("status")).toBe("succeeded");
    expect(await reservations()).toBe(0);
  });
});

describe("a World that cannot be started", () => {
  const world = async () => (await getScene(user, sceneId)).objects.find((o) => o.id === "world")!.params;
  /** A World with a price and reserved credits, waiting on the queue. */
  async function waiting(change: Record<string, unknown> = {}) {
    approve();
    const job = await insertJob(env, { userId: user.id, sceneId, objectId: "world", request: { ...requestOf("world", "worldlabs", "draft"), ...change } as GenerationRequest });
    expect((await workspaceCreditBalance(env.DB, user.id))!.reserved).toBe(13_000_000);
    return { jobId: job.id, message: sent.at(-1)! };
  }

  it("shows why in the scene, and costs nothing, when its picture is missing", async () => {
    // Work that starts from a picture has a price of its own.
    onTestFinished(pricePictures(13));
    const { jobId, message } = await waiting({ referenceKey: `${userRoot(user.id)}2026-01-01/gone.png` });
    expect(await deliver(message)).toEqual(["ack"]);
    expect(await row(jobId)).toEqual(refused("Reference image not found"));
    expect(await world()).toMatchObject({ state: "failed", error: "Reference image not found" });
    expect([start.mock.calls.length, await workspaceCreditBalance(env.DB, user.id)]).toEqual([0, FREE]);
  });

  it("stays waiting while it is tried again, and shows the reason after the last try", async () => {
    const { jobId, message } = await waiting();
    start.mockRejectedValue(new SubmissionBusy());
    expect(await deliver(message)).toEqual(["retry"]);
    expect(await world()).toMatchObject({ state: "queued" });
    expect(await deliver(message, 3)).toEqual(["ack"]);
    expect(await row(jobId)).toEqual(refused("The provider is busy. Try again later."));
    expect(await world()).toMatchObject({ state: "failed", error: "The provider is busy. Try again later." });
    expect(await workspaceCreditBalance(env.DB, user.id)).toEqual(FREE);
  });

  it("stops showing as generating when the provider's answer was lost, and keeps its credits reserved", async () => {
    start.mockRejectedValue(new SubmissionUnknown());
    const { jobId, message } = await waiting();
    await deliver(message);
    expect(await row(jobId)).toMatchObject({ status: "failed", status_reason: "provider-outcome-unknown", cost_credits: 13 });
    expect(await world()).toMatchObject({ state: "failed", error: new SubmissionUnknown().message });
    expect((await workspaceCreditBalance(env.DB, user.id))!.reserved).toBe(13_000_000);
  });
});
