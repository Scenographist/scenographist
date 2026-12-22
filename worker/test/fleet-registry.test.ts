import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { createApp } from "../index";
import { generateToken, hashToken } from "../auth/session";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode } from "../services/fleet/registry";
import { json, makeSuperAdmin, registerUser, request, requestAs, resetDatabase } from "./helpers";

const prefix = "/api/fleet/v1";
const fixtureSlots = [{ id: "slot-0", deviceId: "gpu-0", vramBytes: 16 * 1024 ** 3, runtimeDigests: ["a".repeat(64)], recipeDigests: ["b".repeat(64)] }];
const announce = { sequence: 1, agentBuild: "fixture-1", slots: fixtureSlots };
async function grant(pool: string, expires = Date.now() + 60_000, environment = "test") {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants (digest, environment, pool_id, expires_ms) VALUES (?, ?, ?, ?)")
    .bind(await hashToken(code), environment, pool, expires).run();
  return { code, environment, pool, name: "Repeated Host", agentBuild: "fixture-1" };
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
  await heartbeatFleetNode(env, auth, announce, clock);
  await expect(heartbeatFleetNode(env, auth, announce, clock + 44_999)).rejects.toMatchObject({ status: 409 });
  expect((await fleetOverview(env, clock + 45_000)).nodes[0]).toMatchObject({ status: "offline", lastSeen: new Date(clock).toISOString() });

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
});

it("keeps the observer behind the admin session boundary and refuses non-fixture execution", async () => {
  const ordinary = await registerUser("fleet-ordinary@example.test");
  const granted = await makeSuperAdmin(await registerUser("fleet-admin@example.test"), "fleet-google");
  expect((await requestAs(ordinary, "/api/admin/fleet")).status).toBe(403);
  expect((await request("/api/admin/fleet")).status).toBe(401);
  const viewer = await requestAs(granted, "/api/admin/fleet");
  expect(viewer.status).toBe(200);
  expect(await viewer.text()).not.toMatch(/credential|enrollment|display_name/);
  expect((await createApp().request("https://example.test/api/fleet/v1/enroll", json("POST", await grant("studio")), {
    ...env, ENVIRONMENT: "production",
  })).status).toBe(404);
});
