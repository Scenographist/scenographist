import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import { fleetEnrollmentSchema, fleetHeartbeatSchema } from "../../shared/fleet";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, requireLocalFleet, rotateFleetNode } from "../services/fleet/registry";
import { parseBody } from "./projects";

const routes = new Hono<AppEnv>();
const agent = "/api/fleet/v1";
routes.use(`${agent}/*`, async (c, next) => {
  requireLocalFleet(c.env);
  c.header("Cache-Control", "no-store");
  await next();
});
routes.use(`${agent}/*`, bodyLimit({ maxSize: 32 * 1024, onError: () => { throw new ApiError(413, "Fleet payload too large"); } }));

routes.post(`${agent}/enroll`, async c => c.json(await enrollFleetNode(c.env,
  await parseBody(await c.req.json().catch(() => null), fleetEnrollmentSchema)), 201));
routes.post(`${agent}/rotate`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  return c.json(await rotateFleetNode(c.env, node));
});
routes.post(`${agent}/heartbeat`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  await heartbeatFleetNode(c.env, node, await parseBody(await c.req.json().catch(() => null), fleetHeartbeatSchema));
  return c.body(null, 204);
});
routes.get("/api/admin/fleet", async c => {
  c.header("Cache-Control", "no-store");
  return c.json(await fleetOverview(c.env));
});
export default routes;
