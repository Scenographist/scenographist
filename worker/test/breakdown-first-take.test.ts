/**
 * A scene built from a parts list starts with Take 1, like every other new
 * scene, so its first Ask can be undone. A take that cannot be saved never
 * costs the scene, and a repeated or recovered confirm saves the missing one.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../index";
import { STALE_WORKING_MS } from "../services/breakdown";
import type { Breakdown } from "../../shared/breakdown";
import type { Scene } from "../../shared/scene";
import { assumedSizes } from "../../shared/assumed-sizes";
import { takesSettings } from "../../shared/takes";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";
import { edit, getScene } from "./scene-fixtures";

let user: TestUser, draft: Breakdown;
const app = createApp();
const call = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};
const confirm = () => call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
const takes = async () =>
  (await env.DB.prepare("SELECT id, scene_id, number, name, scene_revision, snapshot FROM takes").all<{
    id: string; scene_id: string; number: number; name: string; scene_revision: number; snapshot: string;
  }>()).results;
const dropTrigger = () => env.DB.prepare("DROP TRIGGER IF EXISTS refuse_takes").run();

/** Confirms while D1 refuses every new take. */
async function confirmWithoutTake() {
  await env.DB.prepare("CREATE TRIGGER refuse_takes BEFORE INSERT ON takes BEGIN SELECT RAISE(ABORT, 'no takes'); END").run();
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const confirmed = await confirm();
  await dropTrigger();
  expect(confirmed.status).toBe(200);
  expect(logged).toHaveBeenCalledOnce();
  expect(await takes()).toHaveLength(0);
  return (await confirmed.json()) as Scene;
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("first-take@example.test");
  const project = (await (await call("/api/projects", json("POST", { title: "Built", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
  const rows = [{ element: "Bench", type: "set", quantity: 2, size: { width: 2, depth: 0.5, height: 0.5 }, material: "oak", sourcePhrase: null, assumedSize: { height: 0.5 } }];
  const made = await call("/api/breakdowns/manual", json("POST", { projectId: project.id, brief: "Two oak benches on an empty stage.", discipline: "stage", rows }));
  expect(made.status, await made.clone().text()).toBe(201);
  draft = (await made.json()) as Breakdown;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await dropTrigger();
});

it("undoes the first Ask on a built scene", async () => {
  const scene = (await (await confirm()).json()) as Scene;
  const bench = scene.objects[0];
  const applied = await call(`/api/scenes/${scene.id}/commands/apply`, json("POST", {
    instruction: "make the bench steel",
    calls: [{ tool: "set material", input: { id: bench.id, material: "steel" } }],
  }));
  expect(applied.status).toBe(201);
  const { command } = (await applied.json()) as { command: { id: string } };
  expect((await getScene(user, scene.id)).objects[0].material).toBe("steel");
  const undone = await call(`/api/commands/${command.id}/undo`, json("POST", {}));
  expect(undone.status, await undone.clone().text()).toBe(200);
  const back = await getScene(user, scene.id);
  expect(back.objects).toEqual(scene.objects);
  // The Ask and its undo leave the assumed sizes as the scene was built with.
  expect(assumedSizes(scene)!.parts).toEqual([{ ids: scene.objects.map((o) => o.id), assumed: { height: 0.5 } }]);
  expect(back.settings).toMatchObject({ "assumed-sizes": assumedSizes(scene) });
});

it("makes one scene and one current Take 1 from two confirms and a repeat, and answers with the scene as saved", async () => {
  const answers = await Promise.all([confirm(), confirm()]);
  const scene = (await answers.find((r) => r.status === 200)!.json()) as Scene;
  const repeated = (await (await confirm()).json()) as Scene;
  const [take, ...others] = await takes();
  expect(others).toEqual([]);
  expect(take).toMatchObject({ scene_id: scene.id, number: 1, name: "Take 1", scene_revision: 1 });
  expect((JSON.parse(take.snapshot) as Scene).objects).toEqual(scene.objects);
  expect(assumedSizes(JSON.parse(take.snapshot) as Scene)).toEqual(assumedSizes(scene));
  const saved = await getScene(user, scene.id);
  expect(takesSettings(saved).currentTakeId).toBe(take.id);
  expect(repeated).toEqual(saved);
  expect(saved.revision).toBe(2);
  expect((await env.DB.prepare("SELECT count(*) AS n FROM scenes").first<{ n: number }>())!.n).toBe(1);
});

it("keeps the built scene when its take cannot be saved, and saves the take when the confirm is repeated", async () => {
  const scene = await confirmWithoutTake();
  expect(scene.objects).toHaveLength(2);
  expect(await getScene(user, scene.id)).toEqual(scene);
  expect(((await (await call(`/api/breakdowns/${draft.id}`)).json()) as Breakdown)).toMatchObject({ status: "confirmed", sceneId: scene.id });

  const repeated = (await (await confirm()).json()) as Scene;
  const [take] = await takes();
  expect(repeated).toMatchObject({ id: scene.id, revision: 2 });
  expect(takesSettings(repeated).currentTakeId).toBe(take.id);
});

it("saves Take 1 when an interrupted confirm is recovered", async () => {
  const scene = await confirmWithoutTake();
  await env.DB.prepare("UPDATE breakdowns SET status='working', updated_at=? WHERE id=?")
    .bind(new Date(Date.now() - STALE_WORKING_MS - 1000).toISOString(), draft.id)
    .run();
  expect(((await (await call(`/api/breakdowns/${draft.id}`)).json()) as Breakdown).status).toBe("confirmed");
  const [take] = await takes();
  expect(take).toMatchObject({ scene_id: scene.id, number: 1 });
  expect(assumedSizes(await getScene(user, scene.id))!.parts).toHaveLength(1);
  expect(takesSettings(await getScene(user, scene.id)).currentTakeId).toBe(take.id);
});

it("does not call an edited scene Take 1 when an old confirm is repeated", async () => {
  const scene = await confirmWithoutTake();
  expect((await edit(user, scene.id, [{ type: "set material", id: scene.objects[0].id, material: "steel" }])).status).toBe(200);
  expect((await confirm()).status).toBe(200);
  expect(await takes()).toHaveLength(0);
});
