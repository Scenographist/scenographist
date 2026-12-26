/**
 * Recently deleted (#353, #514): restoring, expiry, and a Worker that runs
 * before migration 0040. That nothing deleted can be read on any route is
 * proved in access-matrix.test.ts.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DELETED_DAYS, type DeletedItem } from "../../shared/schema";
import type { Scene } from "../../shared/scene";
import { recoverBreakdown } from "../services/breakdown";
import { sweepDeleted } from "../services/deletions";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

const DAY = 86_400_000;
let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("deleted@example.test"); });

const call = (path: string, init?: RequestInit, as = user) => requestAs(as, path, init);
const remove = async (kind: "projects" | "scenes", id: string) => (await call(`/api/${kind}/${id}`, { method: "DELETE" })).status;
const restore = (kind: "projects" | "scenes", id: string, as = user) => call(`/api/deleted/${kind}/${id}/restore`, json("POST", {}), as);
const held = async () => ((await (await call("/api/deleted")).json()) as { items: DeletedItem[] }).items;
const second = async (projectId: string, title: string) =>
  (await (await call(`/api/projects/${projectId}/scenes`, json("POST", { title }))).json()) as Scene;
const status = async (id: string) => (await call(`/api/scenes/${id}`)).status;
const days = (n: number) => Date.now() + n * DAY;

it("brings back with a project the scenes that went with it, and not one deleted before", async () => {
  const kept = await createScene(user, { title: "Kept" }), project = kept.projectId;
  const earlier = await second(project, "Deleted earlier");
  expect(await remove("scenes", earlier.id)).toBe(204);
  expect(await remove("projects", project)).toBe(204);
  expect(await held()).toMatchObject([
    { kind: "project", id: project, sceneCount: 1 },
    { kind: "scene", id: earlier.id, title: "Deleted earlier", projectDeleted: true },
  ]);
  const refused = await restore("scenes", earlier.id);
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toMatch(/is deleted too\. Restore the project first\.$/);
  expect((await restore("projects", project)).status).toBe(204);
  expect([await status(kept.id), await status(earlier.id)]).toEqual([200, 404]);
  expect((await restore("scenes", earlier.id)).status).toBe(204);
  expect(await status(earlier.id)).toBe(200);
  expect(await held()).toEqual([]);
});

it("keeps an item for its whole period, then deletes it for good, once, however often the sweep runs", async () => {
  const scene = await createScene(user, { title: "Going" }), other = await second(scene.projectId, "Staying");
  await remove("scenes", scene.id);
  const [item] = await held();
  expect(Date.parse(item.expiresAt) - Date.parse(item.deletedAt)).toBe(DELETED_DAYS * DAY);
  expect(await sweepDeleted(env, days(DELETED_DAYS - 1))).toEqual({ deleted: 0, failed: 0 });
  expect((await restore("scenes", scene.id)).status).toBe(204);
  await remove("scenes", scene.id);
  const both = await Promise.all([sweepDeleted(env, days(DELETED_DAYS + 1)), sweepDeleted(env, days(DELETED_DAYS + 1))]);
  expect(both.map((r) => r.failed)).toEqual([0, 0]);
  expect(await sweepDeleted(env, days(DELETED_DAYS + 1))).toEqual({ deleted: 0, failed: 0 });
  expect(await env.DB.prepare("SELECT id FROM scenes ORDER BY id").all().then((r) => r.results)).toEqual([{ id: other.id }]);
  expect((await restore("scenes", scene.id)).status).toBe(404);
});

it("does not offer or restore an item whose period is over, even before the sweep ran", async () => {
  const scene = await createScene(user);
  await remove("projects", scene.projectId);
  await env.DB.prepare("UPDATE projects SET deleted_at = ?").bind(new Date(days(-DELETED_DAYS - 1)).toISOString()).run();
  await env.DB.prepare("UPDATE scenes SET deleted_at = ?").bind(new Date(days(-DELETED_DAYS - 1)).toISOString()).run();
  expect(await held()).toEqual([]);
  expect((await restore("projects", scene.projectId)).status).toBe(404);
  expect(await status(scene.id)).toBe(404);
});

it("deletes only the owner's items, and nobody else restores them", async () => {
  const other = await registerUser("deleted-other@example.test");
  const scene = await createScene(user), theirs = await createScene(other);
  expect((await call(`/api/scenes/${scene.id}`, { method: "DELETE" }, other)).status).toBe(404);
  await remove("scenes", scene.id);
  expect((await restore("scenes", scene.id, other)).status).toBe(404);
  await sweepDeleted(env, days(DELETED_DAYS + 1));
  expect((await call(`/api/scenes/${theirs.id}`, undefined, other)).status).toBe(200);
});

it("stops queued work, and says so once the scene is restored", async () => {
  const scene = await createScene(user), at = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO generation_jobs (id, user_id, project_id, scene_id, object_id, kind, mode, prompt, status, provider, quality, output_keys, request_json, created_at, updated_at)
     VALUES ('job-q', ?, ?, ?, 'deck', 'object', '3D', 'x', 'queued', 'tripo', 'draft', '[]', '{}', ?, ?)`,
  ).bind(user.id, scene.projectId, scene.id, at, at).run();
  await remove("scenes", scene.id);
  await restore("scenes", scene.id);
  expect(await env.DB.prepare("SELECT status FROM generation_jobs").first("status")).not.toBe("queued");
});

it("renames a scene, and refuses an empty name", async () => {
  const scene = await createScene(user, { title: "Before" });
  expect((await call(`/api/scenes/${scene.id}`, json("PATCH", { title: "  After " }))).status).toBeLessThan(300);
  expect((await (await call(`/api/scenes/${scene.id}`)).json() as Scene).title).toBe("After");
  expect((await call(`/api/scenes/${scene.id}`, json("PATCH", { title: " " }))).status).toBe(400);
  const list = (await (await call(`/api/projects/${scene.projectId}/scenes`)).json()) as Scene[];
  expect(list.map((s) => s.title)).toEqual(["After"]);
});

it("keeps two scenes of one name apart when the deleted one returns", async () => {
  const scene = await createScene(user, { title: "Same" });
  await remove("scenes", scene.id);
  const again = await second(scene.projectId, "Same");
  expect((await restore("scenes", scene.id)).status).toBe(204);
  const list = (await (await call(`/api/projects/${scene.projectId}/scenes`)).json()) as Scene[];
  expect(list.map((s) => s.id).sort()).toEqual([scene.id, again.id].sort());
});

it("counts no failure when several sweeps meet on one project", async () => {
  const scene = await createScene(user);
  await remove("projects", scene.projectId);
  const runs = await Promise.all([1, 2, 3].map(() => sweepDeleted(env, days(DELETED_DAYS + 1))));
  expect(runs.map((r) => r.failed)).toEqual([0, 0, 0]);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM projects").first("n")).toBe(0);
});

it("gives back what an earlier Worker, which shows deleted items as live, let people work on", async () => {
  const project = async (title: string) => createScene(user, { title });
  const [edited, added, untouched, alone] = [await project("Edited"), await project("Added"), await project("Untouched"), await project("Alone")];
  const other = await second(edited.projectId, "Beside the edited one"), before = await second(edited.projectId, "Deleted by itself");
  await remove("scenes", before.id);
  for (const s of [edited, added, untouched]) await remove("projects", s.projectId);
  await remove("scenes", alone.id);
  // Long ago, as if the earlier Worker had run since.
  const ago = (n: number) => new Date(days(-n)).toISOString();
  await env.DB.batch(["projects", "scenes"].map((t) => env.DB.prepare(`UPDATE ${t} SET updated_at = ?, deleted_at = CASE WHEN deleted_at IS NULL THEN NULL ELSE ? END`).bind(ago(50), ago(40))));
  // What that Worker's own statements do: save a scene, and make one in a project.
  await env.DB.prepare("UPDATE scenes SET updated_at = ? WHERE id IN (?, ?)").bind(ago(1), edited.id, alone.id).run();
  await env.DB.prepare(`INSERT INTO scenes (id, project_id, user_id, title, discipline, bounds, graph, revision, created_at, updated_at)
    SELECT 'scene-new', project_id, user_id, 'New', discipline, bounds, graph, 0, ?1, ?1 FROM scenes WHERE id = ?2`).bind(ago(1), added.id).run();
  expect(await sweepDeleted(env, Date.now())).toEqual({ deleted: 2, failed: 0 });
  for (const id of [edited.id, other.id, added.id, "scene-new", alone.id]) expect(await status(id), id).toBe(200);
  const left = (await env.DB.prepare("SELECT id FROM scenes").all<{ id: string }>()).results.map((r) => r.id);
  expect(left).not.toContain(untouched.id);
  expect(left).not.toContain(before.id);
});

it("does not take an edit that was being saved as the scene was deleted for later work", async () => {
  const scene = await createScene(user);
  await remove("scenes", scene.id);
  await env.DB.prepare("UPDATE scenes SET updated_at = ? WHERE id = ?").bind(new Date(Date.now() + 5000).toISOString(), scene.id).run();
  await sweepDeleted(env, Date.now());
  expect(await status(scene.id)).toBe(404);
  expect(await held()).toHaveLength(1);
});

it("keeps a breakdown's scene when an interrupted confirmation is looked at while the scene is deleted", async () => {
  const scene = await createScene(user), at = new Date(days(-1)).toISOString();
  await env.DB.prepare(`INSERT INTO breakdowns (id, user_id, project_id, scene_id, status, brief, discipline, header, model_id, rows, created_at, updated_at)
    VALUES ('bd-1', ?, ?, ?, 'working', 'x', 'stage', '{}', 'none', '[{}]', ?, ?)`).bind(user.id, scene.projectId, scene.id, at, at).run();
  const record = (await env.DB.prepare("SELECT * FROM breakdowns").first())! as unknown as Parameters<typeof recoverBreakdown>[1];
  await remove("scenes", scene.id);
  expect(await recoverBreakdown(env, record)).toBe(false);
  expect(await env.DB.prepare("SELECT scene_id FROM breakdowns").first("scene_id")).toBe(scene.id);
});

const COLUMNS = (env.TEST_MIGRATIONS ?? []).find((m) => m.name.includes("recently_deleted"))!.queries;
let unmigrated = false;
afterEach(async () => {
  if (unmigrated) for (const query of COLUMNS) await env.DB.prepare(query).run();
  unmigrated = false;
});
it("runs before the migration: everything is read as usual, and deleting is refused with nothing changed", async () => {
  const scene = await createScene(user);
  unmigrated = true;
  await env.DB.batch(["DROP INDEX projects_deleted", "DROP INDEX scenes_deleted", "ALTER TABLE projects DROP COLUMN deleted_at",
    "ALTER TABLE scenes DROP COLUMN deleted_at", "ALTER TABLE scenes DROP COLUMN deleted_with_project"].map((q) => env.DB.prepare(q)));
  for (const path of ["/api/projects", `/api/projects/${scene.projectId}`, `/api/projects/${scene.projectId}/scenes`, `/api/scenes/${scene.id}`,
    "/api/dashboard/scenes", "/api/usage/scenes", "/api/generate/jobs", "/api/tokens", "/api/deleted"])
    expect((await call(path)).status, path).toBe(200);
  expect([await remove("scenes", scene.id), await remove("projects", scene.projectId)]).toEqual([503, 503]);
  expect((await call(`/api/scenes/${scene.id}`)).status).toBe(200);
  expect(await sweepDeleted(env, days(99))).toEqual({ deleted: 0, failed: 0 });
});
