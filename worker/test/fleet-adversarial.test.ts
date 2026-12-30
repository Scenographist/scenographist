/**
 * Attacks on the local fleet's control plane: lying nodes, races forced at one
 * storage call, files left behind, and several tenants' nodes working at once.
 * Every rule is checked against the database and the bucket, not the replies.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../env";
import { generateToken, hashToken } from "../auth/session";
import { ApiError } from "../lib/errors";
import { fleetRoot } from "../lib/storage-keys";
import { fleetRecipeDigest, sha256Hex, type FleetAction, type FleetAssignment, type FleetDeviceClass } from "../../shared/fleet";
import { expireAttemptFiles } from "../services/fleet/attempt-files";
import { storeAttemptLog } from "../services/fleet/attempt-log";
import { admitFixtureJob, cancelFixtureJob, claimFixtureLease, renewFixtureLease, TRANSFER_MS, type FixtureJob } from "../services/fleet/leases";
import { runFleetOperation } from "../services/fleet/operations";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, type FleetIdentity } from "../services/fleet/registry";
import { admitRenderJob, attemptReceipt, finishAttempt, openRenderOutput, readInput, recordProgress, storeOutput } from "../services/fleet/transfer";
import { FakeClock, FakeProvider } from "../../native/cloud/lifecycle";
import { FixtureProvisioner, type FleetView } from "../../native/cloud/provision";
import { json, request } from "./helpers";

const start = Date.now(), SECOND = 1000, MINUTE = 60 * SECOND, GiB = 1024 ** 3;
const runtime = "a".repeat(64), second = "e".repeat(64), recipe = { id: "render.still", version: "1" };
const tenants = ["tenant-a", "tenant-b", "tenant-c"], scene = new TextEncoder().encode("adversarial scene");
const picture = (n: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n >> 8, n & 255]);
const notCurrent = { status: 409 };

type Node = FleetIdentity & { secret: string };
type Lease = NonNullable<Awaited<ReturnType<typeof claimFixtureLease>>>;
let beats = 0;
const beat = async (node: FleetIdentity, now = start, deviceClass: FleetDeviceClass = "cpu", bundle = runtime) => heartbeatFleetNode(env, node, { sequence: ++beats, agentBuild: "test", slots: [
  { id: "slot-0", deviceId: "device-0", deviceClass, vramBytes: deviceClass === "cpu" ? 0 : 16 * GiB, runtimeDigests: [bundle], recipeDigests: [await fleetRecipeDigest(recipe, bundle)] }] }, now);
async function enrol(now = start, bundle = runtime, deviceClass: FleetDeviceClass = "gpu"): Promise<Node> {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, ?)").bind(await hashToken(code), now + MINUTE, deviceClass).run();
  const { credential } = await enrollFleetNode(env, { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256: bundle }, now);
  return { ...await authenticateFleetNode(env, `Bearer ${credential}`, now), secret: credential };
}
async function rig(deviceClass: FleetDeviceClass = "cpu", now = start, bundle = runtime) {
  const node = await enrol(now, bundle, deviceClass);
  await beat(node, now, deviceClass, bundle);
  return node;
}
const plan = async (patch: Partial<FleetAssignment> = {}): Promise<FleetAssignment> => ({
  schema: "scenographist.fleet-assignment/v1", device: "cpu", recipe, params: {}, inputs: [{ name: "take", kind: "scene-package", bytes: scene.length, sha256: await sha256Hex(scene) }],
  outputs: [{ name: "still", maxBytes: 64, mediaType: "image/png" }], limits: { wallClockMs: MINUTE, scratchBytes: 1024, inputBytes: 1024 }, ...patch });
const admit = async (tenant: string, id: string, { now = start, maxAttempts = 2, bundle = runtime, ...patch }: Partial<FleetAssignment> & { now?: number; maxAttempts?: number; bundle?: string } = {}) =>
  admitRenderJob(env, tenant, { id, pool: "local", requestId: `r-${id}`, runtimeSha256: bundle, minimumVram: 0, maxAttempts, assignment: await plan(patch), files: { take: scene } }, now);
async function lease(node: Node, now = start): Promise<Lease> {
  const got = await claimFixtureLease(env, node, now);
  if (!got) throw new Error("no work was offered");
  return got;
}
const still = async (n: number) => ({ name: "still", bytes: picture(n).length, sha256: await sha256Hex(picture(n)) });
const upload = async (node: Node, l: Lease, n: number, clock = () => start, on: Env = env) =>
  storeOutput(on, node, l.jobId, l.attemptId, "still", { ...await still(n), body: new Response(picture(n)).body }, clock);
const succeed = async (node: Node, l: Lease, n: number, now = start, on: Env = env) =>
  finishAttempt(on, node, l.jobId, l.attemptId, { status: "succeeded", outputs: [await still(n)] }, now);
const end = (node: Node, l: Lease, status: "failed" | "cancelled", now = start) =>
  finishAttempt(env, node, l.jobId, l.attemptId, { status, failure: status === "failed" ? "recipe" : "cancelled", outputs: [] }, now);
const operate = (action: FleetAction, target: string, now = start) =>
  runFleetOperation(env, "operator", { operationId: crypto.randomUUID(), action, target, reason: "Adversarial test" }, now);
const status = (id: string) => env.DB.prepare("SELECT status FROM fleet_fixture_jobs WHERE id=?").bind(id).first<string>("status");
const stored = async (tenant: string, under = "") => (await env.BUCKET.list({ prefix: `${fleetRoot("test", tenant)}/${under}` })).objects;
/** The same bindings, but `act` runs just before the first storage call named `call`. */
function interrupt(call: "get" | "head" | "put", act: () => Promise<unknown>): Env {
  let done = false;
  const BUCKET = new Proxy(env.BUCKET, { get(bucket, name) {
    const method = Reflect.get(bucket, name) as (...args: unknown[]) => unknown;
    return async (...args: unknown[]) => {
      if (name === call && !done) { done = true; await act(); }
      return method.apply(bucket, args);
    };
  } });
  return { ...env, BUCKET } as Env;
}

beforeEach(async () => {
  for (const tenant of tenants) { const keys = (await stored(tenant)).map(o => o.key); if (keys.length) await env.BUCKET.delete(keys); }
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools", "fleet_releases"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved'),('test',?,'approved')").bind(runtime, second),
    ...tenants.map(t => env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test',?,6,?)").bind(t, 600 * MINUTE)),
  ]);
});

describe("a node that lies", () => {
  it("a node that enrolled as a simulated GPU cannot become a genuine one with its next heartbeat", async () => {
    const node = await rig("gpu-simulated");
    await admit("tenant-a", "genuine", { device: "gpu" });
    expect(await claimFixtureLease(env, node, start)).toBeNull();
    await beat(node, start, "gpu").catch(() => undefined);
    expect(await claimFixtureLease(env, node, start)).toBeNull();
  });

  it("a node gets no work for a bundle other than the one it enrolled with", async () => {
    const node = await enrol();
    await beat(node, start, "cpu", second).catch(() => undefined);
    await admit("tenant-a", "other-bundle", { bundle: second });
    expect(await claimFixtureLease(env, node, start)).toBeNull();
  });

  it("a node that hands back every job is stopped before it dead-letters a tenant's queue", async () => {
    const node = await rig();
    for (const id of ["one", "two", "three", "four"]) await admit("tenant-a", id, { maxAttempts: 1 });
    for (let i = 0; i < 4; i++) {
      const work = await claimFixtureLease(env, node, start + i);
      if (work) await end(node, work, "cancelled", start + i);
    }
    expect((await fleetOverview(env, start + 5)).nodes[0].failing).toBe(true);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM fleet_fixture_jobs WHERE status='queued'").first("n")).toBe(1);
  });

  it("cannot take over a lease by naming it, whatever it reports about itself", async () => {
    const owner = await rig(), thief = await rig();
    await admit("tenant-a", "one");
    const work = await lease(owner);
    for (const act of [() => renewFixtureLease(env, thief, work.jobId, work.attemptId, start), () => upload(thief, work, 1), () => succeed(thief, work, 1), () => end(thief, work, "failed"),
      () => storeAttemptLog(env, { ...thief, id: owner.id }, work.jobId, work.attemptId, { entries: [] }, start)]) await expect(act()).rejects.toMatchObject(notCurrent);
    expect(await status("one")).toBe("leased");
  });
});

describe("races at one storage call", () => {
  it("a result whose lease ends while its outputs are checked is refused", async () => {
    const now = Date.now(), node = await rig("cpu", now);
    await admit("tenant-a", "one", { now });
    const work = await lease(node, now);
    await upload(node, work, 1, Date.now);
    await env.DB.prepare("UPDATE fleet_fixture_jobs SET deadline_ms=?").bind(Date.now() + 500).run();
    const slow = interrupt("head", async () => {
      const { deadline_ms: deadline } = (await env.DB.prepare("SELECT deadline_ms FROM fleet_fixture_jobs").first<{ deadline_ms: number }>())!;
      while (Date.now() <= deadline) await new Promise(done => setTimeout(done, 20));
    });
    // As the route calls it: with the clock, not with a time.
    const sent = finishAttempt(slow, node, work.jobId, work.attemptId, { status: "succeeded", outputs: [await still(1)] });
    await expect(sent).rejects.toMatchObject(notCurrent);
  });

  it.each(["job.cancel", "release.withdraw", "node.revoke"] as const)("%s between the output check and acceptance wins", async action => {
    for (const call of ["get", "head", "put"] as const) {
      const id = `job-${call}`, bundle = await sha256Hex(id);
      await operate("release.approve", bundle);
      const node = await rig("cpu", start, bundle);
      await admit("tenant-a", id, { bundle });
      const work = await lease(node), target = { "job.cancel": id, "release.withdraw": bundle, "node.revoke": node.id }[action];
      await upload(node, work, 1);
      await expect(succeed(node, work, 1, start, interrupt(call, () => operate(action, target)))).rejects.toMatchObject(notCurrent);
      expect(await status(id)).toBe(action === "job.cancel" ? "cancelled" : "queued");
      expect(await attemptReceipt(env, work.attemptId)).toBeNull();
      await expect(openRenderOutput(env, "tenant-a", id, "still")).rejects.toMatchObject({ status: 404 });
    }
  });

  it("a withdrawn bundle can do nothing more at any step", async () => {
    const node = await rig();
    await admit("tenant-a", "one");
    const work = await lease(node), { jobId, attemptId } = work;
    await upload(node, work, 1);
    await operate("release.withdraw", runtime);
    for (const act of [() => readInput(env, node, jobId, attemptId, "take", start), () => upload(node, work, 2), () => recordProgress(env, node, jobId, attemptId, { sequence: 9, checkpoint: "running" }, start),
      () => storeAttemptLog(env, node, jobId, attemptId, { entries: [] }, start), () => renewFixtureLease(env, node, jobId, attemptId, start), () => succeed(node, work, 1), () => end(node, work, "failed")])
      await expect(act()).rejects.toMatchObject(notCurrent);
    expect(await env.DB.prepare("SELECT outcome,failure,progress_sequence AS seq,receipt FROM fleet_fixture_attempts").first()).toEqual({ outcome: "expired", failure: null, seq: 0, receipt: null });
    expect(await stored("tenant-a", "logs/")).toHaveLength(0);
  });

  it("a refused first heartbeat does not count as a replacement for a node that was given up", async () => {
    const gone = await rig(), late = await enrol();
    await env.DB.prepare("UPDATE fleet_nodes SET desired_state='revoked',replacement_due_ms=? WHERE id=?").bind(start + MINUTE, gone.id).run();
    // `late` was let in, and is revoked before its heartbeat is written.
    await operate("node.revoke", late.id);
    await expect(beat(late)).rejects.toMatchObject(notCurrent);
    expect(await env.DB.prepare("SELECT replacement_due_ms AS due FROM fleet_nodes WHERE id=?").bind(gone.id).first("due")).toBe(start + MINUTE);
  });

  it("a grant stored while its machine is being destroyed is not left usable", async () => {
    const clock = new FakeClock(start), provider = new FakeProvider(clock), grants = new Map<string, number>();
    let waiting = [{ tenantId: "tenant-a" }], release = () => {};
    const held = new Promise<void>(done => { release = done; });
    const revoke = async (id: string) => { if (grants.has(id)) grants.set(id, 0); };
    const fleet: FleetView = { queued: async () => waiting, node: async () => null, revoke, revokeIfIdle: async id => { await revoke(id); return true; },
      storeGrant: async (id, expires) => { await held; grants.set(id, expires); return "code"; } };
    const provisioner = new FixtureProvisioner({ clock, provider, fleet, budget: { reserve: () => true, closeCapacity: () => undefined }, newId: () => "vm-1", enrolment: null,
      provisioning: { approval: "synthetic-fixture", farmTag: "farm", lifetimeMs: 60 * MINUTE, currency: "XTS", nodeMicros: 1 } });
    await provisioner.tick();
    const issued = provisioner.issueGrant("vm-1", { operator: true, lifetimeMs: MINUTE });
    waiting = [];
    await provisioner.tick();
    expect(provider.isRunning("vm-1")).toBe(false);
    release();
    await issued;
    expect(grants.get("vm-1") ?? 0).toBe(0);
  });
});

describe("files left behind", () => {
  it("a refused admission stores nothing", async () => {
    await env.DB.prepare("UPDATE fleet_fixture_quotas SET pending_cap=1 WHERE tenant_id='tenant-a'").run();
    await admit("tenant-a", "first");
    const before = (await stored("tenant-a")).length;
    await expect(admit("tenant-a", "refused", { params: { other: true } })).rejects.toMatchObject({ status: 429 });
    expect((await stored("tenant-a")).length).toBe(before);
  });

  it("an upload refused because its lease ended does not stay", async () => {
    const node = await rig();
    await admit("tenant-a", "one");
    const work = await lease(node);
    await expect(upload(node, work, 1, () => start, interrupt("put", () => cancelFixtureJob(env, "tenant-a", "one", start)))).rejects.toMatchObject(notCurrent);
    expect(await stored("tenant-a", "attempts/")).toHaveLength(0);
  });

  it("a repeated upload that ends after its result was accepted leaves the accepted file in place", async () => {
    const node = await rig();
    await admit("tenant-a", "one");
    const work = await lease(node);
    await upload(node, work, 1);
    // The second copy is refused, but it has the same key as the accepted one.
    await expect(upload(node, work, 1, () => start, interrupt("put", () => succeed(node, work, 1)))).rejects.toMatchObject(notCurrent);
    expect(new Uint8Array(await (await openRenderOutput(env, "tenant-a", "one", "still")).arrayBuffer())).toEqual(picture(1));
  });

  it("the clean-up removes files of rejected attempts, and only after a recorded number of days", async () => {
    const node = await rig(), DAY = 24 * 60 * MINUTE;
    await admit("tenant-a", "one");
    const lost = await lease(node);
    await upload(node, lost, 1);
    await end(node, lost, "failed");
    const won = await lease(node);
    await upload(node, won, 2);
    await succeed(node, won, 2);
    await admit("tenant-a", "running");
    const open = await lease(node);
    await upload(node, open, 3);
    await expect(expireAttemptFiles(env, { remove: true, now: start + 99 * DAY })).rejects.toMatchObject({ status: 409 });
    expect(await expireAttemptFiles(env, { days: 7, remove: true, now: start + DAY })).toMatchObject({ files: 0 });
    expect(await expireAttemptFiles(env, { days: 7, now: start + 8 * DAY })).toMatchObject({ files: 1, bytes: picture(1).length, removed: 0 });
    expect(await expireAttemptFiles(env, { days: 7, remove: true, now: start + 8 * DAY })).toMatchObject({ files: 1, removed: 1, next: null });
    // The accepted picture with its record, and the picture of the running attempt.
    expect((await stored("tenant-a", "attempts/")).map(o => o.key).filter(key => key.includes(lost.attemptId))).toHaveLength(0);
    expect(await stored("tenant-a", "attempts/")).toHaveLength(3);
    expect(new Uint8Array(await (await openRenderOutput(env, "tenant-a", "one", "still")).arrayBuffer())).toEqual(picture(2));
  });

  it("one attempt cannot store more for an output than its limit", async () => {
    const node = await rig();
    await admit("tenant-a", "one", { outputs: [{ name: "still", maxBytes: 16, mediaType: "image/png" }] });
    const work = await lease(node);
    for (let n = 0; n < 5; n++) await upload(node, work, n).catch(() => undefined);
    expect((await stored("tenant-a", "attempts/")).reduce((sum, o) => sum + o.size, 0)).toBeLessThanOrEqual(16);
  });

  it("a render job whose stored assignment is gone cannot be completed with a digest alone", async () => {
    const now = Date.now(), node = await rig("cpu", now);
    await admit("tenant-a", "one", { now });
    const { jobId, attemptId, manifestSha256 } = await lease(node, now);
    await env.BUCKET.delete(`${fleetRoot("test", "tenant-a")}/inputs/${manifestSha256}`);
    const res = await request("/api/fleet/v1/complete", { ...json("POST", { jobId, attemptId, resultSha256: "c".repeat(64) }), headers: { "Content-Type": "application/json", Authorization: `Bearer ${node.secret}` } });
    expect([res.status >= 400, await status("one")]).toEqual([true, "leased"]);
  });
});

describe("admission", () => {
  const plain = (id: string, patch: Partial<FixtureJob> = {}): FixtureJob => ({ id, pool: "local", requestId: `r-${id}`, manifestSha256: "d".repeat(64), recipeSha256: "b".repeat(64),
    runtimeSha256: runtime, minimumVram: 0, slots: 1, maxAttempts: 2, wallClockMs: MINUTE, deviceClass: "cpu", ...patch });
  const cost = 2 * (MINUTE + TRANSFER_MS);
  it("the same request sent many times at once is one job, and one ID never serves two tenants", async () => {
    const same = await Promise.allSettled(Array.from({ length: 8 }, () => admitFixtureJob(env, "tenant-a", plain("one"), start)));
    expect(same.every(r => r.status === "fulfilled")).toBe(true);
    // The same request under new job IDs, the same job ID for another tenant, and the same request ID for another tenant.
    const mixed = await Promise.allSettled([admitFixtureJob(env, "tenant-a", plain("two", { requestId: "r-one" }), start), admitFixtureJob(env, "tenant-b", plain("one"), start), admitFixtureJob(env, "tenant-b", plain("b-one", { requestId: "r-one" }), start)]);
    expect(mixed.map(r => r.status)).toEqual(["rejected", "rejected", "fulfilled"]);
    expect((await env.DB.prepare("SELECT id,tenant_id AS t FROM fleet_fixture_jobs ORDER BY id").all()).results).toEqual([{ id: "b-one", t: "tenant-b" }, { id: "one", t: "tenant-a" }]);
  });

  it("a dead lease does not hold the tenant's last place, and a job that keeps losing its node waits before each later try", async () => {
    await env.DB.prepare("UPDATE fleet_fixture_quotas SET pending_cap=1 WHERE tenant_id='tenant-a'").run();
    const node = await rig(), beating = async (now: number) => { await beat(node, now); return claimFixtureLease(env, node, now); };
    await admit("tenant-a", "one", { maxAttempts: 1 });
    await lease(node);
    // Nobody asks for work, and the only attempt has run out.
    await admit("tenant-a", "two", { now: start + MINUTE, maxAttempts: 4 });
    expect([await status("one"), await status("two")]).toEqual(["exhausted", "queued"]);
    expect(await beating(start + MINUTE)).toMatchObject({ attemptNumber: 1 });
    expect(await beating(start + 1.5 * MINUTE)).toMatchObject({ attemptNumber: 2 });
    expect(await beating(start + 2 * MINUTE)).toBeNull();
    expect(await beating(start + 2.25 * MINUTE)).toMatchObject({ attemptNumber: 3 });
  });

  it("new jobs, a requeue and a cancellation at once cannot commit more device time than the tenant has", async () => {
    await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=? WHERE tenant_id='tenant-a'").bind(2 * cost).run();
    await admitFixtureJob(env, "tenant-a", plain("dead", { maxAttempts: 2 }), start);
    await admitFixtureJob(env, "tenant-a", plain("kept"), start);
    await env.DB.prepare("UPDATE fleet_fixture_jobs SET status='exhausted',attempt_number=2,finished_ms=? WHERE id='dead'").bind(start).run();
    // One place is free. The cancellation frees one more.
    await Promise.allSettled([operate("job.requeue", "dead"), admitFixtureJob(env, "tenant-a", plain("new-1"), start), cancelFixtureJob(env, "tenant-a", "kept", start), operate("job.requeue", "dead"), admitFixtureJob(env, "tenant-a", plain("new-2"), start)]);
    const held = await env.DB.prepare("SELECT sum(attempt_limit_ms*(max_attempts-(attempt_number-attempt_base))) AS ms, count(*) AS n FROM fleet_fixture_jobs WHERE status='queued'").first<{ ms: number; n: number }>();
    expect(held).toEqual({ ms: 2 * cost, n: 2 });
  });
});

/** A small seeded generator (mulberry32), so a failure repeats. */
function seeded(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}
interface JobRow { id: string; tenant_id: string; status: string; attempt_id: string | null; node_id: string | null; device_class: FleetDeviceClass; runtime_digest: string; attempt_number: number; attempt_base: number; max_attempts: number; attempt_limit_ms: number; result_digest: string | null; deadline_ms: number | null }
interface AttemptRow { id: string; job_id: string; number: number; node_id: string; started_ms: number; finished_ms: number | null; outcome: string }

describe("several nodes and tenants at once", () => {
  it.each([1, 7, 42])("random work, faults and operator actions in any order break no rule (seed %i)", { timeout: 120_000 }, async seed => {
    const random = seeded(seed), below = (n: number) => Math.floor(random() * n), pick = <T>(list: readonly T[]) => list[below(list.length)];
    const classes = new Map<string, FleetDeviceClass>(), bundles = new Map<string, string>(), nodes: Node[] = [], leases: { node: Node; work: Lease; n: number }[] = [];
    const results = new Map<string, string>(), CAP = 90 * MINUTE;
    let now = start, admitted = 0, most = 0, withdrawn = false;
    await env.DB.prepare("UPDATE fleet_fixture_quotas SET compute_cap_ms=?").bind(CAP).run();
    const join = async (deviceClass: FleetDeviceClass, bundle: string) => { const node = await rig(deviceClass, now, bundle); classes.set(node.id, deviceClass); bundles.set(node.id, bundle); nodes.push(node); };
    for (const [c, b] of [["cpu", runtime], ["cpu", runtime], ["gpu", runtime], ["gpu", runtime], ["gpu-simulated", runtime], ["gpu", second], ["cpu", second], ["cpu", runtime], ["gpu", runtime], ["gpu", runtime], ["gpu-simulated", runtime], ["gpu-simulated", runtime]] as const) await join(c, b);
    const claim = async (node: Node) => { const work = await claimFixtureLease(env, node, now); if (work && !leases.some(l => l.work.attemptId === work.attemptId)) leases.push({ node, work, n: leases.length }); };
    // Old leases stay in the list, so stale nodes keep trying.
    const recent = () => { if (!leases.length) throw new ApiError(404, "Nothing leased yet"); return pick(leases.slice(-12)); };
    const actions: [weight: number, act: () => Promise<unknown>][] = [
      [6, () => admit(pick(tenants), `job-${++admitted}`, { now, device: pick(["cpu", "gpu", "gpu-simulated"] as const), bundle: random() < 0.8 ? runtime : second, maxAttempts: 1 + below(3) })],
      [16, () => claim(pick(nodes))],
      [4, async () => { const l = recent(); await renewFixtureLease(env, l.node, l.work.jobId, l.work.attemptId, now); }],
      [8, async () => { const l = recent(), at = now; await upload(l.node, l.work, l.n, () => at); await succeed(l.node, l.work, l.n, at); }],
      [2, async () => { const l = recent(), at = now; await upload(l.node, l.work, l.n, () => at); }],
      [3, async () => { const l = recent(); await end(l.node, l.work, random() < 0.8 ? "failed" : "cancelled", now); }],
      [2, async () => cancelFixtureJob(env, pick(tenants), `job-${1 + below(admitted + 1)}`, now)],
      [2, async () => operate("job.requeue", (await env.DB.prepare("SELECT id FROM fleet_fixture_jobs WHERE status='exhausted' ORDER BY id").first<string>("id")) ?? "none", now)],
      [2, () => operate(pick(["node.drain", "node.resume", "node.resume", "node.resume"] as const), pick(nodes).id, now)],
      [0.5, async () => { const node = pick(nodes); await operate("node.revoke", node.id, now); await join(classes.get(node.id)!, bundles.get(node.id) === second && withdrawn ? runtime : bundles.get(node.id)!); }],
    ];
    const total = actions.reduce((sum, [w]) => sum + w, 0);
    const act = async () => {
      let at = random() * total;
      const chosen = actions.find(([w]) => (at -= w) < 0)![1];
      // A refusal is a fair answer. Anything else, such as a failed constraint, is not.
      await chosen().catch(e => { if (!(e instanceof ApiError) || e.status >= 500) throw e; });
    };
    const check = async () => {
      const jobs = (await env.DB.prepare("SELECT * FROM fleet_fixture_jobs").all<JobRow>()).results, attempts = (await env.DB.prepare("SELECT * FROM fleet_fixture_attempts ORDER BY number").all<AttemptRow>()).results;
      const owner = new Map((await env.DB.prepare("SELECT id,tenant_id FROM fleet_nodes").all<{ id: string; tenant_id: string | null }>()).results.map(n => [n.id, n.tenant_id]));
      const running = jobs.filter(j => j.status === "leased"), broken: string[] = [], rule = (ok: boolean, text: string) => { if (!ok) broken.push(text); };
      most = Math.max(most, new Set(running.map(j => j.tenant_id)).size);
      rule(new Set(running.map(j => j.node_id)).size === running.length, "a node holds two jobs");
      rule(jobs.filter(j => ["queued", "leased"].includes(j.status)).length <= 20, "over the limit for everyone");
      for (const j of jobs) {
        const own = attempts.filter(a => a.job_id === j.id), open = own.filter(a => a.finished_ms === null), won = own.filter(a => a.outcome === "succeeded");
        rule(own.length === j.attempt_number && own.every((a, i) => a.number === i + 1), `${j.id}: attempt numbers`);
        rule(j.attempt_number - j.attempt_base <= j.max_attempts, `${j.id}: too many attempts`);
        rule(open.length === (j.status === "leased" ? 1 : 0) && open.every(a => a.id === j.attempt_id && a.node_id === j.node_id), `${j.id}: open attempts`);
        rule(won.length === (j.status === "succeeded" ? 1 : 0) && won.every(a => a.id === j.attempt_id), `${j.id}: accepted attempts`);
        rule(j.status !== "leased" || !withdrawn || j.runtime_digest !== second, `${j.id}: runs a withdrawn bundle`);
        for (const a of own) {
          rule(owner.get(a.node_id) === j.tenant_id, `${j.id}: on another tenant's node`);
          rule(j.device_class === "cpu" || classes.get(a.node_id) === j.device_class, `${j.id}: ${j.device_class} work on ${classes.get(a.node_id)}`);
          rule(bundles.get(a.node_id) === j.runtime_digest, `${j.id}: on a node with another bundle`);
          rule(a.finished_ms === null || (a.finished_ms >= a.started_ms && a.finished_ms - a.started_ms <= j.attempt_limit_ms), `${j.id}: time charged`);
        }
        if (j.status === "succeeded" && !results.has(j.id)) results.set(j.id, j.result_digest!);
        rule(!results.has(j.id) || (j.status === "succeeded" && results.get(j.id) === j.result_digest), `${j.id}: an accepted result changed`);
      }
      for (const t of tenants) {
        const own = jobs.filter(j => j.tenant_id === t), waiting = own.filter(j => ["queued", "leased"].includes(j.status)), ids = new Set(own.map(j => j.id));
        const spent = attempts.filter(a => ids.has(a.job_id) && a.finished_ms !== null).reduce((sum, a) => sum + a.finished_ms! - a.started_ms, 0);
        const promised = waiting.reduce((sum, j) => sum + j.attempt_limit_ms * (j.max_attempts - (j.attempt_number - j.attempt_base) + (j.status === "leased" ? 1 : 0)), 0);
        rule(waiting.length <= 6, `${t}: over its pending limit`);
        rule(spent + promised <= CAP, `${t}: over its device time`);
      }
      expect(broken).toEqual([]);
    };
    for (let step = 0; step < 120; step++) {
      now += below(8) === 0 ? below(35 * SECOND) : below(2 * SECOND);
      if (step % 3 === 0) for (const node of nodes) await beat(node, now, classes.get(node.id), bundles.get(node.id)).catch(() => undefined);
      if (step === 80) { withdrawn = true; await operate("release.withdraw", second, now); }
      await Promise.all(Array.from({ length: 2 + below(6) }, act));
      await check();
    }
    // The run did real work side by side, and every accepted result opens for its tenant only.
    expect(most).toBe(3);
    expect(results.size).toBeGreaterThan(10);
    const winners = (await env.DB.prepare("SELECT id,tenant_id,attempt_id FROM fleet_fixture_jobs WHERE status='succeeded'").all<JobRow>()).results;
    for (const j of winners) {
      const { n } = leases.find(l => l.work.attemptId === j.attempt_id)!;
      expect(new Uint8Array(await (await openRenderOutput(env, j.tenant_id, j.id, "still")).arrayBuffer())).toEqual(picture(n));
      await expect(openRenderOutput(env, tenants.find(t => t !== j.tenant_id)!, j.id, "still")).rejects.toMatchObject({ status: 404 });
    }
  });
});
