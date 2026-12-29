// #1214: a stored plan, where each step stands, and that a step is started and ended once. No model, provider or paid path is reachable.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { claimStep, finishStep, readPlan, type Claim, type PlanRecord } from "../services/plans";
import { stepSeed } from "../../shared/generation-plan";
import type { Scene } from "../../shared/scene";
import type { Env } from "../env";

const E = env as unknown as Env, file = (n: number) => n.toString(16).padStart(64, "0");
let user: TestUser, other: TestUser, scene: Scene;
beforeEach(async () => {
  await resetDatabase();
  [user, other] = [await registerUser("plan-owner@example.com"), await registerUser("plan-other@example.com")];
  scene = await createScene(user);
});
const send = (body: object, as = user) => requestAs(as, "/api/plans", json("POST", { requestId: crypto.randomUUID(), ...body }));
async function save(text: string, over: object = {}): Promise<PlanRecord> {
  const response = await send({ text, sceneId: scene.id, ...over });
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { plan: PlanRecord }).plan;
}
const at = (p: PlanRecord) => Object.fromEntries(p.steps.map((s) => [s.step, s.status]));
const started = (c: Claim) => { expect(c.started).toBe(true); return c as Extract<Claim, { started: true }>; };
async function done(p: PlanRecord, step: string, out = file(1)) {
  const c = started(await claimStep(E, user.id, p.id, step));
  expect(await finishStep(E, user.id, p.id, c.operation, { state: "done", outputs: [out] })).toEqual({ taken: true, because: null });
  return c.operation;
}
const bump = async () => {
  const object = primitive("platform", `deck-${scene.revision}`, { position: { x: scene.revision * 3 - 6, y: 0.5, z: 0 } });
  const response = await edit(user, scene.id, [{ type: "add", object }]);
  expect(response.status, await response.clone().text()).toBe(200);
  scene = await getScene(user, scene.id);
};

const ALL = "Create the lighting, a 3D model of a brass lamp, two images and a 20 second video";

describe("a stored plan", () => {
  it("is saved once for a request id, and read by its owner only", async () => {
    const body = { requestId: crypto.randomUUID(), text: ALL, sceneId: scene.id, origin: { kind: "message", id: "msg-1" } };
    const [a, b] = await Promise.all([send(body), send(body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const [first, second] = [((await a.json()) as { plan: PlanRecord }).plan, ((await b.json()) as { plan: PlanRecord }).plan];
    expect(first).toEqual(second);
    expect(first).toMatchObject({ sceneId: scene.id, sceneRevision: scene.revision, sceneChanged: false, version: 1, done: 0, total: 4, status: "active", origin: { kind: "message", id: "msg-1" } });
    expect((await E.DB.prepare("SELECT COUNT(*) n FROM generation_plan_steps").first<{ n: number }>())!.n).toBe(4);
    expect((await send({ ...body, text: "Create an image" })).status).toBe(409);
    expect((await requestAs(other, `/api/plans/${first.id}`)).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}/plans`)).status).toBe(404);
    expect((await requestAs(other, `/api/plans/${first.id}/steps/video`, json("PATCH", { version: 1, values: { seconds: 5 } }))).status).toBe(404);
    expect((await requestAs(other, `/api/plans/${first.id}/scene`, json("POST", { version: 1, revision: 0 }))).status).toBe(404);
    const listed = await requestAs(user, `/api/scenes/${scene.id}/plans`);
    expect(listed.headers.get("cache-control")).toContain("no-store");
    expect(((await listed.json()) as { plans: PlanRecord[] }).plans.map((p) => p.id)).toEqual([first.id]);
    // Another account may use the same id for its own plan.
    expect((await send({ requestId: body.requestId, text: "Design a stage 12 x 8 m" }, other)).status).toBe(201);
  });

  it("derives every step's seed from one master seed", async () => {
    const p = await save(ALL, { seed: 4821 });
    for (const s of p.plan.steps) expect(s.seed).toBe(await stepSeed(4821, s.id));
    expect(new Set(p.plan.steps.map((s) => s.seed)).size).toBe(4);
  });

  it("stores no plan where there is none, and never one that a caller sends", async () => {
    const asked = await send({ text: "Render it", sceneId: scene.id });
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ plan: null, result: { kind: "clarification" } });
    expect((await send({ text: ALL, plan: {} })).status).toBe(400);
    expect((await E.DB.prepare("SELECT COUNT(*) n FROM generation_plans").first<{ n: number }>())!.n).toBe(0);
  });

  it("goes with its scene and its account", async () => {
    const p = await save(ALL);
    await E.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
    expect((await E.DB.prepare("SELECT COUNT(*) n FROM generation_plan_steps WHERE plan_id = ?").bind(p.id).first<{ n: number }>())!.n).toBe(0);
  });
});

describe("a step", () => {
  it("does not start while a value is missing, nor does anything made from it", async () => {
    const p = await save("Create the lighting and a video");
    expect(at(p)).toEqual({ lighting: "ready", video: "needs-values" });
    expect(p.steps[1]).toMatchObject({ missing: ["seconds"], fingerprint: null });
    expect(await claimStep(E, user.id, p.id, "video")).toEqual({ started: false, because: "needs-values", operation: null });
    const patch = (body: object) => requestAs(user, `/api/plans/${p.id}/steps/video`, json("PATCH", body));
    expect((await patch({ version: 1, values: { seconds: "ten" } })).status).toBe(400);
    expect((await patch({ version: 1, values: { seconds: 0 } })).status).toBe(400);
    expect((await patch({ version: 1, values: { frames: 24 } })).status).toBe(400);
    expect((await patch({ version: 1, values: { scene: 3 } })).status).toBe(400);
    const ok = await patch({ version: 1, values: { seconds: 20 } });
    expect(ok.status).toBe(200);
    const next = (await ok.json()) as PlanRecord;
    expect(at(next)).toEqual({ lighting: "ready", video: "waiting" });
    expect(next.plan.steps[1].slots.find((s) => s.name === "seconds")).toEqual({ name: "seconds", value: 20, source: "supplied" });
    expect((await patch({ version: 1, values: { seconds: 30 } })).status).toBe(409);
  });

  it("starts for one caller only, however many ask at once", async () => {
    const p = await save(ALL);
    const claims = await Promise.all(Array.from({ length: 6 }, () => claimStep(E, user.id, p.id, "model3d")));
    expect(claims.filter((c) => c.started)).toHaveLength(1);
    expect(new Set(claims.map((c) => c.operation)).size).toBe(1);
    expect(claims.filter((c) => !c.started).every((c) => !c.started && c.because === "running")).toBe(true);
  });

  it("is made from the real files of the steps before it", async () => {
    const p = await save(ALL);
    expect(at(p)).toEqual({ model3d: "ready", lighting: "ready", still: "waiting", video: "waiting" });
    expect(await claimStep(E, user.id, p.id, "still")).toMatchObject({ started: false, because: "waiting" });
    await done(p, "model3d", file(1));
    await done(p, "lighting", file(2));
    const c = started(await claimStep(E, user.id, p.id, "still"));
    expect(c.step.inputs).toEqual([{ step: "model3d", sha256: file(1) }, { step: "lighting", sha256: file(2) }]);
  });

  it("ends once. A late or a second result is not taken", async () => {
    const p = await save(ALL), c = started(await claimStep(E, user.id, p.id, "model3d"));
    const ends = await Promise.all([1, 1, 1].map((n) => finishStep(E, user.id, p.id, c.operation, { state: "done", outputs: [file(n)] })));
    expect(ends.filter((e) => e.taken)).toHaveLength(1);
    expect(ends.filter((e) => !e.taken).every((e) => e.because === "repeated")).toBe(true);
    expect(await finishStep(E, user.id, p.id, c.operation, { state: "done", outputs: [file(9)] })).toEqual({ taken: false, because: "already-ended" });
    expect(await finishStep(E, user.id, p.id, c.operation, { state: "failed" })).toEqual({ taken: false, because: "already-ended" });
    expect(await finishStep(E, user.id, p.id, file(7), { state: "failed" })).toEqual({ taken: false, because: "outdated" });
    await expect(finishStep(E, user.id, p.id, c.operation, { state: "done", outputs: ["x"] })).rejects.toThrow(/digest/);
    await expect(finishStep(E, other.id, p.id, c.operation, { state: "failed" })).rejects.toThrow(/not found/);
  });

  it("starts again after a failure only when somebody says so, as a new operation", async () => {
    const p = await save(ALL), first = started(await claimStep(E, user.id, p.id, "model3d"));
    await finishStep(E, user.id, p.id, first.operation, { state: "failed" });
    expect((await readPlan(E, user.id, p.id)).status).toBe("failed");
    expect(await claimStep(E, user.id, p.id, "model3d")).toEqual({ started: false, because: "failed", operation: first.operation });
    const second = started(await claimStep(E, user.id, p.id, "model3d", true));
    expect([second.attempt, second.operation === first.operation]).toEqual([2, false]);
    expect(await finishStep(E, user.id, p.id, first.operation, { state: "done", outputs: [file(1)] })).toEqual({ taken: false, because: "outdated" });
  });
});

describe("a change", () => {
  it("makes only the steps after it out of date", async () => {
    const p = await save(ALL);
    const model = await done(p, "model3d", file(1)), light = await done(p, "lighting", file(2));
    await done(p, "still", file(3));
    const video = started(await claimStep(E, user.id, p.id, "video"));
    const now = await readPlan(E, user.id, p.id);
    const changed = await requestAs(user, `/api/plans/${p.id}/steps/model3d`, json("PATCH", { version: now.version, values: { subject: "a tin lamp" } }));
    const next = (await changed.json()) as PlanRecord;
    expect(at(next)).toEqual({ model3d: "ready", lighting: "done", still: "waiting", video: "waiting" });
    expect(next.steps.map((s) => [s.step, s.outdated])).toEqual([["model3d", true], ["lighting", false], ["still", true], ["video", true]]);
    expect(next.steps[1].operation).toBe(light);
    // The video that was already running is made from an image that no longer counts.
    expect(await finishStep(E, user.id, p.id, video.operation, { state: "done", outputs: [file(4)] })).toEqual({ taken: false, because: "outdated" });
    expect(await done(p, "model3d", file(5))).not.toBe(model);
    expect(at(await readPlan(E, user.id, p.id))).toEqual({ model3d: "done", lighting: "done", still: "ready", video: "waiting" });
  });

  it("that ends in the same files keeps what was made from them", async () => {
    const p = await save(ALL);
    await done(p, "model3d", file(1));
    await done(p, "lighting", file(2));
    const still = await done(p, "still", file(3)), now = await readPlan(E, user.id, p.id);
    await requestAs(user, `/api/plans/${p.id}/steps/model3d`, json("PATCH", { version: now.version, values: { subject: "a tin lamp" } }));
    await done(p, "model3d", file(1));
    const after = await readPlan(E, user.id, p.id);
    expect(after.steps.find((s) => s.step === "still")).toMatchObject({ status: "done", operation: still, outdated: false });
  });

  it("of the scene stops the steps that use it until the plan is taken on to it, and leaves the others alone", async () => {
    const p = await save(ALL);
    await done(p, "model3d", file(1));
    const old = scene.revision;
    await bump();
    expect(await readPlan(E, user.id, p.id)).toMatchObject({ sceneChanged: true, sceneRevision: old });
    expect(await claimStep(E, user.id, p.id, "lighting")).toEqual({ started: false, because: "scene-changed", operation: null });
    const v = (await readPlan(E, user.id, p.id)).version, follow = (body: object) => requestAs(user, `/api/plans/${p.id}/scene`, json("POST", body));
    expect((await follow({ version: v, revision: old })).status).toBe(409);
    const next = (await (await follow({ version: v, revision: scene.revision })).json()) as PlanRecord;
    expect(next).toMatchObject({ sceneChanged: false, sceneRevision: scene.revision });
    expect(at(next)).toMatchObject({ model3d: "done", lighting: "ready" });
    await done(p, "lighting", file(2));
    const still = await done(p, "still", file(3));
    await bump();
    const last = await readPlan(E, user.id, p.id);
    expect(await (await follow({ version: last.version, revision: scene.revision })).json()).toMatchObject({ steps: [{ step: "model3d", status: "done" }, { step: "lighting", outdated: true }, { step: "still", outdated: true }, { step: "video", status: "waiting" }] });
    expect(await finishStep(E, user.id, p.id, still, { state: "failed" })).toEqual({ taken: false, because: "outdated" });
  });

  it("that a step of the plan made to the scene lets the next one start", async () => {
    const p = await save(ALL), c = started(await claimStep(E, user.id, p.id, "lighting"));
    await bump();
    await finishStep(E, user.id, p.id, c.operation, { state: "done", outputs: [file(2)], scene: { id: scene.id, revision: scene.revision } });
    expect(await readPlan(E, user.id, p.id)).toMatchObject({ sceneChanged: false, sceneRevision: scene.revision });
    started(await claimStep(E, user.id, p.id, "model3d"));
    const elsewhere = await createScene(user, { title: "Another" }), q = await save("Create the lighting"), d = started(await claimStep(E, user.id, q.id, "lighting"));
    await expect(finishStep(E, user.id, q.id, d.operation, { state: "done", outputs: [file(2)], scene: { id: elsewhere.id, revision: 0 } })).rejects.toThrow(/another scene/);
  });
});

it("shows the jobs of a plan, and jobs without one stay as they were", async () => {
  const p = await save(ALL), c = started(await claimStep(E, user.id, p.id, "model3d"));
  const add = (id: string, plan: string | null, operation: string | null) => E.DB.prepare("INSERT INTO generation_jobs (id, user_id, kind, status, prompt, progress, plan_id, plan_operation_id) VALUES (?, ?, 'prompt', 'running', 'x', 40, ?, ?)").bind(id, user.id, plan, operation).run();
  await add("job-a", p.id, c.operation);
  await add("job-b", null, null);
  expect((await readPlan(E, user.id, p.id)).jobs).toEqual([{ id: "job-a", operation: c.operation, status: "running", progress: 40 }]);
});
