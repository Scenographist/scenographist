import { withdraw } from "../services/withdrawals";
import { currentSessionId } from "../auth/session";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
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
  MAX_SCENE_BYTES,
  validateScene,
  type Discipline,
  type Scene,
} from "../../shared/scene";
import { sceneRequest, writeScene, ownedScene } from "../services/scene";
import { ApiError, notFound } from "../lib/errors";
import { liveProject, liveScene } from "../db/deleted";
import { createTake, readScene } from "../services/takes";
import { SCENE_HAS_BRIEF_HEADER, sceneCreationSchema } from "../../shared/scene-creation";
import { createFreeScene, creationOutcome, sceneBrief } from "../services/scene-creation";
import { NATIVE_COMPOSITION_KEY, nativeCompositionSchema, nativeRegenerationDiff } from "../../shared/native/composition";

const nativePreviewSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  composition: nativeCompositionSchema,
}).strict();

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
  // Checked again in the insert: a project deleted meanwhile must not gain a live scene.
  const added = await env.DB.prepare(
    `INSERT INTO scenes(id,user_id,project_id,title,discipline,bounds,graph,revision,created_at,updated_at)
     SELECT ?,?,p.id,?,?,?,?,0,?,? FROM projects p WHERE p.id=? AND ${liveProject("p.id")}`,
  )
    .bind(
      scene.id,
      userId,
      scene.title,
      scene.discipline,
      JSON.stringify(scene.bounds),
      JSON.stringify(scene),
      time,
      time,
      projectId,
    )
    .run();
  if (!added.meta.changes) throw notFound("Project not found");
  return scene;
}
/** Every new scene starts with Take 1 (#10). The project page and the connector tool (#1287) call this. */
export async function createSceneWithTake(env: Env, userId: string, projectId: string, input: z.infer<typeof createSceneSchema>) {
  const scene = await createScene(env, userId, projectId, input);
  await createTake(env, userId, scene.id, {});
  return toScene((await env.DB.prepare("SELECT * FROM scenes WHERE id=?").bind(scene.id).first<SceneRow>())!);
}
const scenes = new Hono<AppEnv>();
scenes.post("/api/scenes/create", async c => {
  const input = await parseBody(await c.req.json().catch(() => null), sceneCreationSchema);
  return c.json(await createFreeScene(c.env, c.get("userId"), input), 201);
});
// #543: a page that lost the reply asks whether its request committed.
scenes.get("/api/scene-creations/:id", async c => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await creationOutcome(c.env, c.get("userId"), c.req.param("id")));
});
scenes.get("/api/scenes/:id/brief", async c => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await sceneBrief(c.env, c.get("userId"), c.req.param("id")));
});
scenes.get("/api/projects/:id/scenes", async (c) => {
  await ownedProject(c.env.DB, c.req.param("id"), c.get("userId"));
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM scenes WHERE project_id=? AND user_id=? AND ${liveScene("scenes.id")} ORDER BY updated_at DESC`,
  )
    .bind(c.req.param("id"), c.get("userId"))
    .all<SceneRow>();
  return c.json(results.map(toScene));
});
scenes.post("/api/projects/:id/scenes", async (c) => {
  const input = await parseBody(await c.req.json().catch(() => null), createSceneSchema);
  return c.json(await createSceneWithTake(c.env, c.get("userId"), c.req.param("id"), input), 201);
});
scenes.get("/api/scenes/:id", async (c) => {
  const user = c.get("userId"), id = c.req.param("id");
  const [response, { brief }] = await Promise.all([
    sceneRequest(c.env, user, id, "/snapshot"),
    // Only a hint: the scene opens even if this read fails.
    sceneBrief(c.env, user, id).catch((e) => {
      if (!(e instanceof ApiError)) console.error("Scene brief lookup failed", e);
      return { brief: null };
    }),
  ]);
  // Only that there is one; the text is read when the person opens it (#362).
  if (brief) response.headers.set(SCENE_HAS_BRIEF_HEADER, "1");
  return response;
});
scenes.post("/api/scenes/:id/native-composition/preview", bodyLimit({ maxSize: MAX_SCENE_BYTES }), async c => {
  const scene = await readScene(c.env, c.get("userId"), c.req.param("id"));
  const { baseRevision, composition } = await parseBody(await c.req.json().catch(() => null), nativePreviewSchema);
  if (baseRevision !== scene.revision) {
    throw new ApiError(409, "Scene revision changed; reload and preview again", { revision: scene.revision });
  }
  const saved = nativeCompositionSchema.safeParse(scene.settings[NATIVE_COMPOSITION_KEY]);
  if (!saved.success) throw new ApiError(409, "The scene has no readable saved native composition");
  if (saved.data.id !== composition.id || saved.data.revision + 1 !== composition.revision) {
    throw new ApiError(409, "Native composition changed; reload and preview again", { compositionRevision: saved.data.revision });
  }
  let diff: ReturnType<typeof nativeRegenerationDiff>;
  try {
    diff = nativeRegenerationDiff(saved.data, composition, saved.data.revision);
  } catch (error) {
    throw new ApiError(422, error instanceof Error ? error.message : "Invalid native composition");
  }
  const violations = validateScene({
    ...scene,
    revision: scene.revision + 1,
    settings: { ...scene.settings, [NATIVE_COMPOSITION_KEY]: composition },
  });
  if (violations.length) throw new ApiError(422, "Proposed native composition violates scene rules", violations);
  c.header("Cache-Control", "private, no-store");
  return c.json({ baseRevision, compositionRevision: saved.data.revision, diff });
});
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
  return sceneRequest(c.env, c.get("userId"), c.req.param("id"), "/live", "GET", undefined, "drawn", "client", "owner", undefined,
    (await currentSessionId(c)) ?? undefined);
});
scenes.delete("/api/scenes/:id", async (c) => {
  const userId = c.get("userId"), id = c.req.param("id");
  const scene = await ownedScene(c.env.DB, id, userId);
  return withdraw(c.env, userId, { kind: "scene", id, projectId: scene.project_id }, () =>
    sceneRequest(c.env, userId, id, "/delete", "DELETE"));
});
scenes.put("/api/scenes/:id", async c => {
 const body=await parseBody(await c.req.json().catch(()=>null),sceneReplacementSchema);
 return sceneRequest(c.env,c.get("userId"),c.req.param("id"),"/replace","PUT",body);
});
export default scenes;
