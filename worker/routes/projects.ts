import { withdraw } from "../services/withdrawals";
import { briefDraftKey, deleteProjectFiles } from "../services/projectFiles";
import { deleteWithOutputs } from "../services/chat-outputs";
import { deleteProjectEstimates } from "../services/project-estimate-files";
import { deleteProjectCadMeshes } from "../services/cad-design";
import { sceneRequest } from "../services/scene";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import type { ProjectListItem } from "../../shared/schema";
import { changedDesignIntent, changedSpatialConstraints, newDesignIntent, newSpatialConstraints } from "../../shared/project-parameters";
import { toProject, toProjectChat, toProjectVersion, type ProjectRow, type ProjectChatRow, type ProjectVersionRow } from "../db/rows";
import { liveProject, liveScene, seesDeleted } from "../db/deleted";
import { badRequest, notFound, ApiError } from "../lib/errors";
import { projectId, chatId, versionId, now } from "../lib/ids";
import { pageQuery, readCursor, takePage, titleHas, type Page } from "../../shared/paging";

const projects = new Hono<AppEnv>();

/**
 * `.strict()` throughout, rather than the `.passthrough()` the Express build
 * used on updates. Passthrough let a client send `{ "id": "..." }` on a PATCH,
 * which was merged into the stored record and desynced a project's id from the
 * key it was indexed under.
 */
export const createProjectSchema = z
  .object({
    title: z.string().min(1, "Title is required").max(200),
    category: z.enum([
      "set-design",
      "stage-design",
      "film-scenography",
      "interior-design",
      "architecture-concept",
    ]),
    chatType: z.enum(["concept", "studio", "production"]),
    designIntent: newDesignIntent.prefault({}),
    spatialConstraints: newSpatialConstraints.prefault({}),
    instructions: z.string().max(10_000).optional(),
  })
  .strict();

const updateProjectSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    status: z.enum(["draft", "active", "completed"]).optional(),
    instructions: z.string().max(10_000).optional(),
    designIntent: changedDesignIntent.optional(),
    spatialConstraints: changedSpatialConstraints.optional(),
  })
  .strict();

/** Parse a JSON body against a schema, surfacing the first message on failure. */
async function parseBody<T extends z.ZodTypeAny>(
  raw: unknown,
  schema: T,
): Promise<z.infer<T>> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(
      issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request body",
      parsed.error.issues,
    );
  }
  return parsed.data;
}

/**
 * Load a project the caller owns, or 404.
 *
 * Returning 404 rather than 403 for someone else's project is deliberate: a 403
 * would confirm the id exists, letting an attacker enumerate ids even without
 * being able to read them.
 */
async function ownedProject(
  db: D1Database,
  id: string,
  userId: string,
): Promise<ProjectRow> {
  const row = await db
    .prepare(`SELECT * FROM projects WHERE id = ? AND user_id = ?${seesDeleted(db) ? "" : ` AND ${liveProject("projects.id")}`}`)
    .bind(id, userId)
    .first<ProjectRow>();
  if (!row) throw notFound("Project not found");
  return row;
}

const projectListQuery = z.object({ ...pageQuery, category: createProjectSchema.shape.category.optional(), status: z.enum(["draft", "active", "completed"]).optional() });

/** The account's projects, newest work first: the projects page and the connector tool (#1287). */
export async function listProjects(env: Env, userId: string, query: z.infer<typeof projectListQuery> = {}): Promise<Page<ProjectListItem>> {
  const { limit, q, category, status, cursor } = query;
  const after = cursor === undefined ? null : readCursor(cursor);
  if (cursor !== undefined && !after) throw badRequest("Unknown cursor");
  // A draft with a scene is being worked on, so it reads active (#1087).
  // Completed is only ever set and cleared by hand.
  // Work in a scene is work in its project (#353): the project's updated time
  // is its own or its newest scene's, whichever is later. Read, not written, so
  // an edit costs no second write and a project without scenes keeps its time.
  const { results } = await env.DB.prepare(
    // SQLite takes the bare title and bounds from the row that holds the MAX.
    `SELECT p.id, p.title, p.category, CASE WHEN p.status = 'draft' AND w.scenes > 0 THEN 'active' ELSE p.status END AS status, MAX(p.updated_at, COALESCE(w.at, '')) AS at,
       COALESCE(w.scenes, 0) AS scenes, w.title AS last_title, w.bounds AS last_bounds
     FROM projects p
     LEFT JOIN (SELECT project_id, MAX(updated_at) AS at, COUNT(*) AS scenes, title, bounds FROM scenes
       WHERE user_id = ?1 AND ${liveScene("scenes.id")} GROUP BY project_id) w ON w.project_id = p.id
     WHERE p.user_id = ?1 AND ${liveProject("p.id")}`,
  )
    .bind(userId)
    .all<{ id: string; title: string; category: string; status: string; at: string; scenes: number; last_title: string | null; last_bounds: string | null }>();
  const page = takePage(
    results.filter((p) => titleHas(p.title, q) && (!category || p.category === category) && (!status || p.status === status)),
    limit ?? results.length, after,
  );
  const rows = await env.DB.prepare(
    `SELECT * FROM projects WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) AND ${liveProject("projects.id")}`,
  )
    .bind(userId, JSON.stringify(page.items.map((p) => p.id)))
    .all<ProjectRow>();
  const found = new Map(rows.results.map((row) => [row.id, row]));
  const items = page.items.flatMap((p): ProjectListItem[] => {
    const row = found.get(p.id);
    return row ? [{
      ...toProject({ ...row, status: p.status, updated_at: p.at }),
      sceneCount: p.scenes,
      lastScene: p.last_title === null ? null : { title: p.last_title, footprint: JSON.parse(p.last_bounds!) },
    }] : []; // deleted since the first read
  });
  return { ...page, items };
}
projects.get("/api/projects", async (c) => {
  const query = projectListQuery.safeParse(c.req.query());
  if (!query.success) throw badRequest(query.error.issues[0].message);
  const page = await listProjects(c.env, c.get("userId"), query.data);
  return c.json(query.data.limit === undefined ? page.items : page);
});

/** The project with its status and time as read: both also follow its scenes (#1087, #353). */
async function asRead(db: D1Database, row: ProjectRow) {
  const scene = await db.prepare(`SELECT MAX(updated_at) AS at FROM scenes WHERE project_id = ? AND user_id = ? AND ${liveScene("scenes.id")}`)
    .bind(row.id, row.user_id)
    .first<{ at: string | null }>();
  return toProject({
    ...row,
    status: row.status === "draft" && scene?.at ? "active" : row.status,
    updated_at: scene?.at && scene.at > row.updated_at ? scene.at : row.updated_at,
  });
}

projects.get("/api/projects/:id", async (c) =>
  c.json(await asRead(c.env.DB, await ownedProject(c.env.DB, c.req.param("id"), c.get("userId")))));

/** Plan ordering, for comparing a requested chatType against what's paid for. */
const TIER_RANK: Record<string, number> = { concept: 0, studio: 1, production: 2 };

export async function createProject(
  env: Env,
  user: { id: string; subscriptionTier: string },
  body: z.infer<typeof createProjectSchema>,
) {
  const userId = user.id;

  // chatType selects the generation tier, so it has to be checked against the
  // subscription the Stripe webhook recorded. The Express build took whatever
  // the client sent, which made Production free for the asking.
  if (TIER_RANK[body.chatType] > TIER_RANK[user.subscriptionTier]) {
    throw new ApiError(
      403,
      `The ${body.chatType} tier requires a matching subscription. Your current plan is ${user.subscriptionTier}.`,
    );
  }

  const id = projectId();
  const timestamp = now();

  const row = await env.DB.prepare(
    `INSERT INTO projects (id, user_id, title, category, chat_type, status,
                           design_intent, spatial_constraints, instructions,
                           created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(
      id,
      userId,
      body.title,
      body.category,
      body.chatType,
      JSON.stringify(body.designIntent),
      JSON.stringify(body.spatialConstraints),
      body.instructions ?? null,
      timestamp,
      timestamp,
    )
    .first<ProjectRow>();

  if (!row) throw new ApiError(500, "Failed to create project");
  return toProject(row);
}
projects.post("/api/projects", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), createProjectSchema);
  return c.json(await createProject(c.env, c.get("user"), body), 201);
});

projects.patch("/api/projects/:id", async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id");
  await ownedProject(c.env.DB, id, userId);

  const body = await parseBody(await c.req.json().catch(() => null), updateProjectSchema);

  // Build the SET clause from only the fields actually supplied, so a partial
  // update doesn't null out everything it didn't mention.
  const sets: string[] = [];
  const values: unknown[] = [];

  if (body.title !== undefined) {
    sets.push("title = ?");
    values.push(body.title);
  }
  if (body.status !== undefined) {
    sets.push("status = ?");
    values.push(body.status);
  }
  if (body.instructions !== undefined) {
    sets.push("instructions = ?");
    values.push(body.instructions);
  }
  // Merged in the statement itself, so two saves at once keep both (#1085).
  for (const [column, change] of [["design_intent", body.designIntent], ["spatial_constraints", body.spatialConstraints]] as const) {
    if (change === undefined) continue;
    sets.push(`${column} = json_patch(CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END, ?)`);
    values.push(JSON.stringify(change));
  }

  if (sets.length === 0) throw badRequest("No updatable fields supplied");

  sets.push("updated_at = ?");
  values.push(now(), id, userId);

  const row = await c.env.DB.prepare(
    `UPDATE projects SET ${sets.join(", ")} WHERE id = ? AND user_id = ? RETURNING *`,
  )
    .bind(...values)
    .first<ProjectRow>();

  if (!row) throw notFound("Project not found");
  return c.json(await asRead(c.env.DB, row));
});

projects.delete("/api/projects/:id", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  // The project's entry covers its scenes and files.
  await withdraw(c.env, userId, { kind: "project", id: projectId }, async () => {
    const scenes = await c.env.DB.prepare("SELECT id FROM scenes WHERE project_id=? AND user_id=?").bind(projectId, userId).all<{id:string}>();
    for (const scene of scenes.results) {
      const res = await sceneRequest(c.env,userId,scene.id,"/delete","DELETE");
      // 404: another deletion of this project cleared that scene a moment ago, so it has no state left.
      if (!res.ok && res.status !== 404) throw new ApiError(503,"Could not clear scene state; retry deletion");
    }
    await deleteProjectFiles(c.env, userId, projectId);
    await deleteProjectCadMeshes(c.env, userId, projectId);
    // #134: the project's brief draft lives beside its files.
    await c.env.BUCKET.delete(briefDraftKey(userId, projectId));
    const [result] = await deleteWithOutputs(c.env, userId, { project: projectId }, [
      c.env.DB.prepare("DELETE FROM projects WHERE id = ? AND user_id = ?").bind(projectId, userId),
    ]);
    if (!result.meta.changes) throw notFound("Project not found");
    await deleteProjectEstimates(c.env, userId, projectId);
  });
  return c.body(null, 204);
});

/* ---------------------------------------------------------------------------
 * Chats
 * ------------------------------------------------------------------------ */

const createChatSchema = z.object({ title: z.string().min(1).max(200).default("New Chat") }).strict();
const updateChatSchema = z.object({ title: z.string().min(1).max(200) }).strict();

projects.get("/api/projects/:id/chats", async (c) => {
  const userId = c.get("userId");
  await ownedProject(c.env.DB, c.req.param("id"), userId);

  const { results } = await c.env.DB.prepare(
    "SELECT * FROM project_chats WHERE project_id = ? AND user_id = ? ORDER BY updated_at DESC",
  )
    .bind(c.req.param("id"), userId)
    .all<ProjectChatRow>();

  return c.json(results.map(toProjectChat));
});

projects.post("/api/projects/:id/chats", async (c) => {
  const userId = c.get("userId");
  const project = await ownedProject(c.env.DB, c.req.param("id"), userId);

  const body = await parseBody(await c.req.json().catch(() => ({})), createChatSchema);
  const timestamp = now();

  const row = await c.env.DB.prepare(
    `INSERT INTO project_chats (id, project_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(chatId(), project.id, userId, body.title, timestamp, timestamp)
    .first<ProjectChatRow>();

  if (!row) throw new ApiError(500, "Failed to create chat");
  return c.json(toProjectChat(row), 201);
});

projects.patch("/api/chats/:chatId", async (c) => {
  // The Express version passed req.body straight into storage with no schema,
  // so a caller could rewrite a chat's projectId and move it between projects.
  const body = await parseBody(await c.req.json().catch(() => null), updateChatSchema);

  const row = await c.env.DB.prepare(
    "UPDATE project_chats SET title = ?, updated_at = ? WHERE id = ? AND user_id = ? RETURNING *",
  )
    .bind(body.title, now(), c.req.param("chatId"), c.get("userId"))
    .first<ProjectChatRow>();

  if (!row) throw notFound("Chat not found");
  return c.json(toProjectChat(row));
});

projects.delete("/api/chats/:chatId", async (c) => {
  const id = c.req.param("chatId"), userId = c.get("userId"), db = c.env.DB;
  if (!(await db.prepare("SELECT 1 FROM project_chats WHERE id = ? AND user_id = ?").bind(id, userId).first()))
    throw notFound("Chat not found");
  // Its messages go with it (ON DELETE CASCADE), and the images they made. The
  // project also keeps the start of its latest message, so that follows what is left.
  await withdraw(c.env, userId, { kind: "chat", id }, () => deleteWithOutputs(c.env, userId, { chat: id }, [
    db.prepare(
      `UPDATE projects SET last_message = (
         SELECT substr(content, 1, 200) FROM chat_messages
         WHERE project_id = projects.id AND chat_id <> ?1 AND role = 'user'
         ORDER BY created_at DESC LIMIT 1)
       WHERE user_id = ?2 AND id = (SELECT project_id FROM project_chats WHERE id = ?1 AND user_id = ?2)`,
    ).bind(id, userId),
    db.prepare("DELETE FROM project_chats WHERE id = ? AND user_id = ?").bind(id, userId),
  ]));
  return c.body(null, 204);
});

/* ---------------------------------------------------------------------------
 * Versions
 * ------------------------------------------------------------------------ */

const createVersionSchema = z
  .object({ description: z.string().min(1).max(1000) })
  .strict();

projects.get("/api/projects/:id/versions", async (c) => {
  const userId = c.get("userId");
  await ownedProject(c.env.DB, c.req.param("id"), userId);

  const { results } = await c.env.DB.prepare(
    "SELECT * FROM project_versions WHERE project_id = ? AND user_id = ? ORDER BY version ASC",
  )
    .bind(c.req.param("id"), userId)
    .all<ProjectVersionRow>();

  return c.json(results.map(toProjectVersion));
});

projects.post("/api/projects/:id/versions", async (c) => {
  const userId = c.get("userId");
  const project = await ownedProject(c.env.DB, c.req.param("id"), userId);
  const body = await parseBody(await c.req.json().catch(() => null), createVersionSchema);

  const version = await createVersion(c.env.DB, project.id, userId, body.description);
  return c.json(toProjectVersion(version), 201);
});

/**
 * Append a version record.
 *
 * The version number is derived inside the INSERT rather than by counting first
 * and incrementing in application code, so two concurrent iterations on the
 * same project can't both compute the same number. The unique index on
 * (project_id, version) is the backstop if they somehow do.
 */
export async function createVersion(
  db: D1Database,
  project: string,
  userId: string,
  description: string,
): Promise<ProjectVersionRow> {
  const row = await db
    .prepare(
      `INSERT INTO project_versions (id, project_id, user_id, version, model_version, description, timestamp)
       SELECT ?, ?, ?, COALESCE(MAX(version), 0) + 1, 'Scenographist v2.2', ?, ?
         FROM project_versions WHERE project_id = ?
       RETURNING *`,
    )
    .bind(versionId(), project, userId, description, now(), project)
    .first<ProjectVersionRow>();

  if (!row) throw new ApiError(500, "Failed to create version");
  return row;
}

export { ownedProject, parseBody };
export default projects;
