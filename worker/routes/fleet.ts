import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import { fleetAttemptLogSchema, fleetEnrollmentSchema, fleetHeartbeatSchema, fleetDigest, fleetLeaseKey, fleetFixtureCompletion, fleetProgressSchema, fleetRotationSchema, fleetSignedResultSchema } from "../../shared/fleet";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, requireLocalFleet, rotateFleetNode } from "../services/fleet/registry";
import { claimFixtureLease, renewFixtureLease, completeFixtureLease, fixtureQueueSummary } from "../services/fleet/leases";
import { storeAttemptLog } from "../services/fleet/attempt-log";
import { sweepHistory } from "../services/fleet/sweeps";
import { finishAttempt, readAssignment, readInput, recordProgress, requireLeaseOnlyJob, storeOutput } from "../services/fleet/transfer";
import { parseBody } from "./projects";

const routes = new Hono<AppEnv>();
const agent = "/api/fleet/v1";
routes.use(`${agent}/*`, async (c, next) => {
  requireLocalFleet(c.env);
  c.header("Cache-Control", "no-store");
  await next();
});
const smallBody = bodyLimit({ maxSize: 32 * 1024, onError: () => { throw new ApiError(413, "Fleet payload too large"); } });
// An output upload is bounded by its own assignment instead, in storeOutput.
routes.use(`${agent}/*`, (c, next) => c.req.method === "PUT" ? next() : smallBody(c, next));

routes.post(`${agent}/enroll`, async c => c.json(await enrollFleetNode(c.env,
  await parseBody(await c.req.json().catch(() => null), fleetEnrollmentSchema)), 201));
routes.post(`${agent}/rotate`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const { credentialDigest } = await parseBody(await c.req.json().catch(() => ({})), fleetRotationSchema);
  return c.json(await rotateFleetNode(c.env, node, Date.now(), credentialDigest));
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
  await requireLeaseOnlyJob(c.env, node, jobId, attemptId);
  return c.json(await completeFixtureLease(c.env, node, jobId, attemptId, resultSha256));
});
const attempt = `${agent}/attempts/:jobId/:attemptId` as const;
routes.get(attempt, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const { text, leaseExpiresAt } = await readAssignment(c.env, node, c.req.param("jobId"), c.req.param("attemptId"));
  return c.body(text, 200, { "Content-Type": "application/json", "X-Lease-Expires-At": leaseExpiresAt });
});
routes.get(`${attempt}/inputs/:name`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const object = await readInput(c.env, node, c.req.param("jobId"), c.req.param("attemptId"), c.req.param("name"));
  return c.body(object.body, 200, { "Content-Type": "application/octet-stream", "Content-Length": String(object.size) });
});
// Written out in full so the storage-write scan can tell this route from a write.
routes.put("/api/fleet/v1/attempts/:jobId/:attemptId/outputs/:name", async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const sha256 = fleetDigest.safeParse(c.req.header("X-Content-SHA256"));
  if (!sha256.success) throw new ApiError(422, "Upload needs its digest");
  await storeOutput(c.env, node, c.req.param("jobId"), c.req.param("attemptId"), c.req.param("name"),
    { body: c.req.raw.body, bytes: Number(c.req.header("Content-Length") ?? NaN), sha256: sha256.data });
  return c.body(null, 204);
});
routes.post(`${attempt}/progress`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  await recordProgress(c.env, node, c.req.param("jobId"), c.req.param("attemptId"),
    await parseBody(await c.req.json().catch(() => null), fleetProgressSchema));
  return c.body(null, 204);
});
routes.post(`${attempt}/log`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  await storeAttemptLog(c.env, node, c.req.param("jobId"), c.req.param("attemptId"),
    await parseBody(await c.req.json().catch(() => null), fleetAttemptLogSchema));
  return c.body(null, 204);
});
routes.post(`${attempt}/result`, async c => {
  const node = await authenticateFleetNode(c.env, c.req.header("Authorization"));
  const result = await parseBody(await c.req.json().catch(() => null), fleetSignedResultSchema);
  return c.json(await finishAttempt(c.env, node, c.req.param("jobId"), c.req.param("attemptId"), result));
});
routes.get("/api/admin/fleet", async c => {
  c.header("Cache-Control", "no-store");
  const now = Date.now();
  const [registry, queue, sweeps] = await Promise.all([fleetOverview(c.env, now), fixtureQueueSummary(c.env, now), sweepHistory(c.env)]);
  return c.json({ ...registry, queue, sweeps });
});
export default routes;
