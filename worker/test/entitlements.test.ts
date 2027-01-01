/**
 * #1272, #1273, #1281: plans as the Worker enforces them. The values here are
 * made up; every real one except the project modes is undecided.
 *
 * GATED holds a request for each route a plan can refuse. Each is sent by an
 * account whose plan includes nothing, and must be refused before anything is
 * written, queued or sent. Every other route that changes something is listed
 * in FREE, so a new one cannot be added without deciding.
 */
import { encodeWav16 } from "../../shared/sound/wav";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLANS,
  planInfo,
  ENTITLEMENTS, ENTITLEMENT_KEYS, PLAN_IDS, PLAN_MATRIX_VERSION, planLine, planLines, planMatrix, planOf, valueProblem,
  type AccountEntitlements, type EntitlementKey, type LimitKey, type PlanId, type PlanRefusal,
} from "../../shared/plans";
import app, { createApp } from "../index";
import { handleGenerationBatch, RUNNING_CAP, startJob, type GenerationMessage } from "../queue";
import { codeChallenge, randomToken } from "../auth/oauth";
import { userRoot } from "../lib/storage-keys";
import { limitOf } from "../services/entitlements";
import { registerAdapter } from "../services/adapters";
import { assistanceModels, overrideAssistanceModel, overrideRuntimePolicy, workersAiAllowedPolicy } from "../services/assistanceModels";
import { creditPolicy } from "../services/credit-policy";
import { insertJob } from "../services/jobs";
import { priceTable, spendCeiling, studioJobs } from "../services/pricing";
import { overrideProvider } from "../services/providers";
import { workspaceCreditBalance } from "../services/workspace-credits";
import { calibratedPhotoPng } from "./fixtures/calibrated-photo";
import { providerGlb } from "./fixtures/provider-assets";
import { TEST_ORIGIN, fundWallet, json, registerUser, requestAs, requestWithBearer, resetDatabase, setPlanValue, setTier, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";

const undo: (() => unknown)[] = [];
const set: typeof setPlanValue = (...args) => { const back = setPlanValue(...args); undo.push(back); return back; };
let user: TestUser, project: string, scene: string, chat: string, image: string, projectFile: string, sent: GenerationMessage[];
const model = vi.fn(), start = vi.fn(async () => ({ taskId: "remote", stage: "model", quality: "draft" as const }));
const settings = env as unknown as Record<string, unknown>;
const KEYS = { MESHY_API_KEY: "synthetic", TRIPO_API_KEY: "synthetic", WORLDLABS_API_KEY: "synthetic", SAM3D_API_KEY: "synthetic",
  SAM3D_ENDPOINT: "https://api.runpod.ai/v2/synthetic", PUBLIC_ORIGIN: "https://app.example.test", RL_GENERATION: undefined };

const refusal = async (res: Response) => ({ status: res.status, ...((await res.json()) as { details: PlanRefusal }).details });
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n"))!;
const newProject = (as = user, chatType = "concept") => requestAs(as, "/api/projects", json("POST", { title: "P", category: "set-design", chatType }));
const confirm = (credits = 1) => ({ credits, operationId: crypto.randomUUID() });
const deck = () => ({ kind: "object" as const, provider: "tripo" as const, quality: "draft" as const, userId: user.id, sceneId: scene, objectId: "deck", prompt: "Synthetic" });
const queueJob = () => insertJob(env, { userId: user.id, sceneId: scene, objectId: "deck", request: deck() as never });
const job = (id: string) => env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = ?").bind(id).first();
const deliver = (body: GenerationMessage) =>
  handleGenerationBatch({ messages: [{ id: body.jobId, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }] } as unknown as MessageBatch<GenerationMessage>, env);

beforeEach(async () => {
  await resetDatabase();
  for (const [name, value] of Object.entries(KEYS)) { const before = settings[name]; settings[name] = value; undo.push(() => { settings[name] = before; }); }
  for (const id of ["meshy", "tripo", "worldlabs", "sam3d", "workersai", "workersai-vision"] as const)
    undo.push(overrideProvider(id, { termsStatus: "confirmed", checkedOn: "2026-12-26", doc: id }));
  undo.push(overrideRuntimePolicy(workersAiAllowedPolicy), ...assistanceModels.map((m) => overrideAssistanceModel({ ...m, status: "available", retiredOn: null })));
  spendCeiling.approved = { accountCredits: 1000, totalCredits: 1000, days: 30 };
  undo.push(() => { spendCeiling.approved = null; });
  const charge = studioJobs.charge;
  studioJobs.charge = false;
  undo.push(() => { studioJobs.charge = charge; });
  for (const [kind, provider] of [["segmentation", "tripo"], ["image_layout", "sam3d"], ["image", "workersai"]]) {
    const price = { kind, provider, quality: "draft" as const, credits: 1, minutes: 1 };
    priceTable.push(price);
    undo.push(() => priceTable.splice(priceTable.indexOf(price), 1));
  }
  const ai = env.AI;
  env.AI = { run: model } as unknown as typeof env.AI;
  undo.push(() => { env.AI = ai; });
  // Production is not open today. The rules for a plan that is are tested as well.
  const { open } = planInfo.production; planInfo.production.open = true; undo.push(() => { planInfo.production.open = open; });
  undo.push(registerAdapter({ kind: "object", provider: "tripo", secret: "TRIPO_API_KEY", start, poll: async () => ({ status: "running", progress: 1 }) } as never));
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<GenerationMessage>, "send").mockImplementation(async (body) => { sent.push(body); return undefined as never; });

  user = await registerUser("plans@example.test");
  const made = await createScene(user);
  project = made.projectId; scene = made.id;
  const mesh = `${userRoot(user.id)}models/statue.glb`;
  await env.BUCKET.put(mesh, await providerGlb(), { httpMetadata: { contentType: "model/gltf-binary" }, customMetadata: { userId: user.id } });
  expect((await edit(user, scene, [
    { type: "add", object: primitive("platform", "deck") },
    { type: "add", object: primitive("column", "statue", { position: { x: 6, y: 1.5, z: 0 }, asset: mesh }) },
  ])).status).toBe(200);
  const png = Uint8Array.from(atob(calibratedPhotoPng), (c) => c.charCodeAt(0));
  image = ((await (await requestAs(user, "/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: png })).json()) as { key: string }).key;
  const uploaded = await requestAs(user, `/api/projects/${project}/files`, { method: "POST", headers: { "Content-Type": "image/png", "X-Filename": "source.png" }, body: png });
  expect(uploaded.ok).toBe(true);
  projectFile = ((await uploaded.json()) as { id: string }).id;
  chat = ((await (await requestAs(user, `/api/projects/${project}/chats`, json("POST", { title: "C" }))).json()) as { id: string }).id;
  const failed = "INSERT INTO generation_jobs (id, user_id, project_id, scene_id, object_id, kind, mode, prompt, status, error, provider, quality, output_keys, request_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'deck', 'object', '3D', 'Synthetic', 'failed', 'Synthetic', 'tripo', 'draft', '[]', ?, ?, ?)";
  await env.DB.prepare(failed).bind("job-failed", user.id, project, scene, JSON.stringify(deck()), new Date().toISOString(), new Date().toISOString()).run();
  model.mockReset(); start.mockClear();
});
afterEach(() => { while (undo.length) undo.pop()!(); vi.restoreAllMocks(); });

// ---- The definition ---------------------------------------------------------

describe("the matrix", () => {
  it("has decided nothing but the project modes, and promises nothing else", () => {
    for (const plan of PLAN_IDS)
      for (const key of ENTITLEMENT_KEYS) {
        expect(valueProblem(key, planMatrix[plan][key]), `${plan} ${key}`).toBeNull();
        if (key !== "project.modes") expect(planMatrix[plan][key], `${plan} ${key}`).toBeNull();
      }
    expect(planLines("concept")).toEqual([{ key: "project.modes", text: "Concept projects" }]);
    expect(planLines("production")).toEqual([{ key: "project.modes", text: "Concept, Studio and Production projects" }]);
  });

  it("has cards whose own words do not contradict it, and no lines for a plan that is not open", () => {
    const [concept, studio, production] = PLANS;
    expect(concept.includes).toEqual([...planInfo.concept.words, "Concept projects"]);
    expect(production).toMatchObject({ open: false, includes: [] });
    // Written by hand. Whoever decides one of these values changes the words too.
    expect([studio.description, studio.includes]).toEqual(["For regular work. Today it has the same tools as Concept.",
      ["Everything in Concept", "No monthly tokens yet", "Concept and Studio projects"]]);
    expect([planMatrix.studio["credits.monthly"], planMatrix.studio["generation.kinds"], planMatrix.concept["review-link.count"]]).toEqual([null, null, null]);
  });

  it("writes a line for every value it can hold, and none for undecided or excluded ones", () => {
    for (const key of ENTITLEMENT_KEYS) {
      const def = ENTITLEMENTS[key];
      expect([planLine(key, null), planLine(key, 0), planLine(key, [])]).toEqual([null, null, null]);
      for (const value of def.type === "limit" ? [1, 2, 5_000_000_000, "unlimited" as const] : ["unlimited" as const, Object.keys(def.options).slice(0, 1)])
        if (!valueProblem(key, value as never)) expect(planLine(key, value), key).toMatch(/^[A-Z0-9]/);
        // Nothing can deliver it, so a value for it is not shown either.
        else expect(planLine(key, value), key).toBeNull();
    }
  });

  it("treats an unknown plan as free, and an unusable value as nothing", () => {
    expect([planOf("Production"), planOf(null), planOf("enterprise")]).toEqual(["concept", "concept", "concept"]);
    for (const bad of [-1, 1.5, Number.NaN, Infinity, "5", ["a"]]) {
      set("concept", "project.count", bad as never);
      expect(limitOf(planMatrix.concept, "project.count"), String(bad)).toBe(0);
      expect(planLine("project.count", bad as never)).toBeNull();
    }
    expect(valueProblem("export.kinds", ["dwg"])).toContain("dwg");
    expect(valueProblem("team.seats", 5)).toContain("cannot be delivered");
  });

  it("takes only a number where nothing can deliver without one", () => {
    // The queue runs a fixed number of jobs at once, and an invoice brings an amount.
    for (const key of ["jobs.running", "credits.monthly"] as const) {
      expect(valueProblem(key, "unlimited"), key).toContain("needs a number");
      expect(planLine(key, "unlimited"), key).toBeNull();
      set("concept", key, "unlimited");
      expect(limitOf(planMatrix.concept, key), key).toBe(0);
    }
    expect(valueProblem("jobs.open", "unlimited")).toBeNull();
  });

  it("promises monthly credits only when the policy that grants them is approved", () => {
    const promised = PLAN_IDS.filter((plan) => planLine("credits.monthly", planMatrix[plan]["credits.monthly"]) !== null);
    if (creditPolicy.monthly === null) expect(promised, "set creditPolicy.monthly in the same change").toEqual([]);
  });
});

// ---- Every route ------------------------------------------------------------

type Case = [route: string, key: EntitlementKey, send: () => Promise<Response>];
const post = (path: string, body: unknown) => () => requestAs(user, path.replace("SCENE", scene).replace("PROJECT", project).replace("CHAT", chat), json("POST", body));
const GATED: Case[] = [
  ["POST /api/projects", "project.modes", () => newProject()],
  ["POST /api/scenes/create", "project.modes", () => requestAs(user, "/api/scenes/create", json("POST", {
    requestId: crypto.randomUUID(), project: { kind: "new", title: "N", category: "set-design" }, title: "N", discipline: "stage" }))],
  ["POST /api/chats/:chatId/messages", "generation.kinds", () => post("/api/chats/CHAT/messages", { content: "A set", confirm: confirm() })()],
  ["POST /api/generate", "generation.kinds", () => post("/api/generate", { prompt: "A set", projectId: project, mode: "Image", confirm: confirm() })()],
  ["POST /api/iterate", "generation.kinds", () => post("/api/iterate", { projectId: project, basePrompt: "A set", changes: "Taller", mode: "Image", confirm: confirm() })()],
  ["POST /api/breakdowns", "generation.kinds", () => post("/api/breakdowns", { projectId: project, brief: "A raised oak platform and two tall columns for the opening scene.", discipline: "stage", referenceKeys: [] })()],
  ["POST /api/scenes/:id/commands/propose", "generation.kinds", () => post("/api/scenes/SCENE/commands/propose", { instruction: "Make it more hopeful" })()],
  ["POST /api/scenes/:id/dress", "jobs.open", () => post("/api/scenes/SCENE/dress", { objectId: "deck", quality: "draft", provider: "tripo", prompt: "Oak" })()],
  ["POST /api/scenes/:id/dress-all", "jobs.open", () => post("/api/scenes/SCENE/dress-all", { objects: [{ objectId: "deck", quality: "draft", provider: "tripo", prompt: "Oak" }] })()],
  ["POST /api/scenes/:id/worlds", "jobs.open", () => post("/api/scenes/SCENE/worlds", { source: "text", prompt: "A field", quality: "draft" })()],
  ["POST /api/scenes/:id/objects/:objectId/split", "jobs.open", () => post("/api/scenes/SCENE/objects/statue/split", { granularity: "simple" })()],
  ["POST /api/scenes/:id/image-layouts", "jobs.open", () => post("/api/scenes/SCENE/image-layouts", { assetKey: image })()],
  ["POST /api/jobs/:id/retry", "jobs.open", () => post("/api/jobs/job-failed/retry", {})()],
  ["POST /api/jobs/:id/regenerate", "jobs.open", () => post("/api/jobs/job-failed/regenerate", {})()],
  ["POST /api/scenes/:id/exports", "export.kinds", () => post("/api/scenes/SCENE/exports", { kind: "engine", options: { target: "ue5" } })()],
  ["POST /api/tokens", "connector.kinds", () => post("/api/tokens", { label: "T", clientKind: "blender" })()],
  ["POST /api/scenes/:id/review-links", "review-link.count", () => post("/api/scenes/SCENE/review-links", { access: "comment" })()],
  ["POST /api/assets", "storage.bytes", () => requestAs(user, "/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: Uint8Array.from(atob(calibratedPhotoPng), (c) => c.charCodeAt(0)) })],
  // A byte more than the picture that is already stored: the same bytes again would take no new space.
  ["POST /api/projects/:id/files", "storage.bytes", () => requestAs(user, `/api/projects/${project}/files`, { method: "POST", headers: { "Content-Type": "image/png", "X-Filename": "a.png" }, body: Uint8Array.from(`${atob(calibratedPhotoPng)}\0`, (c) => c.charCodeAt(0)) })],
  ["PUT /api/projects/:id/files/:fileId/thumbnail", "storage.bytes", () => requestAs(user, `/api/projects/${project}/files/${projectFile}/thumbnail`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: Uint8Array.from(atob(calibratedPhotoPng), (c) => c.charCodeAt(0)) })],
  ["POST /api/projects/:id/sounds", "storage.bytes", () => requestAs(user, `/api/projects/${project}/sounds`, { method: "POST", headers: { "Content-Type": "audio/wav", "X-Filename": "a.wav" }, body: encodeWav16([new Float32Array(480).fill(0.1)], 48_000) })],
];
/** Gated too, and tested on their own below or in the test file named. */
const GATED_ELSEWHERE: Record<string, string> = {
  "POST /api/mcp": "connector.kinds, below",
  "POST /api/oauth/authorize": "connector.kinds, below",
  "POST /api/connections": "connector.kinds, speckle-connections.test.ts",
  "POST /api/connections/:id/previews": "connector.kinds, speckle-connections.test.ts",
  "POST /api/breakdowns/:id/retry": "generation.kinds, below",
  "POST /api/scenes/:sceneId/jobs/retry-failed": "jobs.open, below",
  "PUT /api/worlds/scans/upload": "storage.bytes, limits.test.ts",
  "POST /api/projects/:id/estimates": "storage.bytes, limits.test.ts",
  "POST /api/projects/:id/sounds/:assetId": "storage.bytes, sound-stems.test.ts",
  "POST /api/scenes/:id/commands/apply": "jobs.open, when a command generates: insertJob, below",
  "POST /api/live-links/proposals/:id/approve": "jobs.open, when a proposal generates: insertJob, below",
  "POST /api/stripe/webhook": "credits.monthly, stripe-credits.test.ts",
};
/** Included in every plan. A route here starts no model, provider or new kind of storage. */
const FREE = new Set([
  // Signing in, and what an operator or a machine does.
  "POST /api/auth/login",
  "POST /api/auth/register",
  "POST /api/auth/password/forgot",
  "POST /api/auth/password/reset",
  "POST /api/oauth/token",
  "POST /api/oauth/revoke",
  "POST /api/oauth/register",
  "POST /api/account/deletion",
  "POST /api/account/deletion/cancel",
  "POST /api/fleet/v1/enroll",
  "POST /api/fleet/v1/rotate",
  "POST /api/fleet/v1/heartbeat",
  "POST /api/fleet/v1/claim",
  "POST /api/fleet/v1/renew",
  "POST /api/fleet/v1/complete",
  "PUT /api/fleet/v1/attempts/:jobId/:attemptId/outputs/:name",
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/progress",
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/result",
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/log",
  "POST /api/admin/grants",
  "POST /api/admin/grants/:userId/revoke",
  "POST /api/admin/credits/settle",
  "POST /api/admin/credits/adjust",
  "POST /api/admin/users/:userId/plan-overrides",
  "POST /api/admin/users/:userId/plan-overrides/:overrideId/remove",
  "POST /api/admin/users/:userId/end-access",
  "POST /api/admin/world-copies",
  "POST /api/admin/notices",
  "POST /api/admin/notices/:id/end",
  "POST /api/admin/switches",
  "POST /api/logout",
  "POST /api/account/sessions/end-others",
  "POST /api/client-errors",
  // Paying. A plan never stops an account from buying, changing or cancelling one.
  "POST /api/billing/credits/top-up",
  "POST /api/stripe/checkout",
  "POST /api/stripe/portal",
  // Reviewers, who have no account, and files a job already paid for.
  "POST /api/review/:token/unlock",
  "POST /api/review/:token/comments",
  "POST /api/review/:token/comments/:cid/resolve",
  "POST /api/review/:token/comments/:cid/reopen",
  "POST /api/review/:token/decision",
  "DELETE /api/mcp",
  "PUT /api/host-files/:token/:name",
  // A short note on an estimate that is already stored. It counts as storage, like the estimate.
  "POST /api/projects/:id/estimates/:estimateId/decisions",
  // What a project's files, which already count as storage, may be used for.
  "POST /api/projects/:id/evidence/sources",
  "DELETE /api/projects/:id/evidence/sources/:sourceId",
  "POST /api/projects/:id/evidence/sources/:sourceId/versions",
  "POST /api/projects/:id/evidence/sources/:sourceId/approvals",
  "POST /api/projects/:id/evidence",
  "POST /api/projects/:id/evidence/resolve",
  "POST /api/projects/:id/evidence/:evidenceId/review",
  "POST /api/projects/:id/evidence/:evidenceId/correct",
  "PUT /api/chats/:chatId/evidence-sources",
  // A package already made: a plan decides who may make one, not what is done with it after.
  "POST /api/exports/:id/links",
  "DELETE /api/exports/:id/links/:linkId",
  "DELETE /api/exports/:id",
  "POST /api/exports/:id/validation",
  // Its recipients, who have no account, and the registered checker.
  "POST /api/package-links/:token/unlock",
  "POST /api/package-links/:token/claims",
  "POST /api/validation-runner/exports/:id/results",
  // Putting an estimate away, and back.
  "POST /api/projects/:id/estimates/:estimateId/archive",
  "DELETE /api/projects/:id/estimates/:estimateId/archive",
  // The owner's own side of a review, and notices of what happened.
  "POST /api/scenes/:id/review/threads/:threadId/replies",
  "POST /api/scenes/:id/review/threads/:threadId/resolve",
  "POST /api/scenes/:id/review/threads/:threadId/reopen",
  "POST /api/takes/:id/review/comments",
  "POST /api/notifications/read",
  "POST /api/notifications/:id/read",
  // Writing, editing, restoring and deleting one's own work.
  // Reads a written request and says what it asks for. It starts, prices and stores nothing.
  "POST /api/requests",
  // Stores what the request asks for, its missing values and the scene it is about. No step starts or is priced here.
  "POST /api/plans",
  "PATCH /api/plans/:id/steps/:step",
  "POST /api/plans/:id/scene",
  // Compares a stored proposal with the scene as it is now. It asks no model and changes nothing.
  "POST /api/scenes/:id/commands/recheck",
  "POST /api/tasks",
  // Another scene in a project one already has, from one's own take. It copies no file and starts no job.
  "POST /api/takes/:id/scene",
  "POST /api/breakdowns/manual",
  "POST /api/breakdowns/deterministic",
  "POST /api/animate",
  "PATCH /api/projects/:id",
  "DELETE /api/projects/:id",
  "POST /api/projects/:id/chats",
  // Private session organisation and deterministic, free-only scene commands.
  // Ask runs no model; Apply refuses paid work before writing, as tested in session-routes.test.ts.
  "POST /api/sessions",
  "PATCH /api/sessions/:id",
  "DELETE /api/sessions/:id",
  "POST /api/sessions/:id/clear",
  "POST /api/sessions/:id/fork",
  "POST /api/sessions/:id/pins", // Limits per plan wait for the owner (#1411).
  "DELETE /api/sessions/:id/pins/:pinId",
  "POST /api/sessions/:id/turns/:operationId/cancel",
  "PUT /api/sessions/:id/draft",
  "POST /api/sessions/:id/ask",
  "POST /api/sessions/:id/proposal/recheck",
  "POST /api/sessions/:id/proposal/apply",
  "POST /api/sessions/:id/proposal/reject",
  "POST /api/projects/:id/versions",
  "POST /api/projects/:id/scenes",
  "DELETE /api/projects/:id/files/:fileId",
  "DELETE /api/assets/*",
  // Saying who may hear a sound that is already stored, and ending that.
  "POST /api/projects/:id/sounds/:assetId/:version/release",
  "POST /api/projects/:id/sounds/:assetId/:version/withdraw",
  "PUT /api/projects/:id/brief-draft",
  "DELETE /api/projects/:id/brief-draft",
  "POST /api/projects/:id/brief-draft/assertions",
  "PATCH /api/chats/:chatId",
  "DELETE /api/chats/:chatId",
  "PATCH /api/tasks/:id",
  "DELETE /api/tasks/:id",
  "PUT /api/tasks/:id/active-sprint",
  "DELETE /api/tokens/:id",
  "POST /api/live-links/proposals/:id/reject",
  // Announce changes to a tool, read what it returned, and decide on it. The tool itself needs connector.kinds on every call.
  "POST /api/live-links/:id/push",
  "POST /api/live-links/:id/pull",
  "POST /api/live-links/changes/:id/accept",
  "POST /api/live-links/changes/:id/reject",
  // Ends a connection, and decides on a version that was already read.
  "DELETE /api/connections/:id",
  "POST /api/connections/:id/previews/:previewId/decision",
  "PATCH /api/breakdowns/:id",
  "POST /api/breakdowns/:id/confirm",
  "POST /api/commands/:id/undo",
  "POST /api/exports/:id/receipts",
  "POST /api/exports/:id/receipts/:sequence/claims",
  "POST /api/exports/:id/receipts/:sequence/revoke",
  "POST /api/exports/:id/cancel",
  "POST /api/jobs/:id/choose",
  "POST /api/jobs/:id/measure",
  "POST /api/jobs/:id/cancel",
  "DELETE /api/review-links/:id",
  "PUT /api/scenes/:id",
  "DELETE /api/scenes/:id",
  "POST /api/scenes/:id/ops",
  "POST /api/scenes/:id/takes",
  "POST /api/scenes/:id/workspace-edit/preview",
  "POST /api/scenes/:id/workspace-edit/apply",
  "POST /api/scenes/:id/workspace-edit/cancel",
  "POST /api/scenes/:id/workspace-edit/undo",
  "POST /api/scenes/:id/materials/init",
  "POST /api/scenes/:id/materials/replace",
  "POST /api/scenes/:id/catalogue/replace",
  "POST /api/scenes/:id/cad-parts/preview",
  "POST /api/scenes/:id/cad-parts/native-preview",
  "POST /api/scenes/:id/cad-parts/fabrication-check",
  "POST /api/scenes/:id/cad-parts/native-glb",
  "POST /api/scenes/:id/cad-parts/step",
  "POST /api/scenes/:id/cad-parts/apply",
  "POST /api/scenes/:id/native-composition/preview",
  "POST /api/scenes/:id/calibrated-layout/preview",
  "POST /api/scenes/:id/calibrated-layout/apply",
  "POST /api/scenes/:id/image-layouts/:jobId/apply",
  "POST /api/scenes/:id/image-layouts/:jobId/cancel",
  "POST /api/scenes/:id/estimate",
  "POST /api/scenes/:id/objects/:objectId/split/:jobId/cancel",
  "PATCH /api/scenes/:id/objects/:objectId/build-sheet/dimensions/:key",
  "POST /api/scenes/:id/objects/:objectId/build-sheet/rebuild-exact",
  "POST /api/scenes/:id/exports/plan",
  "POST /api/scenes/:id/worlds/scans",
  "PUT /api/scenes/:id/viewpoints",
  "PATCH /api/takes/:id",
  "PATCH /api/scenes/:id",
  "POST /api/deleted/projects/:id/restore",
  "POST /api/deleted/scenes/:id/restore",
  "POST /api/takes/:id/restore",
  "POST /api/takes/:id/branch",
  "POST /api/takes/:id/approve",
  "POST /api/takes/:id/native-world/v1",
  "POST /api/takes/:id/publication",
]);

describe("every route that changes something", () => {
  it("is gated by a plan or listed as free for all plans", () => {
    const writes = [...new Set(createApp().routes.filter((r) => !["ALL", "GET", "HEAD", "OPTIONS"].includes(r.method)).map((r) => `${r.method} ${r.path}`))];
    const listed = [...GATED.map(([route]) => route), ...Object.keys(GATED_ELSEWHERE), ...FREE];
    expect(writes.filter((route) => !listed.includes(route)), "add a gate, or say that every plan has it").toEqual([]);
    expect(listed.filter((route) => !writes.includes(route)), "this route no longer exists").toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it.each(GATED)("%s is refused for a plan without %s, and starts nothing", async (_route, key, send) => {
    await fundWallet(user.id, 50_000_000);
    const before = await Promise.all(["projects", "scenes", "generation_jobs", "breakdowns", "export_packages", "api_tokens", "review_links", "chat_messages"].map(count));
    const files = (await env.BUCKET.list()).objects.length;
    set("concept", key, (ENTITLEMENTS[key].type === "limit" ? 0 : []) as never);
    const other = ENTITLEMENTS[key].type === "limit" ? 100_000_000 : "unlimited";
    set("production", key, other as never);
    expect(await refusal(await send())).toEqual({
      status: key === "storage.bytes" ? 413 : 403,
      reason: "not_included", entitlement: key, plan: "concept", limit: ENTITLEMENTS[key].type === "limit" ? 0 : null,
      used: ENTITLEMENTS[key].type === "limit" ? expect.any(Number) : null, upgradeTo: key === "project.modes" ? "studio" : "production", resetsAt: null,
    });
    expect(await Promise.all(["projects", "scenes", "generation_jobs", "breakdowns", "export_packages", "api_tokens", "review_links", "chat_messages"].map(count))).toEqual(before);
    expect((await env.BUCKET.list()).objects.length).toBe(files);
    expect(sent).toEqual([]);
    expect(model).not.toHaveBeenCalled();
    expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: 50_000_000, reserved: 0, spent: 0 });

    // The same request is allowed by the plan the refusal names.
    await setTier(user.id, "production");
    model.mockResolvedValue({ response: "{}", image: calibratedPhotoPng });
    const allowed = await send();
    const body = await allowed.text();
    expect(body, `${allowed.status}`).not.toMatch(/not_included|plan_limit/);
    expect(allowed.status, body.slice(0, 300)).toBeLessThan(key === "generation.kinds" ? 600 : 300);
  });
});

// ---- Counts -----------------------------------------------------------------

describe("a counted limit", () => {
  const LIMIT = 3;
  const counted: [LimitKey, number, () => Promise<Response>][] = [
    // One project exists already.
    ["project.count", 1, () => newProject()],
    ["token.count", 0, () => requestAs(user, "/api/tokens", json("POST", { label: "T", clientKind: "blender" }))],
    ["review-link.count", 0, () => requestAs(user, `/api/scenes/${scene}/review-links`, json("POST", { access: "comment" }))],
  ];

  it.each(counted)("%s allows the last unit and refuses the next, also when they arrive together", async (key, used, send) => {
    set("concept", key, LIMIT);
    const all = await Promise.all(Array.from({ length: LIMIT + 2 }, send));
    expect(all.filter((res) => res.status === 201)).toHaveLength(LIMIT - used);
    for (const res of all.filter((r) => r.status !== 201))
      expect(await refusal(res)).toEqual({ status: 403, reason: "plan_limit", entitlement: key, plan: "concept", limit: LIMIT, used: LIMIT, upgradeTo: null, resetsAt: null });
  });

  it("names the cheapest plan with room, and none when a plan's value is undecided", async () => {
    set("concept", "project.count", 1);
    expect((await refusal(await newProject())).upgradeTo).toBeNull();
    set("production", "project.count", "unlimited");
    expect((await refusal(await newProject())).upgradeTo).toBe("production");
    set("studio", "project.count", 1);
    expect((await refusal(await newProject())).upgradeTo).toBe("production");
    planInfo.production.open = false;
    expect((await refusal(await newProject())).upgradeTo).toBeNull();
    set("studio", "project.count", 2);
    expect((await refusal(await newProject())).upgradeTo).toBe("studio");
  });

  it("stops an insert that passed the first check too late", async () => {
    set("concept", "jobs.open", 2);
    const settled = await Promise.allSettled([queueJob(), queueJob(), queueJob(), queueJob()]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(2);
    expect(settled.filter((s) => s.status === "rejected").map((s) => (s as PromiseRejectedResult).reason)).toEqual(
      Array(2).fill(expect.objectContaining({ status: 429, details: expect.objectContaining({ reason: "plan_limit", entitlement: "jobs.open", limit: 2, used: 2 }) })));
    expect(sent).toHaveLength(2);
  });

  it("takes a job out of the scene again, and frees its credits, when the last place went after the scene was written", async () => {
    studioJobs.charge = true;
    await fundWallet(user.id, 50_000_000);
    set("concept", "jobs.open", 1);
    const steps: string[] = [];
    const late = insertJob(env, { userId: user.id, sceneId: scene, objectId: "deck", request: deck() as never, scene: {
      write: async () => { steps.push("write"); await queueJob(); }, undo: async () => { steps.push("undo"); } } });
    await expect(late).rejects.toMatchObject({ status: 429, details: { reason: "plan_limit", entitlement: "jobs.open" } });
    expect([steps, sent.length, await count("workspace_credit_reservations WHERE settlement_event_id IS NULL")]).toEqual([["write", "undo"], 1, 1]);
    // Refused before the scene was written: there is nothing to take back.
    const never = { write: vi.fn(), undo: vi.fn() };
    await expect(insertJob(env, { userId: user.id, sceneId: scene, objectId: "deck", request: deck() as never, scene: never })).rejects.toMatchObject({ status: 429 });
    expect([never.write, never.undo].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  });

  it("never goes over when runs of several arrive together, and each run says exactly what it started", async () => {
    studioJobs.charge = true;
    await fundWallet(user.id, 50_000_000);
    set("concept", "jobs.open", 3);
    const price = priceTable.find((p) => p.kind === "object" && p.provider === "tripo" && p.quality === "draft")!.credits;
    const run = (prompt: string) => requestAs(user, `/api/scenes/${scene}/dress-all`, json("POST", {
      objects: ["deck", "statue"].map((objectId) => ({ objectId, quality: "draft", provider: "tripo", prompt })), prices: Array(2).fill({ credits: price, provider: "tripo" }) }));
    const started: string[] = [];
    for (const res of await Promise.all(["Oak", "Ash", "Elm"].map(run))) {
      if (res.status === 429) { expect(await refusal(res)).toMatchObject({ reason: "plan_limit", entitlement: "jobs.open", limit: 3 }); continue; }
      expect(res.status).toBe(202);
      const { jobs, notStarted } = (await res.json()) as { jobs: { id: string }[]; notStarted: { reason: string }[] };
      expect(jobs.length + notStarted.length).toBe(2);
      for (const { reason } of notStarted) expect(reason).toMatch(/^(Jobs queued or running: you have reached the limit of the Concept plan\.|The run stopped before this one\.)$/);
      started.push(...jobs.map((j) => j.id));
    }
    expect(started.length).toBeGreaterThanOrEqual(2);
    expect(started.length).toBeLessThanOrEqual(3);
    expect(await count("generation_jobs WHERE status = 'queued'")).toBe(started.length);
    expect(sent.map((m) => m.jobId).sort()).toEqual(started.sort());
    expect(await workspaceCreditBalance(env.DB, user.id)).toMatchObject({ reserved: started.length * price * 1_000_000, spent: 0 });
    // A run that does not fit is refused before its first job.
    expect(await refusal(await run("Yew"))).toMatchObject({ status: 429, reason: "plan_limit", entitlement: "jobs.open" });
    expect(await count("generation_jobs WHERE status = 'queued'")).toBe(started.length);
  });

  it("names the job of a command that found no place left, and keeps what was done", async () => {
    set("concept", "jobs.open", 2);
    // Another request takes one place after the first check and before the jobs are written.
    await env.DB.prepare(`CREATE TRIGGER take_a_place AFTER INSERT ON scene_commands BEGIN
      INSERT INTO generation_jobs (id, user_id, project_id, kind, mode, prompt, status, output_keys, created_at, updated_at)
      VALUES ('job-other', NEW.user_id, '${project}', 'object', '3D', 'Synthetic', 'queued', '[]', 'x', 'x'); END`).run();
    undo.push(() => env.DB.prepare("DROP TRIGGER IF EXISTS take_a_place").run());
    const regenerate = { tool: "regenerate", input: { id: "deck", quality: "draft" } };
    const apply = (calls: unknown[]) => requestAs(user, `/api/scenes/${scene}/commands/apply`, json("POST", { instruction: "Again", calls }));
    const twice = await apply([regenerate, { ...regenerate, input: { id: "statue", quality: "draft" } }, { tool: "move", input: { id: "statue", position: { x: 5, y: 1.5, z: 0 } } }]);
    const body = (await twice.json()) as { jobs: string[]; notStarted: unknown[] };
    expect([twice.status, body.jobs.length, body.notStarted]).toEqual([201, 1, [
      { index: 1, objectId: "statue", objectName: "statue", reason: "Jobs queued or running: you have reached the limit of the Concept plan." }]]);
    expect([await count("scene_commands"), await count("generation_jobs WHERE status = 'queued' AND id <> 'job-other'")]).toEqual([1, 1]);
    expect(sent.map((m) => m.jobId)).toEqual(body.jobs);
    const now = (await (await requestAs(user, `/api/scenes/${scene}`)).json()) as { objects: { id: string; position: { x: number } }[] };
    expect(now.objects.find((o) => o.id === "statue")!.position.x).toBe(5);
  });

  it("does not count a review link of a deleted scene or project, and counts it again when that is restored", async () => {
    set("concept", "review-link.count", 1);
    const share = () => requestAs(user, `/api/scenes/${scene}/review-links`, json("POST", { access: "comment" }));
    expect((await share()).status).toBe(201);
    expect((await share()).status).toBe(403);
    const other = await createScene(user);
    const shareOther = () => requestAs(user, `/api/scenes/${other.id}/review-links`, json("POST", { access: "comment" }));
    for (const what of [`scenes/${scene}`, `projects/${project}`]) {
      expect((await requestAs(user, `/api/${what}`, { method: "DELETE" })).status, what).toBeLessThan(300);
      const made = await shareOther();
      expect(made.status, what).toBe(201);
      const { link } = (await made.json()) as { link: { id: string } };
      expect((await requestAs(user, `/api/review-links/${link.id}`, { method: "DELETE" })).status).toBeLessThan(300);
      expect((await requestAs(user, `/api/deleted/${what}/restore`, json("POST", {}))).status, what).toBeLessThan(300);
      expect((await shareOther()).status, what).toBe(403);
    }
  });

  it("creates neither project nor scene when another request took the last project, and finishes once there is room", async () => {
    set("concept", "project.count", 2);
    const input = () => ({ requestId: crypto.randomUUID(), project: { kind: "new", title: "N", category: "set-design" }, title: "N", discipline: "stage" });
    const inputs = [input(), input(), input()];
    const send = (body: unknown) => requestAs(user, "/api/scenes/create", json("POST", body));
    const all = await Promise.all(inputs.map(send));
    expect(all.filter((r) => r.status < 300)).toHaveLength(1);
    expect([await count("projects"), await count("scenes")]).toEqual([2, 2]);
    set("concept", "project.count", 9);
    for (const body of inputs) expect((await send(body)).status).toBeLessThan(300);
    expect([await count("projects"), await count("scenes")]).toEqual([4, 4]);
  });
});

// ---- Later: queue, downgrade, connected apps --------------------------------

describe("the plan as it is now", () => {
  const pay = async () => {
    studioJobs.charge = true;
    await fundWallet(user.id, 50_000_000);
    const price = priceTable.find((p) => p.kind === "object" && p.provider === "tripo" && p.quality === "draft")!.credits;
    const res = await requestAs(user, `/api/scenes/${scene}/dress`, json("POST", { objectId: "deck", quality: "draft", provider: "tripo", prompt: "Oak", prices: [{ credits: price, provider: "tripo" }] }));
    expect(res.status, await res.clone().text()).toBe(202);
    return price * 1_000_000;
  };

  it("refuses a queued job after a downgrade, and returns its credits once", async () => {
    await setTier(user.id, "studio");
    const price = await pay();
    expect(await workspaceCreditBalance(env.DB, user.id)).toMatchObject({ reserved: price });
    set("concept", "generation.kinds", ["image"]);
    await setTier(user.id, "concept");
    await deliver(sent[0]); await deliver(sent[0]);
    expect(await job(sent[0].jobId)).toEqual({ status: "failed", error: "Generation: this is not part of the Concept plan. Nothing was started." });
    expect(start).not.toHaveBeenCalled();
    expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: 50_000_000, reserved: 0, spent: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE kind = 'release'").first<number>("n")).toBe(1);
  });

  it("runs as many jobs at once as the plan says, and the shared number when it says nothing", async () => {
    const run = async (n: number) => {
      const outcomes: string[] = [];
      for (let i = 0; i < n; i++) { const { id } = await queueJob(); outcomes.push(await startJob(sent.find((m) => m.jobId === id)!, env)); }
      return outcomes.filter((o) => o === "started").length;
    };
    expect(await run(RUNNING_CAP + 1)).toBe(RUNNING_CAP);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed'").run();
    set("concept", "jobs.running", 1);
    expect(await run(2)).toBe(1);
    await env.DB.prepare("UPDATE generation_jobs SET status = 'failed'").run();
    set("concept", "jobs.running", RUNNING_CAP + 2);
    expect(await run(RUNNING_CAP + 3)).toBe(RUNNING_CAP + 2);
  });

  it("refuses the quality a plan does not have", async () => {
    set("concept", "generation.quality", ["draft"]);
    const dress = (quality: string) => requestAs(user, `/api/scenes/${scene}/dress`, json("POST", { objectId: "deck", quality, provider: "tripo", prompt: "Oak" }));
    expect(await refusal(await dress("final"))).toMatchObject({ status: 403, entitlement: "generation.quality" });
    expect((await dress("draft")).status).toBe(202);
  });

  it("names the plan before the empty wallet, and reserves nothing", async () => {
    studioJobs.charge = true;
    set("concept", "generation.kinds", ["image"]);
    const dress = () => requestAs(user, `/api/scenes/${scene}/dress`, json("POST", { objectId: "deck", quality: "draft", provider: "tripo", prompt: "Oak" }));
    expect(await refusal(await dress())).toMatchObject({ status: 403, reason: "not_included", entitlement: "generation.kinds" });
    await fundWallet(user.id, 50_000_000);
    expect(await refusal(await dress())).toMatchObject({ status: 403, entitlement: "generation.kinds" });
    expect([await count("workspace_credit_reservations"), sent.length]).toEqual([0, 0]);
  });

  it("gives an assistant no code when the plan does not include it", async () => {
    const client = "https://assistant.example.test/client.json", redirect = "http://127.0.0.1:33418/callback";
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ client_id: client, client_name: "Assistant", redirect_uris: [redirect], token_endpoint_auth_method: "none" }));
    const allow = async () => {
      const res = await requestAs(user, "/api/oauth/authorize", {
        method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: TEST_ORIGIN },
        body: new URLSearchParams({ response_type: "code", client_id: client, redirect_uri: redirect, state: "s", code_challenge: await codeChallenge(randomToken(48)),
          code_challenge_method: "S256", resource: `${settings.PUBLIC_ORIGIN}/api/mcp`, scope: "scenes:read", decision: "allow" }).toString(),
      });
      expect(res.status, await res.clone().text()).toBe(302);
      return new URL(res.headers.get("Location")!).searchParams;
    };
    set("concept", "connector.kinds", ["blender"]);
    const refused = await allow();
    expect([refused.get("code"), refused.get("error"), refused.get("error_description")]).toEqual([null, "access_denied", expect.stringContaining("Concept plan")]);
    set("concept", "connector.kinds", ["assistant"]);
    expect((await allow()).get("code")).toBeTruthy();
  });

  it("applies to the next call of a connected app, in a form it can read", async () => {
    const token = ((await (await requestAs(user, "/api/tokens", json("POST", { label: "T", clientKind: "blender" }))).json()) as { token: string }).token;
    const call = (body: object) => requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", ...body }));
    const list = { id: 7, method: "tools/list" };
    expect(await (await call(list)).json()).toHaveProperty("result.tools");
    set("concept", "connector.kinds", ["unity"]);
    set("studio", "connector.kinds", "unlimited");
    const res = await call(list);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32001, message: expect.stringContaining("Concept plan"), data: { reason: "not_included", entitlement: "connector.kinds", upgradeTo: "studio" } } });
    expect((await call({ method: "notifications/initialized" })).status).toBe(202);
    await setTier(user.id, "studio");
    expect(await (await call(list)).json()).toHaveProperty("result.tools");
  });

  it("refuses a retry of failed jobs and of a failed breakdown", async () => {
    set("concept", "jobs.open", 0);
    const all = await requestAs(user, `/api/scenes/${scene}/jobs/retry-failed`, json("POST", {}));
    expect(await all.text()).toMatch(/not part of the Concept plan/);
    set("concept", "generation.kinds", []);
    await env.DB.prepare("INSERT INTO breakdowns(id,user_id,project_id,brief,discipline,reference_keys,header,status,model_id,created_at,updated_at) VALUES('b1',?,?,'A platform','stage','[]','{}','failed','m',datetime('now'),datetime('now'))").bind(user.id, project).run();
    expect(await refusal(await requestAs(user, "/api/breakdowns/b1/retry", json("POST", {})))).toMatchObject({ status: 403, entitlement: "generation.kinds" });
    expect(await count("generation_jobs")).toBe(1);
    expect(model).not.toHaveBeenCalled();
  });

  it("lowers the spending ceiling, never raises it", async () => {
    studioJobs.charge = true;
    await fundWallet(user.id, 50_000_000);
    const price = priceTable.find((p) => p.kind === "object" && p.provider === "tripo" && p.quality === "draft")!.credits;
    const dress = (prompt: string) => requestAs(user, `/api/scenes/${scene}/dress`, json("POST", { objectId: "deck", quality: "draft", provider: "tripo", prompt, prices: [{ credits: price, provider: "tripo" }] }));
    set("concept", "spending.credits", price);
    expect((await dress("Oak")).status).toBe(202);
    expect(await refusal(await dress("Ash"))).toMatchObject({ status: 429, reason: "spend_ceiling" });
    spendCeiling.approved = { accountCredits: price, totalCredits: 1000, days: 30 };
    set("concept", "spending.credits", "unlimited");
    expect(await refusal(await dress("Ash"))).toMatchObject({ status: 429, reason: "spend_ceiling" });
  });
});

// ---- What the account is told -----------------------------------------------

it("tells each account the limits the Worker applies, and what it has used", async () => {
  const read = async (as = user) => {
    const res = await requestAs(as, "/api/account/entitlements");
    expect([res.status, res.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
    return (await res.json()) as AccountEntitlements;
  };
  const of = (body: AccountEntitlements, key: EntitlementKey) => body.entitlements.find((e) => e.key === key)!;
  set("studio", "project.count", 5); set("studio", "export.kinds", ["bim"]); set("studio", "storage.bytes", 2_000_000_000);
  const free = await read();
  expect(free).toMatchObject({ version: PLAN_MATRIX_VERSION, plan: "concept", name: "Concept", source: "free" });
  expect(free.entitlements.map((e) => e.key)).toEqual(ENTITLEMENT_KEYS);
  expect(of(free, "project.count")).toEqual({ key: "project.count", label: "Projects", state: "undecided", limit: null, included: null, unit: "count", used: 1, resetsAt: null, text: null });
  await setTier(user.id, "studio");
  const paid = await read();
  expect(paid).toMatchObject({ plan: "studio", source: "subscription" });
  expect(of(paid, "project.count")).toMatchObject({ state: "set", limit: 5, used: 1, text: "5 projects" });
  expect(of(paid, "export.kinds")).toMatchObject({ state: "set", included: ["bim"], text: "Export BIM packages" });
  const stored = (await env.BUCKET.list({ prefix: userRoot(user.id) })).objects.reduce((sum, o) => sum + o.size, 0);
  expect(of(paid, "storage.bytes")).toMatchObject({ limit: 2_000_000_000, used: stored, text: "2 GB of storage" });
  // An upload is refused by the lower of the plan and the setting for everyone, so that is the figure.
  const setting = settings.ACCOUNT_STORAGE_LIMIT_BYTES;
  undo.push(() => { settings.ACCOUNT_STORAGE_LIMIT_BYTES = setting; });
  for (const [value, limit] of [["1000000000", 1_000_000_000], ["3000000000", 2_000_000_000], ["2GB", 0]] as const) {
    settings.ACCOUNT_STORAGE_LIMIT_BYTES = value;
    expect(of(await read(), "storage.bytes").limit, value).toBe(limit);
  }
  const other = await registerUser("plans-other@example.test");
  expect(of(await read(other), "project.count").used).toBe(0);
  expect((await app.fetch(new Request(`${TEST_ORIGIN}/api/account/entitlements`), env)).status).toBe(401);
});
