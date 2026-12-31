import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { createApp } from "../index";
import { generateToken, hashToken } from "../auth/session";
import { fleetRegistrySnapshotSchema } from "../../shared/fleet";
import sampleRegistry from "../../docs/evidence/fleet-registry/registry-v1.json";
import { authenticateFleetNode, enrollFleetNode, FRESHNESS_MS, fleetOverview, heartbeatFleetNode, machineReady } from "../services/fleet/registry";
import { json, makeSuperAdmin, registerUser, request, requestAs, resetDatabase } from "./helpers";

const prefix = "/api/fleet/v1";
const fixtureSlots = [{ id: "slot-0", deviceId: "gpu-0", deviceClass: "gpu" as const, vramBytes: 16 * 1024 ** 3, runtimeDigests: ["a".repeat(64)], recipeDigests: ["b".repeat(64)] }];
const announce = { sequence: 1, agentBuild: "fixture-1", slots: fixtureSlots };
async function grant(pool: string, expires = Date.now() + 60_000, environment = "test") {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants (digest, environment, pool_id, expires_ms, device_class) VALUES (?, ?, ?, ?, 'gpu')")
    .bind(await hashToken(code), environment, pool, expires).run();
  return { code, environment, pool, name: "Repeated Host", agentBuild: "fixture-1", runtimeSha256: "a".repeat(64) };
}
function nodeRequest(action: string, credential: string, data: unknown) {
  const init = json("POST", data);
  return request(`${prefix}/${action}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${credential}` } });
}

beforeEach(async () => {
  await resetDatabase();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM fleet_nodes"),
    env.DB.prepare("DELETE FROM fleet_enrollment_grants"),
    env.DB.prepare("DELETE FROM fleet_pools"),
    env.DB.prepare("INSERT OR REPLACE INTO fleet_releases VALUES ('test',?,'approved'),('elsewhere',?,'approved')").bind("a".repeat(64), "a".repeat(64)),
    env.DB.prepare("INSERT INTO fleet_pools (environment,id,site_class) VALUES ('test','studio','studio'),('test','dedicated','dedicated'),('elsewhere','studio','studio')"),
  ]);
});

it("consumes a code atomically and separates equal host names across pools", async () => {
  const input = await grant("studio");
  const replies = await Promise.all([request(prefix + "/enroll", json("POST", input)), request(prefix + "/enroll", json("POST", input))]);
  expect(replies.map(response => response.status).sort()).toEqual([201, 401]);
  const first = await replies.find(response => response.ok)!.json<{nodeId: string; credential: string}>();
  const dedicated = await request(prefix + "/enroll", json("POST", await grant("dedicated")));
  expect(dedicated.status).toBe(201);
  const second = await dedicated.json<{nodeId: string}>();
  expect(first.nodeId).not.toBe(second.nodeId);
  const stored = await env.DB.prepare("SELECT credential_digest FROM fleet_nodes WHERE id = ?").bind(first.nodeId).first<string>("credential_digest");
  expect(stored).toBe(await hashToken(first.credential));
  expect(await request(prefix + "/enroll", json("POST", await grant("studio", Date.now() - 1)))).toHaveProperty("status", 401);
  expect(await request(prefix + "/enroll", json("POST", await grant("studio", undefined, "elsewhere")))).toHaveProperty("status", 401);
});

it("fences replay, stale credentials and revoked nodes, with server-observed freshness", async () => {
  const clock = 2_000_000;
  const node = await enrollFleetNode(env, await grant("studio", clock + 10_000), clock);
  const auth = await authenticateFleetNode(env, `Bearer ${node.credential}`, clock);
  expect((await fleetOverview(env, clock)).nodes[0]).toMatchObject({
    status: "offline", heartbeatStatus: "unreported", credentialStatus: "valid", lastSeen: null,
  });
  await heartbeatFleetNode(env, auth, announce, clock);
  await expect(heartbeatFleetNode(env, auth, announce, clock + FRESHNESS_MS - 1)).rejects.toMatchObject({ status: 409 });
  expect((await fleetOverview(env, clock + FRESHNESS_MS - 1)).nodes[0]).toMatchObject({ status: "online", heartbeatStatus: "fresh" });
  expect((await fleetOverview(env, clock + FRESHNESS_MS)).nodes[0]).toMatchObject({
    status: "offline", heartbeatStatus: "stale", lastSeen: new Date(clock).toISOString(),
  });

  const live = await enrollFleetNode(env, await grant("dedicated"));
  expect((await nodeRequest("heartbeat", live.credential, announce)).status).toBe(204);
  expect((await nodeRequest("heartbeat", live.credential, { ...announce, sequence: 2, slots: [fixtureSlots[0], { ...fixtureSlots[0], id: "second" }] })).status).toBe(400);
  const rotated = await nodeRequest("rotate", live.credential, {});
  expect(rotated.status).toBe(200);
  const current = await rotated.json<{credential: string}>();
  expect((await nodeRequest("heartbeat", live.credential, { ...announce, sequence: 2 })).status).toBe(401);
  expect((await nodeRequest("heartbeat", current.credential, { ...announce, sequence: 2 })).status).toBe(204);
  await env.DB.prepare("UPDATE fleet_nodes SET desired_state = 'revoked' WHERE id = ?").bind(live.nodeId).run();
  expect((await nodeRequest("rotate", current.credential, {})).status).toBe(401);
  expect((await fleetOverview(env)).nodes.find(row => row.id === live.nodeId)).toMatchObject({
    status: "revoked", desiredState: "revoked", credentialStatus: "revoked",
  });
});

it("keeps fresh heartbeats and expired credentials distinct at the exact deadline", async () => {
  const clock = 2_000_000;
  const node = await enrollFleetNode(env, await grant("studio", clock + 10_000), clock);
  const auth = await authenticateFleetNode(env, `Bearer ${node.credential}`, clock);
  const expiry = Date.parse(node.credentialExpiresAt);
  await heartbeatFleetNode(env, auth, announce, expiry - 1);
  expect((await fleetOverview(env, expiry - 1)).nodes[0]).toMatchObject({
    status: "online", heartbeatStatus: "fresh", credentialStatus: "valid",
  });
  await expect(authenticateFleetNode(env, `Bearer ${node.credential}`, expiry)).rejects.toMatchObject({ status: 401 });
  expect((await fleetOverview(env, expiry)).nodes[0]).toMatchObject({
    status: "offline", heartbeatStatus: "fresh", credentialStatus: "expired", desiredState: "active",
  });
});

it("matches the scrubbed registry example and reports a stale draining node", async () => {
  const clock = Date.parse(sampleRegistry.asOf);
  const reports = [
    { pool: "studio", observed: clock - 4_000 },
    { pool: "dedicated", observed: clock - FRESHNESS_MS },
  ];
  for (const { pool, observed } of reports) {
    const node = await enrollFleetNode(env, await grant(pool, clock + 10_000), observed);
    const auth = await authenticateFleetNode(env, `Bearer ${node.credential}`, observed);
    await heartbeatFleetNode(env, auth, announce, observed);
    if (pool === "dedicated") {
      await env.DB.prepare("UPDATE fleet_nodes SET desired_state = 'draining' WHERE id = ?").bind(node.nodeId).run();
    }
  }
  const snapshot = fleetRegistrySnapshotSchema.parse(await fleetOverview(env, clock));
  expect({
    ...snapshot,
    nodes: snapshot.nodes.map(node => ({ ...node, id: `fixture-${node.pool}` })).sort((a, b) => a.pool.localeCompare(b.pool)),
  }).toEqual(sampleRegistry);
});

it("reports a partial inventory only when an additional row exists", async () => {
  await env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<98)
    INSERT INTO fleet_pools (environment,id,site_class) SELECT 'test', 'pool-' || n, 'studio' FROM seq`).run();
  const full = await fleetOverview(env);
  expect(full.pools).toHaveLength(100);
  expect(full.partial).toBe(false);
  await env.DB.prepare("INSERT INTO fleet_pools (environment,id,site_class) VALUES ('test','zzz','studio')").run();
  const truncated = await fleetOverview(env);
  expect(truncated.pools).toEqual(full.pools);
  expect(truncated.partial).toBe(true);
});

it("keeps the observer behind the admin session boundary and refuses non-fixture execution", async () => {
  const ordinary = await registerUser("fleet-ordinary@example.test");
  const granted = await makeSuperAdmin(await registerUser("fleet-admin@example.test"), "fleet-google");
  const node = await enrollFleetNode(env, await grant("studio"));
  const auth = await authenticateFleetNode(env, `Bearer ${node.credential}`);
  await heartbeatFleetNode(env, auth, announce);
  await env.DB.prepare("UPDATE fleet_nodes SET slots = ? WHERE id = ?")
    .bind(JSON.stringify([{ ...fixtureSlots[0], fixturePrivateTag: "fixture-private-slot" }]), node.nodeId).run();
  expect((await requestAs(ordinary, "/api/admin/fleet")).status).toBe(403);
  expect((await request("/api/admin/fleet")).status).toBe(401);
  expect((await request("/api/admin/fleet", { headers: { authorization: `Bearer ${node.credential}` } })).status).toBe(401);
  const viewer = await requestAs(granted, "/api/admin/fleet");
  expect(viewer.status).toBe(200);
  expect(viewer.headers.get("Cache-Control")).toBe("no-store");
  const payload = await viewer.text();
  expect(fleetRegistrySnapshotSchema.parse(JSON.parse(payload)).nodes).toMatchObject([{ id: node.nodeId, slots: fixtureSlots }]);
  for (const privateValue of [
    node.credential, auth.credential_digest, "Repeated Host", "credential_digest", "credential_version",
    "enrollment_digest", "tenant_id", "fixture-private-slot",
  ]) {
    expect(payload).not.toContain(privateValue);
  }
  expect((await createApp().request("https://example.test/api/fleet/v1/enroll", json("POST", await grant("studio")), {
    ...env, ENVIRONMENT: "production",
  })).status).toBe(404);
});

it("says a machine is ready only while one could take work (#1143)", async () => {
  const clock = Date.now();
  await env.DB.prepare("UPDATE fleet_pools SET dispatch_enabled = 1 WHERE environment = 'test' AND id = 'studio'").run();
  expect(await machineReady(env, clock)).toBe(false);
  const node = await enrollFleetNode(env, await grant("studio", clock + 10_000), clock);
  expect(await machineReady(env, clock)).toBe(false);
  await heartbeatFleetNode(env, await authenticateFleetNode(env, `Bearer ${node.credential}`, clock), announce, clock);
  expect(await machineReady(env, clock)).toBe(true);
  const listed = async () => (await (await request("/api/capabilities")).json<{ capabilities: { id: string; state: string; reason: string }[] }>()).capabilities.find((c) => c.id === "render.machine");
  expect(await listed()).toMatchObject({ state: "available", reason: "ok" });
  expect(await machineReady(env, clock + FRESHNESS_MS)).toBe(false);
  expect(await machineReady({ ...env, ENVIRONMENT: "production" } as typeof env, clock)).toBe(false);
  for (const [off, on] of [
    ["UPDATE fleet_pools SET dispatch_enabled = 0 WHERE id = 'studio'", "UPDATE fleet_pools SET dispatch_enabled = 1 WHERE id = 'studio'"],
    ["UPDATE fleet_releases SET state = 'withdrawn' WHERE environment = 'test'", "UPDATE fleet_releases SET state = 'approved' WHERE environment = 'test'"],
    ["UPDATE fleet_nodes SET desired_state = 'draining'", "UPDATE fleet_nodes SET desired_state = 'active'"],
  ]) {
    await env.DB.prepare(off).run();
    expect(await machineReady(env, clock), off).toBe(false);
    await env.DB.prepare(on).run();
    expect(await machineReady(env, clock), on).toBe(true);
  }
  await env.DB.prepare("UPDATE fleet_nodes SET desired_state = 'revoked'").run();
  expect(await listed()).toMatchObject({ state: "disabled", reason: "no_machine" });
});
