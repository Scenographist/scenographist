/**
 * Deleting, Recently deleted, restoring, and a scene's name. Mounted before
 * every other route: its DELETE handlers answer instead of the final ones in
 * routes/projects.ts and routes/scenes.ts (see services/deletions.ts), and its
 * gates cover each record that is addressed by its own id.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { DELETED_DAYS } from "../../shared/schema";
import { liveJob, liveProject, liveScene } from "../db/deleted";
import { badRequest, notFound } from "../lib/errors";
import { deleteProject, deleteScene, deletedAsset, listDeleted, restoreProject, restoreScene } from "../services/deletions";
import { sceneRequest } from "../services/scene";

const deleted = new Hono<AppEnv>();

/** Records with an id of their own answer as unknown while what they belong to is deleted. */
const GATES: [path: string, table: string, live: string, message: string][] = [
  ["/api/chats/:id/*", "project_chats", liveProject("r.project_id"), "Chat not found"],
  ["/api/breakdowns/:id/*", "breakdowns", liveProject("r.project_id"), "Breakdown not found"],
  ["/api/exports/:id/*", "export_packages", liveScene("r.scene_id"), "Package not found"],
  ["/api/commands/:id/*", "scene_commands", liveScene("r.scene_id"), "Command not found"],
  ["/api/review-links/:id/*", "review_links", liveScene("r.scene_id"), "Review link not found"],
  ["/api/jobs/:id/*", "generation_jobs", liveJob("r"), "Job not found"],
  ["/api/generate/jobs/:id/*", "generation_jobs", liveJob("r"), "Job not found"],
];
for (const [path, table, live, message] of GATES) {
  deleted.use(path, async (c, next) => {
    const hidden = await c.env.DB.prepare(`SELECT 1 FROM ${table} r WHERE r.id = ? AND r.user_id = ? AND NOT (${live})`)
      .bind(c.req.param("id"), c.get("userId")).first();
    if (hidden) throw notFound(message);
    await next();
  });
}
deleted.use("/api/assets/*", async (c, next) => {
  const key = new URL(c.req.url).pathname.replace(/^\/api\/assets\/?/, "");
  const userId = c.get("userId");
  if (key.startsWith(`users/${userId}/`) && (await deletedAsset(c.env.DB, userId, key))) throw notFound("Asset not found");
  await next();
});

deleted.delete("/api/projects/:id", async (c) => {
  await deleteProject(c.env, c.get("userId"), c.req.param("id"));
  return c.body(null, 204);
});
deleted.delete("/api/scenes/:id", async (c) => {
  await deleteScene(c.env, c.get("userId"), c.req.param("id"));
  return c.body(null, 204);
});

deleted.get("/api/deleted", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json({ days: DELETED_DAYS, items: await listDeleted(c.env, c.get("userId")) });
});
deleted.post("/api/deleted/projects/:id/restore", async (c) => {
  await restoreProject(c.env, c.get("userId"), c.req.param("id"));
  return c.body(null, 204);
});
deleted.post("/api/deleted/scenes/:id/restore", async (c) => {
  await restoreScene(c.env, c.get("userId"), c.req.param("id"));
  return c.body(null, 204);
});

const renameSchema = z.object({ title: z.string().trim().min(1, "A scene needs a name").max(200) }).strict();
deleted.patch("/api/scenes/:id", async (c) => {
  const body = renameSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw badRequest(body.error.issues[0]?.message ?? "Invalid request body");
  return sceneRequest(c.env, c.get("userId"), c.req.param("id"), "/title", "PUT", body.data);
});

export default deleted;
