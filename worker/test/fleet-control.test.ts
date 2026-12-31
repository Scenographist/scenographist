/**
 * Approved bundles, device classes, repeated admission, retries, dead letters,
 * run-time and compute limits, node health and operator actions, on local D1.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { generateToken, hashToken } from "../auth/session";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, type FleetIdentity } from "../services/fleet/registry";
import { admitFixtureJob, claimFixtureLease, completeFixtureLease, fixtureQueueSummary, renewFixtureLease, TRANSFER_MS, type FixtureJob } from "../services/fleet/leases";
import { finishAttempt, recordProgress } from "../services/fleet/transfer";
import { deadLetters, runFleetOperation } from "../services/fleet/operations";
import type { FleetAction, FleetDeviceClass } from "../../shared/fleet";

const at = Date.now(), MINUTE = 60_000, GiB = 1024 ** 3;
const runtime = "a".repeat(64), other = "e".repeat(64), recipe = "b".repeat(64), digest = "c".repeat(64), manifest = "d".repeat(64);

async function rig(deviceClass: FleetDeviceClass = "gpu", bundle = runtime, now = at) {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, ?)").bind(await hashToken(code), now + MINUTE, deviceClass).run();
  const identity = await enrollFleetNode(env, { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256: bundle }, now);
  const node = await authenticateFleetNode(env, `Bearer ${identity.credential}`, now);
  await beat(node, now, deviceClass, bundle);
  return node;
}
let sequence = 0;
const beat = (node: FleetIdentity, now: number, deviceClass: FleetDeviceClass = "gpu", bundle = runtime) => heartbeatFleetNode(env, node, {
  sequence: ++sequence, agentBuild: "test",
  slots: [{ id: "slot-0", deviceId: "device-0", deviceClass, vramBytes: deviceClass === "cpu" ? 0 : 16 * GiB, runtimeDigests: [bundle], recipeDigests: [recipe] }],
}, now);
const job = (id: string, patch: Partial<FixtureJob> = {}): FixtureJob => ({
  id, pool: "local", requestId: `request-${id}`, manifestSha256: manifest, recipeSha256: recipe, runtimeSha256: runtime,
  minimumVram: 0, slots: 1, maxAttempts: 2, wallClockMs: MINUTE, ...patch,
});
const admit = (id: string, patch: Partial<FixtureJob> = {}, now = at) => admitFixtureJob(env, "tenant-a", job(id, patch), now);
const status = (id: string) => env.DB.prepare("SELECT status FROM fleet_fixture_jobs WHERE id=?").bind(id).first("status");
const fail = async (node: FleetIdentity, now: number, failure: "recipe" | "timeout" = "recipe") => {
  const lease = (await claimFixtureLease(env, node, now))!;
  await finishAttempt(env, node, lease.jobId, lease.attemptId, { status: "failed", outputs: [], failure }, now + 1);
  return lease;
};
let operations = 0;
const operate = (action: FleetAction, target: string, operationId = `op-${crypto.randomUUID()}-${++operations}`, now = at) =>
  runFleetOperation(env, "operator", { operationId, action, target, reason: "Fixture drill" }, now);
const audits = async (operationId: string) => (await env.DB.prepare("SELECT action,target,reason,outcome,actor_user_id AS actor FROM admin_audit WHERE correlation_id=?").bind(operationId).all()).results;

beforeEach(async () => {
  sequence = 0;
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools", "fleet_releases"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved')").bind(runtime),
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',5,?)").bind(60 * MINUTE),
  ]);
});

it("enrols and leases only approved bundles, and a withdrawal stops running work", async () => {
  await expect(rig("gpu", other)).rejects.toMatchObject({ status: 401 });
  expect(await env.DB.prepare("SELECT count(*) AS n FROM fleet_nodes").first("n")).toBe(0);
  const node = await rig();
  // A node that later reports an unapproved bundle gets no work for it.
  await admit("unapproved", { runtimeSha256: other });
  await beat(node, at, "gpu", other);
  expect(await claimFixtureLease(env, node, at)).toBeNull();
  expect((await fixtureQueueSummary(env, at)).waitingReasons.releaseNotApproved).toBe(1);
  await beat(node, at);
  await admit("work");
  const lease = (await claimFixtureLease(env, node, at))!;
  await operate("release.withdraw", runtime);
  await expect(renewFixtureLease(env, node, lease.jobId, lease.attemptId, at + 1)).rejects.toMatchObject({ status: 409 });
  await expect(completeFixtureLease(env, node, lease.jobId, lease.attemptId, digest, at + 1)).rejects.toMatchObject({ status: 409 });
  expect(await claimFixtureLease(env, node, at + 1)).toBeNull();
  expect(await status("work")).toBe("queued");
  await expect(operate("release.approve", runtime)).rejects.toMatchObject({ status: 409 });
});

it("never gives GPU work to a CPU or simulated device, or the reverse", async () => {
  await admit("real");
  await admit("simulated", { deviceClass: "gpu-simulated" }, at + 1);
  await admit("reference", { deviceClass: "cpu" }, at + 2);
  const cpu = await rig("cpu"), simulated = await rig("gpu-simulated"), gpu = await rig("gpu");
  expect(await claimFixtureLease(env, cpu, at + 3)).toMatchObject({ jobId: "reference", device: "cpu" });
  expect(await claimFixtureLease(env, simulated, at + 3)).toMatchObject({ jobId: "simulated", device: "gpu-simulated" });
  expect(await claimFixtureLease(env, gpu, at + 3)).toMatchObject({ jobId: "real", device: "gpu" });
  await expect(admit("odd", { deviceClass: "cpu", minimumVram: GiB })).rejects.toMatchObject({ status: 422 });
});

it("admits a repeated request once and refuses the same request for other work", async () => {
  await Promise.all([admit("one"), admit("one"), admit("one", {}, at + 5)]);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM fleet_fixture_jobs").first("n")).toBe(1);
  await expect(admit("one", { manifestSha256: digest })).rejects.toMatchObject({ status: 409 });
  await expect(admit("two", { requestId: "request-one" })).rejects.toMatchObject({ status: 409 });
  await expect(admit("one", { requestId: "request-two" })).rejects.toMatchObject({ status: 409 });
});

it("retries once at once, then waits, then dead-letters with the cause of each attempt; an operator can requeue it", async () => {
  const node = await rig();
  await admit("bad", { maxAttempts: 3 });
  const first = (await claimFixtureLease(env, node, at))!;
  await recordProgress(env, node, first.jobId, first.attemptId, { sequence: 2, checkpoint: "running" }, at);
  await recordProgress(env, node, first.jobId, first.attemptId, { sequence: 1, checkpoint: "accepted" }, at);
  await finishAttempt(env, node, first.jobId, first.attemptId, { status: "failed", outputs: [], failure: "timeout" }, at + 1);
  await expect(recordProgress(env, node, first.jobId, first.attemptId, { sequence: 3, checkpoint: "uploaded" }, at + 1)).rejects.toMatchObject({ status: 409 });
  await fail(node, at + 2);
  expect(await claimFixtureLease(env, node, at + 15_002)).toBeNull();
  expect((await fixtureQueueSummary(env, at + 15_002)).waitingReasons.waitingToRetry).toBe(1);
  await fail(node, at + 15_003);
  expect(await status("bad")).toBe("exhausted");
  expect((await fixtureQueueSummary(env, at + 15_005))).toMatchObject({ queued: 0, deadLettered: 1 });
  expect(await deadLetters(env)).toMatchObject([{ jobId: "bad", requestId: "request-bad", attempts: [
    { number: 1, outcome: "failed", failure: "timeout", lastStep: "running" },
    { number: 2, outcome: "failed", failure: "recipe", lastStep: null },
    { number: 3, outcome: "failed", failure: "recipe" },
  ] }]);
  await operate("job.requeue", "bad");
  await expect(operate("job.requeue", "bad")).rejects.toMatchObject({ status: 409 });
  const again = (await claimFixtureLease(env, node, at + 15_006))!;
  expect(again.attemptNumber).toBe(4);
  await completeFixtureLease(env, node, again.jobId, again.attemptId, digest, at + 15_007);
  expect(await deadLetters(env)).toEqual([]);
});

it("ends an attempt at its own limit even when the node keeps renewing", async () => {
  const node = await rig();
  await admit("hung", { maxAttempts: 1 });
  const lease = (await claimFixtureLease(env, node, at))!, end = at + MINUTE + TRANSFER_MS;
  let deadline = "";
  for (let now = at + 20_000; now < end; now += 20_000)
    deadline = (await renewFixtureLease(env, node, lease.jobId, lease.attemptId, now)).leaseExpiresAt;
  expect(deadline).toBe(new Date(end).toISOString());
  await expect(renewFixtureLease(env, node, lease.jobId, lease.attemptId, end)).rejects.toMatchObject({ status: 409 });
  await expect(completeFixtureLease(env, node, lease.jobId, lease.attemptId, digest, end)).rejects.toMatchObject({ status: 409 });
  await claimFixtureLease(env, node, end);
  expect(await status("hung")).toBe("exhausted");
});

it("reserves every possible attempt, charges only the time used, and refuses work without a limit", async () => {
  // One attempt may take 6 minutes with transfers. A limit of 20 minutes holds one job of three attempts.
  await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=?").bind(20 * MINUTE).run();
  const node = await rig();
  await admit("one", { maxAttempts: 3 });
  await expect(admit("two", { maxAttempts: 1 })).rejects.toMatchObject({ status: 429 });
  const lease = (await claimFixtureLease(env, node, at))!;
  await expect(admit("two", { maxAttempts: 1 })).rejects.toMatchObject({ status: 429 });
  await completeFixtureLease(env, node, lease.jobId, lease.attemptId, digest, at + 20_000);
  // 20 seconds used: three more attempts fit, four do not.
  await expect(admit("two", { maxAttempts: 4 })).rejects.toMatchObject({ status: 429 });
  await admit("two", { maxAttempts: 3 });
  await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=0").run();
  await expect(admit("three", { maxAttempts: 1 })).rejects.toMatchObject({ status: 429 });
});

it("a requeued job needs room for its new attempts", async () => {
  const node = await rig();
  await admit("bad", { maxAttempts: 1 });
  await fail(node, at);
  await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=?").bind(6 * MINUTE).run();
  await expect(operate("job.requeue", "bad")).rejects.toMatchObject({ status: 409 });
  await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=?").bind(6 * MINUTE + 1).run();
  await operate("job.requeue", "bad");
  expect(await status("bad")).toBe("queued");
});

it("stops giving work to a node that failed three different jobs, until an operator resumes it", async () => {
  const node = await rig();
  // One job that always fails is not evidence against the node.
  await admit("poison", { maxAttempts: 4 });
  for (const now of [at, at + 10, at + 20_000]) await fail(node, now);
  expect((await fleetOverview(env, at + 21_000)).nodes[0].failing).toBe(false);
  await env.DB.prepare("UPDATE fleet_fixture_jobs SET status='cancelled'").run();
  // Its last failure and these two are three different jobs in a row.
  for (const [n, id] of ["x", "y"].entries()) { await admit(id, { maxAttempts: 1 }); await fail(node, at + 21_000 + n * 10); }
  await admit("good");
  expect((await fleetOverview(env, at + 22_000)).nodes[0].failing).toBe(true);
  expect(await claimFixtureLease(env, node, at + 22_000)).toBeNull();
  expect((await fixtureQueueSummary(env, at + 22_000)).waitingReasons.noReadyNode).toBe(1);
  await operate("node.resume", node.id, undefined, at + 22_000);
  expect((await claimFixtureLease(env, node, at + 22_001))?.jobId).toBe("good");
});

it("records one audit row for each operator action, repeats included, and records refusals", async () => {
  const node = await rig();
  await admit("one");
  await Promise.all([operate("pool.pause", "local", "pause-1"), operate("pool.pause", "local", "pause-1")]);
  expect(await audits("pause-1")).toEqual([{ action: "fleet.pool.pause", target: "local", reason: "Fixture drill", outcome: "success", actor: "operator" }]);
  expect(await claimFixtureLease(env, node, at)).toBeNull();
  // Someone resumes. A late repeat of the pause must not pause again.
  await operate("pool.resume", "local", "resume-1");
  await operate("pool.pause", "local", "pause-1");
  const lease = (await claimFixtureLease(env, node, at))!;
  expect(lease.jobId).toBe("one");
  await expect(operate("node.drain", node.id, "pause-1")).rejects.toThrow(/another change/);
  await expect(operate("pool.resume", "local", "resume-2")).rejects.toMatchObject({ status: 409 });
  await expect(operate("pool.resume", "local", "resume-2")).rejects.toMatchObject({ status: 409 });
  expect((await audits("resume-2")).map(a => a.outcome)).toEqual(["refused"]);
  await expect(runFleetOperation(env, "operator", { operationId: "x", action: "pool.pause", target: "local", reason: " " })).rejects.toThrow();
  // Draining lets the running job finish; revoking is final.
  await operate("node.drain", node.id);
  await renewFixtureLease(env, node, lease.jobId, lease.attemptId, at + 1);
  await operate("node.revoke", node.id);
  await expect(renewFixtureLease(env, node, lease.jobId, lease.attemptId, at + 2)).rejects.toMatchObject({ status: 409 });
  await expect(operate("node.resume", node.id)).rejects.toMatchObject({ status: 409 });
  await operate("job.cancel", "one");
  expect(await status("one")).toBe("cancelled");
});

it("does nothing outside the local fixture", async () => {
  await expect(runFleetOperation({ ...env, ENVIRONMENT: "production" }, "operator", { operationId: "p", action: "pool.pause", target: "local", reason: "Drill" }))
    .rejects.toMatchObject({ status: 404 });
});
