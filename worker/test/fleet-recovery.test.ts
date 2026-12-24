/** Charges for a lost attempt, reads after a bundle is withdrawn, renewal of a node credential, and which node is to blame, on local D1. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { generateToken, hashToken } from "../auth/session";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, rotateFleetNode, type FleetIdentity } from "../services/fleet/registry";
import { cancelFixtureJob, claimFixtureLease } from "../services/fleet/leases";
import { runFleetOperation } from "../services/fleet/operations";
import { attemptLogKey, fillAttemptLogs, storeAttemptLog, traceRequest } from "../services/fleet/attempt-log";
import { admitRenderJob, finishAttempt, readAssignment, readInput, storeOutput } from "../services/fleet/transfer";
import { fleetAttemptLogSchema, fleetRecipeDigest, sha256Hex, type FleetAssignment } from "../../shared/fleet";

const at = Date.now(), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const runtime = "a".repeat(64), bytes = new TextEncoder().encode("{}");

async function rig(now = at) {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?)").bind(await hashToken(code), now + MINUTE).run();
  const { credential } = await enrollFleetNode(env, { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256: runtime }, now);
  const node = await authenticateFleetNode(env, `Bearer ${credential}`, now);
  await beat(node, now);
  return { node, credential };
}
let sequence = 0;
const beat = async (node: FleetIdentity, now: number) => heartbeatFleetNode(env, node, { sequence: ++sequence, agentBuild: "test",
  slots: [{ id: "slot-0", deviceId: "cpu", deviceClass: "cpu", vramBytes: 0, runtimeDigests: [runtime], recipeDigests: [await fleetRecipeDigest({ id: "fixture.copy", version: "1" }, runtime)] }] }, now);
async function admit(id: string, now = at, maxAttempts = 2) {
  const assignment: FleetAssignment = {
    schema: "scenographist.fleet-assignment/v1", device: "cpu", recipe: { id: "fixture.copy", version: "1" }, params: {},
    inputs: [{ name: "source", kind: "scene-package", bytes: bytes.length, sha256: await sha256Hex(bytes) }],
    outputs: [{ name: "copy", maxBytes: 64, mediaType: "application/json" }], limits: { wallClockMs: MINUTE, scratchBytes: 1024, inputBytes: 1024 } };
  await admitRenderJob(env, "tenant-a", { id, pool: "local", requestId: `request-${id}`, runtimeSha256: runtime, minimumVram: 0, maxAttempts, assignment, files: { source: bytes } }, now);
}
const charged = () => env.DB.prepare("SELECT sum(finished_ms-started_ms) AS ms FROM fleet_fixture_attempts").first<number>("ms");
const fail = async (node: FleetIdentity, now: number) => {
  const lease = (await claimFixtureLease(env, node, now))!;
  await finishAttempt(env, node, lease.jobId, lease.attemptId, { status: "failed", outputs: [], failure: "recipe" }, now + 1);
  return lease.jobId;
};

beforeEach(async () => {
  sequence = 0;
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools", "fleet_releases"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved')").bind(runtime),
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',5,?)").bind(2 * HOUR),
  ]);
});

it("charges a lost attempt up to the end of its lease, however late anyone notices", async () => {
  const { node } = await rig();
  await admit("reclaimed");
  await claimFixtureLease(env, node, at);
  const later = at + 3 * HOUR;
  await beat(node, later);
  await claimFixtureLease(env, node, later);
  expect(await env.DB.prepare("SELECT finished_ms-started_ms AS ms FROM fleet_fixture_attempts WHERE number=1").first("ms")).toBe(30_000);
  await cancelFixtureJob(env, "tenant-a", "reclaimed", later + 2 * HOUR);
  expect(await charged()).toBe(60_000);
  await expect(admit("next", later + 2 * HOUR)).resolves.toBeUndefined();
});

it("stops a withdrawn bundle from reading and writing at once", async () => {
  const { node } = await rig();
  await admit("one");
  const { jobId, attemptId } = (await claimFixtureLease(env, node, at))!;
  await expect(readInput(env, node, jobId, attemptId, "source", at + 1)).resolves.toBeTruthy();
  await runFleetOperation(env, "operator", { operationId: `op-${crypto.randomUUID()}`, action: "release.withdraw", target: runtime, reason: "Fixture drill" }, at + 1);
  await expect(readInput(env, node, jobId, attemptId, "source", at + 2)).rejects.toMatchObject({ status: 409 });
  await expect(readAssignment(env, node, jobId, attemptId, at + 2)).rejects.toMatchObject({ status: 409 });
  await expect(storeOutput(env, node, jobId, attemptId, "copy", { body: new Response(bytes).body, bytes: bytes.length, sha256: await sha256Hex(bytes) }, () => at + 2)).rejects.toMatchObject({ status: 409 });
});

it("does not blame a node for jobs that fail on other nodes too", async () => {
  const { node: first } = await rig(), { node: second } = await rig();
  const failing = async (id: string) => (await fleetOverview(env, at + 10)).nodes.find(n => n.id === id)!.failing;
  for (const id of ["one", "two", "three"]) await admit(id, at, 4);
  // Each job is tried on the first node, then again, on the second.
  const failed: string[] = [];
  for (let i = 0; i < 3; i++) {
    failed.push(await fail(first, at + i));
    await env.DB.prepare("UPDATE fleet_fixture_jobs SET not_before_ms=? WHERE id=?").bind(at + 100_000, failed[i]).run();
  }
  expect(new Set(failed).size).toBe(3);
  expect(await failing(first.id)).toBe(true);
  await env.DB.prepare("UPDATE fleet_fixture_jobs SET not_before_ms=0").run();
  for (let i = 0; i < 3; i++) {
    const id = await fail(second, at + 10 + i);
    await env.DB.prepare("UPDATE fleet_fixture_jobs SET not_before_ms=? WHERE id=?").bind(at + 100_000, id).run();
  }
  expect(await failing(first.id)).toBe(false);
  expect(await failing(second.id)).toBe(false);
});

it("renews a credential the node chose, and repeats the answer when the reply was lost", async () => {
  const { node, credential } = await rig(), next = generateToken(), digest = await hashToken(next);
  const renewed = await rotateFleetNode(env, node, at + HOUR, digest);
  expect(renewed).toMatchObject({ nodeId: node.id, credentialExpiresAt: new Date(at + HOUR + DAY).toISOString() });
  expect(JSON.stringify(renewed)).not.toContain(digest);
  await expect(authenticateFleetNode(env, `Bearer ${credential}`, at + HOUR)).rejects.toMatchObject({ status: 401 });
  // The node never saw that reply. It asks again with the credential it chose.
  const again = await authenticateFleetNode(env, `Bearer ${next}`, at + HOUR);
  await expect(rotateFleetNode(env, again, at + HOUR + 1, digest)).resolves.toMatchObject({ nodeId: node.id });
  await expect(authenticateFleetNode(env, `Bearer ${next}`, at + DAY)).resolves.toMatchObject({ id: node.id });
});

it("keeps one log for every ended attempt, found from the request ID alone", async () => {
  const { node: first } = await rig(), { node: second } = await rig();
  await admit("logged", at, 3);
  const log = { entries: [{ atMs: at, event: "step" as const, step: "running" as const }], peak: { memoryBytes: 1, processes: 1, cpuMs: 1 } };
  const one = (await claimFixtureLease(env, first, at))!;
  await expect(storeAttemptLog(env, second, one.jobId, one.attemptId, log, at)).rejects.toMatchObject({ status: 409 });
  await storeAttemptLog(env, first, one.jobId, one.attemptId, log, at);
  // A repeat, or a different log for the same attempt, leaves the first in place.
  await storeAttemptLog(env, first, one.jobId, one.attemptId, { entries: [] }, at);
  await finishAttempt(env, first, one.jobId, one.attemptId, { status: "failed", outputs: [], failure: "recipe" }, at + 1);
  await expect(storeAttemptLog(env, first, one.jobId, one.attemptId, log, at + 2)).rejects.toMatchObject({ status: 409 });
  // The next node is revoked while it works and sends nothing.
  const two = (await claimFixtureLease(env, second, at + 2))!;
  await runFleetOperation(env, "operator", { operationId: `op-${crypto.randomUUID()}`, action: "node.revoke", target: second.id, reason: "Fixture drill" }, at + 3);
  await claimFixtureLease(env, first, at + 4);
  expect(await fillAttemptLogs(env)).toBe(1);
  expect(await fillAttemptLogs(env)).toBe(0);
  const trace = await traceRequest(env, "tenant-a", "request-logged");
  expect(trace.slice(0, 2).map(a => [a.attemptId, a.nodeId, a.outcome, a.log?.received, (a.log?.entries as unknown[]).length])).toEqual([
    [one.attemptId, first.id, "failed", true, 1], [two.attemptId, second.id, "expired", false, 0]]);
  expect(trace[2]?.log ?? null).toBeNull();
  expect(await traceRequest(env, "tenant-b", "request-logged")).toEqual([]);
  expect(attemptLogKey(env, { id: "a", job_id: "j", tenant_id: "t" })).toBe("fleet-fixture/test/t/logs/j/a.json");
});

it("has no field for text in an attempt log", () => {
  const entry = { atMs: 1, event: "stopped" };
  expect(fleetAttemptLogSchema.safeParse({ entries: [entry] }).success).toBe(true);
  for (const extra of [{ message: "x" }, { failure: "https://example.test/?X-Amz-Signature=1" }, { step: "Client plan.pdf" }, { event: "token" }])
    expect(fleetAttemptLogSchema.safeParse({ entries: [{ ...entry, ...extra }] }).success).toBe(false);
});
