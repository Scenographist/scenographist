/** Start a separate scene from a take. The take and the scene it belongs to are only read. */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { sceneFromTakeSchema } from "../../shared/scene-creation";
import { createSceneFromTake } from "../services/scene-creation";
import { ownedTake } from "../services/takes";
import { parseBody } from "./projects";

const sceneFromTake = new Hono<AppEnv>();

sceneFromTake.post("/api/takes/:id/scene", async (c) => {
  const userId = c.get("userId");
  // Before the body, so another account is told 404 whatever it sends.
  const take = await ownedTake(c.env, userId, c.req.param("id"));
  const input = await parseBody(await c.req.json().catch(() => null), sceneFromTakeSchema);
  return c.json(await createSceneFromTake(c.env, userId, take, input), 201);
});

export default sceneFromTake;
