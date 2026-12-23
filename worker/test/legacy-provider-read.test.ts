/**
 * What the retired providers produced stays readable without them (#453).
 * The live price rows of those providers are taken out and no provider key is
 * set, which is the state #453 leaves behind, and every outbound path is
 * recorded. This file must not import an adapter that #453 deletes.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit as postOps, getScene, primitive } from "./scene-fixtures";
import { providerGlb, providerSpz } from "./fixtures/provider-assets";
import { LEGACY_FAILED_JOB, LEGACY_JOBS, LEGACY_RATE_CARD, LEGACY_RECEIPT, UNVERSIONED_RECEIPT } from "./fixtures/legacy-provider-records";
import { priceTable } from "../services/pricing";
import { cardByVersion, createCatalog, lookupRate, type RateCard } from "../../shared/pricing/rate-catalog";
import { describeHistoricalReceipt } from "../../shared/pricing/settlement";
import { defaultWorldParams, newWorldObject } from "../../shared/world";
import type { Scene } from "../../shared/scene";

const RETIRED = ["meshy", "tripo", "worldlabs", "workersai", "workersai-vision"];
const WHEN = "2026-12-01T10:00:00.000Z";
let user: TestUser, scene: Scene, outbound: string[];
const livePrices = [...priceTable];
const key = (file: string) => `users/${user.id}/generated/${file}`;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("legacy@example.test");
  scene = await createScene(user, { title: "Legacy exhibition" });
  priceTable.splice(0, priceTable.length, ...livePrices.filter((r) => !RETIRED.includes(r.provider)));
  outbound = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    outbound.push(`fetch ${String(input instanceof Request ? input.url : input)}`);
    throw new Error("Outbound request in a legacy read");
  });
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async () => {
    outbound.push("queue");
    return undefined as never;
  });
  vi.spyOn(env.AI, "run").mockImplementation((async () => {
    outbound.push("ai");
    throw new Error("Model call in a legacy read");
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  priceTable.splice(0, priceTable.length, ...livePrices);
});

async function storeJob(job: { id: string; kind: string; provider: string; objectId: string; quality: string; credits: number; file?: string }) {
  await env.DB.prepare(
    `INSERT INTO generation_jobs (id, user_id, kind, mode, status, prompt, provider, provider_job_id, r2_key, error, scene_id, object_id,
       quality, cost_credits, progress, output_keys, created_at, updated_at, started_at, finished_at)
     VALUES (?, ?, ?, '3D', ?, 'legacy prompt', ?, 'task-1', ?, ?, ?, ?, ?, ?, 100, ?, ?, ?, ?, ?)`,
  )
    .bind(job.id, user.id, job.kind, job.file ? "succeeded" : "failed", job.provider, job.file ? key(job.file) : null, job.file ? null : "Provider error", scene.id,
      job.objectId, job.quality, job.credits, JSON.stringify(job.file ? [key(job.file)] : []), WHEN, WHEN, WHEN, WHEN)
    .run();
}
async function edit(ops: unknown[]) {
  const res = await postOps(user, scene.id, ops);
  expect(res.status, await res.clone().text()).toBe(200);
}
async function read<T = any>(path: string): Promise<T> {
  const res = await requestAs(user, path);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}
async function bytes(path: string) {
  const res = await requestAs(user, path);
  expect(res.status, path).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

it("opens a legacy scene with its generated asset and world, byte for byte", async () => {
  await env.BUCKET.put(key("chair.glb"), providerGlb(), { httpMetadata: { contentType: "model/gltf-binary" } });
  await env.BUCKET.put(key("world.spz"), providerSpz());
  const world = newWorldObject("legacy-world", scene.bounds, "Legacy world", defaultWorldParams({
    source: "text", prompt: "a city at dusk", state: "succeeded", splatKey: key("world.spz"), splatFormat: "spz", pointCount: 1, metricScale: 1.5, groundOffset: -0.42,
  }));
  await edit([
    { type: "add", object: primitive("platform", "legacy-chair", { asset: key("chair.glb"), status: "final" }) },
    { type: "add", object: world },
  ]);
  const opened = await getScene(user, scene.id);
  const chair = opened.objects.find((o) => o.id === "legacy-chair")!, node = opened.objects.find((o) => o.id === "legacy-world")!;
  expect(chair).toMatchObject({ asset: key("chair.glb"), status: "final", provenance: "visual only" });
  expect(node).toMatchObject({ provenance: "visual only", params: { state: "succeeded", splatKey: key("world.spz"), metricScale: 1.5, groundOffset: -0.42 } });
  expect(await bytes(`/api/assets/${chair.asset}`)).toEqual(new Uint8Array(providerGlb()));
  expect(await bytes(`/api/assets/${key("world.spz")}`)).toEqual(new Uint8Array(providerSpz()));
  expect(outbound).toEqual([]);
});

it("lists legacy runs with the credits they were charged, and no price to run them again", async () => {
  await edit([{ type: "add", object: primitive("platform", "legacy-chair") }]);
  for (const job of [...LEGACY_JOBS, LEGACY_FAILED_JOB]) await storeJob(job);
  const spent = LEGACY_JOBS.reduce((sum, j) => sum + j.credits, 0);

  const dress = await read(`/api/scenes/${scene.id}/dress/jobs`);
  expect(dress.creditsSpent).toBe(spent);
  for (const job of LEGACY_JOBS)
    expect(dress.jobs.find((j: { id: string }) => j.id === job.id)).toMatchObject({ provider: job.provider, costCredits: job.credits, assetKey: key(job.file) });

  expect((await read(`/api/scenes/${scene.id}/objects/legacy-chair/candidates`)).map((j: { id: string }) => j.id).sort())
    .toEqual(["job-legacy-failed", "job-legacy-meshy", "job-legacy-tripo"]);
  expect((await read(`/api/scenes/${scene.id}/worlds/legacy-world/jobs`))[0]).toMatchObject({ provider: "worldlabs", costCredits: 124 });
  expect(await read("/api/generate/jobs")).toHaveLength(4);
  expect(await read("/api/generate/jobs/job-legacy-meshy")).toMatchObject({ status: "succeeded", url: `/api/assets/${key("chair.glb")}` });
  await read("/api/generate/jobs/job-legacy-world/detail");

  const children = (await read("/api/jobs/tree")).scenes.flatMap((s: { jobs: unknown[] }) => s.jobs) as { id: string; cost: number; retryCost: number | null }[];
  expect(children.find((j) => j.id === "job-legacy-meshy")).toMatchObject({ cost: 30 });
  // The charge is kept; the price of a new run is unknown, not zero.
  expect(children.find((j) => j.id === "job-legacy-failed")).toMatchObject({ cost: 20, retryCost: null });
  expect(outbound).toEqual([]);
});

it("reads an old price-card version and the receipts that name it", () => {
  const catalog = createCatalog([JSON.parse(LEGACY_RATE_CARD) as RateCard]);
  const receipt = JSON.parse(LEGACY_RECEIPT) as { rateVersion: string };
  expect(cardByVersion(catalog, receipt.rateVersion)).toEqual(JSON.parse(LEGACY_RATE_CARD));
  expect(lookupRate(catalog, receipt.rateVersion, "@cf/meta/llama-3.1-8b-instruct", "input-token").ok).toBe(true);
  expect(describeHistoricalReceipt(receipt)).toEqual({ kind: "catalog", rateVersion: receipt.rateVersion });
  expect(describeHistoricalReceipt(JSON.parse(UNVERSIONED_RECEIPT))).toEqual({ kind: "legacy-unversioned", credits: 30 });
  expect(outbound).toEqual([]);
});

/**
 * Not ready for #453 yet: opening a breakdown a model wrote quotes a new run
 * from the live price table, so it is refused once the Workers AI rows are
 * gone. The change that removes those rows must turn this into a 200.
 */
it("shows that a model-written breakdown still needs the live Workers AI price to open", async () => {
  await env.DB.prepare(
    `INSERT INTO breakdowns (id, user_id, project_id, brief, discipline, header, rows, status, model_id, quoted_credits, created_at, updated_at)
     VALUES ('legacy-breakdown', ?, ?, 'A plinth', 'stage', '{}', '[]', 'draft', '@cf/meta/llama-3.1-8b-instruct', 1, ?, ?)`,
  ).bind(user.id, scene.projectId, WHEN, WHEN).run();
  const open = () => requestAs(user, "/api/breakdowns/legacy-breakdown");
  const refused = await open();
  expect(refused.status).toBe(400);
  expect(await refused.text()).toContain("No price for breakdown");
  priceTable.splice(0, priceTable.length, ...livePrices);
  expect((await open()).status).toBe(200);
  expect(outbound).toEqual([]);
});
