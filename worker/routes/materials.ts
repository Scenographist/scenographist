/**
 * #23: palette actions that need the server to compute a batch. Every other
 * palette and part action (create, rename or delete a material, lock toggle,
 * hide a part, delete a part) is an ordinary batch on POST /api/scenes/:id/ops.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { sceneRequest, writeScene } from "../services/scene";
import { initPaletteOps, replaceMaterialOps } from "../services/materials";
import { materialUsage, sceneContent, SceneValidationError, type Scene } from "../../shared/scene";
import { cataloguePlan } from '../services/catalogue';
import { ApiError } from "../lib/errors";

const initSchema = z
  .object({ baseRevision: z.number().int().nonnegative() })
  .strict();
const replaceSchema = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    from: z.string().min(1).max(2000),
    to: z.string().min(1).max(2000).nullable(),
    /** Return the number of surfaces that would change; write nothing. */
    dryRun: z.boolean().optional(),
  })
  .strict();

async function snapshot(env: Env, userId: string, id: string) {
  const res = await sceneRequest(env, userId, id, "/snapshot");
  if (!res.ok) throw new ApiError(404, "Scene not found");
  return (await res.json()) as Scene;
}

const routes = new Hono<AppEnv>();

routes.get("/api/scenes/:id/materials", async (c) => {
  const scene = await snapshot(c.env, c.get("userId"), c.req.param("id"));
  return c.json(
    [...materialUsage(scene)].map(([material, use]) => ({
      material,
      count: use.count,
      surfaces: use.surfaces,
    })),
  );
});

routes.post("/api/scenes/:id/materials/init", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), initSchema);
  const userId = c.get("userId"),
    id = c.req.param("id");
  const scene = await snapshot(c.env, userId, id);
  let ops;
  try {
    ops = initPaletteOps(scene);
  } catch (e) {
    throw new ApiError(409, (e as Error).message);
  }
  return writeScene(
    c.env,
    userId,
    id,
    { baseRevision: body.baseRevision, ops },
    "materials:init",
    "drawn",
  );
});

routes.post("/api/scenes/:id/materials/replace", async (c) => {
  const body = await parseBody(
    await c.req.json().catch(() => null),
    replaceSchema,
  );
  const userId = c.get("userId"),
    id = c.req.param("id");
  const scene = await snapshot(c.env, userId, id);
  if (scene.revision !== body.baseRevision) throw new ApiError(409, 'Scene changed; refresh the replacement preview', {revision:scene.revision});
  let plan;
  try { plan = replaceMaterialOps(scene, body.from, body.to); }
  catch (error) {
    if (error instanceof SceneValidationError) throw new ApiError(422, error.message, error.violations);
    throw error;
  }
  const { ops, ...preview } = plan;
  const {changed} = preview;
  if (body.dryRun) return c.json(preview);
  if (!changed) throw new ApiError(400, "No surface uses that material");
  const res = await writeScene(
    c.env,
    userId,
    id,
    { baseRevision: body.baseRevision, ops },
    "materials:replace",
    "drawn",
  );
  if (!res.ok) return res;
  return c.json({ scene: await res.json(), changed });
});


const catalogueSchema=z.object({baseRevision:z.number().int().nonnegative(),objectIds:z.array(z.string().min(1).max(100)).min(1).max(500),itemId:z.string().min(1).max(100),overrideFinish:z.boolean().default(false),dryRun:z.boolean().default(false)}).strict();
routes.post('/api/scenes/:id/catalogue/replace',async c=>{
  const body=await parseBody(await c.req.json().catch(()=>null),catalogueSchema), userId=c.get('userId'), id=c.req.param('id');
  const scene=await snapshot(c.env,userId,id);
  if(scene.revision!==body.baseRevision) throw new ApiError(409,'Scene changed; refresh the catalogue preview',{revision:scene.revision});
  let plan;
  try {plan=cataloguePlan(scene,body.objectIds,body.itemId,body.overrideFinish);}
  catch(error) {if(error instanceof SceneValidationError) throw new ApiError(422,error.message,error.violations); throw error;}
  const {next,...preview}=plan;
  if(body.dryRun) return c.json(preview);
  if(!plan.changed) throw new ApiError(400,'No unlocked schedule objects can change');
  if(plan.violations.length) throw new ApiError(422,'Catalogue replacement violates scene rules',plan.violations);
  const response=await sceneRequest(c.env,userId,id,'/replace','PUT',{baseRevision:body.baseRevision,...sceneContent(next)},'drawn','catalogue:replace');
  if(!response.ok) return response;
  return c.json({scene:await response.json(),changed:plan.changed});
});

export default routes;
