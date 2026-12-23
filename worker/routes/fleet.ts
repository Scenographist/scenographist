import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import { fleetEnrollmentSchema, fleetHeartbeatSchema, fleetLeaseKey, fleetFixtureCompletion } from "../../shared/fleet";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, requireLocalFleet, rotateFleetNode } from "../services/fleet/registry";
import { claimFixtureLease, renewFixtureLease, completeFixtureLease, fixtureQueueSummary } from "../services/fleet/leases";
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
routes.post(`${agent}/claim`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const assignment = await claimFixtureLease(c.env, node);
  return assignment ? c.json(assignment) : c.body(null, 204);
});
routes.post(`${agent}/renew`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const { jobId, attemptId } = await parseBody(await c.req.json().catch(() => null), fleetLeaseKey);
  return c.json(await renewFixtureLease(c.env, node, jobId, attemptId));
});
routes.post(`${agent}/complete`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const { jobId, attemptId, resultSha256 } = await parseBody(await c.req.json().catch(() => null), fleetFixtureCompletion);
  return c.json(await completeFixtureLease(c.env, node, jobId, attemptId, resultSha256));
});
routes.get("/api/admin/fleet", async c => {
  c.header("Cache-Control", "no-store");
  const now = Date.now();
  const [registry, queue] = await Promise.all([fleetOverview(c.env, now), fixtureQueueSummary(c.env, now)]);
  return c.json({ ...registry, queue });
});
export default routes;
