/** Questions in a session that need no model (#1368, #1213): scene facts, what changed, seats, and what can be made. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionMessage, type Session, type SessionEvent } from "../../shared/sessions";
import type { SceneObjectInput, SceneOp } from "../../shared/scene";
import type { Scene } from "../../shared/scene";
import { defaultArchSettings } from "../../shared/lens/arch/schema";
import { readQuestion, SEAT_WORK } from "../services/sceneAnswers";
import type { SessionAnswer } from "../services/sessionRequests";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

describe("which questions are read", () => {
  it.each([
    ["What can you do here?", { ask: "can-do" }], ["help", { ask: "can-do" }], ["What can you make here?", { ask: "can-make" }],
    ["how many objects are there?", { ask: "count" }], ["Tell me how big is @Bench 2?", { ask: "size", name: "bench 2" }],
    ["What changed since Take 2?", { ask: "since-take", name: "Take 2" }], ["what's changed since the reveal", { ask: "since-take", name: "the reveal" }],
    ["What changed since I was last here?", { ask: "last-visit" }], ["what has changed since my last visit", { ask: "last-visit" }], ["what changed?", { ask: "last-visit" }],
    ["what does the last row see?", { ask: "last-row" }], ["What can you see from the back row", { ask: "last-row" }],
    ["which seat sees least?", { ask: "worst-seat" }], ["Show me the worst seat.", { ask: "worst-seat" }], ["which seat has the worst view", { ask: "worst-seat" }],
  ])("%s", (text, question) => expect(readQuestion(text)).toEqual(question));
  it.each(["what does the first row see?", "widen the opening by 20 cm", "is the bench 2 m wide?", "what does the last row see and hear?", "why?", `what changed since ${"x".repeat(500)}`])("not read: %s", (text) => expect(readQuestion(text)).toBeNull());
});

const box = (id: string, name: string, x: number, over: Partial<SceneObjectInput> = {}) => primitive("platform", id, { name, position: { x, y: 0.5, z: -3 }, size: { width: 2, depth: 0.5, height: 1 }, ...over });
const seats = (over: object = {}, at: Partial<SceneObjectInput> = {}) => primitive("box", "stalls", { kind: "seating_block", name: "Stalls block", position: { x: 0, y: 1, z: 12 }, size: { width: 4, depth: 2.7, height: 1.6 },
  params: { section: "Stalls", rows: 3, seatsPerRow: 4, rowSpacing: 0.9, seatSpacing: 1, floorLevel: 0, risePerRow: 0.6, eyeHeight: 1.2, firstRow: "A", firstSeat: 1, ...over }, ...at } as Partial<SceneObjectInput>);
const ESTIMATE = "An estimate from the boxes and sizes in this scene, for what is 1.0 m above the floor, with everyone seated upright. It was not checked in the theatre and is not a certification.";

describe("answers in a session", () => {
  let user: TestUser, scene: Scene, id: string;
  const change = async (...ops: SceneOp[]) => { const res = await edit(user, scene.id, ops); expect(res.status, await res.text()).toBe(200); return getScene(user, scene.id); };
  const add = (...objects: SceneObjectInput[]) => change(...objects.map((object) => ({ type: "add" as const, object })));
  const start = async (sceneId = scene.id) => (await (await requestAs(user, "/api/sessions", json("POST", { operationId: crypto.randomUUID(), projectId: scene.projectId, sceneId, title: "Check" }))).json() as { session: Session }).session.id;
  const send = (text: string, more: object = {}, as = user) => requestAs(as, `/api/sessions/${id}/ask`, json("POST", { operationId: crypto.randomUUID(), text, ...more }));
  const ask = async (text: string, more: object = {}) => {
    const res = await send(text, more), body = await res.json() as SessionAnswer;
    expect(res.status, JSON.stringify(body)).toBe(200);
    sessionMessage.parse(body.answer);
    return { text: body.answer!.text, event: body.answer!.event as SessionEvent | null, waiting: body.waiting, id: body.answer!.id };
  };
  const take = async (name: string) => { const res = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name })); expect(res.status).toBe(201); return await res.json() as { id: string; number: number }; };
  const state = async () => JSON.stringify([await env.DB.prepare("SELECT graph, revision FROM scenes ORDER BY id").all().then((r) => r.results),
    await env.DB.prepare("SELECT (SELECT COUNT(*) FROM takes) AS takes, (SELECT COUNT(*) FROM generation_jobs) AS jobs, (SELECT COUNT(*) FROM scene_commands) AS commands, (SELECT COUNT(*) FROM scene_operations) AS edits").first()]);

  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("answers@example.test");
    scene = await createScene(user);
    scene = await add(box("opening", "Opening", 0), box("b1", "Bench", -4), box("b2", "Bench", 4));
    id = await start();
    vi.spyOn(env.AI, "run").mockRejectedValue(new Error("no model may be called"));
  });
  afterEach(() => { expect(env.AI.run).not.toHaveBeenCalled(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it("answers from the scene, says the revision, keeps the answer and changes nothing", async () => {
    await add(seats());
    const queue = vi.spyOn(env.GENERATION_QUEUE, "send"), before = await state(), { revision } = await getScene(user, scene.id);
    const said = [];
    for (const text of ["How many objects are there?", "how big is the scene?", "how big is the opening?", "what does the last row see?", "which seat sees least?", "what changed since take 1?", "what changed since I was last here?", "what can you do here?", "what can you make?", "make a video"]) {
      const { text: answer, event, waiting } = await ask(text);
      expect(waiting, text).toBeNull();
      expect(answer, text).not.toMatch(/\b(?:tokens?|credits?)\b|price|\$/i);
      if (!/what can|make/.test(text)) expect(event, text).toMatchObject({ kind: "answer", sceneId: scene.id, revision });
      said.push(answer);
    }
    expect(said.slice(0, 3)).toEqual(["There are 4 objects in this scene.", expect.stringMatching(/^The scene is [\d.]+ m wide, [\d.]+ m deep and [\d.]+ m high\.$/), "Opening is 2.00 m wide, 0.50 m deep and 1.00 m high."]);
    expect(await state()).toBe(before);
    expect(queue).not.toHaveBeenCalled();
    const { items } = await (await requestAs(user, `/api/sessions/${id}/messages`)).json() as { items: { role: string; text: string }[] };
    expect(items.filter((m) => m.role === "assistant").map((m) => m.text)).toEqual(said);
  });

  it("tells objects of one name apart, takes what is picked or selected, and says when a name is gone", async () => {
    expect((await ask("how big is the bench?")).text).toBe("2 objects are called Bench: at x -4.0 m, z -3.0 m: 2.00 m wide, 0.50 m deep and 1.00 m high; at x 4.0 m, z -3.0 m: 2.00 m wide, 0.50 m deep and 1.00 m high.");
    expect((await ask("how big is @Bench?", { mentions: ["b2"] })).text).toMatch(/^Bench is 2\.00 m wide/);
    expect((await ask("how big is it?", { selection: ["opening"] })).text).toMatch(/^Opening is/);
    expect(await ask("how big is it?")).toMatchObject({ text: "Nothing is selected. Select an object, or name one.", event: { kind: "question" } });
    await change({ type: "remove", id: "opening" });
    expect(await ask("how big is the opening?")).toMatchObject({ text: "No object in this scene is called “opening” now. It may have been renamed or removed.", event: { kind: "answer" } });
    await change({ type: "remove", id: "b1" }, { type: "remove", id: "b2" });
    expect((await ask("how many objects are there?")).text).toBe("This scene is empty: it has no objects yet.");
  });

  it("finds an object by its name as an edit does, and one that was picked whatever it is called now", async () => {
    await add(...[["w", "The Wall"], ["desk", "My desk"], ["d2", "Door 2!"], ["flat", "Stage-left flat"]].map(([key, name], i) => box(key, name, 3 * i - 4, { position: { x: 3 * i - 4, y: 0.5, z: 0 } })));
    for (const [text, name] of [["how big is The Wall?", "The Wall"], ["how big is the wall?", "The Wall"], ["how big is my desk?", "My desk"], ["how big is Door 2!", "Door 2!"], ["how big is stage left flat?", "Stage-left flat"]])
      expect((await ask(text)).text, text).toBe(`${name} is 2.00 m wide, 0.50 m deep and 1.00 m high.`);
    expect((await ask("how big is @The Wall?", { mentions: ["w"] })).text).toMatch(/^The Wall is 2\.00 m wide/);
    expect((await ask("how big is it?", { mentions: ["w"], selection: ["desk"] })).text).toMatch(/^The Wall is/);
    // Renamed in another window after it was picked.
    await change({ type: "rename", id: "w", name: "Back flat" });
    expect((await ask("how big is @The Wall?", { mentions: ["w"] })).text).toMatch(/^Back flat is 2\.00 m wide/);
    expect((await ask("how big is the wall?")).text).toBe("No object in this scene is called “wall” now. It may have been renamed or removed.");
    await add(box("bench3", "The bench", 3, { position: { x: 3, y: 0.5, z: 3 } }));
    expect((await ask("how big is the bench?")).text).toMatch(/^3 objects fit that: Bench, at x -4\.0 m, .+; Bench, at x 4\.0 m, .+; The bench, at x 3\.0 m/);
    await add(box("whole", "The scene", 0, { position: { x: 0, y: 0.5, z: 3 } }));
    expect((await ask("how big is the scene?")).text).toMatch(/^The scene is 2\.00 m wide, .+ high\. The scene itself is /);
  });

  it("answers in feet where the scene does", async () => {
    await change({ type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units: "imperial" } });
    await add(seats());
    expect((await ask("how big is the opening?")).text).toBe(`Opening is 6' 6 3/4" wide, 1' 7 5/8" deep and 3' 3 3/8" high.`);
    expect((await ask("which seat sees least?")).text).toContain(`3' 3 3/8" above the floor`);
  });

  it("says what is different since a take, by name or number, and asks when two fit", async () => {
    await take("Take 2");
    expect((await ask("what changed since take 2?")).text).toBe("Nothing changed since Take 2.");
    await change({ type: "move", id: "opening", position: { x: 1.5, y: 0.5, z: -3 } }, { type: "resize", id: "opening", size: { width: 2.2, depth: 0.5, height: 1 } }, { type: "remove", id: "b1" },
      { type: "rename", id: "b2", name: "Long bench" }, { type: "set notes", id: "b2", notes: "oak" }, { type: "add", object: box("wall", "Wall", -4) });
    expect((await ask("What changed since Take 2?")).text).toMatch(/^Since Take 2, 4 objects are different: Opening \(moved 1\.50 m, width 2\.00 m to 2\.20 m\), Wall \(added\), Bench \(removed\), Long bench \(was called Bench, other details\)\.$/);
    await take("The reveal");
    const twin = await take("The reveal");
    const which = await ask("what changed since the reveal?");
    expect(which).toMatchObject({ event: { kind: "question" } });
    expect(which.text).toBe("2 takes fit that: take 3, “The reveal”; take 4, “The reveal”. Which one?\n\"what changed since take number 3?\"\n\"what changed since take number 4?\"");
    expect((await ask("what changed since take number 4?")).text).toBe("Nothing changed since take 4, “The reveal”.");
    // Renamed: its number still finds it, and the answer has its new name.
    expect((await requestAs(user, `/api/takes/${twin.id}`, json("PATCH", { name: "Final" }))).status).toBe(200);
    expect((await ask("what changed since take 4?")).text).toBe("Nothing changed since take 4, “Final”.");
    expect((await ask("what changed since the reveal?")).text).toBe("Nothing changed since take 3, “The reveal”.");
    expect(await ask("what changed since the overture?")).toMatchObject({ event: { kind: "question" }, text: expect.stringMatching(/^No take of this scene is called “overture”\. There are Take 1; Take 2; take 3, “The reveal”; take 4, “Final”\./) });
    await env.DB.prepare("DELETE FROM takes").run();
    const before = await state();
    expect((await ask("what changed since take 1?")).text).toBe("This scene has no takes yet, so there is nothing to compare it with. You can save one in Takes.");
    expect(await state()).toBe(before);
  });

  it("says what changed since the last visit, that there was none, and that older edits are not kept", async () => {
    expect((await ask("what changed since I was last here?")).text).toContain("Your sessions on this scene show no visit before this one");
    const sent = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: sent + 3 * 3_600_000 });
    expect((await ask("what changed since I was last here?")).text).toBe("You last used a session on this scene 3 hours ago. Nothing in the scene changed since then.");
    await change({ type: "move", id: "opening", position: { x: 1, y: 0.5, z: -3 } }, { type: "set visible", id: "b1", visible: false });
    await change({ type: "remove", id: "b2" });
    // A new session on the scene knows of the visit from the other one, and asking twice does not make a visit.
    id = await start();
    for (let i = 0; i < 2; i++)
      expect((await ask("What changed since I was last here?")).text).toBe("You last used a session on this scene 3 hours ago. Since then 2 edits were saved: Opening (moved), Bench (hidden), Bench (removed).");
    await env.DB.prepare("DELETE FROM scene_operations WHERE revision <= (SELECT revision FROM scenes WHERE id = ?) - 1").bind(scene.id).run();
    expect((await ask("what changed since my last visit?")).text).toMatch(/Since then 1 edit was saved: Bench \(removed\)\. Older edits are not kept, so there may be more\.|Since then 1 edit was saved: an object that is gone \(removed\)\. Older edits are not kept, so there may be more\./);
  });

  it("does not say that the size or the settings changed when a take was put back", async () => {
    await ask("how many objects are there?");
    const saved = await take("Start");
    await change({ type: "move", id: "opening", position: { x: 1, y: 0.5, z: -3 } });
    const restore = async () => expect((await requestAs(user, `/api/takes/${saved.id}/restore`, json("POST", {}))).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * 3_600_000 });
    await restore();
    expect((await ask("what changed since I was last here?")).text).toBe("You last used a session on this scene 3 hours ago. Since then 2 edits were saved: Opening (moved). The size or the settings of the scene may have changed too.");
    // A setting that was edited is certain. A take that only puts settings back is an edit as well.
    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    await change({ type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units: "imperial" } });
    expect((await ask("what changed since I was last here?")).text).toContain("Since then 1 edit was saved. The size or the settings of the scene changed too.");
    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    await restore();
    expect((await ask("what changed since I was last here?")).text).toContain("Since then 1 edit was saved. The size or the settings of the scene may have changed.");
  });

  it("names the block by more than its section where two blocks share one", async () => {
    const wall = box("mask", "Tall wall", -2, { position: { x: -2, y: 4, z: 4 }, size: { width: 3, depth: 0.2, height: 8 } });
    await add(seats(), seats({}, { id: "stalls2", name: "Stalls block 2", position: { x: 0, y: 1, z: 20 } }), wall);
    expect((await ask("which seat sees least?")).text).toMatch(/^Row [ABC], seat \d of Stalls block(?: 2)? sees least/);
    expect((await ask("what does the last row see?")).text).toMatch(/row C of Stalls block 2, the last row,/);
    await change({ type: "rename", id: "stalls2", name: "Stalls block" });
    expect((await ask("what does the last row see?")).text).toMatch(/row C of Stalls block at x 0\.0 m, z 20\.0 m, the last row,/);
  });

  it("works out what the seats see, always as an estimate", async () => {
    expect((await ask("what does the last row see?")).text).toMatch(/^This scene has no seats, so there is no view to work out\. Add a seating block in Precision, Lights and cues, Sightlines\.$/);
    await add(seats({ risePerRow: 1.5 }));
    const clear = await ask("what does the last row see?");
    expect(clear.text).toBe(`From every seat in row C, the last row, you see all of the acting area. ${ESTIMATE}`);
    expect(clear.event).toEqual({ kind: "answer", sceneId: scene.id, revision: (await getScene(user, scene.id)).revision });
    expect((await ask("which seat sees least?")).text).toBe(`No seat is worse than another: every one sees all of the acting area. ${ESTIMATE}`);
    // A high wall in front of the seats on one side.
    await add(box("mask", "Tall wall", -2, { position: { x: -2, y: 4, z: 4 }, size: { width: 3, depth: 0.2, height: 8 } }));
    const worst = await ask("which seat sees least?");
    expect(worst.text).toMatch(/^Row [ABC], seat [1-4] sees least: \d+% of the acting area\.( \d others? sees? as little\.)? In the way: Tall wall/);
    expect(worst.text).toContain(ESTIMATE);
    expect(worst.event).toMatchObject({ seat: { objectId: "stalls", row: expect.stringMatching(/^[ABC]$/), number: expect.any(Number) } });
    expect((await ask("what does the last row see?")).text).toMatch(/^From row C, the last row, you see from \d+% to \d+% of the acting area\. Seat \d sees least\. In the way: Tall wall/);
    // Turned round, row A is the last.
    await change({ type: "rotate", id: "stalls", rotation: { x: 0, y: 180, z: 0 } });
    expect((await ask("what does the last row see?")).text).toMatch(/row A, the last row,/);
    await add(seats({ section: "Circle", rows: 1 }, { id: "circle", name: "Circle", position: { x: 0, y: 1, z: 20 } }));
    expect((await ask("what does the last row see?")).text).toMatch(/row A of Circle, the last row,/);
  });

  it("does not start a calculation that is too large, and points to the panel", async () => {
    await add(seats({ rows: 60, seatsPerRow: 120, rowSpacing: 0.9, seatSpacing: 0.5 }), box("wall", "Wall", -4, { position: { x: 0, y: 1, z: 2 } }));
    expect(SEAT_WORK).toBeLessThan(7200 * 100 * 5);
    expect((await ask("which seat sees least?")).text).toBe("7,200 places with this much around them are too many to work out in an answer. The panel can, in your browser: Precision, Lights and cues, Sightlines.");
  });

  it.each([
    ["300 seats 1 km away", { rows: 10, seatsPerRow: 30 }, 1000], ["a few seats 12 km away", { rows: 2, seatsPerRow: 6 }, 12_000], ["seats 1 km apart", { rows: 6, seatsPerRow: 6, rowSpacing: 1000, seatSpacing: 1000 }, 12],
    ["seats on top of each other", { rows: 10, seatsPerRow: 50, rowSpacing: 0.01, seatSpacing: 0.01, risePerRow: 5 }, 10],
  ])("does not start one for %s", async (_, params, z) => {
    await add(seats(params, { position: { x: 0, y: 1, z } }));
    expect((await ask("which seat sees least?")).text).toBe("These seats are too far from the acting area, or too close together, to work out what they see in an answer. The panel can, in your browser: Precision, Lights and cues, Sightlines.");
  });
  it("still answers for a large ordinary audience", async () => {
    await add(seats({ rows: 10, seatsPerRow: 50, rowSpacing: 0.9, seatSpacing: 0.55, risePerRow: 0.3 }, { position: { x: 0, y: 1, z: 20 } }));
    expect((await ask("which seat sees least?")).text).toContain(ESTIMATE);
  });

  it("gives the reason why something is not made here, or where it starts, and promises nothing", async () => {
    expect((await ask("make a video")).text).toMatch(/^Asking here makes nothing new\. Rendering a sequence needs a machine we run, and none is ready here\.$/);
    expect((await ask("Create a soundscape")).text).toBe("Asking here makes nothing new. Making sound is not offered yet.");
    expect((await ask("render it")).text).toMatch(/Rendering a still .+ Rendering a sequence /);
    expect((await ask("Design a stage 12 x 8 m")).text).toBe("Asking here makes nothing new. A new layout starts in New scene.");
    // Things in a scene that only sound like something to make.
    for (const text of ["make the sets taller", "make a video wall", "don't make a video", "make it feel warmer"]) expect((await ask(text)).text, text).toMatch(/^I can't read that yet\. I can change .+ I can also say how many/);
  });

  it("keeps reading changes as changes, and asks which when a request is both", async () => {
    expect((await ask("can you widen the opening by 20 cm?")).waiting).toMatchObject({ check: { rows: [{ objectId: "opening" }] } });
    expect((await ask("make the opening 3 wide")).text).toBe("Which unit is the number in? For example 2 m or 200 cm.");
    const both = await ask("widen the opening by 20 cm and what does the last row see?");
    expect(both).toMatchObject({ waiting: null, event: { kind: "question" }, text: "That is a change and a question in one. Which one do you want first? Ask for one at a time.\n\"widen the opening by 20 cm\"\n\"what does the last row see?\"" });
    expect((await ask("How big is the bench? Move the opening 1.5 m upstage.")).text).toContain("\"Move the opening 1.5 m upstage\"");
  });

  it("answers nobody else, and nothing about a deleted scene", async () => {
    const other = await registerUser("answers-other@example.test");
    expect((await send("how many objects are there?", {}, other)).status).toBe(404);
    expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: "DELETE" })).status).toBeLessThan(300);
    const res = await send("which seat sees least?");
    expect([res.status, (await res.json() as { error: string }).error]).toEqual([409, "The scene of this session is in Recently deleted. Restore it first."]);
  });
});
