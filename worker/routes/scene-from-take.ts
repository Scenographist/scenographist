/** Start a separate scene from a take. The take and the scene it belongs to are only read. */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { sceneFromTakeSchema } from "../../shared/scene-creation";
import { createSceneFromTake, repeatedSceneFromTake } from "../services/scene-creation";
import { ownedTake } from "../services/takes";
import { parseBody } from "./projects";

const sceneFromTake = new Hono<AppEnv>();

sceneFromTake.post("/api/takes/:id/scene", async (c) => {
  const userId = c.get("userId");
  const takeId = c.req.param("id");
  const body: unknown = await c.req.json().catch(() => null);
  // A repeat is answered from the caller's own receipt, even if the take's scene is deleted since.
  const sent = sceneFromTakeSchema.safeParse(body);
  const made = sent.success ? await repeatedSceneFromTake(c.env, userId, takeId, sent.data) : null;
  if (made) return c.json(made, 201);
  // Before the body is judged, so another account is told 404 whatever it sends.
  const take = await ownedTake(c.env, userId, takeId);
  const input = await parseBody(body, sceneFromTakeSchema);
  return c.json(await createSceneFromTake(c.env, userId, take, input), 201);
});

export default sceneFromTake;
