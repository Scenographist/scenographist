import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { writeScene } from "../services/scene";
import type { ProposalRecheck, WaitingProposal } from "../services/proposalRecheck";
import type { OperationRow, PlanRow } from "../services/sceneCommands";
import { sceneTools, type SceneToolName, type ToolCall } from "../../shared/scene-tools";
import { MAX_SCENE_LOG, type Scene, type SceneOp } from "../../shared/scene";

let user: TestUser, scene: Scene;
const truss = primitive("platform", "truss", { name: "Ring truss", position: { x: 0, y: 9, z: 0 }, size: { width: 6, depth: 6, height: 0.4 } });
const column = primitive("column", "column", { name: "Column", position: { x: 9, y: 1.5, z: 0 } });
const deck = primitive("platform", "deck", { name: "Deck", position: { x: -6, y: 0.5, z: 4 } });

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("recheck@example.test");
  scene = await createScene(user);
  expect((await edit(user, scene.id, [truss, column, deck].map((object) => ({ type: "add", object })))).status).toBe(200);
  scene = await getScene(user, scene.id);
  vi.spyOn(env.AI, "run").mockRejectedValue(new Error("no model may be called"));
});
afterEach(() => {
  expect(env.AI.run).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  delete (env as { MESHY_API_KEY?: string }).MESHY_API_KEY;
});

const post = (body: unknown, as = user) => requestAs(as, `/api/scenes/${scene.id}/commands/recheck`, json("POST", body));
const recheck = async (proposal: WaitingProposal) => {
  const res = await post(proposal);
  expect(res.status).toBe(200);
  return (await res.json()) as ProposalRecheck;
};
const change = async (...ops: SceneOp[]) => expect((await edit(user, scene.id, ops)).status).toBe(200);
/** A proposal as the route makes it, read by rules. */
const waiting = async (instruction: string, picks: { mentions?: string[]; selection?: string[] } = {}): Promise<WaitingProposal> => {
  const res = await requestAs(user, `/api/scenes/${scene.id}/commands/propose`, json("POST", { instruction, ...picks }));
  const body = (await res.json()) as { revision: number; rows: PlanRow[] };
  expect(body.rows).toMatchObject([{ kind: "operation" }]);
  return { instruction, ...picks, calls: [(body.rows[0] as OperationRow).call], reader: "rules", baseRevision: body.revision };
};
const toolFor = (operation: SceneOp["type"] | null) => sceneTools.find((t) => t.operation === operation)!.name as SceneToolName;
/** A proposal as a model would have made it. */
const byModel = (calls: ToolCall[], mentions?: string[]): WaitingProposal =>
  ({ instruction: "bring the ring truss closer", mentions, calls, reader: "model", baseRevision: scene.revision });
const lower: ToolCall = { tool: toolFor("move"), input: { id: "truss", position: { x: 0, y: 7.5, z: 0 } } };
const changes = (answer: ProposalRecheck) => (answer.rows as OperationRow[]).map((row) => row.changes.map((c) => [c.field, c.before, c.after]));
const move = (id: string, x: number, y: number, z: number): SceneOp => ({ type: "move", id, position: { x, y, z } });

describe("a proposal read by rules", () => {
  it("is the same on an unchanged scene, and after an edit to something else", async () => {
    const proposal = await waiting("lower the ring truss by 1.5 m");
    expect(await recheck(proposal)).toMatchObject({ revision: scene.revision, answer: "same", message: null, edits: { message: null, list: [] } });
    await change(move("deck", -7, 0.5, 4));
    const answer = await recheck(proposal);
    expect(answer).toMatchObject({ revision: scene.revision + 1, answer: "same", rows: [{ call: proposal.calls[0], free: true }] });
    expect(answer.edits).toEqual({
      message: null,
      list: [{ revision: scene.revision + 1, time: expect.any(String), source: "http", changes: [{ objectId: "deck", objectName: "Deck", op: move("deck", -7, 0.5, 4) }] }],
    });
  });

  it("gives fresh before values when the result is the same", async () => {
    const proposal = await waiting("make the ring truss 5 m wide");
    await change({ type: "resize", id: "truss", size: { width: 5.5, depth: 6, height: 0.4 } });
    const answer = await recheck(proposal);
    expect([answer.answer, changes(answer)]).toEqual(["same", [[["width", 5.5, 5]]]]);
    // Nothing is left to change once someone set that width by hand.
    await change({ type: "resize", id: "truss", size: { width: 5, depth: 6, height: 0.4 } });
    const done = await recheck(proposal);
    expect([done.answer, changes(done)]).toEqual(["same", [[]]]);
  });

  it("is new when the object itself moved, so the old position is not put back", async () => {
    const proposal = await waiting("lower the ring truss by 1.5 m");
    await change(move("truss", 2, 10, 0));
    const answer = await recheck(proposal);
    expect([answer.answer, answer.message, changes(answer)]).toEqual(["new", null, [[["height", 10, 8.5]]]]);
  });

  it("is new when the object it is measured from moved", async () => {
    const proposal = await waiting("put the ring truss 1 m upstage of the column, centre to centre");
    await change(move("column", 9, 1.5, 3));
    const answer = await recheck(proposal);
    expect(answer.answer).toBe("new");
    expect(changes(answer)).toEqual([[["z", 0, 2]]]);
  });

  it("is lost for a locked or removed object, with the scene's own reason", async () => {
    const proposal = await waiting("lower the ring truss by 1.5 m");
    await change({ type: "set locked", id: "truss", locked: true });
    expect(await recheck(proposal)).toMatchObject({ answer: "lost", message: "Ring truss is locked: move refused", rows: [] });
    await change({ type: "set locked", id: "truss", locked: false }, { type: "remove", id: "truss" });
    const answer = await recheck(proposal);
    expect(answer).toMatchObject({ answer: "lost", message: "Object not found: truss", rows: [] });
    expect(answer.edits.list[1].changes[1]).toEqual({ objectId: "truss", objectName: null, op: { type: "remove", id: "truss" } });
  });

  it("does not turn to another object when the picked one was removed", async () => {
    const proposal = await waiting("make it 1.5 m wide", { mentions: ["deck"], selection: ["truss"] });
    await change({ type: "remove", id: "deck" });
    expect(await recheck(proposal)).toMatchObject({ answer: "lost", message: "Object not found: deck" });
    // The same for the object it is measured from: the other column now has that name alone.
    await change({ type: "add", object: { ...column, id: "second", position: { x: 9, y: 1.5, z: 5 } } });
    const beside = await waiting("put the ring truss 1 m upstage of the column, centre to centre", { mentions: ["column"] });
    await change({ type: "remove", id: "column" });
    expect(await recheck(beside)).toMatchObject({ answer: "ask-again", rows: [], message: "An object you picked is no longer in the scene. Ask again." });
  });

  it("asks again when the words no longer name one object", async () => {
    const proposal = await waiting("make the deck 1.5 m wide");
    await change({ type: "add", object: { ...deck, id: "deck-2", position: { x: 6, y: 0.5, z: 4 } } });
    expect(await recheck(proposal)).toMatchObject({ answer: "ask-again", rows: [], message: "More than one object fits these words now. Ask again and pick one." });
    await change({ type: "rename", id: "deck", name: "Riser" }, { type: "remove", id: "deck-2" });
    expect(await recheck(proposal)).toMatchObject({ answer: "ask-again", rows: [], message: "No object in this scene has that exact name. Pick it, or use its name." });
  });
});

describe("a proposal read by a model", () => {
  it("stands while nothing it is about was edited", async () => {
    const proposal = byModel([lower], ["column"]);
    await change(move("deck", -7, 0.5, 4));
    const answer = await recheck(proposal);
    expect([answer.answer, changes(answer)]).toEqual(["same", [[["height", 9, 7.5]]]]);
    await change(move("column", 9, 1.5, 3));
    expect(await recheck(proposal)).toMatchObject({ answer: "ask-again", rows: [], message: "An object this proposal is about was edited since. Ask again." });
  });

  it("asks again when an object it changes was edited, and is lost when the scene refuses it", async () => {
    await change(move("truss", 0, 10, 0));
    expect(await recheck(byModel([lower]))).toMatchObject({ answer: "ask-again", rows: [] });
    await change({ type: "set locked", id: "truss", locked: true });
    expect(await recheck(byModel([lower]))).toMatchObject({ answer: "lost", message: "Ring truss is locked: move refused" });
    await change({ type: "set locked", id: "truss", locked: false }, { type: "remove", id: "truss" });
    expect(await recheck(byModel([lower]))).toMatchObject({ answer: "lost", message: "Object not found: truss" });
  });

  it("prices a paid row again without starting or charging it", async () => {
    (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = "fake";
    const send = vi.spyOn(env.GENERATION_QUEUE, "send");
    const answer = await recheck(byModel([{ tool: toolFor(null), input: { id: "deck", quality: "draft" } }]));
    expect(answer).toMatchObject({ answer: "same", rows: [{ free: false, credits: 20 }] });
    expect(send).not.toHaveBeenCalled();
    expect((await env.DB.prepare("SELECT id FROM generation_jobs").all()).results).toEqual([]);
  });
});

it("lists no edits past the ones the scene keeps; rules still read the words, a model's reading is not judged", async () => {
  const proposal = await waiting("lower the ring truss by 1.5 m");
  // Straight to the scene: this many requests would meet the request limit.
  for (let i = 0; i <= MAX_SCENE_LOG; i++) {
    const ops = [move("deck", -6 - (i % 2), 0.5, 4)];
    expect((await writeScene(env, user.id, scene.id, { baseRevision: scene.revision + i, ops }, "http", "drawn")).status).toBe(200);
  }
  const many = { message: "Many changes since then", list: [] };
  expect(await recheck(proposal)).toMatchObject({ answer: "same", edits: many });
  expect(await recheck(byModel([lower]))).toMatchObject({ answer: "ask-again", message: "Many changes since then. Ask again.", rows: [], edits: many });
  // One revision later, the first edit it needs is still kept.
  expect((await recheck({ ...proposal, baseRevision: scene.revision + 1 })).edits.list).toHaveLength(MAX_SCENE_LOG);
}, 60_000);

it("writes nothing, whatever it answers", async () => {
  const proposal = await waiting("lower the ring truss by 1.5 m");
  const stored = async () => {
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all<{ name: string }>();
    const rows: Record<string, unknown[]> = {};
    // Every request is measured, and may renew its sign-in.
    for (const { name } of results.filter((t) => !/^(request_|telemetry|sessions$)/.test(t.name)))
      rows[name] = (await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results;
    return rows;
  };
  const seen: string[] = [];
  for (const ops of [[], [move("truss", 0, 10, 0)], [{ type: "set locked", id: "truss", locked: true }], [{ type: "rename", id: "truss", name: "Halo" }]] as SceneOp[][]) {
    if (ops.length) await change(...ops);
    const before = await stored();
    seen.push((await recheck(proposal)).answer);
    expect(await stored()).toEqual(before);
  }
  expect(seen).toEqual(["same", "new", "lost", "ask-again"]);
});

it("answers only the owner, and only a whole proposal", async () => {
  const proposal = await waiting("lower the ring truss by 1.5 m");
  const other = await registerUser("recheck-other@example.test");
  expect((await post(proposal, other)).status).toBe(404);
  expect((await request(`/api/scenes/${scene.id}/commands/recheck`, json("POST", proposal))).status).toBe(401);
  for (const wrong of [{ calls: [] }, { reader: "person" }, { baseRevision: -1 }, { credits: 0 }, { calls: [{ ...lower, input: { id: "truss" } }] }])
    expect((await post({ ...proposal, ...wrong })).status, JSON.stringify(wrong)).toBe(400);
});
