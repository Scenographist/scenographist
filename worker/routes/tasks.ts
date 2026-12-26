import { withdraw } from "../services/withdrawals";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { toTask, toSprint, type TaskRow, type SprintRow } from "../db/rows";
import { badRequest, notFound, ApiError } from "../lib/errors";
import { liveProject } from "../db/deleted";
import { taskId, now } from "../lib/ids";
import { parseBody } from "./projects";

const tasks = new Hono<AppEnv>();

/** A task outlives its project, so it stays listed and only its link to a deleted project is withheld. */
const PROJECT_LIVE = `${liveProject("tasks.project_id")} AS project_live`;

const createTaskSchema = z
  .object({
    title: z.string().min(1, "Title is required").max(200),
    description: z.string().max(5000).default(""),
    status: z.enum(["backlog", "todo", "in-progress", "review", "done"]).default("backlog"),
    priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
    projectId: z.string().max(100).optional(),
    sprintId: z.string().max(100).optional(),
    assignee: z.string().max(200).optional(),
    dueDate: z.string().max(50).optional(),
    tags: z.array(z.string().max(50)).max(20).default([]),
    storyPoints: z.number().int().min(0).max(1000).optional(),
  })
  .strict();

/** Every field optional, but no unknown keys — see the note in projects.ts. */
const updateTaskSchema = createTaskSchema.partial();

/**
 * A task may reference a project and a sprint. Both must belong to the caller,
 * otherwise a task could be used to probe for the existence of other users'
 * projects or to attach itself to them.
 */
async function assertOwnedReferences(
  db: D1Database,
  userId: string,
  refs: { projectId?: string; sprintId?: string },
): Promise<void> {
  if (refs.projectId) {
    const row = await db
      .prepare(`SELECT id FROM projects WHERE id = ? AND user_id = ? AND ${liveProject("projects.id")}`)
      .bind(refs.projectId, userId)
      .first();
    if (!row) throw badRequest("Unknown project");
  }
  if (refs.sprintId) {
    const row = await db
      .prepare("SELECT id FROM sprints WHERE id = ? AND user_id = ?")
      .bind(refs.sprintId, userId)
      .first();
    if (!row) throw badRequest("Unknown sprint");
  }
}

tasks.get("/api/tasks", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT *, ${PROJECT_LIVE} FROM tasks WHERE user_id = ? ORDER BY updated_at DESC`,
  )
    .bind(c.get("userId"))
    .all<TaskRow>();
  return c.json(results.map(toTask));
});

tasks.get("/api/tasks/:id", async (c) => {
  const row = await c.env.DB.prepare(`SELECT *, ${PROJECT_LIVE} FROM tasks WHERE id = ? AND user_id = ?`)
    .bind(c.req.param("id"), c.get("userId"))
    .first<TaskRow>();
  if (!row) throw notFound("Task not found");
  return c.json(toTask(row));
});

tasks.post("/api/tasks", async (c) => {
  const userId = c.get("userId");
  const body = await parseBody(await c.req.json().catch(() => null), createTaskSchema);
  await assertOwnedReferences(c.env.DB, userId, body);

  const timestamp = now();
  const row = await c.env.DB.prepare(
    `INSERT INTO tasks (id, user_id, project_id, sprint_id, title, description, status,
                        priority, assignee, due_date, tags, story_points, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     RETURNING *`,
  )
    .bind(
      taskId(),
      userId,
      body.projectId ?? null,
      body.sprintId ?? null,
      body.title,
      body.description,
      body.status,
      body.priority,
      body.assignee ?? null,
      body.dueDate ?? null,
      JSON.stringify(body.tags),
      body.storyPoints ?? null,
      timestamp,
      timestamp,
    )
    .first<TaskRow>();

  if (!row) throw new ApiError(500, "Failed to create task");
  return c.json(toTask(row), 201);
});

tasks.patch("/api/tasks/:id", async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id");

  const existing = await c.env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first();
  if (!existing) throw notFound("Task not found");

  const body = await parseBody(await c.req.json().catch(() => null), updateTaskSchema);
  await assertOwnedReferences(c.env.DB, userId, body);

  const columns: Record<string, unknown> = {
    title: body.title,
    description: body.description,
    status: body.status,
    priority: body.priority,
    project_id: body.projectId,
    sprint_id: body.sprintId,
    assignee: body.assignee,
    due_date: body.dueDate,
    tags: body.tags ? JSON.stringify(body.tags) : undefined,
    story_points: body.storyPoints,
  };

  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [column, value] of Object.entries(columns)) {
    if (value !== undefined) {
      sets.push(`${column} = ?`);
      values.push(value);
    }
  }

  if (sets.length === 0) throw badRequest("No updatable fields supplied");

  sets.push("updated_at = ?");
  values.push(now(), id, userId);

  const row = await c.env.DB.prepare(
    `UPDATE tasks SET ${sets.join(", ")} WHERE id = ? AND user_id = ? RETURNING *, ${PROJECT_LIVE}`,
  )
    .bind(...values)
    .first<TaskRow>();

  if (!row) throw notFound("Task not found");
  return c.json(toTask(row));
});

// The Scrum backlog adds an unassigned task to the owner's active sprint.
// Keep the checks in the write so a stale board cannot replace an assignment.
tasks.put("/api/tasks/:id/active-sprint", async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id");
  const { sprintId } = await parseBody(await c.req.json().catch(() => null),
    z.object({ sprintId: z.string().min(1).max(100) }).strict());
  const row = await c.env.DB.prepare(`
    UPDATE tasks SET updated_at = CASE WHEN sprint_id IS NULL THEN ? ELSE updated_at END, sprint_id = ?
    WHERE id = ? AND user_id = ? AND (sprint_id IS NULL OR sprint_id = ?)
      AND EXISTS (SELECT 1 FROM sprints WHERE id = ? AND user_id = ? AND status = 'active')
    RETURNING *, ${PROJECT_LIVE}
  `).bind(now(), sprintId, id, userId, sprintId, sprintId, userId).first<TaskRow>();
  if (row) return c.json(toTask(row));

  const task = await c.env.DB.prepare("SELECT id FROM tasks WHERE id = ? AND user_id = ?")
    .bind(id, userId).first();
  if (!task) throw notFound("Task not found");
  throw new ApiError(409, "The sprint is unavailable or this task is already assigned to another sprint.");
});

tasks.delete("/api/tasks/:id", async (c) => {
  const userId = c.get("userId"), id = c.req.param("id");
  if (!(await c.env.DB.prepare("SELECT 1 FROM tasks WHERE id = ? AND user_id = ?").bind(id, userId).first()))
    throw notFound("Task not found");
  await withdraw(c.env, userId, { kind: "task", id }, () =>
    c.env.DB.prepare("DELETE FROM tasks WHERE id = ? AND user_id = ?").bind(id, userId).run());
  return c.body(null, 204);
});

/* ---------------------------------------------------------------------------
 * Sprints
 * ------------------------------------------------------------------------ */

tasks.get("/api/sprints", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM sprints WHERE user_id = ? ORDER BY start_date ASC",
  )
    .bind(c.get("userId"))
    .all<SprintRow>();
  return c.json(results.map(toSprint));
});

tasks.get("/api/sprints/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM sprints WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), c.get("userId"))
    .first<SprintRow>();
  if (!row) throw notFound("Sprint not found");
  return c.json(toSprint(row));
});

export default tasks;
