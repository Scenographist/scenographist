import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { parseBody, ownedProject } from "./projects";
import { sceneId, now } from "../lib/ids";
import { toScene, type SceneRow } from "../db/rows";
import {
  boundsSchema,
  disciplineSchema,
  batchSchema,
  objectInputSchema,
  settingsSchema,
  sceneReplacementSchema,
  validateScene,
  type Discipline,
  type Scene,
} from "../../shared/scene";
import { sceneRequest, writeScene } from "../services/scene";
import { ApiError } from "../lib/errors";
import { createTake } from "../services/takes";
import { sceneCreationSchema } from "../../shared/scene-creation";
import { createFreeScene } from "../services/scene-creation";

export const createSceneSchema = z
  .object({
    title: z.string().min(1).max(200).default("Untitled scene"),
    discipline: disciplineSchema.optional(),
    bounds: boundsSchema.optional(),
  })
  .strict();
const categoryDiscipline: Record<string, Discipline> = {
  "stage-design": "stage",
  "set-design": "stage",
  "film-scenography": "film",
  "architecture-concept": "architecture",
  "interior-design": "interior",
};
export async function createScene(
  env: Env,
  userId: string,
  projectId: string,
  input: z.infer<typeof createSceneSchema>,
) {
  const project = await ownedProject(env.DB, projectId, userId);
  const spatial = JSON.parse(project.spatial_constraints ?? "{}");
  const fallback = boundsSchema.safeParse({
    width: spatial.width,
    depth: spatial.depth,
    height: spatial.height,
  });
  const scene: Scene = {
    id: sceneId(),
    projectId,
    title: input.title,
    discipline: input.discipline ?? categoryDiscipline[project.category],
    bounds:
      input.bounds ??
      (fallback.success ? fallback.data : { width: 24, depth: 18, height: 12 }),
    objects: [],
    settings: {},
    revision: 0,
  };
  const time = now();
  await env.DB.prepare(
    "INSERT INTO scenes(id,user_id,project_id,title,discipline,bounds,graph,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,0,?,?)",
  )
    .bind(
      scene.id,
      userId,
      projectId,
      scene.title,
      scene.discipline,
      JSON.stringify(scene.bounds),
      JSON.stringify(scene),
      time,
      time,
    )
    .run();
  return scene;
}
const scenes = new Hono<AppEnv>();
scenes.post("/api/scenes/create", async c => {
  const input = await parseBody(await c.req.json().catch(() => null), sceneCreationSchema);
  return c.json(await createFreeScene(c.env, c.get("userId"), input), 201);
});
scenes.get("/api/projects/:id/scenes", async (c) => {
  await ownedProject(c.env.DB, c.req.param("id"), c.get("userId"));
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM scenes WHERE project_id=? AND user_id=? ORDER BY updated_at DESC",
  )
    .bind(c.req.param("id"), c.get("userId"))
    .all<SceneRow>();
  return c.json(results.map(toScene));
});
scenes.post("/api/projects/:id/scenes", async (c) => {
  const scene = await createScene(
    c.env,
    c.get("userId"),
    c.req.param("id"),
    await parseBody(await c.req.json().catch(() => null), createSceneSchema),
  );
  // Every new scene starts with Take 1 (#10).
  await createTake(c.env, c.get("userId"), scene.id, {});
  return c.json(
    toScene(
      (await c.env.DB.prepare("SELECT * FROM scenes WHERE id=?").bind(scene.id).first<SceneRow>())!,
    ),
    201,
  );
});
scenes.get("/api/scenes/:id", (c) =>
  sceneRequest(c.env, c.get("userId"), c.req.param("id"), "/snapshot"),
);
scenes.post("/api/scenes/:id/ops", async (c) =>
  writeScene(
    c.env,
    c.get("userId"),
    c.req.param("id"),
    await parseBody(await c.req.json().catch(() => null), batchSchema),
    "http",
    "drawn",
  ),
);
scenes.get("/api/scenes/:id/ops", (c) =>
  sceneRequest(
    c.env,
    c.get("userId"),
    c.req.param("id"),
    `/log?${new URL(c.req.url).searchParams}`,
  ),
);
scenes.get("/api/scenes/:id/live", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket")
    return c.json({ error: "WebSocket upgrade required" }, 426);
  // An explicit cross-site Origin may not use a signed-in browser's session.
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin)
    return c.json({ error: "Origin not allowed" }, 403);
  return sceneRequest(c.env, c.get("userId"), c.req.param("id"), "/live");
});
scenes.delete("/api/scenes/:id", (c) =>
  sceneRequest(c.env, c.get("userId"), c.req.param("id"), "/delete", "DELETE"),
);
scenes.put("/api/scenes/:id", async c => {
 const body=await parseBody(await c.req.json().catch(()=>null),sceneReplacementSchema);
 return sceneRequest(c.env,c.get("userId"),c.req.param("id"),"/replace","PUT",body);
});
export default scenes;
