/**
 * #159, #547: once a provider has accepted a job, every way of giving up on it
 * without the provider's own final answer leaves the outcome unknown. Such a
 * job keeps its quote and task, and cannot be sent again. Synthetic providers.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { registerAdapter, type PollResult } from "../services/adapters";
import { overrideProvider } from "../services/providers";
import { priceTable } from "../services/pricing";
import { cancelJob, getJob, insertJob, retryJob } from "../services/jobs";
import { startJob, type GenerationMessage, type GenerationRequest } from "../queue";
import type { WorldParams } from "../../shared/world";
import type { GenerationJob } from "../../shared/dress";

let user: TestUser, sceneId: string, sent: GenerationMessage[];
const undo: (() => unknown)[] = [];
const start = vi.fn(async () => ({ taskId: "remote", stage: "model", quality: "draft" as const }));
const poll = vi.fn<() => Promise<PollResult>>();
const cancelRemote = vi.fn(async () => {});
const settings = env as unknown as Record<string, string | undefined>;
const stub = (id: string) => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id));
const alarm = (id: string) => runDurableObjectAlarm(stub(id));
const rows = async () => (await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first<number>("n"))!;
const row = (id: string) =>
  env.DB.prepare("SELECT status, status_reason, provider_job_id, cost_credits, output_keys FROM generation_jobs WHERE id = ?").bind(id).first();
const world = async () => (await getScene(user, sceneId)).objects.find((o) => o.kind === "world")! as unknown as { id: string; params: WorldParams };

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("unknown-outcome@example.test");
  sceneId = (await createScene(user)).id;
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  sent = [];
  start.mockClear(); cancelRemote.mockClear();
  poll.mockReset().mockResolvedValue({ status: "running", progress: 5 });
  for (const provider of ["tripo", "worldlabs"] as const)
    undo.push(overrideProvider(provider, { termsStatus: "confirmed", checkedOn: "2026-12-25", doc: provider }));
  undo.push(registerAdapter({ kind: "object", provider: "tripo", secret: "TRIPO_API_KEY", start, poll, cancel: cancelRemote }));
  settings.TRIPO_API_KEY = settings.WORLDLABS_API_KEY = "synthetic";
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as GenerationMessage); return undefined as never; });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ operation_id: "op-1", done: false }));
});
afterEach(() => {
  vi.restoreAllMocks();
  while (undo.length) undo.pop()!();
  for (const name of ["TRIPO_API_KEY", "WORLDLABS_API_KEY", "EXECUTION_POLICY"]) delete settings[name];
});

async function accepted() {
  const job = await insertJob(env, {
    userId: user.id, sceneId, objectId: "deck",
    request: { kind: "object", provider: "tripo", quality: "draft", userId: user.id, sceneId, objectId: "deck", prompt: "Synthetic" } as GenerationRequest,
  });
  expect(await startJob(sent[0], env)).toBe("started");
  return job;
}
const lastAttempt = (id: string) => runInDurableObject(stub(id), async (_, state) => {
  const job = await state.storage.get<Record<string, unknown>>("job");
  await state.storage.put("job", { ...job, attempts: 39 });
});

it.each<[string, (id: string) => unknown]>([
  ["no answer before the last check", lastAttempt],
  ["provider errors until the last check", async (id) => { poll.mockRejectedValue(new Error("synthetic")); await lastAttempt(id); }],
  ["hosted generation switched off", () => { settings.EXECUTION_POLICY = "first-party-only"; }],
  ["provider key removed", () => { delete settings.TRIPO_API_KEY; }],
  ["provider clearance withdrawn", () => { undo.push(overrideProvider("tripo", { termsStatus: "blocked", checkedOn: "2026-12-25", doc: "tripo" })); }],
  ["scene removed", () => env.DB.prepare("DELETE FROM scenes WHERE id = ?").bind(sceneId).run()],
  ["price changed", () => {
    const price = priceTable.find((p) => p.kind === "object" && p.provider === "tripo" && p.quality === "draft")!, credits = price.credits;
    price.credits++; undo.push(() => { price.credits = credits; });
  }],
])("keeps an accepted job unresolved after: %s", async (_, change) => {
  const job = await accepted();
  await change(job.id);
  await alarm(job.id);
  expect(await row(job.id)).toEqual({ status: "failed", status_reason: "provider-outcome-unknown", provider_job_id: "remote", cost_credits: 5, output_keys: "[]" });
  expect(await getJob(env, user.id, job.id)).toMatchObject({ reconciliationRequired: true });
  await expect(retryJob(env, user.id, job.id)).rejects.toMatchObject({ status: 409 });
  // A late alarm or a repeated message changes nothing and sends nothing.
  poll.mockResolvedValue({ status: "succeeded", outputs: [{ url: "https://cdn.test/a.glb", format: "glb" }] });
  const before = await row(job.id);
  await alarm(job.id); await startJob(sent[0], env);
  expect([await row(job.id), await rows(), start.mock.calls.length]).toEqual([before, 1, 1]);
});

it("treats rows saved before this rule the same way", async () => {
  const job = await accepted();
  await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', error = 'Generation timed out' WHERE id = ?").bind(job.id).run();
  await expect(retryJob(env, user.id, job.id)).rejects.toMatchObject({ status: 409 });
});

it("control: a job the provider itself reports as failed can still be retried", async () => {
  const job = await accepted();
  poll.mockResolvedValue({ status: "failed", error: "Synthetic refusal" });
  await alarm(job.id);
  expect(await row(job.id)).toMatchObject({ status: "failed", status_reason: null });
  expect((await retryJob(env, user.id, job.id)).status).toBe("queued");
});

const text = { source: "text", prompt: "a city at dusk", quality: "draft" };
async function createWorld() {
  const res = await requestAs(user, `/api/scenes/${sceneId}/worlds`, json("POST", text));
  expect(res.status).toBe(202);
  return ((await res.json()) as { job: GenerationJob }).job;
}

it.each(["before it is sent", "while it runs"])("a world cancelled %s no longer shows as generating, and can be generated again", async (when) => {
  const job = await createWorld();
  if (when === "while it runs") await startJob(sent[0], env);
  await Promise.all([cancelJob(env, user.id, job.id, "Changed my mind"), cancelJob(env, user.id, job.id, "Changed my mind")]);
  const node = await world();
  expect(node.params).toMatchObject({ state: "failed", error: "Changed my mind" });
  expect((await requestAs(user, `/api/scenes/${sceneId}/worlds`, json("POST", { ...text, worldId: node.id }))).status).toBe(202);
  // Repeating the old cancel leaves the new run alone.
  await cancelJob(env, user.id, job.id);
  expect((await world()).params.state).toBe("queued");
});

it("a world with an unknown outcome says so, and is not generated again until that is resolved", async () => {
  const job = await createWorld();
  await startJob(sent[0], env);
  await lastAttempt(job.id);
  await alarm(job.id);
  const node = await world();
  expect(node.params).toMatchObject({ state: "failed", error: "Generation timed out; inspect the provider before retrying" });
  const again = await requestAs(user, `/api/scenes/${sceneId}/worlds`, json("POST", { ...text, worldId: node.id }));
  expect(again.status).toBe(409);
  expect([await rows(), (await world()).params]).toEqual([1, node.params]);
});
