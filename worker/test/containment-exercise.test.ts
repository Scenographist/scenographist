/**
 * #580: staff offboarding and the loss of an operator, exercised locally with
 * mock identities. docs/incident-response.md describes the steps this follows.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { googleSessionFor, json, makeSuperAdmin, registerUser, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

beforeEach(resetDatabase);

const overview = async (user: TestUser) => (await requestAs(user, "/api/admin/overview")).status;
const revoke = (actor: TestUser, target: TestUser, reason = "Left the team") =>
  requestAs(actor, `/api/admin/grants/${target.id}/revoke`, json("POST", { reason }));
const mcp = async (token: string) =>
  (await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }))).status;

it("offboarding: revoking the grant ends admin access in every open session at once, and is recorded without personal data", async () => {
  const lead = await makeSuperAdmin(await registerUser("lead@example.test"), "sub-lead");
  const leaver = await makeSuperAdmin(await registerUser("leaver@example.test"), "sub-leaver");
  const phone = await googleSessionFor(leaver, "sub-leaver");
  expect([await overview(leaver), await overview(phone)]).toEqual([200, 200]);

  const started = performance.now();
  const res = await revoke(lead, leaver);
  expect(res.status).toBe(200);
  expect([await overview(leaver), await overview(phone)]).toEqual([403, 403]);
  const containedMs = Math.round(performance.now() - started);
  // The leaver cannot undo it.
  expect((await requestAs(leaver, "/api/admin/grants", json("POST", { userId: leaver.id, reason: "Back again" }))).status).toBe(403);

  const audit = await requestAs(lead, "/api/admin/audit?action=admin.revoke");
  const text = await audit.text();
  const [entry] = (JSON.parse(text) as { entries: Record<string, unknown>[] }).entries;
  expect(entry).toMatchObject({ actorUserId: lead.id, target: leaver.id, outcome: "success", reason: "Left the team" });
  expect(entry.correlationId).toMatch(/^[\w-]{8,64}$/);
  expect(text).not.toMatch(/example\.test|sub-lea/);
  console.log(JSON.stringify({ exercise: "offboarding", containedMs, scope: "local Worker and D1" }));
});

it("offboarding: the ordinary account, its sessions and its connector tokens outlive the grant until each is ended", async () => {
  const lead = await makeSuperAdmin(await registerUser("lead@example.test"), "sub-lead");
  const leaver = await makeSuperAdmin(await registerUser("leaver@example.test"), "sub-leaver");
  const { projectId } = await createScene(leaver);
  const made = await requestAs(leaver, "/api/tokens", json("POST", { label: "Laptop", clientKind: "blender", projectId }));
  expect(made.status).toBe(201);
  const { token, id } = (await made.json()) as { token: string; id: string };
  expect(await mcp(token)).toBe(200);

  expect((await revoke(lead, leaver)).status).toBe(200);
  // A known limit: no admin action ends another person's sessions or tokens.
  expect((await requestAs(leaver, "/api/projects")).status).toBe(200);
  expect(await mcp(token)).toBe(200);
  expect((await requestAs(lead, `/api/tokens/${id}`, { method: "DELETE" })).status).toBe(404);
  // The account's own holder can end the token.
  expect((await requestAs(leaver, `/api/tokens/${id}`, { method: "DELETE" })).ok).toBe(true);
  expect(await mcp(token)).toBe(401);
});

it("loss of an operator: a second operator keeps access and can remove the lost grant, and cannot then remove the last one", async () => {
  const lost = await makeSuperAdmin(await registerUser("lost@example.test"), "sub-lost");
  const second = await makeSuperAdmin(await registerUser("second@example.test"), "sub-second");
  // The first operator's Google identity is gone; nothing the second one holds depends on it.
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(lost.id).run();
  expect(await overview(lost)).toBe(401);
  expect(await overview(second)).toBe(200);
  expect((await revoke(second, lost, "Operator lost access")).status).toBe(200);
  expect((await revoke(second, second, "Mistake")).status).toBe(409);
  expect(await overview(second)).toBe(200);
});
