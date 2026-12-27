// #1213: one entry for written requests, by rules alone. No model, provider or paid path is reachable from it.
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";
import { planDigest, planSchema, quotable, stepSeed, type GenerationPlan } from "../../shared/generation-plan";
import { routeRequest, type Output } from "../services/requestRouting";
import type { RequestResult } from "../services/requestRouter";
import type { Scene } from "../../shared/scene";

const open = { id: "scene-1", revision: 7, bounds: { width: 12, depth: 8, height: 6 } };
const route = (text: string, over = {}) => routeRequest({ text, scene: open, ...over });

describe("what a request asks for", () => {
  it.each<[string, Output[]]>([
    ["Design a stage 12 x 8 m", ["layout"]],
    ["Make a set design, 40 ft by 24 ft", ["layout"]],
    ["I need you to design a room 4 x 5 m", ["layout"]],
    ["Generate a 3D model of a brass lamp", ["model3d"]],
    ["An environment of a harbour at night", ["environment"]],
    ["Make the lighting", ["lighting"]],
    ["Create an image of a stage", ["still"]],
    ["A photo showing a video wall in a room", ["still"]],
    ["Make a 30 second video", ["video"]],
    ["A 45 second soundscape for the opening", ["audio"]],
    ["Give me a PDF", ["delivery"]],
    ["Create a stage 12 x 8 m, two images and a 20 second video", ["layout", "still", "video"]],
    ["Make a 10s turntable, then an export package", ["video", "delivery"]],
    ["a 3D prop of a wooden throne and a picture", ["model3d", "still"]],
  ])("%s", async (text, outputs) => {
    const routed = await route(text);
    expect(routed).toMatchObject({ outputs, questions: [] });
    expect(planSchema.safeParse(routed.plan).error?.issues ?? []).toEqual([]);
  });

  it("leaves out what is named only to be left out", async () => {
    expect(await route("Make a 20 second video with no music")).toMatchObject({ outputs: ["video"], excluded: ["audio"], questions: [] });
    expect(await route("An image without any sound")).toMatchObject({ outputs: ["still"], excluded: ["audio"] });
  });

  it.each([
    ["Make something beautiful", "which-output", ["layout", "model3d", "environment", "lighting", "still", "video", "audio", "delivery"]],
    ["Render it", "which-output", ["still", "video"]],
    ["Make a model", "which-output", ["model3d", "layout"]],
    ["Create a stage 12 x 8 m and a render", "which-output", ["still", "video"]],
    ["A stage 12 x 8 m with warm lighting and music", "also-make", ["lighting"]],
    ["Don't make a video", "say-only-what-to-make", []],
    ["Make an image unless it is dark", "say-only-what-to-make", []],
    ["Make a picture instead of a video", "say-only-what-to-make", []],
    ["Remove all images", "say-only-what-to-make", []],
    ["Cancel the video 5 s", "say-only-what-to-make", []],
    ["Get rid of the soundscape", "say-only-what-to-make", []],
    ["A stage 12 x 8 m, skipping the lighting", "say-only-what-to-make", []],
  ])("asks and does not guess: %s", async (text, code, choices) => {
    const routed = await route(text);
    expect(routed.questions[0]).toEqual({ code, choices });
    expect(routed.plan).toBeNull();
  });

  it.each([
    ["Design a stage", "missing-size"],
    ["Design a stage 12 x 8", "missing-unit"],
    ["Design a stage 12 x 8 m and 5 high", "missing-unit"],
    ["Design a stage 12 x 8 m with a wall 5 m high", "missing-size"],
    ["Design a 5 m high stage 12 x 8 m", "missing-size"],
    ["Design a stage 12 x 8 m and five metres tall", "missing-size"],
    ["Design a stage 12 ft x 8", "missing-unit"],
    ["Design a stage 1,200 x 800 cm", "ambiguous-number"],
    ["Generate a 3D model", "missing-subject"],
    ["Make a video", "missing-duration"],
    ["Make a video of 10 seconds or 20 seconds", "missing-duration"],
  ])("asks for the value nobody gave: %s", async (text, code) => {
    const { questions, plan } = await route(text);
    expect(questions.map((q) => q.code)).toEqual([code]);
    expect(plan!.steps.some((s) => s.slots.some((x) => x.source === "unresolved"))).toBe(true);
  });

  it.each([
    ["Design a stage 12 x 8 m and 5 m high", 5, "supplied"],
    ["Design a stage 12 x 8 m, 5 m tall, and a picture", 5, "supplied"],
    ["Design a stage 12 x 8 m with a height of 450 cm", 4.5, "supplied"],
    ["Design a stage 12 x 8 x 5 m", 5, "supplied"],
    ["Design a stage 12 x 8 m", 6, "assumed"],
  ])("takes the height that was given: %s", async (text, value, source) => {
    const { questions, plan } = await route(text);
    expect(questions).toEqual([]);
    expect(plan!.steps[0].slots.find((s) => s.name === "height")).toEqual({ name: "height", value, source });
  });

  it("asks for the height alone when it cannot tell what is that high", async () => {
    const { plan } = await route("Design a stage 12 x 8 m with a wall 5 m high");
    expect(plan!.steps[0].slots.map((s) => [s.name, s.value])).toEqual([["width", 12], ["depth", 8], ["height", null]]);
  });

  it("asks for a scene only when something is made from one and none is open or asked for", async () => {
    expect((await route("Create an image", { scene: null })).questions).toEqual([{ code: "which-scene", choices: ["layout"] }]);
    expect((await route("Create a stage 12 x 8 m and an image", { scene: null })).questions).toEqual([]);
    expect((await route("Generate a 3D model of a lamp", { scene: null })).questions).toEqual([]);
  });

  it("keeps no word of the request in a question", async () => {
    const secret = "Zanzibar";
    for (const text of [`Make a ${secret}`, `Don't show ${secret}`, `A ${secret} video`, `A 3D model ${secret}`])
      expect(JSON.stringify((await route(text)).questions)).not.toMatch(new RegExp(secret, "i"));
  });
});

describe("the plan", () => {
  const all = "Create a neon stage 12 x 8 x 5 m, a 3D model of a lamp, a panorama of a city, an image, a 20 second video and an export package";
  it("orders the steps, records where each value came from and shares one style and seed", async () => {
    const { plan } = await route(all);
    expect(plan!.steps.map((s) => s.id)).toEqual(["layout", "scene", "model3d", "environment", "still", "video", "delivery"]);
    expect(plan!.steps.find((s) => s.id === "still")!.dependsOn).toEqual(["scene", "model3d", "environment"]);
    expect(plan!.steps[0].slots).toEqual([
      { name: "width", value: 12, source: "supplied" }, { name: "depth", value: 8, source: "supplied" }, { name: "height", value: 5, source: "supplied" },
    ]);
    expect((await route("Design a stage 12 x 8 m")).plan!.steps[0].slots[2]).toEqual({ name: "height", value: 6, source: "assumed" });
    expect((await route("Create an image")).plan!.steps[0].slots).toEqual([{ name: "scene", value: "scene-1", source: "suggested" }]);
    expect(plan!.style).toEqual({ words: ["neon"] });
    expect(plan!.scene).toEqual({ id: "scene-1", revision: 7 });
    expect(JSON.stringify(plan)).not.toContain(all.slice(0, 20));
  });

  it("derives every step's seed from the master seed, the same way each time", async () => {
    const a = (await route(all, { seed: 41 })).plan!, b = (await route(all, { seed: 41 })).plan!, c = (await route(all, { seed: 42 })).plan!;
    for (const s of a.steps) expect(s.seed).toBe(await stepSeed(41, s.id));
    expect(new Set(a.steps.map((s) => s.seed)).size).toBe(a.steps.length);
    expect(await planDigest(b)).toBe(await planDigest(a));
    expect(await planDigest(c)).not.toBe(await planDigest(a));
    // Fixed, so that a later version cannot change what an old plan made.
    expect(await stepSeed(41, "still")).toBe(74643045);
  });

  it("does not let a step be priced while it, or what it is made from, has a value missing", async () => {
    const { plan } = await route("Create a stage and an image", { scene: null });
    expect(plan!.steps.map((s) => [s.id, quotable(plan!, s.id)])).toEqual([["layout", false], ["scene", false], ["still", false]]);
    const complete = (await route("Create a stage 12 x 8 m and an image", { scene: null })).plan!;
    expect(complete.steps.every((s) => quotable(complete, s.id))).toBe(true);
    expect(quotable(complete, "video")).toBe(false);
  });

  it("refuses a plan whose steps do not follow from each other", async () => {
    const plan = (await route("Create a stage 12 x 8 m and an image")).plan!;
    const broken = (change: (p: GenerationPlan) => void) => { const p = structuredClone(plan); change(p); return planSchema.safeParse(p).success; };
    expect(broken(() => undefined)).toBe(true);
    expect(broken((p) => { p.steps.reverse(); })).toBe(false);
    expect(broken((p) => { p.steps[0].dependsOn = ["still"]; })).toBe(false);
    expect(broken((p) => { p.steps[2].id = "layout"; })).toBe(false);
    expect(broken((p) => { p.steps[2].inputs = [{ step: "layout", sha256: "0".repeat(64) }]; })).toBe(false);
    expect(broken((p) => { p.steps[2].inputs = [{ step: "scene", sha256: "0".repeat(64) }]; })).toBe(true);
    expect(broken((p) => { p.steps[0].slots[0] = { name: "width", value: null, source: "supplied" }; })).toBe(false);
  });
});

describe("POST /api/requests", () => {
  let user: TestUser, scene: Scene;
  const send = async (body: object, as = user) => requestAs(as, "/api/requests", json("POST", body));
  const result = async (text: string, over = {}) => {
    const res = await send({ text, sceneId: scene.id, ...over });
    expect(res.status).toBe(200);
    return (await res.json()) as RequestResult;
  };
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("router@example.test");
    scene = await createScene(user);
    await edit(user, scene.id, [{ type: "add", object: primitive("box", "crate", { name: "Crate", size: { width: 1, depth: 2, height: 3 }, position: { x: 0, y: 1.5, z: 0 } }) }]);
  });
  afterEach(() => vi.restoreAllMocks());

  it("gives each kind of result, and changes, sends and stores nothing", async () => {
    const outside = vi.spyOn(globalThis, "fetch"), queue = vi.spyOn(env.GENERATION_QUEUE, "send");
    const state = async () => JSON.stringify([
      await env.DB.prepare("SELECT (SELECT COUNT(*) FROM generation_jobs) AS jobs, (SELECT COUNT(*) FROM breakdowns) AS breakdowns, (SELECT COUNT(*) FROM scene_commands) AS commands, (SELECT graph FROM scenes) AS graph").first(),
      (await env.BUCKET.list({ prefix: `users/${user.id}/` })).objects.length,
    ]);
    const before = await state();
    expect(await result("How big is the crate?")).toMatchObject({ kind: "answer", answer: { code: "object-size", objectId: "crate", width: 1, depth: 2, height: 3 } });
    expect(await result("What can you make?")).toMatchObject({ kind: "answer", answer: { code: "can-make" } });
    expect(await result("How big is the piano?")).toMatchObject({ kind: "clarification", questions: [{ code: "unknown-object" }] });
    expect(await result("Move the crate 1 m upstage")).toMatchObject({ kind: "edit", sceneId: scene.id, call: { tool: "move", input: { id: "crate" } } });
    expect(await result("Move the sofa 1 m upstage")).toMatchObject({ kind: "clarification", questions: [{ code: "unknown-object" }] });
    expect(await result("Design a stage 12 x 8 m")).toMatchObject({ kind: "layout-plan", outputs: ["layout"] });
    expect(await result("Make the lighting and a PDF")).toMatchObject({ kind: "generation-plan", outputs: ["lighting", "delivery"] });
    expect(await result("Make something")).toMatchObject({ kind: "clarification", plan: null });
    expect(await state()).toBe(before);
    expect(outside).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
  });

  it("says why something cannot be made here, before asking anything about it", async () => {
    for (const [text, reason] of [["Create an image", "no_machine"], ["Make a video", "no_machine"], ["Make a soundscape", "not_offered"]]) {
      const r = await result(text);
      expect(r, text).toMatchObject({ kind: "unavailable", steps: [{ available: false, reason, quotable: false }] });
    }
    const mixed = await result("Create a stage 12 x 8 m and an image");
    expect(mixed).toMatchObject({ kind: "generation-plan" });
    expect((mixed as { steps: { step: string; available: boolean }[] }).steps.map((s) => [s.step, s.available])).toEqual([["layout", true], ["scene", true], ["still", false]]);
  });

  it("is for the signed-in owner of the scene, and refuses what it does not know", async () => {
    const other = await registerUser("router-other@example.test");
    expect((await send({ text: "How many objects are there?", sceneId: scene.id }, other)).status).toBe(404);
    expect((await send({ text: "" })).status).toBe(400);
    expect((await send({ text: "x".repeat(4001) })).status).toBe(400);
    expect((await send({ text: "an image", provider: "meshy" })).status).toBe(400);
    expect((await send({ text: "What can I make" })).status).toBe(200);
  });

  it("reads a long, hostile text quickly", async () => {
    const from = performance.now();
    for (const text of ["no ".repeat(1300), "a 3d model of ".repeat(280), "12 x ".repeat(790), "with and of ".repeat(330)]) await routeRequest({ text, scene: open });
    expect(performance.now() - from).toBeLessThan(500);
  });
});
