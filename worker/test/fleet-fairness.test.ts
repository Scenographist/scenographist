/** Sharing nodes between tenants without ever handing one over, on local D1. Time is passed in; no real machine or GPU. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { generateToken, hashToken } from "../auth/session";
import { rebalanceFrom } from "../services/fleet/fairness";
import { admitFixtureJob, claimFixtureLease, completeFixtureLease, fixtureQueueSummary } from "../services/fleet/leases";
import { authenticateFleetNode, enrollFleetNode, heartbeatFleetNode, type FleetIdentity } from "../services/fleet/registry";
import { finishAttempt } from "../services/fleet/transfer";

const at = Date.now(), SECOND = 1000, MINUTE = 60 * SECOND, GiB = 1024 ** 3;
const runtime = "a".repeat(64), recipe = "b".repeat(64), digest = "c".repeat(64);
/** Starving after 60 s, a turn of 10 minutes, 5 minutes to replace a node. */
const on = { ...env, FLEET_REBALANCE: "60,600,300" };

let beats = 0;
const beat = (node: FleetIdentity, now: number, vram = 24) => heartbeatFleetNode(env, node, { sequence: ++beats, agentBuild: "test",
  slots: [{ id: "slot-0", deviceId: "gpu-0", deviceClass: "gpu", vramBytes: vram * GiB, runtimeDigests: [runtime], recipeDigests: [recipe] }] }, now);
async function rig(now = at, vram = 24) {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, 'gpu')").bind(await hashToken(code), now + MINUTE).run();
  const { credential } = await enrollFleetNode(env, { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256: runtime }, now);
  const node = { ...await authenticateFleetNode(env, `Bearer ${credential}`, now), secret: credential };
  await beat(node, now, vram);
  return node;
}
const admit = (tenant: string, id: string, now = at, minimumVram = 12 * GiB, maxAttempts = 3) => admitFixtureJob(env, tenant, { id, pool: "local", requestId: `r-${id}`,
  manifestSha256: digest, recipeSha256: recipe, runtimeSha256: runtime, minimumVram, slots: 1, maxAttempts }, now);
const done = (node: FleetIdentity, l: { jobId: string; attemptId: string }, now: number) => completeFixtureLease(env, node, l.jobId, l.attemptId, digest, now);
/** Whether the node's identity still works. */
const alive = (node: { secret: string }, now: number) => authenticateFleetNode(env, `Bearer ${node.secret}`, now).then(() => true, () => false);
const quota = (tenant: string, cap = 5) => env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test',?,?,864000000)").bind(tenant, cap);

beforeEach(async () => {
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools", "fleet_releases"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved')").bind(runtime),
    quota("a"), quota("b"), quota("c"),
  ]);
});

it("reads its three times, and a mistake turns it off", () => {
  expect(rebalanceFrom({ FLEET_REBALANCE: "60,600,300" })).toEqual({ starvingMs: 60_000, turnMs: 600_000, replaceMs: 300_000 });
  for (const bad of [undefined, "", "on", "60", "60,600", "60,600,0", "60,-1,300", "60,x,300", "60,600,300,1", "1e9,1,1"]) expect(rebalanceFrom({ FLEET_REBALANCE: bad })).toBeNull();
});

it("a new node goes to the tenant with the fewest nodes, even when another has waited longer", async () => {
  for (const n of [1, 2, 3]) await admit("a", `a${n}`, at + n);
  await admit("b", "b1", at + 10);
  expect(await claimFixtureLease(env, await rig(), at + 20)).toMatchObject({ jobId: "a1" });
  expect(await claimFixtureLease(env, await rig(), at + 20)).toMatchObject({ jobId: "b1" });
  expect(await claimFixtureLease(env, await rig(), at + 20)).toMatchObject({ jobId: "a2" });
});

it("one spare node gives itself up for a starving tenant, and its replacement serves that tenant", async () => {
  const nodes = [await rig(), await rig(), await rig()];
  for (const n of [1, 2, 3, 4, 5]) await admit("a", `a${n}`, at + n);
  const first = await Promise.all(nodes.map(n => claimFixtureLease(on, n, at + 10)));
  await admit("b", "b1", at + SECOND);
  let now = at + 25 * SECOND;
  for (const [i, n] of nodes.entries()) { await beat(n, now); await done(n, first[i]!, now); }
  expect((await fixtureQueueSummary(env, now)).tenantsWithoutNode).toBe(1);
  // Not starving yet: the node keeps working for its own tenant.
  const early = (await claimFixtureLease(on, nodes[0], now))!;
  expect(early.jobId).toBe("a4");
  await done(nodes[0], early, now);
  now = at + 62 * SECOND;
  for (const n of nodes) await beat(n, now);
  // All three ask at once. Exactly one gives itself up.
  const got = await Promise.all(nodes.map(n => claimFixtureLease(on, n, now)));
  const gone = (await Promise.all(nodes.map(n => alive(n, now)))).map(a => !a);
  expect(gone.filter(Boolean)).toHaveLength(1);
  expect(got[gone.indexOf(true)]).toBeNull();
  expect(got.filter(Boolean).map(l => l!.jobId)).toEqual(["a5"]);
  // It never comes back, and never served anyone but its first tenant.
  expect(await claimFixtureLease(on, nodes[gone.indexOf(true)], now + 1)).toBeNull();
  const fresh = await rig(now + 30 * SECOND);
  expect(await claimFixtureLease(on, fresh, now + 30 * SECOND)).toMatchObject({ jobId: "b1" });
  const served = await env.DB.prepare("SELECT max(n) FROM (SELECT count(DISTINCT j.tenant_id) AS n FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id GROUP BY a.node_id)").first("max(n)");
  expect(served).toBe(1);
});

it("a tenant's only node keeps its turn while it has work, and goes earlier when it has none", async () => {
  const only = await rig();
  await admit("a", "a1");
  await done(only, (await claimFixtureLease(on, only, at))!, at + SECOND);
  await admit("a", "a2", at + SECOND);
  await admit("b", "b1", at + SECOND);
  let now = at + 9 * MINUTE;
  await beat(only, now);
  const second = (await claimFixtureLease(on, only, now))!;
  expect(second.jobId).toBe("a2");
  // Never in the middle of a job, even when the turn is over.
  await admit("a", "a3", now);
  now = at + 9 * MINUTE + 29 * SECOND;
  expect(await claimFixtureLease(on, only, now)).toMatchObject({ jobId: "a2" });
  await done(only, second, now);
  now = at + 11 * MINUTE;
  await beat(only, now);
  expect(await claimFixtureLease(on, only, now)).toBeNull();
  expect(await alive(only, now)).toBe(false);

  const idle = await rig(now);
  await env.DB.prepare("DELETE FROM fleet_fixture_attempts").run();
  await env.DB.prepare("DELETE FROM fleet_fixture_jobs").run();
  await env.DB.prepare("UPDATE fleet_nodes SET replacement_due_ms=NULL").run();
  await admit("a", "a4", now);
  await done(idle, (await claimFixtureLease(on, idle, now))!, now);
  await admit("b", "b2", now);
  await beat(idle, now + 61 * SECOND);
  await claimFixtureLease(on, idle, now + 61 * SECOND);
  expect(await alive(idle, now + 61 * SECOND)).toBe(false);
});

it("gives up nothing when it is off, when it would not help, or when a free node is there", async () => {
  const node = await rig(), now = at + 20 * MINUTE;
  await admit("a", "a1");
  await done(node, (await claimFixtureLease(on, node, at))!, at);
  const ask = async (e: typeof env) => { await beat(node, now); await claimFixtureLease(e, node, now); return alive(node, now); };
  // Too large for this machine: a new one of the same kind could not serve it either.
  await admit("b", "large", at, 48 * GiB);
  expect(await ask(on)).toBe(true);
  await admit("b", "b1", at);
  expect(await ask(env)).toBe(true);
  await env.DB.prepare("UPDATE fleet_pools SET dispatch_enabled=0").run();
  expect(await ask(on)).toBe(true);
  await env.DB.prepare("UPDATE fleet_pools SET dispatch_enabled=1").run();
  const spare = await rig(now);
  expect(await ask(on)).toBe(true);
  await env.DB.prepare("DELETE FROM fleet_nodes WHERE id=?").bind(spare.id).run();
  expect(await ask(on)).toBe(false);
});

/**
 * Three machines, four tenants, uneven demand, for 40 minutes of made-up time. A machine whose node is refused is
 * rebuilt in 90 seconds. One machine is lost, one lease is abandoned and tenant "storm" sends work that always fails.
 */
async function simulate(service: typeof env) {
  await env.DB.batch([quota("d"), quota("storm", 2)]);
  type Machine = { node: Awaited<ReturnType<typeof rig>> | null; back: number; job: { l: { jobId: string; attemptId: string }; until: number; dropped: boolean } | null };
  const machines: Machine[] = [];
  for (let i = 0; i < 3; i++) machines.push({ node: await rig(), back: 0, job: null });
  const demand: Record<string, number> = { a: 5, b: 1, c: 1, d: 1, storm: 2 }, sent: Record<string, number> = {}, admitted = new Map<string, number>(), waits: Record<string, number[]> = {};
  let refusedFirst = 0, abandoned = false;
  for (let now = at; now < at + 40 * MINUTE; now += 10 * SECOND) {
    // Every tenant keeps its own number of jobs open.
    const open = new Map((await env.DB.prepare("SELECT tenant_id AS t, count(*) AS n FROM fleet_fixture_jobs WHERE status IN ('queued','leased') GROUP BY tenant_id").all<{ t: string; n: number }>()).results.map(r => [r.t, r.n]));
    for (const [tenant, want] of Object.entries(demand)) for (let n = open.get(tenant) ?? 0; n < want; n++) {
      const id = `${tenant}-${sent[tenant] = (sent[tenant] ?? 0) + 1}`;
      await admit(tenant, id, now).then(() => admitted.set(id, now), () => { if (!n) refusedFirst += 1; });
    }
    for (const m of machines) {
      if (!m.node) { if (now >= m.back) m.node = await rig(now); else continue; }
      const { node } = m;
      const refused = () => { m.node = null; m.job = null; m.back = now + 90 * SECOND; };
      if (!await alive(node, now)) { refused(); continue; }
      if (m === machines[2] && now === at + 5 * MINUTE) { refused(); continue; } // The machine is gone; nobody tells the service.
      await beat(node, now);
      if (m.job) {
        if (now < m.job.until) continue;
        if (m.job.dropped) { /* Its lease ran out; the node says nothing about it. */ }
        else if (m.job.l.jobId.startsWith("storm")) await finishAttempt(env, node, m.job.l.jobId, m.job.l.attemptId, { status: "failed", failure: "recipe", outputs: [] }, now);
        else await done(node, m.job.l, now);
        m.job = null;
      }
      const l = await claimFixtureLease(service, node, now);
      if (!l) continue;
      const tenant = l.jobId.split("-")[0];
      if (l.attemptNumber === 1) (waits[tenant] ??= []).push(now - admitted.get(l.jobId)!);
      const dropped: boolean = !abandoned && now > at + 8 * MINUTE;
      abandoned ||= dropped;
      m.job = { l, until: now + (dropped ? 40 : 20) * SECOND, dropped };
    }
  }
  const finished = Object.fromEntries((await env.DB.prepare("SELECT tenant_id AS t, count(*) AS n FROM fleet_fixture_jobs WHERE status='succeeded' GROUP BY tenant_id").all<{ t: string; n: number }>()).results.map(r => [r.t, r.n]));
  const mixed = await env.DB.prepare("SELECT count(*) AS n FROM (SELECT 1 FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id GROUP BY a.node_id HAVING count(DISTINCT j.tenant_id)>1)").first<number>("n");
  const given = await env.DB.prepare("SELECT count(*) AS n FROM fleet_nodes WHERE desired_state='revoked'").first<number>("n");
  // Work that never started counts with the time it has waited so far.
  for (const w of (await env.DB.prepare("SELECT tenant_id AS t, queued_ms AS q FROM fleet_fixture_jobs WHERE status='queued' AND attempt_number=0").all<{ t: string; q: number }>()).results) (waits[w.t] ??= []).push(at + 40 * MINUTE - w.q);
  const longest = Object.fromEntries(Object.entries(waits).map(([t, w]) => [t, Math.max(...w) / SECOND]));
  return { finished, longest, mixed, given, refusedFirst };
}

it("three machines serve five tenants through a lost machine, an abandoned lease and work that always fails", { timeout: 120_000 }, async () => {
  const shared = await simulate(on);
  console.log("shared", JSON.stringify(shared));
  expect(shared.mixed).toBe(0);
  expect(shared.refusedFirst).toBe(0);
  // Proposed limits, not decided ones: nobody waits longer than one turn and two rebuilds, and equal demand gets an equal share.
  expect(Math.max(...Object.values(shared.longest))).toBeLessThanOrEqual(15 * 60);
  const equal = ["b", "c", "d"].map(t => shared.finished[t] ?? 0);
  expect(Math.min(...equal)).toBeGreaterThanOrEqual(0.8 * Math.max(...equal));
});

it("without it, the same demand leaves tenants with nothing", { timeout: 120_000 }, async () => {
  const fixed = await simulate(env);
  console.log("fixed", JSON.stringify(fixed));
  expect(fixed.mixed).toBe(0);
  expect(Math.max(...Object.values(fixed.longest))).toBeGreaterThan(35 * 60);
});
