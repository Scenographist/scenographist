/**
 * #451 on the fake provider and a fake clock, against the real D1 registry and
 * lease code. No provider account, network call or GPU.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { generateToken, hashToken } from "../auth/session";
import { authenticateFleetNode, enrollFleetNode, heartbeatFleetNode } from "../services/fleet/registry";
import { admitFixtureJob, claimFixtureLease, completeFixtureLease } from "../services/fleet/leases";
import { FakeClock, FakeProvider } from "../../native/cloud/lifecycle";
import { FixturePeriodBudget, type FixtureCaps } from "../../native/cloud/period-budget";
import { FixtureProvisioner, type FixtureEnrolment, type FixtureProvisioning, type FleetView } from "../../native/cloud/provision";
import { ScheduledSweep, type SweepEvent } from "../../native/cloud/sweep";
import { recordSweepEvents, sweepHistory } from "../services/fleet/sweeps";
import { EgressRefused, providerApi } from "../../native/cloud/egress";

const HOUR = 3_600_000, GiB = 1024 ** 3;
const runtime = "a".repeat(64), recipe = "b".repeat(64), digest = "c".repeat(64), manifest = "d".repeat(64);
const start = Date.UTC(2026, 11, 23, 8);
const caps: FixtureCaps = { approval: "synthetic-fixture", currency: "XTS", dailyMicros: 1000, monthlyMicros: 5000, concurrentNodes: 2, maximumLifetimeMs: HOUR };
const provisioning: FixtureProvisioning = { approval: "synthetic-fixture", farmTag: "fixture-farm", lifetimeMs: HOUR, currency: "XTS", nodeMicros: 10 };
const enrolment: FixtureEnrolment = { approval: "synthetic-fixture", grantLifetimeMs: 60_000, nodeCap: 2 };

let clock: FakeClock, provider: FakeProvider, grants: Map<string, string>;

/** The registry and scheduler rows, read the way the provisioner needs them. */
const fleet: FleetView = {
  queued: async () => (await env.DB.prepare(
    "SELECT tenant_id AS tenantId FROM fleet_fixture_jobs WHERE status='queued' AND slots_required=1 ORDER BY queued_ms,id").all<{ tenantId: string }>()).results,
  node: async (id) => {
    const row = await env.DB.prepare(
      `SELECT tenant_id AS tenantId, desired_state='revoked' AS revoked,
         EXISTS (SELECT 1 FROM fleet_fixture_jobs j WHERE j.node_id=n.id AND j.status='leased') AS leased
         FROM fleet_nodes n WHERE enrollment_digest=?`).bind(grants.get(id) ?? "").first<{ tenantId: string | null; revoked: number; leased: number }>();
    return row && { tenantId: row.tenantId, revoked: !!row.revoked, leased: !!row.leased };
  },
  revokeIfIdle: async (id) => {
    const digest = grants.get(id) ?? "";
    await env.DB.batch([
      env.DB.prepare("UPDATE fleet_enrollment_grants SET expires_ms=0 WHERE digest=? AND NOT EXISTS (SELECT 1 FROM fleet_nodes WHERE enrollment_digest=?)").bind(digest, digest),
      env.DB.prepare(`UPDATE fleet_nodes SET desired_state='revoked' WHERE enrollment_digest=?
        AND NOT EXISTS (SELECT 1 FROM fleet_fixture_jobs j WHERE j.node_id=fleet_nodes.id AND j.status='leased')`).bind(digest),
    ]);
    const left = await env.DB.prepare("SELECT count(*) AS n FROM fleet_nodes WHERE enrollment_digest=? AND desired_state<>'revoked'").bind(digest).first<number>("n");
    return left === 0;
  },
  revoke: async (id) => {
    await env.DB.batch([
      env.DB.prepare("UPDATE fleet_enrollment_grants SET expires_ms=0 WHERE digest=?").bind(grants.get(id) ?? ""),
      env.DB.prepare("UPDATE fleet_nodes SET desired_state='revoked' WHERE enrollment_digest=?").bind(grants.get(id) ?? ""),
    ]);
  },
  storeGrant: async (id, expiresMs) => {
    const code = generateToken(), hash = await hashToken(code);
    await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'cloud', ?, 'gpu')").bind(hash, expiresMs).run();
    grants.set(id, hash);
    return code;
  },
};

function build(options: Partial<{ caps: FixtureCaps | null; provisioning: FixtureProvisioning | null; enrolment: FixtureEnrolment | null }> = {}) {
  let n = 0;
  const { caps: limits, provisioning: plan, enrolment: enrol } = { caps, provisioning, enrolment: null, ...options };
  return new FixtureProvisioner({ clock, provider, fleet, budget: new FixturePeriodBudget(limits), newId: () => `vm-${++n}`, provisioning: plan, enrolment: enrol });
}
const enroll = (code: string) =>
  enrollFleetNode(env, { code, environment: "test", pool: "cloud", name: "Cloud node", agentBuild: "test", runtimeSha256: runtime }, clock.now());
async function boot(provisioner: FixtureProvisioner, id: string) {
  const code = await provisioner.issueGrant(id, { operator: true, lifetimeMs: 60_000 });
  const identity = await enroll(code!);
  const node = await authenticateFleetNode(env, `Bearer ${identity.credential}`, clock.now());
  await heartbeatFleetNode(env, node, { sequence: 1, agentBuild: "test",
    slots: [{ id: "slot-one", deviceId: "gpu-one", deviceClass: "gpu", vramBytes: 16 * GiB, runtimeDigests: [runtime], recipeDigests: [recipe] }] }, clock.now());
  return node;
}
const queue = (tenant: string, id: string) => admitFixtureJob(env, tenant, {
  id, pool: "cloud", requestId: "request-" + id, manifestSha256: manifest, recipeSha256: recipe, runtimeSha256: runtime, minimumVram: 8 * GiB, slots: 1, maxAttempts: 2,
}, clock.now());
const running = () => [...provider.resources.values()].filter(r => r.kind === "instance" && r.state === "running").map(r => r.id);
const creates = () => provider.calls.filter(c => c.op === "create").map(c => c.teardownId);
const actions = (p: FixtureProvisioner) => p.events.map(e => e.action);

beforeEach(async () => {
  clock = new FakeClock(start); provider = new FakeProvider(clock); grants = new Map();
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','cloud','cloud-ephemeral',1)"),
    env.DB.prepare("DELETE FROM fleet_releases"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved')").bind(runtime),
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',5,86400000),('test','tenant-b',5,86400000)"),
  ]);
});

it("scales from zero to the node limit and back to zero", async () => {
  const p = build();
  await p.tick();
  expect(running()).toEqual([]);
  for (const id of ["one", "two", "three"]) await queue("tenant-a", id);
  await Promise.all([p.tick(), p.tick()]);
  expect(running()).toEqual(["vm-1", "vm-2"]);
  expect(actions(p)).toContain("create-refused");
  const nodes = [await boot(p, "vm-1"), await boot(p, "vm-2")];
  for (let done = 0; done < 3;) for (const node of nodes) {
    const lease = await claimFixtureLease(env, node, clock.now());
    if (!lease) continue;
    await p.tick();
    // The working machine stays; an idle one leaves once no job is waiting for it.
    expect(running()).toContain(node === nodes[0] ? "vm-1" : "vm-2");
    expect(running().length).toBeLessThanOrEqual(2);
    await completeFixtureLease(env, node, lease.jobId, lease.attemptId, digest, clock.now());
    done++;
  }
  await p.tick();
  expect(running()).toEqual([]);
  expect(provider.leftovers()).toEqual([]);
  expect(p.held().size).toBe(0);
  // The destroyed machines' credentials are refused from then on.
  await queue("tenant-a", "later");
  for (const node of nodes) expect(await claimFixtureLease(env, node, clock.now())).toBeNull();
});

it.each([
  ["no provisioning approval", { provisioning: null }],
  ["no approved caps", { caps: null }],
  ["the spend cap", { caps: { ...caps, dailyMicros: 9 } }],
  ["the lifetime limit", { caps: { ...caps, maximumLifetimeMs: HOUR - 1 } }],
])("creates nothing past %s, and records it", async (_name, options) => {
  const p = build(options);
  await queue("tenant-a", "one");
  await p.tick();
  expect(provider.calls).toEqual([]);
  expect(actions(p)).toEqual(["create-refused"]);
});

it("makes one machine for one job when passes overlap, and does not count a working machine as spare", async () => {
  const p = build();
  await queue("tenant-a", "one");
  await Promise.all([p.tick(), p.tick()]);
  expect(creates()).toEqual(["vm-1"]);
  await claimFixtureLease(env, await boot(p, "vm-1"), clock.now());
  await queue("tenant-a", "two");
  await p.tick();
  expect(creates()).toEqual(["vm-1", "vm-2"]);
  await env.DB.prepare("DELETE FROM fleet_fixture_jobs WHERE status='queued'").run();
  await Promise.all([p.tick(), p.tick()]);
  expect(p.events.filter(e => e.action === "destroyed").map(e => e.instanceId)).toEqual(["vm-2"]);
});

it("repeats a create whose answer was lost, without making a second machine", async () => {
  const p = build();
  provider.loseCreateAnswers = 1;
  await queue("tenant-a", "one");
  await p.tick();
  expect(p.held()).toEqual(new Set(["vm-1"]));
  await p.tick();
  expect(creates()).toEqual(["vm-1"]);
  expect(actions(p)).toEqual(["create-unconfirmed", "created"]);
});

it("the provider stops a node at its lifetime with the control plane gone, and the next pass revokes it", async () => {
  const p = build();
  await queue("tenant-a", "one");
  await p.tick();
  const node = await boot(p, "vm-1");
  clock.advance(HOUR); provider.tick();
  expect(running()).toEqual([]);
  await env.DB.prepare("DELETE FROM fleet_fixture_jobs").run();
  await p.tick();
  expect(p.held().size).toBe(0);
  await expect(authenticateFleetNode(env, `Bearer ${"x".repeat(43)}`, clock.now())).rejects.toMatchObject({ status: 401 });
  expect(await env.DB.prepare("SELECT desired_state FROM fleet_nodes WHERE id=?").bind(node.id).first("desired_state")).toBe("revoked");
  expect(() => provider.createInstance({ instanceId: "no-end", farmTag: "fixture-farm", endsAtMs: NaN })).toThrow("maximum lifetime");
});

it("keeps retrying a failed destroy and holds its place in the node limit until it is gone", async () => {
  const p = build({ caps: { ...caps, concurrentNodes: 1 } });
  await queue("tenant-a", "one");
  await p.tick();
  await env.DB.prepare("DELETE FROM fleet_fixture_jobs").run();
  provider.failDeletes = 1;
  await p.tick();
  expect(running()).toEqual(["vm-1"]);
  clock.advance(1);
  await queue("tenant-b", "two");
  await p.tick();
  expect(creates()).toEqual(["vm-1", "vm-2"]);
  expect(running()).toEqual(["vm-2"]);
});

it("never gives one machine two tenants' jobs", async () => {
  const p = build({ caps: { ...caps, concurrentNodes: 1 } });
  await queue("tenant-a", "a-job"); clock.advance(1); await queue("tenant-b", "b-job");
  await p.tick();
  const first = await boot(p, "vm-1");
  const lease = (await claimFixtureLease(env, first, clock.now()))!;
  expect(lease.jobId).toBe("a-job");
  await completeFixtureLease(env, first, lease.jobId, lease.attemptId, digest, clock.now());
  expect(await claimFixtureLease(env, first, clock.now())).toBeNull();
  clock.advance(1);
  await p.tick();
  const [replacement, ...more] = running();
  expect(more).toEqual([]);
  expect(replacement).not.toBe("vm-1");
  const second = await boot(p, replacement);
  expect((await claimFixtureLease(env, second, clock.now()))?.jobId).toBe("b-job");
  const pairs = await env.DB.prepare(
    "SELECT a.node_id, count(DISTINCT j.tenant_id) AS tenants FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id GROUP BY a.node_id").all<{ tenants: number }>();
  expect(pairs.results.map(r => r.tenants)).toEqual([1, 1]);
});

it("does not destroy a node that takes a lease between the check and the revocation", async () => {
  const p = build();
  await queue("tenant-a", "one");
  await p.tick();
  const node = await boot(p, "vm-1");
  const queued = vi.spyOn(fleet, "queued").mockImplementationOnce(async () => []);
  const read = fleet.node;
  const spy = vi.spyOn(fleet, "node").mockImplementationOnce(async (id) => {
    const seen = await read(id);
    await claimFixtureLease(env, node, clock.now());
    return seen;
  });
  await p.tick();
  queued.mockRestore(); spy.mockRestore();
  expect(running()).toEqual(["vm-1"]);
  expect((await claimFixtureLease(env, node, clock.now()))?.jobId).toBe("one");
});

it("issues no grant by itself until enrolment is approved, and then only within its limits", async () => {
  const p = build();
  for (const id of ["one", "two"]) await queue("tenant-a", id);
  await p.tick();
  expect(await p.issueGrant("vm-1", { operator: false })).toBeNull();
  expect(await env.DB.prepare("SELECT count(*) AS n FROM fleet_enrollment_grants").first("n")).toBe(0);

  provider = new FakeProvider(clock);
  const auto = build({ enrolment: { ...enrolment, nodeCap: 1 } });
  await auto.tick();
  expect(await auto.issueGrant("vm-9", { operator: false })).toBeNull();
  const code = (await auto.issueGrant("vm-1", { operator: false }))!;
  expect(await auto.issueGrant("vm-1", { operator: false })).toBeNull();
  expect(await auto.issueGrant("vm-2", { operator: false })).toBeNull();
  await enroll(code);
  await expect(enroll(code)).rejects.toMatchObject({ status: 401 });
  expect(auto.events.filter(e => e.action.startsWith("grant")).map(e => e.reason)).toEqual([
    "not a running instance of this provisioner", "single use", "grant already issued", "enrolled node limit"]);
  expect(JSON.stringify(auto.events)).not.toContain(code);
});

it("refuses an expired grant, and revoking a node stops its leases and removes the machine", async () => {
  const p = build();
  for (const id of ["one", "two"]) await queue("tenant-a", id);
  await p.tick();
  const code = (await p.issueGrant("vm-1", { operator: true, lifetimeMs: 1000 }))!;
  clock.advance(1000);
  await expect(enroll(code)).rejects.toMatchObject({ status: 401 });
  const node = await boot(p, "vm-2");
  await p.revokeNode("vm-2");
  expect(await claimFixtureLease(env, node, clock.now())).toBeNull();
  await p.tick();
  expect(running()).not.toContain("vm-2");
});

it("the independent sweep removes a machine the provisioner lost track of, and keeps the ones it holds", async () => {
  const p = build();
  await queue("tenant-a", "one");
  await p.tick();
  provider.createInstance({ instanceId: "orphan", farmTag: "fixture-farm", endsAtMs: clock.now() + HOUR });
  const events: SweepEvent[] = [];
  const sweep = new ScheduledSweep({ clock, provider, farmTag: "fixture-farm", standing: new Set(), intervalMs: 1000,
    leases: () => ({ state: "complete", activeTeardowns: p.held() }), report: e => events.push(e) });
  clock.advance(1000); sweep.tick();
  expect(running()).toEqual(["vm-1"]);
  expect(events.filter(e => e.action === "destroyed").map(e => e.resourceId).sort()).toEqual(["orphan", "orphan-disk"]);
  // The admin page shows what was removed, once, however often the report arrives.
  await recordSweepEvents(env, events);
  await recordSweepEvents(env, events);
  expect((await sweepHistory(env)).map(e => [e.action, e.resourceId, e.kind])).toEqual([["destroyed", "orphan", "instance"], ["destroyed", "orphan-disk", "disk"]]);
  await expect(recordSweepEvents(env, [{ ...events[0], reason: "https://provider.invalid/?token=secret" }])).rejects.toThrow();
  await expect(sweepHistory({ ...env, ENVIRONMENT: "production" })).rejects.toMatchObject({ status: 404 });
});

it("sends only listed method and path pairs to the provider and never repeats the token elsewhere", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  let answer = () => Response.json({ ok: true });
  const api = providerApi({ origin: "https://control.provider.invalid", token: "synthetic-token",
    rules: [{ method: "POST", path: "/v1/instances" }, { method: "DELETE", path: "/v1/instances/:id" }],
    fetch: async (url, init) => { sent.push({ url, init }); return answer(); } });
  await api("POST", "/v1/instances", { endsAt: 1 });
  await api("DELETE", "/v1/instances/vm-1");
  expect(sent.map(s => `${s.init.method} ${s.url}`)).toEqual([
    "POST https://control.provider.invalid/v1/instances", "DELETE https://control.provider.invalid/v1/instances/vm-1"]);
  for (const [method, path] of [["GET", "/v1/instances"], ["POST", "/v1/inference"], ["POST", "/v1/instances/"], ["POST", "/v1/instances?x=1"],
    ["DELETE", "/v1/instances/../inference"], ["DELETE", "/v1/instances/%2e%2e"], ["POST", "@inference.provider.invalid/v1/instances"], ["POST", "//inference.provider.invalid"]] as const)
    await expect(api(method, path)).rejects.toBeInstanceOf(EgressRefused);
  expect(sent).toHaveLength(2);
  answer = () => new Response(null, { status: 307, headers: { location: "https://inference.provider.invalid/" } });
  await expect(api("POST", "/v1/instances")).rejects.toThrow("redirect");
  expect(sent).toHaveLength(3);
  expect(() => providerApi({ origin: "http://control.provider.invalid", rules: [], token: "t", fetch })).toThrow(EgressRefused);
});
