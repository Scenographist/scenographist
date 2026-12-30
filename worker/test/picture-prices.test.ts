/**
 * #360: work that starts from a picture has its own price. Charging is on with
 * made-up prices, a synthetic ceiling and synthetic providers; nothing is paid.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { pricePictures } from "./fixtures/picture-prices";
import { userRoot } from "../lib/storage-keys";
import { handleGenerationBatch, type GenerationMessage } from "../queue";
import { registerAdapter } from "../services/adapters";
import { priceTable, spendCeiling, studioJobs } from "../services/pricing";
import { overrideProvider } from "../services/providers";
import { workspaceCreditBalance } from "../services/workspace-credits";

const PICTURE = 41, MICRO = 1_000_000;
const TEXT = priceTable.find((r) => r.kind === "object" && r.provider === "meshy" && r.quality === "draft")!.credits;
const undo: (() => unknown)[] = [];
let user: TestUser, sceneId: string, referenceKey: string, sent: GenerationMessage[];
const start = vi.fn(async () => ({ taskId: "remote", stage: "text", quality: "draft" as const }));

const post = async (path: string, body: object) => {
  const res = await requestAs(user, path, json("POST", body));
  return { status: res.status, body: (await res.json()) as any };
};
const at = (path: string, body: object) => post(`/api/scenes/${sceneId}${path}`, body);
const prices = (credits: number, provider = "meshy") => [{ credits, provider }];
const dress = (credits: number, body: object = { referenceKey }) => at("/dress", { objectId: "deck", quality: "draft", prices: prices(credits), ...body });
const reserved = async () => (await workspaceCreditBalance(env.DB, user.id))!.reserved / MICRO;
const NOTHING = { status: 503, body: { details: { reason: "price_missing" } } };
const nothing = async () => expect([await reserved(), await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first("n"), sent.length]).toEqual([0, 0, 0]);

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("picture-prices@example.test");
  sceneId = (await createScene(user)).id;
  expect((await edit(user, sceneId, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  referenceKey = `${userRoot(user.id)}2026-01-01/one.png`;
  await env.BUCKET.put(referenceKey, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, ?)").bind(user.id, 1000 * MICRO).run();
  studioJobs.charge = true;
  spendCeiling.approved = { accountCredits: 1000, totalCredits: 1000, days: 30 };
  undo.push(() => { studioJobs.charge = false; spendCeiling.approved = null; });
  const settings = env as unknown as Record<string, string | undefined>;
  settings.MESHY_API_KEY = settings.WORLDLABS_API_KEY = "synthetic";
  undo.push(() => { delete settings.MESHY_API_KEY; delete settings.WORLDLABS_API_KEY; });
  for (const id of ["meshy", "worldlabs"] as const) undo.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-27", doc: id }));
  undo.push(registerAdapter({ kind: "object", provider: "meshy", secret: "MESHY_API_KEY", start, poll: async () => ({ status: "running" }) }));
  start.mockClear();
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as GenerationMessage); return undefined as never; });
});
afterEach(() => { vi.restoreAllMocks(); while (undo.length) undo.pop()!(); });

it("has no price in the repository, so everything that starts from a picture is refused before a reservation", async () => {
  expect(priceTable.filter((r) => r.reference)).toEqual([]);
  expect(await dress(TEXT)).toMatchObject(NOTHING);
  expect(await at("/dress-all", { objects: [{ objectId: "deck", quality: "draft", referenceKey }], prices: prices(TEXT) })).toMatchObject(NOTHING);
  for (const source of ["image", "panorama"])
    expect(await at("/worlds", { source, quality: "draft", referenceKey, prices: prices(13, "worldlabs") })).toMatchObject(NOTHING);
  expect((await at("/estimate", { objects: [{ objectId: "deck", quality: "draft", reference: true }] })).status).toBe(400);
  expect((await requestAs(user, `/api/scenes/${sceneId}/worlds/estimate?reference=1`)).status).toBe(400);
  await nothing();
  // Text keeps its price.
  expect((await requestAs(user, `/api/scenes/${sceneId}/worlds/estimate`)).status).toBe(200);
  expect((await dress(TEXT, {})).status).toBe(202);
  expect(await reserved()).toBe(TEXT);
});

it("shows, confirms, reserves and limits with its own price", async () => {
  undo.push(pricePictures(PICTURE));
  expect((await at("/estimate", { objects: [{ objectId: "deck", quality: "draft", reference: true }] })).body.objects[0].credits).toBe(PICTURE);
  expect(await dress(TEXT)).toMatchObject({ status: 409, body: { details: { reason: "price_changed", prices: prices(PICTURE) } } });
  spendCeiling.approved = { accountCredits: PICTURE - 1, totalCredits: 1000, days: 30 };
  expect(await dress(PICTURE)).toMatchObject({ status: 429, body: { details: { reason: "spend_ceiling" } } });
  await nothing();
  spendCeiling.approved = { accountCredits: PICTURE, totalCredits: 1000, days: 30 };
  // Two different pictures at once, and room for one.
  const second = `${userRoot(user.id)}2026-01-01/two.png`;
  const both = await Promise.all([dress(PICTURE), dress(PICTURE, { referenceKey: second })]);
  expect(both.map((r) => r.status).sort()).toEqual([202, 429]);
  expect(both.find((r) => r.status === 202)!.body).toMatchObject({ costCredits: PICTURE, fromReference: true });
  expect(await reserved()).toBe(PICTURE);
});

it("keeps that price for a retry, another candidate and the command field", async () => {
  undo.push(pricePictures(PICTURE));
  const { body: job } = await dress(PICTURE);
  await env.DB.prepare("UPDATE generation_jobs SET status = 'failed', error = 'Synthetic' WHERE id = ?").bind(job.id).run();
  expect((await post(`/api/jobs/${job.id}/retry`, { prices: prices(TEXT) })).status).toBe(409);
  expect((await post(`/api/jobs/${job.id}/retry`, { prices: prices(PICTURE) })).body).toMatchObject({ costCredits: PICTURE });
  expect((await post(`/api/jobs/${job.id}/regenerate`, { prices: prices(PICTURE) })).body).toMatchObject({ costCredits: PICTURE });
  const calls = [{ tool: "regenerate", input: { id: "deck", quality: "draft" } }];
  const command = (credits: number) => at("/commands/apply", { instruction: "Make it again", calls, prices: prices(credits) });
  expect((await command(TEXT)).body).toMatchObject({ details: { reason: "price_changed" } });
  expect((await command(PICTURE)).status).toBe(201);
  expect(await reserved()).toBe(PICTURE * 4);
});

it("does not send a job that an earlier release queued at the price for text", async () => {
  const undoPrices = pricePictures(TEXT);
  expect((await dress(TEXT)).status).toBe(202);
  undoPrices();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await handleGenerationBatch({ messages: [{ id: "m", timestamp: new Date(), body: sent[0], attempts: 1, ack() {}, retry() {} }] } as unknown as MessageBatch<GenerationMessage>, env);
  expect(await env.DB.prepare("SELECT status, error FROM generation_jobs").first()).toMatchObject({ status: "failed", error: expect.stringContaining("no approved price") });
  expect([start.mock.calls.length, await reserved()]).toEqual([0, 0]);
});
