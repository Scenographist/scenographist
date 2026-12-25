/**
 * #360: a provider key alone never lets Studio spend. Runs with the committed
 * setting; every other test turns it on in setup.ts. No provider is contacted.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import pricingSource from "../services/pricing.ts?raw";
import { evaluateCapabilities } from "../services/capabilities";
import { studioJobs } from "../services/pricing";

const KEYS = ["MESHY_API_KEY", "TRIPO_API_KEY", "WORLDLABS_API_KEY"] as const;
const keys = env as unknown as Record<string, string | undefined>;
let user: TestUser, sceneId: string;
const rows = async () => (await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first<number>("n"))!;
const post = (path: string, body: object) => requestAs(user, path, json("POST", body));
const reason = async (res: Response) => ((await res.json()) as { details?: { reason?: string } }).details?.reason;

beforeEach(async () => {
  await resetDatabase();
  studioJobs.approved = false;
  for (const key of KEYS) keys[key] = "synthetic";
  user = await registerUser("gate@example.test");
  const scene = await createScene(user);
  sceneId = scene.id;
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  vi.spyOn(env.GENERATION_QUEUE, "send").mockRejectedValue(new Error("nothing may be queued"));
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("nothing may be sent"));
});
afterEach(() => {
  expect(env.GENERATION_QUEUE.send).not.toHaveBeenCalled();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  studioJobs.approved = true;
  for (const key of KEYS) delete keys[key];
});

it("is committed switched off", () => {
  expect(pricingSource).toContain("export const studioJobs = { approved: false, charge: true };");
});

it("refuses objects, whole scenes and worlds before anything is saved or queued", async () => {
  const before = await getScene(user, sceneId);
  for (const [path, body] of [
    ["dress", { objectId: "deck", quality: "draft" }],
    ["dress", { objectId: "deck", quality: "final", provider: "meshy" }],
    ["dress-all", { objects: [{ objectId: "deck", quality: "draft" }] }],
    ["worlds", { source: "text", prompt: "A quiet harbour", quality: "draft" }],
  ] as const) {
    const res = await post(`/api/scenes/${sceneId}/${path}`, body);
    expect([path, res.status, await reason(res)]).toEqual([path, 503, "price_missing"]);
  }
  expect(await rows()).toBe(0);
  expect(await getScene(user, sceneId)).toEqual(before);
});

it("refuses to retry or regenerate a job from before", async () => {
  await env.DB.prepare(
    `INSERT INTO generation_jobs (id, user_id, kind, status, prompt, refined_prompt, provider, scene_id, object_id, quality, cost_credits, request_json, created_at, updated_at)
     VALUES ('old', ?, 'object', 'failed', 'p', 'p', 'tripo', ?, 'deck', 'draft', 5, ?, '2026-01-01', '2026-01-01')`,
  ).bind(user.id, sceneId, JSON.stringify({ kind: "object", provider: "tripo", quality: "draft", userId: user.id, sceneId, objectId: "deck", prompt: "p" })).run();
  for (const action of ["retry", "regenerate"]) {
    const res = await post(`/api/jobs/old/${action}`, {});
    expect([action, res.status, await reason(res)]).toEqual([action, 503, "price_missing"]);
  }
  expect(await rows()).toBe(1);
  expect(await env.DB.prepare("SELECT superseded_by FROM generation_jobs WHERE id = 'old'").first("superseded_by")).toBeNull();
});

it("says the same in the capability list and the Studio options, and names a missing key first", async () => {
  const states = () => evaluateCapabilities(env).capabilities.filter((c) => /^generation\.(object|world)\./.test(c.id));
  expect(states().length).toBeGreaterThanOrEqual(3);
  for (const c of states()) expect([c.id, c.state, c.reason]).toEqual([c.id, "disabled", "price_missing"]);
  const options = (await (await requestAs(user, "/api/dress/options")).json()) as { providers: { available: boolean }[] };
  expect(options.providers.some((p) => p.available)).toBe(false);
  for (const key of KEYS) delete keys[key];
  for (const c of states()) expect([c.id, c.reason]).toEqual([c.id, "setting_missing"]);
  expect((await request("/api/capabilities")).status).toBe(200);
});
