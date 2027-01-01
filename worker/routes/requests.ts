/** POST /api/requests: what a written request asks for (#1213). It starts, prices and stores nothing. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { rateLimit } from "../middleware/rateLimit";
import { ownedScene } from "../services/scene";
import { readScene } from "../services/takes";
import { routeWrittenRequest } from "../services/requestRouter";
import { parseBody } from "./projects";

export const requestInput = z
  .object({
    text: z.string().trim().min(1).max(4000),
    sceneId: z.string().min(1).max(100).optional(),
    selection: z.array(z.string().min(1).max(100)).max(50).optional(),
    /** How many photos or sketches come with it. The files themselves stay with the route that uses them. */
    references: z.number().int().min(0).max(20).optional(),
    seed: z.number().int().min(0).max(0x7fffffff).optional(),
  })
  .strict();

const requests = new Hono<AppEnv>();
requests.post("/api/requests", rateLimit("RL_GENERATION"), async (c) => {
  const { sceneId, ...request } = await parseBody(await c.req.json().catch(() => null), requestInput);
  const userId = c.get("userId");
  if (sceneId) await ownedScene(c.env.DB, sceneId, userId);
  c.header("Cache-Control", "private, no-store");
  return c.json(await routeWrittenRequest(c.env, request, sceneId ? await readScene(c.env, userId, sceneId) : null));
});
export default requests;
