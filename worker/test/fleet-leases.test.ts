import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { generateToken, hashToken } from "../auth/session";
import { authenticateFleetNode, enrollFleetNode, heartbeatFleetNode } from "../services/fleet/registry";
import { admitFixtureJob, cancelFixtureJob, claimFixtureLease, completeFixtureLease, fixtureQueueSummary, renewFixtureLease } from "../services/fleet/leases";
import { json, registerUser, request, requestAs } from "./helpers";

const at = Date.now();
const GiB = 1024 ** 3;
const runtime = "a".repeat(64);
const recipe = "b".repeat(64);
const digest = "c".repeat(64);
const manifest = "d".repeat(64);
const prefix = "/api/fleet/v1";

async function rig(memory: number, runtimeDigest = runtime) {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, 'gpu')").bind(await hashToken(code), at + 60_000).run();
  const identity = await enrollFleetNode(env, { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256: runtime }, at);
  const authenticated = await authenticateFleetNode(env, `Bearer ${identity.credential}`, at);
  await heartbeatFleetNode(env, authenticated, { sequence: 1, agentBuild: "test",
    slots: [{ id: "slot-one", deviceId: "gpu-one", deviceClass: "gpu", vramBytes: memory, runtimeDigests: [runtimeDigest], recipeDigests: [recipe] }] }, at);
  return { ...authenticated, secret: identity.credential };
}

const job = (id: string, slots = 1, maxAttempts = 2) => ({
  id, pool: "local", requestId: "request-" + id, manifestSha256: manifest,
  recipeSha256: recipe, runtimeSha256: runtime, minimumVram: 12 * GiB, slots, maxAttempts,
});
const nodePost = (name: string, secret: string, body: unknown) => request(prefix + "/" + name, {
  ...json("POST", body), headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
});

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM fleet_fixture_attempts"),
    env.DB.prepare("DELETE FROM fleet_fixture_jobs"),
    env.DB.prepare("DELETE FROM fleet_fixture_quotas"),
    env.DB.prepare("DELETE FROM fleet_nodes"),
    env.DB.prepare("DELETE FROM fleet_enrollment_grants"),
    env.DB.prepare("DELETE FROM fleet_pools"),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("DELETE FROM fleet_releases"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved')").bind(runtime),
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',2,86400000),('test','tenant-b',2,86400000)"),
  ]);
});

it("matches GPU and runtime, recovers an expired claim and fences duplicates and late completion", async () => {
  const small = await rig(8 * GiB);
  const wrongBuild = await rig(16 * GiB, "e".repeat(64));
  const first = await rig(16 * GiB);
  const second = await rig(16 * GiB);
  await admitFixtureJob(env, "tenant-a", job("render"), at);
  expect(await claimFixtureLease(env, small, at)).toBeNull();
  expect(await claimFixtureLease(env, wrongBuild, at)).toBeNull();
  const claims = await Promise.all([claimFixtureLease(env, first, at), claimFixtureLease(env, second, at)]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const winner = claims[0] ? first : second;
  const other = claims[0] ? second : first;
  const lease = claims.find(Boolean)!;
  expect(lease).toMatchObject({ jobId: "render", attemptNumber: 1, slotId: "slot-one", requestId: "request-render", manifestSha256: manifest });
  expect(await claimFixtureLease(env, winner, at + 1)).toEqual(lease);
  await expect(renewFixtureLease(env, other, lease.jobId, lease.attemptId, at)).rejects.toMatchObject({ status: 409 });
  expect(await claimFixtureLease(env, other, at + 29_999)).toBeNull();
  const recovered = (await claimFixtureLease(env, other, at + 30_000))!;
  expect(recovered.attemptNumber).toBe(2);
  await expect(completeFixtureLease(env, winner, lease.jobId, lease.attemptId, digest, at + 30_001)).rejects.toMatchObject({status: 409});
  const result = await completeFixtureLease(env, other, recovered.jobId, recovered.attemptId, digest, at + 30_001);
  expect(await completeFixtureLease(env, other, recovered.jobId, recovered.attemptId, digest, at + 30_002)).toEqual(result);
  await expect(completeFixtureLease(env, other, recovered.jobId, recovered.attemptId, manifest, at + 30_002)).rejects.toMatchObject({status: 409});
  const attempts = await env.DB.prepare("SELECT number,outcome FROM fleet_fixture_attempts ORDER BY number").all();
  expect(attempts.results).toEqual([{ number: 1, outcome: "expired" }, { number: 2, outcome: "succeeded" }]);
});

it("holds draining and paused capacity, preserves renewals and refuses cancelled or exhausted work", async () => {
  const node = await rig(16 * GiB);
  await admitFixtureJob(env, "tenant-a", job("multi", 2), at);
  await admitFixtureJob(env, "tenant-a", job("single", 1, 1), at);
  const lease = (await claimFixtureLease(env, node, at))!;
  expect(lease.jobId).toBe("single");
  await env.DB.prepare("UPDATE fleet_nodes SET desired_state='draining' WHERE id=?").bind(node.id).run();
  await env.DB.prepare("UPDATE fleet_pools SET dispatch_enabled=0").run();
  const extended = await renewFixtureLease(env, node, lease.jobId, lease.attemptId, at + 1000);
  expect(extended.leaseExpiresAt).toBe(new Date(at + 31_000).toISOString());
  expect(await claimFixtureLease(env, node, at + 31_000)).toBeNull();
  expect(await env.DB.prepare("SELECT status FROM fleet_fixture_jobs WHERE id='single'").first("status")).toBe("exhausted");
  await cancelFixtureJob(env, "tenant-a", "multi", at + 31_001);
  await expect(completeFixtureLease(env, node, lease.jobId, lease.attemptId, digest, at + 31_001)).rejects.toMatchObject({ status: 409 });
});

it("keeps admission quotas, one tenant per node, and cross-node attempt authorization separate", async () => {
  const first = await rig(16 * GiB);
  const second = await rig(16 * GiB);
  await admitFixtureJob(env, "tenant-a", job("a-one"), at);
  await admitFixtureJob(env, "tenant-a", job("a-two"), at + 1);
  await expect(admitFixtureJob(env, "tenant-a", job("a-three"), at + 2)).rejects.toMatchObject({ status: 429 });
  await admitFixtureJob(env, "tenant-b", job("b-one"), at + 3);
  await expect(cancelFixtureJob(env, "tenant-b", "a-two")).rejects.toMatchObject({ status: 404 });
  const lease = (await claimFixtureLease(env, first, at + 4))!;
  const key = { jobId: lease.jobId, attemptId: lease.attemptId, resultSha256: digest };
  expect((await nodePost("complete", second.secret, key)).status).toBe(409);
  const ordinary = await registerUser("fleet-tenant@example.test");
  expect((await requestAs(ordinary, prefix + "/claim", json("POST", {}))).status).toBe(401);
  await completeFixtureLease(env, first, lease.jobId, lease.attemptId, digest, at + 5);
  await cancelFixtureJob(env, "tenant-a", "a-two");
  expect(await claimFixtureLease(env, first, at + 6)).toBeNull();
  expect((await claimFixtureLease(env, second, at + 6))?.jobId).toBe("b-one");
});

it("applies the fixture-wide ceiling across tenants and keeps unsupported work waiting", async () => {
  await env.DB.batch(Array.from({ length: 11 }, (_, index) =>
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test', ?, 2, 86400000)").bind(`fixture-${index}`)));
  const admit = (tenant: string, id: string) => admitFixtureJob(env, tenant, job(id, 2), at);
  for (let n = 0; n < 11; n++) await admit(`fixture-${n}`, `queued-${n}-0`);
  // Two places stay free for the two tenants that have nothing pending.
  for (let n = 0; n < 7; n++) await admit(`fixture-${n}`, `queued-${n}-1`);
  await expect(admit("fixture-7", "over-reserve")).rejects.toMatchObject({ status: 429 });
  await admit("tenant-a", "first-a");
  await admit("tenant-b", "first-b");
  await expect(admit("fixture-10", "global-overflow")).rejects.toMatchObject({ status: 429 });
  expect(await fixtureQueueSummary(env, at + 250)).toEqual({
    scope: "local-fixture", queued: 20, oldestWaitMs: 250, multipleSlotsRequired: 20,
    waitingReasons: { poolPaused: 0, releaseNotApproved: 0, waitingToRetry: 0, noReadyNode: 0, noCompatibleGpu: 0, compatibleNodesBusy: 0 },
    ready: 0, tenantsWithoutNode: 0, deadLettered: 0,
  });
  expect(await claimFixtureLease(env, await rig(16 * GiB), at + 250)).toBeNull();
});

it("classifies queued work using the same pool, GPU and lease checks as claim", async () => {
  await admitFixtureJob(env, "tenant-a", job("first"), at);
  await admitFixtureJob(env, "tenant-a", job("waiting"), at + 1);
  const summary = (now = at + 1) => fixtureQueueSummary(env, now);
  expect((await summary()).waitingReasons.noReadyNode).toBe(2);

  const small = await rig(8 * GiB);
  const wrongBuild = await rig(16 * GiB, "e".repeat(64));
  expect((await summary()).waitingReasons.noCompatibleGpu).toBe(2);
  expect(await claimFixtureLease(env, small, at + 1)).toBeNull();
  expect(await claimFixtureLease(env, wrongBuild, at + 1)).toBeNull();

  const large = await rig(16 * GiB);
  expect((await summary()).ready).toBe(2);
  expect((await claimFixtureLease(env, large, at + 1))?.jobId).toBe("first");
  expect((await summary()).waitingReasons.compatibleNodesBusy).toBe(1);
  expect((await summary(at + 30_001)).ready).toBe(1);
  expect(await env.DB.prepare("SELECT status FROM fleet_fixture_jobs WHERE id='first'").first("status")).toBe("leased");

  await env.DB.prepare("UPDATE fleet_pools SET dispatch_enabled=0").run();
  expect((await summary(at + 30_001)).waitingReasons.poolPaused).toBe(1);
  expect(await claimFixtureLease(env, large, at + 30_001)).toBeNull();
  expect((await summary(at + 30_001)).waitingReasons.poolPaused).toBe(2);
  await env.DB.prepare("UPDATE fleet_pools SET dispatch_enabled=1").run();
  expect((await summary(at + 45_000)).waitingReasons.noReadyNode).toBe(2);
  expect(await claimFixtureLease(env, large, at + 45_000)).toBeNull();
});

it("reassigns a revoked node's active job and refuses its already authenticated identity", async () => {
  const revoked = await rig(16 * GiB);
  const replacement = await rig(16 * GiB);
  await admitFixtureJob(env, "tenant-a", job("revoked-render"), at);
  const first = (await claimFixtureLease(env, revoked, at))!;
  await env.DB.prepare("UPDATE fleet_nodes SET desired_state='revoked' WHERE id=?").bind(revoked.id).run();
  expect(await claimFixtureLease(env, revoked, at + 1)).toBeNull();
  await expect(completeFixtureLease(env, revoked, first.jobId, first.attemptId, digest, at + 1)).rejects.toMatchObject({ status: 409 });
  expect(await claimFixtureLease(env, replacement, at + 1)).toMatchObject({jobId: first.jobId, attemptNumber: 2});
});

it("claims, renews and completes over HTTP only with the lease holder's credential", async () => {
  const holder = await rig(16 * GiB), other = await rig(16 * GiB);
  await admitFixtureJob(env, "tenant-a", job("render"), at);
  expect((await nodePost("claim", "not-a-credential", {})).status).toBe(401);
  const claimed = await nodePost("claim", holder.secret, {});
  expect([claimed.status, claimed.headers.get("Cache-Control")]).toEqual([200, "no-store"]);
  const { jobId, attemptId } = (await claimed.json()) as { jobId: string; attemptId: string };
  expect(jobId).toBe("render");
  expect((await nodePost("claim", other.secret, {})).status).toBe(204);
  for (const [name, body] of [["renew", { jobId, attemptId }], ["complete", { jobId, attemptId, resultSha256: digest }]] as const) {
    expect((await nodePost(name, other.secret, body)).status).toBe(409);
    expect((await nodePost(name, holder.secret, { ...body, extra: 1 })).status).toBe(400);
    expect((await nodePost(name, holder.secret, body)).status).toBe(200);
  }
  expect((await nodePost("claim", other.secret, {})).status).toBe(204);
});
