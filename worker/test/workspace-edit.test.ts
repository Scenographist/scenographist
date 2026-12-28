import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHORING_REQUIREMENTS } from "../../shared/authoring-constraints";
import type { Scene, SceneLog } from "../../shared/scene";
import { spatialMetres } from "../../shared/spatial-intent";
import { resolveMeaning } from "../../shared/spatial-meaning";
import { workspacePlan, type WorkspaceAction } from "../../shared/workspace-edit";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { defaultCommandModel } from "../services/sceneCommands";

const quantity = (text: string, locale: "en" | "fr" | "tr" | "ar" = "en") =>
  ({ text, locale, evidence: "designer-supplied" as const });
const position = (target: string, text: string): WorkspaceAction =>
  ({ kind: "position", axis: "x", target, quantity: quantity(text) });
const separation = { id: "clear-pair", requirement: "Keep check points apart", kind: "minimum-centre-distance", objects: ["a", "b"], metres: 3 };
const points = (id: string, x: number) => primitive("box", id, {
  position: { x, y: 1, z: 0 }, size: { width: 1, height: 1, depth: 1 },
});

describe("offline spatial intent", () => {
  const sample: Scene = {
    id: "fixture", projectId: "fixture", title: "Venue", discipline: "stage",
    bounds: { width: 24, height: 12, depth: 18 }, revision: 2,
    settings: { [AUTHORING_REQUIREMENTS]: [separation] },
    objects: [{ ...points("a", 0), provenance: "exact" }, { ...points("b", 4), provenance: "exact" }],
  };
  it.each([
    ["1,20 m", "fr", 1.2], ["1,20 m", "tr", 1.2], ["١٫٢٠ m", "ar", 1.2],
    ["120 cm", "en", 1.2], ["-1 ft 6 in", "en", -0.4572], ["−20 cm", "fr", -0.2],
    ["1,20 m", "en", null], ["1,2.0 m", "fr", null], ["2", "en", null], ["١٬٢٠٠ m", "ar", null],
    ["1.200 mm", "tr", null], ["1.200 mm", "fr", null], ["1.200 mm", "en", 0.0012], ["1,2 metre", "tr", 1.2], ["١٫٢ م", "ar", 1.2],
  ] as const)("parses %s only under explicit notation", (text, locale, expected) => {
    const result = spatialMetres(quantity(text, locale));
    if (expected === null) expect(result).toBeNull();
    else expect(result).toBeCloseTo(expected, 9);
  });

  const intents: { title: string; action: WorkspaceAction; answer: number }[] = [
    { title: "English opening", action: { kind: "resize", target: "a", axis: "width", mode: "delta", quantity: quantity("20 cm") }, answer: 1.2 },
    { title: "French opening", action: { kind: "resize", target: "a", axis: "width", mode: "absolute", quantity: quantity("1,20 m", "fr") }, answer: 1.2 },
    { title: "Turkish depth", action: { kind: "resize", target: "a", axis: "depth", mode: "absolute", quantity: quantity("1,20 m", "tr") }, answer: 1.2 },
    { title: "Arabic height", action: { kind: "resize", target: "a", axis: "height", mode: "absolute", quantity: quantity("١٫٢٠ m", "ar") }, answer: 1.2 },
    { title: "Signed position", action: position("a", "-1 m"), answer: -1 },
    { title: "Mixed units", action: { kind: "position", target: "a", axis: "z", quantity: quantity("1 m 20 cm") }, answer: 1.2 },
    { title: "Observer left", action: { kind: "relative", target: "a", reference: "b", direction: "left", observer: "facing-negative-z", quantity: quantity("5 m") }, answer: -1 },
    { title: "Observer right", action: { kind: "relative", target: "a", reference: "b", direction: "right", observer: "facing-negative-z", quantity: quantity("3 m") }, answer: 7 },
  ];
  const matrix = intents.flatMap(fixture => (["valid", "missing-unit", "locked"] as const)
    .flatMap(quality => (["fresh", "after unrelated human edit"] as const)
      .map(lifecycle => ({ ...fixture, quality, lifecycle }))));
  it.each(matrix)("$title · $quality · $lifecycle", ({ action, answer, quality, lifecycle }) => {
    const before = structuredClone(sample);
    if (lifecycle !== "fresh") {
      before.revision += 1;
      before.objects[1].name = "Designer edit retained";
    }
    if (quality === "locked") before.objects[0].locked = true;
    const original = structuredClone(before);
    const candidate = quality === "missing-unit"
      ? { ...action, quantity: { ...action.quantity, text: "1.2" } } : action;
    const result = workspacePlan(before, candidate);
    expect(before).toEqual(original);
    if (quality === "valid") expect(result).toMatchObject({ state: "ready", after: answer });
    else if (quality === "locked") expect(result).toMatchObject({ state: "blocked", violations: [{ code: "object-locked" }] });
    else expect(result).toMatchObject({ state: "clarify" });
  });

  it("agrees with an independent integer-axis enumerator and checks each alternate", () => {
    for (let x = -6; x <= 8; x++) {
      if (x === 0) continue;
      // Only X differs for this fixture. The native planner checks the full
      // scene separately, including the protected Euclidean centre distance.
      const acceptable = Math.abs(4 - x) >= 3;
      expect(workspacePlan(sample, position("a", `${x} m`)).state).toBe(acceptable ? "ready" : "blocked");
    }
  });
  it("distinguishes viewpoints and asks when the observer or scale is missing", () => {
    const action = { kind: "relative", target: "a", reference: "b", direction: "left", quantity: quantity("5 m") } as const;
    expect(workspacePlan(sample, { ...action, observer: null })).toMatchObject({ state: "clarify" });
    expect(workspacePlan(sample, { ...action, observer: "facing-negative-z" })).toMatchObject({ state: "ready", after: -1 });
    expect(workspacePlan(sample, { ...action, observer: "facing-positive-z" })).toMatchObject({ state: "ready", after: 9 });
    expect(workspacePlan(sample, { ...action, observer: "facing-positive-z",
      quantity: { ...action.quantity, evidence: "reference-estimate" } })).toMatchObject({ state: "clarify" });
  });
  it.each([
    ["1.2", "en", "Add a unit"], ["1.200 mm", "tr", "two ways"], ["1,20 m", "en", "two ways"], ["about a metre", "en", "one length"],
  ] as const)("asks a specific question about %s (%s)", (text, locale, question) => {
    const result = workspacePlan(sample, { kind: "resize", target: "a", axis: "width", mode: "absolute", quantity: quantity(text, locale) });
    expect(result).toEqual({ state: "clarify", reason: expect.stringContaining(question) });
  });
  it("names the same sides as the stage convention: the audience's left is -X and the performer's is +X", () => {
    const left = { kind: "relative", target: "a", reference: "b", direction: "left", quantity: quantity("5 m") } as const;
    for (const [mine, theirs, answer] of [["facing-negative-z", "audience", -1], ["facing-positive-z", "performer", 9]] as const) {
      expect(workspacePlan(sample, { ...left, observer: mine })).toMatchObject({ after: answer });
      expect(resolveMeaning(sample, { kind: "offset", original: { text: "5 m left", locale: "en" }, subject: "a", basis: "stated", plusMinus: null,
        distance: { text: "5 m", locale: "en" }, direction: "left", observer: theirs, anchor: "b", measure: "centres" })).toMatchObject({ state: "ready", meaning: { to: { x: answer } } });
    }
  });
  it("rejects geometry that passes the width rule but breaks an independent requirement", () => {
    const checks = [
      { kind: "minimum-width", id: "opening", requirement: "Keep the opening wide", object: "a", metres: 0.9 },
      { kind: "minimum-width", id: "access", requirement: "Keep the access envelope", object: "a", metres: 1 },
    ];
    const repaired = workspacePlan({ ...sample, settings: { [AUTHORING_REQUIREMENTS]: checks } }, {
      kind: "resize", target: "a", axis: "width", mode: "absolute", quantity: quantity("95 cm"),
    });
    expect(repaired).toMatchObject({ state: "blocked", checks: { rules: [
      { ruleId: "opening", status: "satisfied" }, { ruleId: "access", status: "violated" },
    ] } });
  });
});

describe("moves in a named direction (#554)", () => {
  const box = (id: string, x: number, z: number, turn = 0) => ({ ...primitive("box", id, {
    position: { x, y: 1, z }, size: { width: 1, height: 1, depth: 2 }, rotation: { x: 0, y: turn, z: 0 } }), provenance: "exact" as const });
  const scene = (turn = 0): Scene => ({
    id: "fixture", projectId: "fixture", title: "Venue", discipline: "stage", bounds: { width: 24, height: 12, depth: 18 },
    revision: 2, settings: {}, objects: [box("bench", 0, 0), box("plinth", 4, 1, turn)],
  });
  type Offset = Extract<WorkspaceAction, { kind: "offset" }>;
  const move = (over: Partial<Offset>): Offset =>
    ({ kind: "offset", target: "bench", anchor: null, direction: "upstage", observer: null, measure: null, quantity: quantity("1 m"), ...over });
  const lands = (action: Offset, turn = 0) => {
    const plan = workspacePlan(scene(turn), action);
    return plan.state === "ready" && plan.op.type === "move" ? [plan.op.position.x, plan.op.position.y, plan.op.position.z].map(v => Math.round(v * 1e6) / 1e6) : plan;
  };

  it.each<[string, Partial<Offset>, number[], number?]>([
    ["upstage is away from the audience", { direction: "upstage" }, [0, 1, -1]],
    ["downstage is toward the audience", { direction: "downstage" }, [0, 1, 1]],
    ["up", { direction: "above" }, [0, 2, 0]],
    ["the audience's left", { direction: "left", observer: "audience" }, [-1, 1, 0]],
    ["the performer's left", { direction: "left", observer: "performer" }, [1, 1, 0]],
    ["in front of the plinth, on its own side", { direction: "front", observer: "object", anchor: "plinth", measure: "centres" }, [0, 1, 2]],
    ["in front of the plinth once it is turned a quarter", { direction: "front", observer: "object", anchor: "plinth", measure: "centres", quantity: quantity("3 m") }, [7, 1, 0], 90],
    ["a clear gap counts from the faces", { direction: "left", observer: "audience", anchor: "plinth", measure: "clear-gap" }, [2, 1, 0]],
    ["Arabic digits", { direction: "downstage", quantity: quantity("١٫٥ م", "ar") }, [0, 1, 1.5]],
  ])("%s", (_, over, expected, turn) => expect(lands(move(over), turn)).toEqual(expected));

  it("shows both numbers as distances in the chosen direction", () => {
    expect(workspacePlan(scene(), move({ direction: "left", observer: "audience", anchor: "plinth", measure: "centres", quantity: quantity("3 m") })))
      .toMatchObject({ state: "ready", before: 4, after: 3 });
    // A diagonal move changes two axes and is still one distance.
    const diagonal = workspacePlan(scene(45), move({ direction: "front", observer: "object", anchor: "plinth", measure: "centres", quantity: quantity("4 m") }));
    expect(diagonal).toMatchObject({ state: "ready", after: expect.closeTo(4, 6) });
  });

  it.each<[string, Partial<Offset>, RegExp, number?]>([
    ["no observer", { direction: "left" }, /whose left/],
    ["in front, as the audience sees it", { direction: "front", observer: "audience" }, /upstage or downstage/],
    ["no way of measuring", { anchor: "plinth" }, /centres or the clear gap/],
    ["a negative distance", { quantity: quantity("-1 m") }, /opposite direction/],
    ["zero", { quantity: quantity("0 m") }, /greater than zero/],
    ["itself as the anchor", { anchor: "bench", measure: "centres" }, /different object/],
    ["a missing anchor", { anchor: "gone", measure: "centres" }, /in this scene to measure from/],
    ["a clear gap from a turned object", { direction: "front", observer: "object", anchor: "plinth", measure: "clear-gap" }, /between centres/, 30],
    ["no unit", { quantity: quantity("1") }, /Add a unit/],
  ])("asks instead of guessing: %s", (_, over, reason, turn) => {
    const plan = workspacePlan(scene(turn), move(over));
    expect(plan).toMatchObject({ state: "clarify", reason: expect.stringMatching(reason) });
  });

  it("is stopped by a lock and by the scene boundary", () => {
    const locked = scene();
    locked.objects[0].locked = true;
    expect(workspacePlan(locked, move({}))).toMatchObject({ state: "blocked", violations: [{ code: "object-locked" }] });
    expect(workspacePlan(scene(), move({ quantity: quantity("30 m") })).state).toBe("blocked");
  });
});

describe("owner-scoped workspace draft", () => {
  let owner: TestUser, scene: Scene;
  beforeEach(async () => {
    await resetDatabase();
    owner = await registerUser("workspace-edit@example.test");
    scene = await createScene(owner);
    const setup = await edit(owner, scene.id, [
      { type: "add", object: points("a", 0) }, { type: "add", object: points("b", 4) },
      { type: "set scene setting", key: AUTHORING_REQUIREMENTS, value: [separation] },
    ]);
    expect(setup.status, await setup.clone().text()).toBe(200);
    scene = await getScene(owner, scene.id);
  });

  const send = (path: string, data: unknown, user = owner) =>
    requestAs(user, `/api/scenes/${scene.id}/workspace-edit/${path}`, json("POST", data));
  const preview = async (action: WorkspaceAction) => {
    const res = await send("preview", { action, baseRevision: scene.revision });
    expect(res.status).toBe(200);
    const result = await res.json() as Record<string, unknown>;
    expect(result.state).toBe("ready");
    return { id: result.id, digest: result.digest, quotedCredits: result.quotedCredits };
  };

  it.each([false, true])("accepts one of the two inward edits and refuses the stale second (%s)", async reverse => {
    const left = await preview(position("a", "1 m")), right = await preview(position("b", "3 m"));
    const [first, second] = reverse ? [right, left] : [left, right];
    expect((await send("apply", first)).status).toBe(200);
    expect((await send("apply", second)).status).toBe(409);
    const current = await getScene(owner, scene.id);
    expect(current.revision).toBe(scene.revision + 1);
    const blocked = await send("preview", { action: reverse ? position("a", "1 m") : position("b", "3 m"), baseRevision: current.revision });
    expect(await blocked.json()).toMatchObject({ state: "blocked", checks: { rules: [{ ruleId: "clear-pair", actual: 2, unit: "m", status: "violated" }] } });
  });

  it("offers a checked alternative that applies through the same approval and is recorded as computed", async () => {
    const res = await send("preview", { action: position("a", "2 m"), baseRevision: scene.revision });
    const blocked = await res.json<{ state: string; help: { alternatives: { action: WorkspaceAction; after: number }[] } }>();
    expect(blocked).toMatchObject({ state: "blocked", help: { state: "alternatives", requested: 2, alternatives: [{ after: 1 }, { after: 7 }] } });
    expect((await getScene(owner, scene.id)).revision).toBe(scene.revision);
    const proposal = await preview(blocked.help.alternatives[0].action);
    expect((await send("apply", proposal)).status).toBe(200);
    expect((await getScene(owner, scene.id)).objects.find(o => o.id === "a")?.position.x).toBe(1);
    const log = await (await requestAs(owner, `/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json<SceneLog[]>();
    expect(log[0].workspaceEvidence?.action.quantity).toEqual({ text: "1 m", locale: "en", evidence: "checked-alternative" });
    expect((await send("undo", proposal)).status).toBe(200);
    expect((await getScene(owner, scene.id)).objects).toEqual(scene.objects);
  });

  it.each([["3 m", 2], ["40 cm", 0.7]])("keeps the base in place when the height becomes %s, as one step that undoes", async (text, centre) => {
    const proposal = await preview({ kind: "resize", target: "a", axis: "height", mode: "absolute", quantity: quantity(text) });
    expect((await send("apply", proposal)).status).toBe(200);
    const now = await getScene(owner, scene.id), a = now.objects.find(o => o.id === "a")!;
    expect([now.revision, a.size.height, a.size.width]).toEqual([scene.revision + 1, spatialMetres(quantity(text)), 1]);
    expect(a.position).toEqual({ x: 0, y: expect.closeTo(centre, 9), z: 0 });
    expect((await send("undo", proposal)).status).toBe(200);
    expect((await getScene(owner, scene.id)).objects).toEqual(scene.objects);
  });

  it("undoes an edit whose receipt was saved with a single operation", async () => {
    const proposal = await preview(position("a", "1 m"));
    await runInDurableObject(env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id)), async (_instance, state) => {
      const records = await state.storage.get<{ inverse: unknown[]; patch: unknown[] }[]>("workspace-edit-previews/v1");
      await state.storage.put("workspace-edit-previews/v1", records!.map(r => ({ ...r, inverse: r.inverse[0], patch: r.patch[0] })));
    });
    expect((await send("apply", proposal)).status).toBe(200);
    expect((await send("undo", proposal)).status).toBe(200);
    expect((await getScene(owner, scene.id)).objects).toEqual(scene.objects);
  });

  it("applies, records and undoes a move in a named direction, and offers the closest one that passes when it is blocked", async () => {
    const action = (text: string): WorkspaceAction =>
      ({ kind: "offset", target: "a", anchor: "b", direction: "left", observer: "audience", measure: "clear-gap", quantity: quantity(text, "fr") });
    const proposal = await preview(action("2,5 m"));
    expect((await send("apply", proposal)).status).toBe(200);
    expect((await getScene(owner, scene.id)).objects.find(o => o.id === "a")?.position).toEqual({ x: 0.5, y: 1, z: 0 });
    const log = await (await requestAs(owner, `/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json<SceneLog[]>();
    expect(log[0].workspaceEvidence?.action).toEqual(action("2,5 m"));
    expect((await send("undo", proposal)).status).toBe(200);
    const now = await getScene(owner, scene.id);
    expect(now.objects).toEqual(scene.objects);
    const blocked = await send("preview", { action: action("1 m"), baseRevision: now.revision });
    expect(await blocked.json()).toMatchObject({ state: "blocked", help: { state: "alternatives", requested: 1, alternatives: [{ after: 2, action: { ...action("1 m"), quantity: { text: "2 m", locale: "fr", evidence: "checked-alternative" } } }] }, violations: [{ message: expect.stringContaining("Keep check points apart") }] });
  });

  it("records a value as computed only when the server offered it for this revision", async () => {
    const claimed = (text: string): WorkspaceAction => { const action = position("a", text); return { ...action, quantity: { ...action.quantity, evidence: "checked-alternative" } }; };
    const label = async (action: WorkspaceAction, baseRevision = scene.revision) =>
      (await (await send("preview", { action, baseRevision })).json<{ evidence: { evidence: string } }>()).evidence.evidence;
    expect(await label(claimed("1 m"))).toBe("designer-supplied");
    await send("preview", { action: position("a", "2 m"), baseRevision: scene.revision });
    expect(await label(claimed("1 m"))).toBe("checked-alternative");
    expect(await label(claimed("0.5 m"))).toBe("designer-supplied");
    expect((await send("apply", await preview(position("a", "0.5 m")))).status).toBe(200);
    expect(await label(claimed("1 m"), scene.revision + 1)).toBe("designer-supplied");
  });

  it("applies once after duplicate delivery, undoes by compensating revision and preserves frozen bytes", async () => {
    const saved = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Frozen before edits" }));
    expect(saved.status).toBe(201);
    const take = await saved.json() as { id: string };
    scene = await getScene(owner, scene.id);
    const frozen = () => env.DB.prepare("SELECT snapshot FROM takes WHERE id = ?").bind(take.id).first<{ snapshot: string }>();
    const before = await frozen();
    expect(before?.snapshot).toBeTruthy();
    const proposal = await preview(position("a", "1 m"));
    const results = await Promise.all([send("apply", proposal), send("apply", proposal)]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    const bodies = await Promise.all(results.map(r => r.json<{ revision: number; replayed: boolean }>()));
    expect(bodies.map(result => result.replayed).sort()).toEqual([false, true]);
    expect(bodies.map(result => result.revision)).toEqual([scene.revision + 1, scene.revision + 1]);
    expect((await send("undo", proposal)).status).toBe(200);
    expect(await (await send("undo", proposal)).json()).toMatchObject({ replayed: true, revision: scene.revision + 2 });
    const reopened = await getScene(owner, scene.id);
    expect(reopened.objects).toEqual(scene.objects);
    expect(await frozen()).toEqual(before);
    const log = await (await requestAs(owner, `/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json<SceneLog[]>();
    expect(log.map(entry => entry.source)).toEqual([`workspace-edit:${proposal.id}`, `workspace-undo:${proposal.id}`]);
    expect(log.map(entry => entry.workspaceEvidence)).toMatchObject(["apply", "undo"].map(phase => ({
      phase, approvalId: proposal.id, digest: proposal.digest,
      action: { target: "a", quantity: { text: "1 m", locale: "en", evidence: "designer-supplied" } },
    })));
  });

  it("guards ownership, edited quotes, cancelled approvals, and a conflicting later manual edit", async () => {
    const other = await registerUser("workspace-other@example.test");
    const proposal = await preview(position("a", "1 m"));
    expect((await send("apply", proposal, other)).status).toBe(404);
    expect((await send("apply", { ...proposal, quotedCredits: 1 })).status).toBe(400);
    expect((await send("apply", { ...proposal, digest: "0".repeat(64) })).status).toBe(404);
    expect((await send("cancel", proposal)).status).toBe(204);
    expect((await send("apply", proposal)).status).toBe(404);
    expect((await getScene(owner, scene.id)).revision).toBe(scene.revision);
    const live = await preview(position("a", "1 m"));
    expect((await send("apply", live)).status).toBe(200);
    expect((await edit(owner, scene.id, [{ type: "move", id: "a", position: { x: 0.5, y: 1, z: 0 } }])).status).toBe(200);
    expect((await send("undo", live)).status).toBe(409);
    expect((await getScene(owner, scene.id)).objects[0].position.x).toBe(0.5);
  });

  it("refuses expired approval without changing the scene", async () => {
    const proposal = await preview(position("a", "1 m"));
    const stub = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
    await runInDurableObject(stub, async (_instance, state) => {
      const records = await state.storage.get<{ id: string; expires: number }[]>("workspace-edit-previews/v1");
      expect(records).toHaveLength(1);
      await state.storage.put("workspace-edit-previews/v1", records!.map(record => ({ ...record, expires: Date.now() - 10 })));
    });
    expect((await send("apply", proposal)).status).toBe(409);
    expect((await getScene(owner, scene.id)).revision).toBe(scene.revision);
  });

  it("preserves newer parent changes and refuses deleting a protected dependency", async () => {
    expect((await edit(owner, scene.id, [{ type: "remove", id: "b" }])).status).toBe(422);
    expect((await getScene(owner, scene.id)).revision).toBe(scene.revision);
    const proposal = await preview(position("a", "1 m"));
    expect((await edit(owner, scene.id, [
      { type: "add", object: points("parent", -5) },
      { type: "reparent", id: "a", parentId: "parent" },
    ])).status).toBe(200);
    expect((await send("apply", proposal)).status).toBe(409);
    expect((await getScene(owner, scene.id)).objects.find(object => object.id === "a")).toMatchObject({
      parentId: "parent", position: { x: 0 },
    });
  });

  it("never dispatches to the configured legacy model and leaves the inspector usable", async () => {
    const run = vi.fn();
    await expect(defaultCommandModel({ ...env, AI: { run } } as unknown as typeof env,
      { instruction: "Move the point", mentions: [], tools: [], scene: { discipline: "stage",
        bounds: scene.bounds, structureLocked: false, objects: [] } })).rejects.toThrow("Command inference is unavailable");
    expect(run).not.toHaveBeenCalled();
    expect((await edit(owner, scene.id, [{ type: "rename", id: "a", name: "Manual edit" }])).status).toBe(200);
  });
});
