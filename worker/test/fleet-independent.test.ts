/**
 * A second, independent check of the fleet's recovery rules, written from the
 * service code. Time is passed in, so days go by without waiting.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { generateToken, hashToken } from "../auth/session";
import { fleetRecipeDigest, sha256Hex, type FleetAssignment } from "../../shared/fleet";
import { admitFixtureJob, cancelFixtureJob, claimFixtureLease, completeFixtureLease, renewFixtureLease } from "../services/fleet/leases";
import { runFleetOperation } from "../services/fleet/operations";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, rotateFleetNode, type FleetIdentity } from "../services/fleet/registry";
import { admitRenderJob, finishAttempt, openRenderOutput, readAssignment, readInput, recordProgress, storeOutput } from "../services/fleet/transfer";
import { registerUser } from "./helpers";

const start = Date.now(), SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const runtime = "a".repeat(64), otherRuntime = "e".repeat(64), recipe = { id: "render.still", version: "1" };
const scene = new TextEncoder().encode("synthetic scene");
const picture = (n: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);
const refused = { status: 401 }, notCurrent = { status: 409 };

type Node = FleetIdentity & { secret: string };
type Lease = NonNullable<Awaited<ReturnType<typeof claimFixtureLease>>>;
let beats = 0;
const login = async (secret: string, now: number): Promise<Node> => ({ ...await authenticateFleetNode(env, `Bearer ${secret}`, now), secret });
const beat = async (node: Node, now: number, digest = runtime) => heartbeatFleetNode(env, node, { sequence: ++beats, agentBuild: "test", slots: [
  { id: "slot-0", deviceId: "cpu", deviceClass: "cpu", vramBytes: 0, runtimeDigests: [digest], recipeDigests: [await fleetRecipeDigest(recipe, digest)] }] }, now);
async function node(now = start, digest = runtime) {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, 'gpu')").bind(await hashToken(code), now + MINUTE).run();
  const { credential } = await enrollFleetNode(env, { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256: digest }, now);
  const enrolled = await login(credential, now);
  await beat(enrolled, now, digest);
  return enrolled;
}
/** A lease-only job: it moves no files. */
const admit = async (tenant: string, id: string, now = start, maxAttempts = 2) => admitFixtureJob(env, tenant, { id, pool: "local", requestId: `r-${id}`,
  manifestSha256: "d".repeat(64), recipeSha256: await fleetRecipeDigest(recipe, runtime), runtimeSha256: runtime, minimumVram: 0, slots: 1, maxAttempts, deviceClass: "cpu" }, now);
async function admitStill(tenant: string, id: string, now = start, digest = runtime) {
  const assignment: FleetAssignment = { schema: "scenographist.fleet-assignment/v1", device: "cpu", recipe, params: {},
    inputs: [{ name: "take", kind: "scene-package", bytes: scene.length, sha256: await sha256Hex(scene) }], outputs: [{ name: "still", maxBytes: 64, mediaType: "image/png" }],
    limits: { wallClockMs: 10 * MINUTE, scratchBytes: 1024, inputBytes: 1024 } };
  await admitRenderJob(env, tenant, { id, pool: "local", requestId: `r-${id}`, runtimeSha256: digest, minimumVram: 0, maxAttempts: 2, assignment, files: { take: scene } }, now);
}
async function lease(from: Node, now = start): Promise<Lease> {
  const got = await claimFixtureLease(env, from, now);
  if (!got) throw new Error("no work was offered");
  return got;
}
const still = async (n: number) => ({ name: "still", bytes: picture(n).length, sha256: await sha256Hex(picture(n)) });
const upload = async (from: Node, l: Lease, n: number, now: number, body: ReadableStream | null = new Response(picture(n)).body) =>
  storeOutput(env, from, l.jobId, l.attemptId, "still", { ...await still(n), body }, () => now);
const finish = async (from: Node, l: Lease, n: number, now: number) => finishAttempt(env, from, l.jobId, l.attemptId, { status: "succeeded", outputs: [await still(n)] }, now);
const fail = (from: Node, l: Lease, now: number) => finishAttempt(env, from, l.jobId, l.attemptId, { status: "failed", failure: "recipe", outputs: [] }, now);
const status = (id: string) => env.DB.prepare("SELECT status FROM fleet_fixture_jobs WHERE id=?").bind(id).first<string>("status");
const attempts = async (id: string) => (await env.DB.prepare("SELECT node_id AS node,outcome,finished_ms-started_ms AS ms FROM fleet_fixture_attempts WHERE job_id=? ORDER BY number")
  .bind(id).all<{ node: string; outcome: string; ms: number | null }>()).results;
const operate = async (action: "release.withdraw" | "job.cancel" | "node.revoke", target: string, now: number) =>
  runFleetOperation(env, (await registerUser(`${crypto.randomUUID()}@example.com`)).id, { operationId: crypto.randomUUID(), action, target, reason: "Independent test" }, now);
const failing = async (now: number) => (await fleetOverview(env, now)).nodes.filter(n => n.failing).map(n => n.id);

beforeEach(async () => {
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools", "fleet_releases"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved'),('test',?,'approved')").bind(runtime, otherRuntime),
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',6,864000000),('test','tenant-b',6,864000000),('test','tenant-c',6,864000000)"),
  ]);
});

describe("node credentials", () => {
  it("a credential works until its last millisecond of 24 hours and never after, for any request", async () => {
    const rig = await node();
    await login(rig.secret, start + DAY - 1);
    for (const late of [start + DAY, start + DAY + 1, start + 30 * DAY]) await expect(login(rig.secret, late)).rejects.toMatchObject(refused);
    // A request that was let in just before the end is still refused after it.
    await admit("tenant-a", "one", start + DAY);
    await expect(beat(rig, start + DAY)).rejects.toMatchObject(notCurrent);
    expect(await claimFixtureLease(env, rig, start + DAY)).toBeNull();
    await expect(rotateFleetNode(env, rig, start + DAY)).rejects.toMatchObject(refused);
    await expect(rotateFleetNode(env, rig, start + DAY, await hashToken(generateToken()))).rejects.toMatchObject(refused);
  });

  it("a node that renews twice a day works for six days, and each replaced credential stops at once", async () => {
    let rig = await node();
    const id = rig.id, used = [rig.secret];
    for (let now = start + 12 * HOUR; now <= start + 6 * DAY; now += 12 * HOUR) {
      const before = await login(rig.secret, now), secret = generateToken();
      const reply = await rotateFleetNode(env, before, now, await hashToken(secret));
      expect(Date.parse(reply.credentialExpiresAt)).toBe(now + DAY);
      expect(reply).not.toHaveProperty("credential");
      for (const old of used) await expect(login(old, now)).rejects.toMatchObject(refused);
      // A request let in with the old credential has no effect after the change.
      await expect(beat(before, now)).rejects.toMatchObject(notCurrent);
      await expect(rotateFleetNode(env, before, now, await hashToken(generateToken()))).rejects.toMatchObject(refused);
      rig = await login(secret, now);
      used.push(secret);
      await beat(rig, now);
      const job = `job-${used.length}`;
      await admit("tenant-a", job, now);
      const work = await lease(rig, now);
      await completeFixtureLease(env, rig, job, work.attemptId, "c".repeat(64), now + SECOND);
    }
    expect([rig.id, used.length]).toEqual([id, 13]);
    // Then it is switched off for a day.
    await expect(login(rig.secret, start + 7 * DAY)).rejects.toMatchObject(refused);
  });

  it("a lost renewal reply is repeated with the new credential, and an old request cannot bring a credential back", async () => {
    const first = await node(), second = generateToken(), third = generateToken();
    await rotateFleetNode(env, first, start + HOUR, await hashToken(second));
    // The reply was lost. The old credential is gone, the chosen one repeats the request.
    await expect(login(first.secret, start + HOUR)).rejects.toMatchObject(refused);
    const known = await login(second, start + HOUR);
    await rotateFleetNode(env, known, start + HOUR, await hashToken(second));
    const current = await login(second, start + HOUR);
    await rotateFleetNode(env, current, start + 2 * HOUR, await hashToken(third));
    // Both earlier requests arrive again, late.
    for (const old of [first, known, current]) await expect(rotateFleetNode(env, old, start + 3 * HOUR, await hashToken(second))).rejects.toMatchObject(refused);
    await expect(login(second, start + 3 * HOUR)).rejects.toMatchObject(refused);
    expect((await login(third, start + 3 * HOUR)).id).toBe(first.id);
  });

  it("several renewals at once leave exactly one working credential", async () => {
    const rig = await node(), wanted = Array.from({ length: 5 }, generateToken);
    const done = await Promise.allSettled(wanted.map(async secret => rotateFleetNode(env, rig, start + HOUR, await hashToken(secret))));
    const working = await Promise.allSettled(wanted.map(secret => login(secret, start + HOUR)));
    expect(done.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(working.map(r => r.status)).toEqual(done.map(r => r.status));
  });

  it("a revoked node cannot renew, even with a request that was already let in", async () => {
    const rig = await node(), next = generateToken();
    await operate("node.revoke", rig.id, start + HOUR);
    await expect(rotateFleetNode(env, rig, start + HOUR, await hashToken(next))).rejects.toMatchObject(refused);
    for (const secret of [rig.secret, next]) await expect(login(secret, start + HOUR)).rejects.toMatchObject(refused);
  });

  it("an attempt goes on under the renewed credential of the same node", async () => {
    const rig = await node(), next = generateToken();
    await admitStill("tenant-a", "one");
    const work = await lease(rig);
    await rotateFleetNode(env, rig, start + SECOND, await hashToken(next));
    await expect(upload(rig, work, 1, start + SECOND)).rejects.toMatchObject(notCurrent);
    const renewed = await login(next, start + SECOND);
    await upload(renewed, work, 1, start + SECOND);
    await finish(renewed, work, 1, start + 2 * SECOND);
    expect(await status("one")).toBe("succeeded");
  });
});

describe("results", () => {
  it("the same result sent many times counts once, and any other result is refused", async () => {
    const rig = await node();
    await admitStill("tenant-a", "one");
    const work = await lease(rig);
    await upload(rig, work, 1, start);
    // An attempt has one file for each output, so a second one is refused.
    await expect(upload(rig, work, 2, start)).rejects.toMatchObject(notCurrent);
    const [first, ...again] = await Promise.all(Array.from({ length: 4 }, () => finish(rig, work, 1, start + SECOND)));
    again.push(await finish(rig, work, 1, start + HOUR));
    for (const reply of again) expect(reply).toEqual(first);
    await expect(finish(rig, work, 2, start + 2 * SECOND)).rejects.toMatchObject({ status: 422 });
    await expect(fail(rig, work, start + 2 * SECOND)).rejects.toMatchObject(notCurrent);
    expect(await attempts("one")).toEqual([{ node: rig.id, outcome: "succeeded", ms: SECOND }]);
    expect(new Uint8Array(await (await openRenderOutput(env, "tenant-a", "one", "still")).arrayBuffer())).toEqual(picture(1));
  });

  it("a repeated failure uses one attempt, and the failed attempt cannot turn into a success", async () => {
    const rig = await node();
    await admitStill("tenant-a", "one");
    const work = await lease(rig);
    await upload(rig, work, 1, start);
    expect(await fail(rig, work, start + SECOND)).toEqual(await fail(rig, work, start + 2 * SECOND));
    await expect(finish(rig, work, 1, start + 2 * SECOND)).rejects.toMatchObject(notCurrent);
    const second = await lease(rig, start + 3 * SECOND);
    expect(second.attemptNumber).toBe(2);
    // The first failure arrives once more while the second attempt runs.
    await fail(rig, work, start + 4 * SECOND);
    expect(await status("one")).toBe("leased");
  });

  it("after a lease runs out the job moves to another node, and the first node's result is refused", async () => {
    const slow = await node(), spare = await node();
    await admitStill("tenant-a", "one");
    const lost = await lease(slow);
    await upload(slow, lost, 1, start);
    const later = start + 30 * SECOND;
    // Refused from the moment the lease ends, before any node has taken the job.
    await expect(finish(slow, lost, 1, later)).rejects.toMatchObject(notCurrent);
    await expect(completeFixtureLease(env, slow, "one", lost.attemptId, "c".repeat(64), later)).rejects.toMatchObject(notCurrent);
    await expect(renewFixtureLease(env, slow, "one", lost.attemptId, later)).rejects.toMatchObject(notCurrent);
    const taken = await lease(spare, later);
    expect([taken.jobId, taken.attemptNumber]).toEqual(["one", 2]);
    for (const late of [() => finish(slow, lost, 1, later), () => fail(slow, lost, later), () => upload(slow, lost, 1, later)]) await expect(late()).rejects.toMatchObject(notCurrent);
    // Nor may it answer for the attempt that replaced its own.
    await expect(finish(slow, taken, 1, later)).rejects.toMatchObject(notCurrent);
    await upload(spare, taken, 2, later);
    await finish(spare, taken, 2, later + SECOND);
    await expect(finish(slow, lost, 1, later + 2 * SECOND)).rejects.toMatchObject(notCurrent);
    expect((await attempts("one")).map(a => [a.node, a.outcome])).toEqual([[slow.id, "expired"], [spare.id, "succeeded"]]);
    expect(new Uint8Array(await (await openRenderOutput(env, "tenant-a", "one", "still")).arrayBuffer())).toEqual(picture(2));
  });
});

describe("charges", () => {
  it("a lost attempt costs its lease and no more, however late anyone notices", async () => {
    const leases: Record<string, Lease> = {}, owners: Record<string, Node> = {};
    for (const id of ["polled", "cancelled", "stopped"]) {
      await admit("tenant-a", id);
      leases[id] = await lease(owners[id] = await node());
      expect(leases[id].jobId).toBe(id);
    }
    // A renewed lease is held longer, so it costs more.
    await renewFixtureLease(env, owners.polled, "polled", leases.polled.attemptId, start + 20 * SECOND);
    const noticed = start + 5 * HOUR;
    await cancelFixtureJob(env, "tenant-a", "cancelled", noticed);
    await operate("job.cancel", "stopped", noticed);
    await claimFixtureLease(env, await node(noticed), noticed);
    expect(await Promise.all(["polled", "cancelled", "stopped"].map(async id => (await attempts(id))[0].ms))).toEqual([50 * SECOND, 30 * SECOND, 30 * SECOND]);
  });

  it("an attempt that ends early costs only the time until then", async () => {
    const rig = await node();
    for (const end of [cancel, revoke]) {
      const id = end.name;
      await admit("tenant-a", id);
      await lease(rig);
      await end(id, start + 5 * SECOND);
      await claimFixtureLease(env, await node(start + 7 * SECOND), start + 7 * SECOND);
      expect([id, (await attempts(id))[0].ms]).toEqual([id, 5 * SECOND]);
    }
    async function cancel(id: string, now: number) { await cancelFixtureJob(env, "tenant-a", id, now); }
    async function revoke(_id: string, now: number) { await operate("node.revoke", rig.id, now); }
  });

  it("the time a tenant has left counts a lost lease once, at its real length", async () => {
    const limit = 15 * MINUTE; // The default run time plus transfers.
    await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=? WHERE tenant_id='tenant-a'").bind(limit + 30 * SECOND).run();
    await admit("tenant-a", "lost", start, 1);
    await lease(await node());
    await claimFixtureLease(env, await node(start + DAY), start + DAY);
    expect(await status("lost")).toBe("exhausted");
    await admit("tenant-a", "next", start + DAY, 1);
    await expect(admit("tenant-a", "extra", start + DAY, 1)).rejects.toMatchObject({ status: 429 });
  });
});

describe("a withdrawn bundle", () => {
  it("loses its input, its uploads and its lease at once, while another bundle's work goes on", async () => {
    const [rig, other] = [await node(), await node(start, otherRuntime)];
    await admitStill("tenant-a", "bad");
    await admitStill("tenant-a", "good", start, otherRuntime);
    const work = await lease(rig), fine = await lease(other);
    const uses = (n: Node, l: Lease): Record<string, () => Promise<unknown>> => ({
      assignment: () => readAssignment(env, n, l.jobId, l.attemptId, start + SECOND), input: () => readInput(env, n, l.jobId, l.attemptId, "take", start + SECOND),
      upload: () => upload(n, l, 1, start + SECOND), progress: () => recordProgress(env, n, l.jobId, l.attemptId, { sequence: 1, checkpoint: "running" }, start + SECOND),
      renewal: () => renewFixtureLease(env, n, l.jobId, l.attemptId, start + SECOND), result: () => finish(n, l, 1, start + SECOND),
    });
    for (const [name, use] of Object.entries(uses(rig, work))) if (name !== "result") await use();
    await operate("release.withdraw", runtime, start + SECOND);
    const allowed = async (n: Node, l: Lease) => (await Promise.all(Object.entries(uses(n, l)).map(async ([name, use]) => use().then(() => name, e => { expect(e).toMatchObject(notCurrent); return null; })))).filter(Boolean);
    expect(await allowed(rig, work)).toEqual([]);
    for (const [name, use] of Object.entries(uses(other, fine))) await expect(use(), name).resolves.not.toThrow();
    // The job waits: no node may take it under the withdrawn bundle.
    expect(await claimFixtureLease(env, await node(start, otherRuntime), start + SECOND)).toBeNull();
    expect(await claimFixtureLease(env, rig, start + SECOND)).toBeNull();
    expect(await status("bad")).toBe("queued");
  });

  it("an upload under way when the bundle is withdrawn is refused, and its result cannot follow", async () => {
    const rig = await node();
    await admitStill("tenant-a", "one");
    const work = await lease(rig), { sha256, bytes } = await still(1);
    let asked = 0;
    // The withdrawal lands after the bytes are stored and before the service answers.
    const store = env.BUCKET.put.bind(env.BUCKET);
    const bucket = new Proxy(env.BUCKET, { get: (target, key) => key === "put" ? async (...args: Parameters<typeof store>) => {
      const done = await store(...args);
      asked += 1;
      await operate("release.withdraw", runtime, start);
      return done;
    } : Reflect.get(target, key).bind(target) });
    await expect(storeOutput({ ...env, BUCKET: bucket }, rig, "one", work.attemptId, "still", { body: new Response(picture(1)).body, bytes, sha256 }, () => start)).rejects.toMatchObject(notCurrent);
    expect(asked).toBe(1);
    await expect(finish(rig, work, 1, start)).rejects.toMatchObject(notCurrent);
  });

  it("a result accepted before the withdrawal stays, and the refused node cannot send it again", async () => {
    const rig = await node();
    await admitStill("tenant-a", "one");
    const work = await lease(rig);
    await upload(rig, work, 1, start);
    await finish(rig, work, 1, start);
    await operate("release.withdraw", runtime, start + SECOND);
    await expect(finish(rig, work, 1, start + 2 * SECOND)).rejects.toMatchObject(notCurrent);
    expect(await status("one")).toBe("succeeded");
    await expect(readInput(env, rig, "one", work.attemptId, "take", start + 2 * SECOND)).rejects.toMatchObject(notCurrent);
  });
});

describe("node health", () => {
  it("jobs that fail wherever they run stop no node, and good work still gets done", async () => {
    const rigs = [await node(), await node()], jobs = ["bad-1", "bad-2", "bad-3", "bad-4"];
    let now = start;
    for (const id of jobs) {
      await admit("tenant-a", id, now);
      for (const rig of rigs) { now += SECOND; const work = await lease(rig, now); expect(work.jobId).toBe(id); await fail(rig, work, now); }
      expect(await status(id)).toBe("exhausted");
    }
    expect(await failing(now)).toEqual([]);
    for (const rig of rigs) {
      await admit("tenant-a", `good-${rig.id}`, now);
      await completeFixtureLease(env, rig, `good-${rig.id}`, (await lease(rig, now)).attemptId, "c".repeat(64), now);
    }
  });

  it("a node that fails jobs other nodes finish is stopped, and only that node", async () => {
    const broken = await node(), healthy = await node();
    let now = start;
    for (const id of ["one", "two", "three"]) {
      await admit("tenant-a", id, now);
      await fail(broken, await lease(broken, now), now + SECOND);
      now += 2 * SECOND;
      await completeFixtureLease(env, healthy, id, (await lease(healthy, now)).attemptId, "c".repeat(64), now);
    }
    expect(await failing(now)).toEqual([broken.id]);
    await admit("tenant-a", "four", now);
    expect(await claimFixtureLease(env, broken, now)).toBeNull();
    expect((await lease(healthy, now)).jobId).toBe("four");
  });
});

describe("found by the independent tests", () => {
  it("a node that fails each job twice in a row is stopped at its third job", async () => {
    const broken = await node();
    let now = start;
    for (const id of ["one", "two", "three"]) {
      await admit("tenant-a", id, now, 2);
      for (let i = 0; i < (id === "three" ? 1 : 2); i++) { now += SECOND; await fail(broken, await lease(broken, now), now); }
    }
    expect(await failing(now)).toEqual([broken.id]);
    expect(await claimFixtureLease(env, broken, now)).toBeNull();
  });

  it("repeating a renewal does not make the same secret last longer", async () => {
    const rig = await node(), secret = generateToken(), digest = await hashToken(secret);
    const first = await rotateFleetNode(env, rig, start + HOUR, digest);
    const again = await rotateFleetNode(env, await login(secret, start + 5 * HOUR), start + 5 * HOUR, digest);
    expect(again).toEqual(first);
    await expect(login(secret, start + 25 * HOUR)).rejects.toMatchObject(refused);
  });

  it("a secret another node uses is refused, not an internal error", async () => {
    const [one, two] = [await node(), await node()], digest = await hashToken(generateToken());
    await rotateFleetNode(env, one, start + HOUR, digest);
    await expect(rotateFleetNode(env, two, start + HOUR, digest)).rejects.toMatchObject({ status: 409 });
    expect((await login(two.secret, start + HOUR)).id).toBe(two.id);
  });

  it("a second, different reason for one failed attempt is refused; the same one again is not", async () => {
    const rig = await node();
    await admitStill("tenant-a", "twice");
    const work = await lease(rig), end = (failure: "timeout" | "memory") => finishAttempt(env, rig, "twice", work.attemptId, { status: "failed", outputs: [], failure }, start + SECOND);
    await end("timeout");
    await end("timeout");
    await expect(end("memory")).rejects.toMatchObject(notCurrent);
  });
});

describe("cancellation", () => {
  it("a queued job never starts, a running one loses its lease, and a finished one keeps its result", async () => {
    const rig = await node();
    await admitStill("tenant-a", "queued");
    await cancelFixtureJob(env, "tenant-a", "queued", start);
    expect(await claimFixtureLease(env, rig, start)).toBeNull();
    expect(await attempts("queued")).toEqual([]);

    await admitStill("tenant-a", "running");
    const work = await lease(rig);
    await upload(rig, work, 1, start);
    await expect(cancelFixtureJob(env, "tenant-b", "running", start)).rejects.toMatchObject({ status: 404 });
    await cancelFixtureJob(env, "tenant-a", "running", start + SECOND);
    for (const late of [() => finish(rig, work, 1, start + SECOND), () => fail(rig, work, start + SECOND), () => upload(rig, work, 1, start + SECOND), () => renewFixtureLease(env, rig, "running", work.attemptId, start + SECOND)])
      await expect(late()).rejects.toMatchObject(notCurrent);
    // Cancelled, not put back in the queue, and the node is free for other work.
    expect(await claimFixtureLease(env, rig, start + SECOND)).toBeNull();
    await expect(openRenderOutput(env, "tenant-a", "running", "still")).rejects.toMatchObject({ status: 404 });

    await admitStill("tenant-a", "done", start + SECOND);
    const last = await lease(rig, start + SECOND);
    await upload(rig, last, 1, start + SECOND);
    await finish(rig, last, 1, start + 2 * SECOND);
    await expect(cancelFixtureJob(env, "tenant-a", "done", start + 3 * SECOND)).rejects.toMatchObject({ status: 404 });
    expect([await status("queued"), await status("running"), await status("done")]).toEqual(["cancelled", "cancelled", "succeeded"]);
  });

  it("a result and a cancellation sent together leave one outcome", async () => {
    const rig = await node();
    for (let i = 0; i < 6; i++) {
      const id = `race-${i}`;
      await admit("tenant-a", id);
      const work = await lease(rig), complete = () => completeFixtureLease(env, rig, id, work.attemptId, "c".repeat(64), start + SECOND), cancel = () => cancelFixtureJob(env, "tenant-a", id, start + SECOND);
      const both = await Promise.allSettled(i % 2 ? [complete(), cancel()] : [cancel(), complete()]);
      expect(both.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect((await attempts(id)).map(a => a.outcome)).toEqual([await status(id)]);
    }
  });
});

describe("many nodes and tenants", () => {
  it("twelve nodes asking at once, three times each, never share a job, mix tenants or hold two jobs", async () => {
    const rigs = await Promise.all(Array.from({ length: 12 }, () => node())), tenants = ["tenant-a", "tenant-b", "tenant-c"];
    const owner = new Map<string, string>(), ran = new Map<string, string>(), seen = new Set<string>();
    let now = start;
    for (let round = 0; round < 4; round++) {
      now += SECOND;
      // Work is offered in ID order. Taking turns gives each tenant a node: a node keeps its first tenant.
      for (let i = 0; i < 6; i++) for (const tenant of tenants) { const id = `${round}-${i}-${tenant}`; await admit(tenant, id, now); owner.set(id, tenant); }
      while (true) {
        now += SECOND;
        await Promise.all(rigs.map(rig => beat(rig, now)));
        const claims = await Promise.all(rigs.flatMap(rig => [1, 2, 3].map(async () => ({ rig: rig.id, work: await claimFixtureLease(env, rig, now) }))));
        const held = new Map<string, string>();
        for (const { rig, work } of claims) if (work) { expect(held.get(rig) ?? work.attemptId).toBe(work.attemptId); held.set(rig, work.attemptId); }
        expect(new Set(held.values()).size).toBe(held.size);
        if (!held.size) break;
        for (const [rig, attemptId] of held) {
          const { jobId } = claims.find(c => c.work?.attemptId === attemptId)!.work!, tenant = owner.get(jobId)!;
          expect(seen.has(jobId)).toBe(false);
          seen.add(jobId);
          expect(ran.get(rig) ?? tenant).toBe(tenant);
          ran.set(rig, tenant);
          await completeFixtureLease(env, rigs.find(r => r.id === rig)!, jobId, attemptId, "c".repeat(64), now);
        }
      }
    }
    // Every job ran, each in one attempt.
    expect(seen.size).toBe(4 * 18);
    expect(await env.DB.prepare("SELECT count(*) FROM fleet_fixture_attempts").first("count(*)")).toBe(4 * 18);
    expect(new Set(ran.values()).size).toBe(3);
  });

  it("a node that has worked for one tenant is never offered another's job, even when idle", async () => {
    const rig = await node();
    await admit("tenant-a", "first");
    await completeFixtureLease(env, rig, "first", (await lease(rig)).attemptId, "c".repeat(64), start);
    await admit("tenant-b", "other", start);
    await admit("tenant-a", "second", start + SECOND);
    expect((await lease(rig, start + SECOND)).jobId).toBe("second");
    expect((await lease(await node(), start + SECOND)).jobId).toBe("other");
  });

  it("requests sent together cannot pass a tenant's cap, its device time or the limit for everyone", async () => {
    const send = async (tenant: string, n: number) => (await Promise.allSettled(Array.from({ length: n }, (_, i) => admit(tenant, `${tenant}-${i}`)))).filter(r => r.status === "fulfilled").length;
    expect(await send("tenant-a", 10)).toBe(6);
    await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=? WHERE tenant_id='tenant-b'").bind(3 * 30 * MINUTE).run();
    expect(await send("tenant-b", 10)).toBe(3);
    await env.DB.prepare("UPDATE fleet_fixture_quotas SET pending_cap=20 WHERE tenant_id='tenant-c'").run();
    expect(await send("tenant-c", 15)).toBe(20 - 6 - 3);
  });

  it("when several nodes stop at once, each job moves to one new node of the same tenant", async () => {
    const lost = [await node(), await node(), await node()];
    for (const [i, rig] of lost.entries()) { await admit(i ? "tenant-a" : "tenant-b", `job-${i}`, start + i); expect((await lease(rig, start + i)).jobId).toBe(`job-${i}`); }
    const later = start + MINUTE, spares = await Promise.all(Array.from({ length: 6 }, () => node(later)));
    const taken = (await Promise.all(spares.map(rig => claimFixtureLease(env, rig, later)))).flatMap(l => l ? [l.jobId] : []);
    expect(taken.sort()).toEqual(["job-0", "job-1", "job-2"]);
    for (const i of [0, 1, 2]) expect((await attempts(`job-${i}`)).map(a => a.outcome)).toEqual(["expired", "leased"]);
  });
});
