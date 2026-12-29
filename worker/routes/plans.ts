/** Stored plans (#1214): save one for a written request, read where it stands, give missing values. Nothing here starts or prices a step. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { rateLimit } from "../middleware/rateLimit";
import { ownedScene } from "../services/scene";
import { readScene } from "../services/takes";
import { routeWrittenRequest } from "../services/requestRouter";
import { followScene, listPlans, planForRequest, readPlan, savePlan, supplyValues } from "../services/plans";
import { parseBody } from "./projects";
import { requestInput } from "./requests";

const saveInput = requestInput.extend({
  /** Chosen by the caller. Sending it again gives the same plan and makes no second one. */
  requestId: z.string().uuid(),
  origin: z.object({ kind: z.enum(["message", "command", "studio"]), id: z.string().regex(/^[\w-]{1,100}$/) }).strict().optional(),
}).strict();
const version = z.number().int().positive();
const valuesInput = z.object({ version, values: z.record(z.string().regex(/^[a-z-]{1,40}$/), z.union([z.string().max(2000), z.number().finite()])).refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 20, "Name 1 to 20 values") }).strict();
const sceneInput = z.object({ version, revision: z.number().int().nonnegative() }).strict();

const plans = new Hono<AppEnv>();
plans.use("/api/plans", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
plans.use("/api/plans/*", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });

plans.post("/api/plans", rateLimit("RL_GENERATION"), async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), saveInput);
  const { requestId, origin, sceneId, ...request } = body, userId = c.get("userId");
  const before = await planForRequest(c.env, userId, requestId, body);
  if (before) return c.json({ result: null, plan: before });
  const owned = sceneId ? await ownedScene(c.env.DB, sceneId, userId) : null;
  // The plan is worked out here. One that a caller sends is never stored.
  const result = await routeWrittenRequest(c.env, request, sceneId ? await readScene(c.env, userId, sceneId) : null);
  const plan = "plan" in result ? result.plan : null;
  if (!plan) return c.json({ result, plan: null });
  const saved = await savePlan(c.env, userId, { requestId, request: body, plan, projectId: owned?.project_id ?? null, origin: origin ?? null });
  return c.json({ result, plan: saved.record }, saved.created ? 201 : 200);
});
plans.get("/api/plans/:id", async (c) => c.json(await readPlan(c.env, c.get("userId"), c.req.param("id"))));
plans.get("/api/scenes/:id/plans", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json({ plans: await listPlans(c.env, c.get("userId"), c.req.param("id")) });
});
plans.patch("/api/plans/:id/steps/:step", rateLimit("RL_GENERATION"), async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), valuesInput);
  return c.json(await supplyValues(c.env, c.get("userId"), c.req.param("id"), body.version, c.req.param("step"), body.values));
});
plans.post("/api/plans/:id/scene", rateLimit("RL_GENERATION"), async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), sceneInput);
  return c.json(await followScene(c.env, c.get("userId"), c.req.param("id"), body.version, body.revision));
});
export default plans;
