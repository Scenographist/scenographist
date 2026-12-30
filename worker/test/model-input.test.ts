import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../index";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { COMMAND_JSON_SCHEMA, type CommandModelRequest } from "../services/sceneCommands";
import { inputBytes, MODEL_INPUT_BYTES, sceneInput } from "../services/model-input";
import { MAX_SCENE_OBJECTS, type Scene } from "../../shared/scene";

let user: TestUser, scene: Scene, sent: CommandModelRequest[], replies: unknown[];
const app = createApp(undefined, {}, async (_env, request) => {
  sent.push(request);
  return replies.shift() ?? { calls: [] };
});
// Words the fixed rules do not read, so the request goes on to the model.
const propose = async (mentions: string[] = []) => {
  const response = await app.fetch(new Request(`https://example.com/api/scenes/${scene.id}/commands/propose`,
    { ...json("POST", { instruction: "make the riser feel closer to the ground", mentions }), headers: { "Content-Type": "application/json", Cookie: user.cookie } }), env);
  return { status: response.status, body: (await response.json()) as { error?: string; details?: unknown; rows?: { kind: string }[] } };
};
const ids = Array.from({ length: MAX_SCENE_OBJECTS }, (_, i) => `object-00000000-0000-0000-0000-${`${i}`.padStart(12, "0")}`);
const objects = (count: number, name = (i: number) => `Audience riser ${i}`) =>
  ids.slice(0, count).map((id, i) => primitive("platform", id, { name: name(i), position: { x: 1 + (i % 25) / 3, y: 2, z: -3 + Math.floor(i / 25) / 3 }, size: { width: 0.1, depth: 0.1, height: 0.1 } }));
const fill = async (...args: Parameters<typeof objects>) => {
  const all = objects(...args);
  for (let i = 0; i < all.length; i += 100) {
    const saved = await edit(user, scene.id, all.slice(i, i + 100).map((object) => ({ type: "add", object })));
    expect(saved.status, await saved.clone().text()).toBe(200);
  }
  scene = await getScene(user, scene.id);
};
const lower = (id: string) => ({ tool: "move", input: { id, position: { x: 0, y: 1, z: 5 } } });
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("input@example.test");
  scene = await createScene(user);
  sent = [];
  replies = [];
});

describe("the command rail", () => {
  it("still sends a small scene whole, in one call", async () => {
    await fill(3);
    replies = [{ calls: [lower(ids[1])] }];
    expect(await propose()).toMatchObject({ status: 200, body: { rows: [{ kind: "operation" }] } });
    expect(sent).toHaveLength(1);
    expect(sent[0].scene.objects.map((o) => o.id)).toEqual(ids.slice(0, 3));
    expect(sent[0].scene.others).toBeUndefined();
  });

  it("keeps the largest scene within the limit: picked objects in full, the rest by name", async () => {
    await fill(MAX_SCENE_OBJECTS);
    replies = [{ calls: [lower(ids[7])] }];
    expect(await propose([ids[7]])).toMatchObject({ status: 200, body: { rows: [{ kind: "operation" }] } });
    expect(sent).toHaveLength(1);
    expect(sent[0].scene.objects.map((o) => [o.id, o.position.x])).toEqual([[ids[7], 1 + 7 / 3]]);
    const [[role, names], ...more] = sent[0].scene.others!;
    expect([role, names.length, names[0], more]).toEqual([scene.objects[0].role, MAX_SCENE_OBJECTS - 1, [ids[0], "Audience riser 0"], []]);
    expect(inputBytes(sent[0]) + inputBytes(COMMAND_JSON_SCHEMA)).toBeLessThan(MODEL_INPUT_BYTES);
  });

  it("shows an object in full before it may be changed, whether the model asks or guesses", async () => {
    await fill(MAX_SCENE_OBJECTS);
    for (const first of [{ calls: [], read: [ids[9], "not-here"] }, { calls: [lower(ids[9])] }]) {
      sent = [];
      replies = [first, { calls: [lower(ids[9])] }];
      expect(await propose([ids[7]])).toMatchObject({ status: 200, body: { rows: [{ kind: "operation" }] } });
      expect(sent.map((r) => r.scene.objects.map((o) => o.id))).toEqual([[ids[7]], [ids[7], ids[9]]]);
    }
    // It looks once more, not for ever.
    sent = [];
    replies = [{ calls: [lower(ids[9])] }, { calls: [lower(ids[10])] }];
    expect(await propose()).toMatchObject({ status: 422, body: { error: expect.stringContaining('"@"'), details: { reason: "input_too_large" } } });
    expect(sent).toHaveLength(2);
  });

  it("shows what a new piece hangs on in full before it is placed", async () => {
    await fill(MAX_SCENE_OBJECTS);
    const place = { tool: "place equipment", input: { type: "seating", on: ids[9] } };
    replies = [{ calls: [place] }, { calls: [] }];
    expect((await propose([ids[7]])).status).toBe(200);
    expect(sent.map((r) => r.scene.objects.map((o) => o.id))).toEqual([[ids[7]], [ids[7], ids[9]]]);
  });

  it("lists the names by role", () => {
    const all = (objects(300) as Scene["objects"]).map((o, i) => ({ ...o, role: i % 2 ? "audience" : "set" }));
    const { others } = sceneInput(all, new Set([ids[0]]), 30_000);
    expect(others!.map(([role, names]) => [role, names.length, names[0][0]])).toEqual([["audience", 150, ids[1]], ["set", 149, ids[2]]]);
  });

  it("refuses by name, without a call, when even the names do not fit", async () => {
    await fill(400, (i) => `${i} ${"長".repeat(150)}`);
    expect(await propose()).toMatchObject({ status: 422, body: { error: expect.stringContaining('"@"'), details: { reason: "input_too_large" } } });
    expect(sent).toEqual([]);
    // Following that advice works.
    replies = [{ calls: [lower(ids[7])] }];
    expect((await propose([ids[7]])).status).toBe(200);
    expect(sent[0].scene).toMatchObject({ notShown: 399, objects: [{ id: ids[7] }] });
  });

  it("asks for fewer objects when the picked ones alone are too many", () => {
    const all = objects(300) as Scene["objects"];
    expect(() => sceneInput(all, new Set(ids), 20_000)).toThrow("Pick fewer");
  });
});
