import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { registerUser, requestAs, resetDatabase } from "./helpers";
import { DELETED_DAYS } from "../../shared/schema";
import { sweepDeleted } from "../services/deletions";

// #548: the highest revision a scene has used survives a D1 restore and deletion.
let user: Awaited<ReturnType<typeof registerUser>>, id: string, start: number, boxes: number;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("highest@example.test");
  // Creating a scene already saves its starting layout as an edit.
  ({ id, revision: start } = await createScene(user));
  boxes = 0;
});

const inside = <T>(read: (storage: DurableObjectStorage) => T) =>
  runInDurableObject(env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(id)), (_, state) => read(state.storage));
const highest = () => inside(({ sql }) =>
  sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'issued_revision'").toArray().length
    ? sql.exec<{ revision: number }>("SELECT revision FROM issued_revision").one().revision : null);
const add = (name: string) => edit(user, id, [{ type: "add",
  object: primitive("box", name, { position: { x: boxes++ * 3 - 6, y: 1, z: 0 } }) }]);
const stored = async () => (await getScene(user, id)).revision;
/** Recently deleted (#353) keeps a deleted scene whole for its period; this is the deletion for good that follows. */
const deleteForGood = async () => {
  expect((await requestAs(user, `/api/scenes/${id}`, { method: "DELETE" })).status).toBe(204);
  expect(await sweepDeleted(env, Date.now() + (DELETED_DAYS + 1) * 86_400_000)).toEqual({ deleted: 1, failed: 0 });
};

it("follows every edit", async () => {
  expect(await highest()).toBe(start);
  await add("a");
  await add("b");
  expect([await highest(), await stored()]).toEqual([start + 2, start + 2]);
});

it("is saved before the edit reaches the database", async () => {
  await add("a");
  await env.DB.exec("CREATE TRIGGER refuse_edit BEFORE UPDATE ON scenes BEGIN SELECT RAISE(ABORT, 'refused'); END");
  try {
    expect((await add("b")).status).toBe(500);
  } finally { await env.DB.exec("DROP TRIGGER refuse_edit"); }
  expect([await highest(), await stored()]).toEqual([start + 2, start + 1]);
  // The unused number does not get in the way of the next edit.
  expect((await add("c")).status).toBe(200);
  expect([await highest(), await stored()]).toEqual([start + 2, start + 2]);
});

it("stops the edit when it cannot be saved", async () => {
  await inside(({ sql }) => { sql.exec("DROP TABLE issued_revision"); sql.exec("CREATE TABLE issued_revision (broken TEXT, too TEXT, many TEXT)"); });
  expect((await add("a")).status).toBe(500);
  expect(await stored()).toBe(start);
});

it("does not go down when the database goes back to an older revision", async () => {
  await add("a");
  const old = await env.DB.prepare("SELECT graph FROM scenes WHERE id = ?").bind(id).first<{ graph: string }>();
  await add("b");
  await add("c");
  await env.DB.batch([
    env.DB.prepare("UPDATE scenes SET graph = ?, revision = ? WHERE id = ?").bind(old!.graph, start + 1, id),
    env.DB.prepare("DELETE FROM scene_operations WHERE scene_id = ? AND revision > ?").bind(id, start + 1),
  ]);
  expect((await add("d")).status).toBe(200);
  expect([await highest(), await stored()]).toEqual([start + 3, start + 2]);
});

it("outlives the scene, and nothing else does", async () => {
  await add("a");
  await add("b");
  expect(await inside((s) => [...s.kv.list()].length)).toBeGreaterThan(0);
  await deleteForGood();
  expect(await highest()).toBe(start + 2);
  expect(await inside((s) => [...s.kv.list()])).toEqual([]);
  expect(await inside((s) => s.getAlarm())).toBeNull();
});

it("is taken from the scene when one last edited before this release is deleted", async () => {
  await add("a");
  await inside(({ sql }) => { sql.exec("DROP TABLE issued_revision"); });
  await deleteForGood();
  expect(await highest()).toBe(start + 1);
});

it("stays, with everything else, while the scene is in Recently deleted, and goes on from there when it is restored", async () => {
  await add("a");
  expect((await requestAs(user, `/api/scenes/${id}`, { method: "DELETE" })).status).toBe(204);
  expect(await highest()).toBe(start + 1);
  expect(await inside((s) => [...s.kv.list()].length)).toBeGreaterThan(0);
  expect((await requestAs(user, `/api/deleted/scenes/${id}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(204);
  expect((await add("b")).status).toBe(200);
  expect([await highest(), await stored()]).toEqual([start + 2, start + 2]);
});
