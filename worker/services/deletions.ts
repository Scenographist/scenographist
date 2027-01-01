/**
 * Recently deleted (#353, #362). Deleting a project or scene hides it: no
 * other route, link, token, list or count reads it (db/deleted.ts). For
 * DELETED_DAYS it can be restored with everything in it. After that the hourly
 * sweep deletes it for good.
 *
 * Restore takes items newer than the cutoff and the sweep takes the rest, so
 * the two never act on the same item.
 */
import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { DELETED_DAYS, type DeletedItem } from "../../shared/schema";
import { includingDeleted, liveProject, liveScene } from "../db/deleted";
import { ApiError, notFound, onError } from "../lib/errors";
import projectRoutes, { ownedProject } from "../routes/projects";
import sceneRoutes from "../routes/scenes";
import { CANCELLED_FILE } from "./export/handler";
import { cancelJob } from "./jobs";
import { ownedScene } from "./scene";
import { WorkSessions } from "./sessions";

const PERIOD = DELETED_DAYS * 86_400_000;
const cutoff = (now: number) => new Date(now - PERIOD).toISOString();

/** Before migration 0041 nothing can be recoverable, so nothing is deleted either. */
async function migrated<T>(run: () => Promise<T>, before: () => T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (/no such column: \S*deleted_/.test(String(error))) return before();
    throw error;
  }
}
const notReady = (): never => {
  throw new ApiError(503, "Deleting is not available yet. Nothing was changed.");
};

type Where = { project: string } | { scene: string } | { account: string };
const whereId = (where: Where) => "project" in where ? where.project : "scene" in where ? where.scene : where.account;
const STOPPED = "Stopped when its scene or project was deleted";
/**
 * Stop what is still being made, so nothing more is written or charged and a
 * restored scene shows it as cancelled instead of waiting for ever. A render
 * missed here stops by itself: its scene can no longer be read.
 */
export async function stopWork(env: Env, userId: string, where: Where) {
  const id = whereId(where), scenes = "project" in where ? "SELECT id FROM scenes WHERE project_id = ?1"
    : "scene" in where ? "SELECT ?1" : "SELECT id FROM scenes WHERE user_id = ?1";
  const time = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE export_files SET status = 'failed', error = ?3 WHERE status IN ('queued','running') AND package_id IN (
         SELECT id FROM export_packages WHERE user_id = ?2 AND scene_id IN (${scenes}) AND status IN ('queued','running') AND cancelled_at IS NULL)`,
    ).bind(id, userId, CANCELLED_FILE),
    env.DB.prepare(
      `UPDATE export_packages SET status = 'failed', error = ?3, cancelled_at = ?4, updated_at = ?4
       WHERE user_id = ?2 AND scene_id IN (${scenes}) AND status IN ('queued','running') AND cancelled_at IS NULL`,
    ).bind(id, userId, `${STOPPED}. Files written before that are still available.`, time),
  ]);
  await stopRenders(env, userId, where);
}

/**
 * Run before the scene is hidden too: a World's own state is in the scene, so
 * cancelling it once the scene cannot be read leaves it "Generating…" after a
 * restore. The run after hiding catches what started in between.
 */
async function stopRenders(env: Env, userId: string, where: Where) {
  const id = whereId(where), jobs = "project" in where ? "(project_id = ?1 OR scene_id IN (SELECT id FROM scenes WHERE project_id = ?1))"
    : "scene" in where ? "scene_id = ?1" : "user_id = ?1";
  const { results } = await env.DB.prepare(
    `SELECT id FROM generation_jobs WHERE user_id = ?2 AND ${jobs} AND status IN ('queued','running') LIMIT 200`,
  ).bind(id, userId).all<{ id: string }>();
  for (const job of results)
    await cancelJob(env, userId, job.id, STOPPED).catch((e) => console.error(`Render ${job.id} not cancelled with its scene:`, e));
}

/** Close what is still open on the scenes. Their rows are already hidden, so a miss leaks nothing. */
export async function disconnect(env: Env, sceneIds: string[]) {
  const closed = await Promise.allSettled(sceneIds.map((id) =>
    env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(id)).fetch(new Request("https://scene/hidden", { method: "POST" }))));
  if (closed.some((r) => r.status === "rejected")) console.error("Some sockets of a deleted scene stayed open");
}

export async function deleteScene(env: Env, userId: string, id: string) {
  await ownedScene(env.DB, id, userId);
  await migrated(() => env.DB.prepare("SELECT deleted_at FROM scenes LIMIT 1").run(), notReady);
  await stopRenders(env, userId, { scene: id });
  await migrated(() => env.DB.prepare(
    "UPDATE scenes SET deleted_at = ?, deleted_with_project = 0 WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
  ).bind(new Date().toISOString(), id, userId).run(), notReady);
  await disconnect(env, [id]);
  await stopWork(env, userId, { scene: id });
}

export async function deleteProject(env: Env, userId: string, id: string) {
  await ownedProject(env.DB, id, userId);
  await migrated(() => env.DB.prepare("SELECT deleted_at FROM projects LIMIT 1").run(), notReady);
  await stopRenders(env, userId, { project: id });
  const at = new Date().toISOString();
  const [, scenes] = await migrated(() => env.DB.batch<{ id: string }>([
    env.DB.prepare("UPDATE projects SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL").bind(at, id, userId),
    env.DB.prepare(
      "UPDATE scenes SET deleted_at = ?, deleted_with_project = 1 WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL RETURNING id",
    ).bind(at, id, userId),
  ]), notReady);
  await disconnect(env, scenes.results.map((s) => s.id));
  await stopWork(env, userId, { project: id });
}

export async function listDeleted(env: Env, userId: string, now = Date.now()): Promise<DeletedItem[]> {
  type Row = { kind: DeletedItem["kind"]; id: string; title: string; deleted_at: string; project_title: string | null; project_deleted: number; scenes: number };
  const rows = await migrated(async () => (await env.DB.prepare(
    `SELECT 'project' AS kind, p.id, p.title, p.deleted_at, NULL AS project_title, 0 AS project_deleted,
       (SELECT COUNT(*) FROM scenes s WHERE s.project_id = p.id AND s.deleted_with_project = 1) AS scenes
     FROM projects p WHERE p.user_id = ?1 AND p.deleted_at > ?2
     UNION ALL
     SELECT 'scene', s.id, s.title, s.deleted_at, p.title, p.deleted_at IS NOT NULL, 0
     FROM scenes s JOIN projects p ON p.id = s.project_id
     WHERE s.user_id = ?1 AND s.deleted_at > ?2 AND s.deleted_with_project = 0
     ORDER BY 4 DESC`,
  ).bind(userId, cutoff(now)).all<Row>()).results, () => []);
  return rows.map((r) => ({
    kind: r.kind, id: r.id, title: r.title,
    ...(r.kind === "project" ? { sceneCount: r.scenes } : { projectTitle: r.project_title!, projectDeleted: !!r.project_deleted }),
    deletedAt: r.deleted_at,
    expiresAt: new Date(Date.parse(r.deleted_at) + PERIOD).toISOString(),
  }));
}

/** Restoring something already restored succeeds, so a lost answer can be asked again. */
export async function restoreScene(env: Env, userId: string, id: string, now = Date.now()) {
  const restored = await migrated(() => env.DB.prepare(
    `UPDATE scenes SET deleted_at = NULL WHERE id = ? AND user_id = ? AND deleted_at > ? AND deleted_with_project = 0
       AND ${liveProject("scenes.project_id")}`,
  ).bind(id, userId, cutoff(now)).run(), notReady);
  if (restored.meta.changes) return;
  const row = await env.DB.prepare(
    `SELECT ${liveScene("s.id")} AS live, s.deleted_at > ? AS held, p.title AS project FROM scenes s JOIN projects p ON p.id = s.project_id
     WHERE s.id = ? AND s.user_id = ?`,
  ).bind(cutoff(now), id, userId).first<{ live: number; held: number; project: string }>();
  if (row?.live) return;
  if (row?.held) throw new ApiError(409, `Its project, ${row.project}, is deleted too. Restore the project first.`);
  throw notFound("Scene not found");
}

export async function restoreProject(env: Env, userId: string, id: string, now = Date.now()) {
  const since = cutoff(now);
  const [, project] = await migrated(() => env.DB.batch([
    env.DB.prepare(
      `UPDATE scenes SET deleted_at = NULL, deleted_with_project = 0 WHERE project_id = ?1 AND user_id = ?2 AND deleted_with_project = 1
         AND EXISTS (SELECT 1 FROM projects WHERE id = ?1 AND user_id = ?2 AND deleted_at > ?3)`,
    ).bind(id, userId, since),
    env.DB.prepare("UPDATE projects SET deleted_at = NULL WHERE id = ? AND user_id = ? AND deleted_at > ?").bind(id, userId, since),
  ]), notReady);
  if (!project.meta.changes) await ownedProject(env.DB, id, userId);
}

/**
 * The deletion that cannot be undone is the DELETE handler in routes/projects.ts
 * and routes/scenes.ts, with its file clean-up and whatever record it keeps.
 * People reach routes/deleted.ts first, so only the sweep runs those handlers.
 */
const final = new Hono<AppEnv>();
final.use("*", async (c, next) => {
  c.set("userId", c.req.header("X-User-Id")!);
  await next();
});
final.route("/", projectRoutes);
final.route("/", sceneRoutes);
final.onError(onError);

/** The deletion that cannot be undone, of one project or scene. True once it is gone. */
export async function deleteForGood(env: Env, kind: "projects" | "scenes", id: string, userId: string): Promise<boolean> {
  const res = await final.fetch(
    new Request(`https://sweep/api/${kind}/${id}`, { method: "DELETE", headers: { "X-User-Id": userId } }),
    { ...env, DB: includingDeleted(env.DB) },
  );
  // 404: another run finished it first, or its project took it along.
  if (res.ok || res.status === 404 || !(await env.DB.prepare(`SELECT 1 FROM ${kind} WHERE id = ?`).bind(id).first())) return true;
  console.error(`Final deletion of one of the ${kind} failed: ${res.status}`);
  return false;
}

/** Items one sweep deletes. The rest wait an hour. */
const SWEEP_LIMIT = 25;

/**
 * A Worker from before migration 0041 shows deleted items as live and does not
 * clear their marks. If one ran in between, what was worked on then is live and
 * must not be deleted: nothing in this Worker writes to a deleted item, so a
 * later save, or a scene made in a deleted project, can only be that. The minute
 * allows for an edit that was being saved as the item was deleted.
 */
async function reviveWorkedOn(env: Env) {
  const later = (at: string, than: string) => `julianday(${at}) > julianday(${than}) + 1.0 / 1440`;
  await env.DB.batch([
    `UPDATE projects SET deleted_at = NULL WHERE deleted_at IS NOT NULL AND (${later("updated_at", "deleted_at")}
       OR EXISTS (SELECT 1 FROM scenes s WHERE s.project_id = projects.id AND ${later("s.updated_at", "projects.deleted_at")}))`,
    `UPDATE scenes SET deleted_at = NULL, deleted_with_project = 0 WHERE deleted_with_project = 1
       AND (SELECT p.deleted_at FROM projects p WHERE p.id = scenes.project_id) IS NULL`,
    `UPDATE scenes SET deleted_at = NULL WHERE deleted_with_project = 0 AND deleted_at IS NOT NULL AND ${later("updated_at", "deleted_at")}`,
  ].map((query) => env.DB.prepare(query)));
}
/**
 * Hourly. Safe to run twice or to stop half way: a finished item has no row to
 * find, and an unfinished one is still due. Which are due is picked at random,
 * so that some that keep failing do not hold up the others for ever.
 */
export async function sweepDeleted(env: Env, now: number): Promise<{ deleted: number; failed: number }> {
  await migrated(() => reviveWorkedOn(env), () => undefined);
  await new WorkSessions(env).finishRemovals((files) => env.BUCKET.delete(files)).catch(() => console.error("Deletions of work sessions were not looked for"));
  const due = await migrated(async () => (await env.DB.prepare(
    `SELECT * FROM (SELECT 'projects' AS kind, id, user_id FROM projects WHERE deleted_at <= ?1
     UNION ALL SELECT 'scenes', id, user_id FROM scenes WHERE deleted_at <= ?1 AND deleted_with_project = 0)
     ORDER BY RANDOM() LIMIT ${SWEEP_LIMIT}`,
  ).bind(cutoff(now)).all<{ kind: "projects" | "scenes"; id: string; user_id: string }>()).results, () => []);
  const outcome = { deleted: 0, failed: 0 };
  for (const item of due) {
    if (await deleteForGood(env, item.kind, item.id, item.user_id)) outcome.deleted += 1;
    else outcome.failed += 1;
  }
  return outcome;
}
