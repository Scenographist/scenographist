/**
 * #1079, #1080: paid work outside Dress: breakdowns, splits, layouts and typed
 * commands, and what Queue says each job was charged. Charging is on, with a
 * synthetic ceiling, prices and providers; nothing is sent or paid.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobDetail, JobTree } from "../../shared/schema";
import { TEST_ORIGIN, ageReservations, fundWallet, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { makeGlb } from "./fixtures/parts-glb";
import { createApp } from "../index";
import { registerAdapter } from "../services/adapters";
import { cancelJob, insertJob } from "../services/jobs";
import { settleJobCredits } from "../services/job-credits";
import { evaluateCapabilities } from "../services/capabilities";
import { priceTable, spendCeiling, studioJobs, type PriceRow } from "../services/pricing";
import { overrideProvider } from "../services/providers";
import { COMMAND_MODEL, defaultCommandModel, proposeCommand } from "../services/sceneCommands";
import { assistanceModel, overrideAssistanceModel, overrideRuntimePolicy, workersAiAllowedPolicy } from "../services/assistanceModels";
import { listHeldCredits } from "../services/admin/credits";
import { HELD_AFTER_SECONDS, workspaceCreditBalance } from "../services/workspace-credits";
import type { GenerationRequest } from "../queue";

const MICRO = 1_000_000, FUNDED = 20 * MICRO;
let user: TestUser, sceneId: string;
const undo: (() => unknown)[] = [];
const settings = env as unknown as Record<string, string | undefined>;
const balance = () => workspaceCreditBalance(env.DB, user.id);
const spent = (credits: number) => ({ available: FUNDED - credits * MICRO, reserved: 0, spent: credits * MICRO });
const all = () => env.DB.prepare("SELECT settled_microcredits AS settled, incurred_microcredits AS incurred FROM workspace_credit_reservations").all().then((r) => r.results);
const count = (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");
/** A new action at the price shown. */
const action = (provider: string, credits: number) => ({ prices: [{ credits, provider }], operationId: crypto.randomUUID() });
function price(row: PriceRow) {
  priceTable.push(row);
  undo.push(() => priceTable.splice(priceTable.indexOf(row), 1));
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("paid-calls@example.test");
  sceneId = (await createScene(user)).id;
  await fundWallet(user.id, FUNDED);
  studioJobs.charge = true;
  spendCeiling.approved = { accountCredits: 100, totalCredits: 100, days: 30 };
  undo.push(() => { studioJobs.charge = false; spendCeiling.approved = null; });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined as never);
});
afterEach(() => { vi.restoreAllMocks(); while (undo.length) undo.pop()!(); });

describe("a breakdown", () => {
  const good = { header: { period: "", mood: "", palette: [], performerCount: 0 }, missing: [],
    rows: [{ element: "Oak table", type: "set", quantity: 1, size: { width: 2, depth: 1, height: 0.8 }, material: "oak", sourcePhrase: "long oak table" }] };
  const shown = (credits = 1) => action("workersai", credits);
  let calls = 0, projectId = "";
  const post = (path: string, body: object, model: () => Promise<unknown>) => {
    const headers = { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: user.cookie };
    return createApp(async () => { calls++; return model(); }).fetch(new Request(`${TEST_ORIGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) }), env);
  };
  const run = (model: () => Promise<unknown>, extra: object = shown()) =>
    post("/api/breakdowns", { projectId, brief: "A small stage kitchen with one long oak table in the centre.", discipline: "stage", ...extra }, model);
  beforeEach(async () => {
    calls = 0;
    projectId = ((await (await requestAs(user, "/api/projects", json("POST", { title: "Set", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  });

  it("is refused before the model without credits", async () => {
    await fundWallet(user.id, 0);
    const r = await run(async () => good);
    expect([r.status, calls]).toEqual([402, 0]);
    expect(await r.json()).toMatchObject({ details: { credits: 1 } });
  });
  it("is charged once when it succeeds", async () => {
    expect((await run(async () => good)).status).toBe(201);
    expect([await all(), await balance()]).toEqual([[{ settled: MICRO, incurred: MICRO }], spent(1)]);
  });
  it("is not charged for an unusable answer, but that counts as spent", async () => {
    expect((await run(async () => ({ nonsense: true }))).status).toBe(502);
    expect(await all()).toEqual([{ settled: 0, incurred: MICRO }]);
  });
  it("stays reserved when the model gave no answer", async () => {
    expect((await run(async () => { throw new Error("synthetic outage"); })).status).toBe(503);
    expect(await all()).toEqual([{ settled: null, incurred: 0 }]);
    await ageReservations(HELD_AFTER_SECONDS + 1);
    expect((await listHeldCredits(env)).items).toMatchObject([{ capability: "generation.breakdown.workersai", provider: "workersai", waits: null }]);
  });
  it("does not run while no price is approved, charged or not", async () => {
    studioJobs.approved = false;
    try {
      for (studioJobs.charge of [true, false]) {
        const r = await run(async () => good);
        expect([r.status, ((await r.json()) as { details: { reason: string } }).details.reason]).toEqual([503, "price_missing"]);
      }
    } finally { studioJobs.approved = true; }
    expect([calls, await count("breakdowns"), await all()]).toEqual([0, 0, []]);
  });
  it.each([
    ["no price", {}, "confirmation_required"],
    ["a price but no id for the action", { prices: shown().prices }, "confirmation_required"],
    ["another price", shown(2), "price_changed"],
    ["another provider", action("workersai-vision", 1), "price_changed"],
  ])("does not run with %s", async (_, extra, reason) => {
    const r = await run(async () => good, extra);
    expect([r.status, await r.json()]).toMatchObject([409, { details: { reason, credits: 1 } }]);
    expect([calls, await count("breakdowns"), await all()]).toEqual([0, 0, []]);
  });
  it("runs once for one action, however often it is sent", async () => {
    const press = shown();
    const both = await Promise.all([run(async () => good, press), run(async () => good, press)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const ids = await Promise.all(both.map(async (r) => ((await r.json()) as { id: string }).id));
    expect([ids[0] === ids[1], calls, await count("breakdowns")]).toEqual([true, 1, 1]);
    const other = await run(async () => good, { ...press, brief: "Another brief: one tall steel door on the left of the stage." });
    expect([other.status, await other.json()]).toMatchObject([409, { details: { reason: "operation_reused" } }]);
    expect([calls, await balance()]).toEqual([1, spent(1)]);
  });
  it("needs a new confirmation for a retry, which counts once too", async () => {
    await run(async () => ({ nonsense: true }));
    const id = (await env.DB.prepare("SELECT id FROM breakdowns").first<string>("id"))!;
    const retry = (body: object, answer: unknown = { nonsense: true }) => post(`/api/breakdowns/${id}/retry`, body, async () => answer);
    expect((await retry({})).status).toBe(409);
    const press = shown();
    expect((await retry(press)).status).toBe(502);
    const again = await retry(press, good);
    expect([again.status, await again.json(), calls]).toMatchObject([200, { id, status: "failed" }, 2]);
    expect((await retry(shown(), good)).status).toBe(200);
    expect([calls, await balance()]).toEqual([3, spent(1)]);
  });
});

it("offers a breakdown only with approved prices and a spend limit", () => {
  undo.push(overrideRuntimePolicy(workersAiAllowedPolicy), overrideAssistanceModel({ ...assistanceModel(COMMAND_MODEL)!, status: "available", retiredOn: null }));
  const reason = () => evaluateCapabilities({ ...env, AI: {} } as unknown as typeof env).capabilities.find((c) => c.id === "analysis.breakdown")?.reason;
  expect(reason()).toBe("ok");
  spendCeiling.approved = null;
  expect(reason()).toBe("ceiling_missing");
  studioJobs.approved = false;
  try { expect(reason()).toBe("price_missing"); } finally { studioJobs.approved = true; }
});

it("never sends a typed command to a model, which has no price, but still reads it by the free rules", async () => {
  undo.push(overrideRuntimePolicy(workersAiAllowedPolicy), overrideAssistanceModel({ ...assistanceModel(COMMAND_MODEL)!, status: "available", retiredOn: null }));
  const run = vi.fn();
  const withModel = { ...env, AI: { run } } as unknown as typeof env;
  await expect(defaultCommandModel(withModel, {} as never)).rejects.toMatchObject({ status: 503 });
  const proposed = await proposeCommand(withModel, user.id, sceneId, { instruction: "Make the whole thing feel like a rainy evening", mentions: [] });
  expect(proposed).toMatchObject({ reader: "rules", reason: "not-read" });
  expect(run).not.toHaveBeenCalled();
});

describe("a split and a layout from an image", () => {
  const start = async () => { throw new Error("not sent here"); };
  let asset: string, picture: string;
  beforeEach(async () => {
    asset = `users/${user.id}/models/job-src.glb`; picture = `users/${user.id}/2026-12-29/asset-room.png`;
    await env.BUCKET.put(asset, makeGlb([{ name: "Seat", min: [0, 0, 0], max: [1, 1, 1] }]), { httpMetadata: { contentType: "model/gltf-binary" } });
    await env.BUCKET.put(picture, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
    expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "chair", { asset }) }])).status).toBe(200);
    settings.TRIPO_API_KEY = "synthetic"; undo.push(() => { delete settings.TRIPO_API_KEY; });
    undo.push(overrideProvider("tripo", { termsStatus: "confirmed", checkedOn: "2026-12-29", doc: "tripo" }));
    price({ kind: "segmentation", provider: "tripo", quality: "draft", credits: 3, minutes: 2 });
    price({ kind: "image_layout", provider: "tripo", quality: "draft", credits: 3, minutes: 2 });
    undo.push(registerAdapter({ kind: "image_layout", provider: "tripo", secret: "TRIPO_API_KEY", start, poll: start, cancel: async () => {} }));
  });
  const paths: [string, () => [string, object]][] = [
    ["split", () => [`/api/scenes/${sceneId}/objects/chair/split`, {}]],
    ["layout", () => [`/api/scenes/${sceneId}/image-layouts`, { assetKey: picture }]],
  ];
  it.each(paths)("%s: starts nothing without the price shown, or at another one", async (_, request) => {
    const [path, body] = request();
    for (const [extra, reason] of [[{}, "confirmation_required"], [action("tripo", 2), "price_changed"], [action("meshy", 3), "price_changed"]] as const) {
      const r = await requestAs(user, path, json("POST", { ...body, ...extra }));
      expect([r.status, await r.json()]).toMatchObject([409, { details: { reason, credits: 3, prices: [{ credits: 3, provider: "tripo" }] } }]);
    }
    expect([await count("generation_jobs"), await all()]).toEqual([0, []]);
  });
  it.each(paths)("%s: starts one job for one action, also when it is sent again after it ended", async (_, request) => {
    const [path, body] = request(), press = action("tripo", 3);
    const send = async () => {
      const r = await requestAs(user, path, json("POST", { ...body, ...press }));
      const answer = (await r.json()) as { jobId?: string; job?: { id: string }; details?: { reason: string } };
      return [r.ok, answer.jobId ?? answer.job?.id ?? answer.details?.reason];
    };
    const both = await Promise.all([send(), send()]);
    const first = both.find(([ok]) => ok)!;
    expect(first[1]).toMatch(/^job-/);
    // The one that arrives while the other is being started says so, or finds its job.
    for (const answer of both) expect([first, [false, "in_progress"]]).toContainEqual(answer);
    await cancelJob(env, user.id, first[1] as string);
    expect(await send()).toEqual(first);
    expect([await count("generation_jobs"), (await all()).length]).toEqual([1, 1]);
  });
});

it("shows in Queue what each job was charged (#1080)", async () => {
  settings.TRIPO_API_KEY = "synthetic"; undo.push(() => { delete settings.TRIPO_API_KEY; });
  undo.push(overrideProvider("tripo", { termsStatus: "confirmed", checkedOn: "2026-12-29", doc: "tripo" }));
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  const insert = () => insertJob(env, { userId: user.id, sceneId, objectId: "deck",
    request: { kind: "object", provider: "tripo", quality: "draft", userId: user.id, sceneId, objectId: "deck", prompt: "Synthetic" } as GenerationRequest });
  const charge = async (id: string) => {
    const tree = (await (await requestAs(user, "/api/jobs/tree")).json()) as JobTree;
    const detail = (await (await requestAs(user, `/api/generate/jobs/${id}/detail`)).json()) as JobDetail;
    const flat = (await (await requestAs(user, "/api/generate/jobs")).json()) as { id: string; charge: unknown }[];
    const child = tree.scenes.flatMap((s) => s.jobs).find((j) => j.id === id)!;
    expect([detail.charge, flat.find((j) => j.id === id)!.charge]).toEqual([child.charge, child.charge]);
    return child.charge;
  };
  const end = (id: string, set: string) => env.DB.prepare(`UPDATE generation_jobs SET ${set}, finished_at = ? WHERE id = ?`).bind(new Date().toISOString(), id).run();
  const paid = await insert();
  expect(await charge(paid.id)).toEqual({ state: "reserved", credits: 5, reason: null });
  await end(paid.id, "status = 'succeeded', started_at = created_at, provider_job_id = 'remote', r2_key = 'a', output_keys = '[\"a\"]'");
  await settleJobCredits(env, user.id, paid.id, { delivered: true });
  expect(await charge(paid.id)).toEqual({ state: "settled", credits: 5, reason: null });
  const unknown = await insert();
  await end(unknown.id, "status = 'failed', started_at = created_at, status_reason = 'provider-outcome-unknown'");
  expect(await charge(unknown.id)).toEqual({ state: "reserved", credits: 5, reason: "The provider's records decide this charge. Nothing more is charged meanwhile." });
  const stopped = await insert();
  await cancelJob(env, user.id, stopped.id);
  expect(await charge(stopped.id)).toEqual({ state: "released", credits: 0, reason: "Stopped before it was made. Not charged." });
  studioJobs.charge = false;
  const free = await insert();
  expect(await charge(free.id)).toEqual({ state: "none", credits: null, reason: null });
});
