/**
 * Inputs, outputs and results of a leased attempt, through the real routes.
 * Two tenants, each with its own node, and synthetic bytes only.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { createApp } from "../index";
import { generateToken, hashToken } from "../auth/session";
import { fleetAssignmentSchema, fleetRecipeDigest, sha256Hex, verifyFleetReceipt, type FleetAssignment, type FleetReceipt } from "../../shared/fleet";
import { cancelFixtureJob } from "../services/fleet/leases";
import { admitRenderJob, attemptReceipt, openRenderOutput, storeOutput } from "../services/fleet/transfer";
import { authenticateFleetNode } from "../services/fleet/registry";
import { createReceiptKey, signReceipt, type ReceiptKey } from "../../native/agent/receipt";
import { heldReservations, reserveWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";
import { tariffs } from "../../shared/pricing/tariff";
import { ageReservations, fundWallet, json, registerUser, request, requestAs, resetDatabase } from "./helpers";

const v1 = "/api/fleet/v1", runtime = "a".repeat(64);
const take = new TextEncoder().encode("synthetic scene package"), image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
interface Node { id: string; secret: string }
interface Lease { jobId: string; attemptId: string }

const call = (node: Node, path: string, init: RequestInit = {}) =>
  request(v1 + path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${node.secret}` } });
const post = (node: Node, path: string, body: unknown) =>
  call(node, path, { ...json("POST", body), headers: { "Content-Type": "application/json" } });
const at = (l: Lease) => `/attempts/${l.jobId}/${l.attemptId}`;
const put = (node: Node, lease: Lease, name: string, bytes: Uint8Array, sha256: string) =>
  call(node, `${at(lease)}/outputs/${name}`, { method: "PUT", body: Uint8Array.from(bytes), headers: { "X-Content-SHA256": sha256, "Content-Length": String(bytes.length) } });
const finish = (node: Node, lease: Lease, outputs: unknown[], status = "succeeded") => post(node, `${at(lease)}/result`, { status, outputs });
const attempts = async () => (await env.DB.prepare("SELECT number,outcome FROM fleet_fixture_attempts ORDER BY started_ms,number").all()).results;
const jobStatus = (id: string) => env.DB.prepare("SELECT status FROM fleet_fixture_jobs WHERE id=?").bind(id).first("status");

async function rig(receiptKey?: string): Promise<Node> {
  const code = generateToken();
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, 'gpu')").bind(await hashToken(code), Date.now() + 60_000).run();
  const enrolled = await (await request(`${v1}/enroll`, json("POST", { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256: runtime, receiptKey }))).json() as { nodeId: string; credential: string };
  const node = { id: enrolled.nodeId, secret: enrolled.credential };
  expect((await post(node, "/heartbeat", { sequence: 1, agentBuild: "test", slots: [{ id: "slot-0", deviceId: "cpu", deviceClass: "cpu", vramBytes: 0, runtimeDigests: [runtime],
    recipeDigests: [await fleetRecipeDigest({ id: "render.still", version: "1" }, runtime)] }] })).status).toBe(204);
  return node;
}
async function assignment(patch: Partial<FleetAssignment> = {}): Promise<FleetAssignment> {
  return {
    schema: "scenographist.fleet-assignment/v1", device: "cpu", recipe: { id: "render.still", version: "1" }, params: {},
    inputs: [{ name: "take", kind: "scene-package", bytes: take.length, sha256: await sha256Hex(take) }],
    outputs: [{ name: "still", maxBytes: 64, mediaType: "image/png" }],
    limits: { wallClockMs: 1000, scratchBytes: 1024, inputBytes: 1024 }, ...patch,
  };
}
const admit = async (tenant: string, id: string, patch: Partial<FleetAssignment> = {}, files = { take }, maxAttempts = 2) =>
  admitRenderJob(env, tenant, { id, pool: "local", requestId: `request-${id}`, runtimeSha256: runtime, minimumVram: 0, maxAttempts, assignment: await assignment(patch), files });
async function claim(node: Node): Promise<Lease> {
  const res = await post(node, "/claim", {});
  expect(res.status).toBe(200);
  return res.json();
}
const still = async (bytes = image) => ({ name: "still", bytes: bytes.length, sha256: await sha256Hex(bytes) });

beforeEach(async () => {
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("DELETE FROM fleet_releases"),
    env.DB.prepare("INSERT INTO fleet_releases VALUES ('test',?,'approved')").bind(runtime),
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',5,86400000),('test','tenant-b',5,86400000)"),
  ]);
});

it("moves one job from its frozen input to one accepted output that only its tenant can open", async () => {
  const node = await rig();
  await admit("tenant-a", "one");
  const lease = await claim(node);
  const res = await call(node, at(lease));
  expect(await sha256Hex(await res.text())).toBe((lease as unknown as { manifestSha256: string }).manifestSha256);
  expect(new Uint8Array(await (await call(node, `${at(lease)}/inputs/take`)).arrayBuffer())).toEqual(take);
  const output = await still();
  expect((await put(node, lease, "still", image, output.sha256)).status).toBe(204);
  await expect(openRenderOutput(env, "tenant-a", "one", "still")).rejects.toMatchObject({ status: 404 });
  const first = await finish(node, lease, [output]);
  expect(first.status).toBe(200);
  // The same result after a lost reply is accepted again; a different one is not.
  expect(await (await finish(node, lease, [output])).json()).toEqual(await first.json());
  expect((await finish(node, lease, [], "failed")).status).toBe(409);
  expect(new Uint8Array(await (await openRenderOutput(env, "tenant-a", "one", "still")).arrayBuffer())).toEqual(image);
  await expect(openRenderOutput(env, "tenant-b", "one", "still")).rejects.toMatchObject({ status: 404 });
  expect(await attempts()).toEqual([{ number: 1, outcome: "succeeded" }]);
});

/** Every node route that names an attempt. The last test fails when a new one is missing here. */
const attemptRoutes: Record<string, (node: Node, lease: Lease) => Promise<Response>> = {
  "GET /api/fleet/v1/attempts/:jobId/:attemptId": (n, l) => call(n, at(l)),
  "GET /api/fleet/v1/attempts/:jobId/:attemptId/inputs/:name": (n, l) => call(n, `${at(l)}/inputs/take`),
  "PUT /api/fleet/v1/attempts/:jobId/:attemptId/outputs/:name": async (n, l) => put(n, l, "still", image, (await still()).sha256),
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/result": async (n, l) => finish(n, l, [await still()]),
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/log": (n, l) => post(n, `${at(l)}/log`, { entries: [] }),
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/progress": (n, l) => post(n, `${at(l)}/progress`, { sequence: 1, checkpoint: "running" }),
  "POST /api/fleet/v1/renew": (n, l) => post(n, "/renew", { jobId: l.jobId, attemptId: l.attemptId }),
  "POST /api/fleet/v1/complete": (n, l) => post(n, "/complete", { jobId: l.jobId, attemptId: l.attemptId, resultSha256: "c".repeat(64) }),
};
/** Routes that name no job: they act only on the calling node, and claim is tested below. */
const selfRoutes = ["POST /api/fleet/v1/enroll", "POST /api/fleet/v1/rotate", "POST /api/fleet/v1/heartbeat", "POST /api/fleet/v1/claim"];

it("refuses another tenant's node on every route that names an attempt, with the answer an unknown attempt gets", async () => {
  const nodeA = await rig();
  await admit("tenant-a", "job-a");
  const leaseA = await claim(nodeA);
  await put(nodeA, leaseA, "still", image, (await still()).sha256);
  const nodeB = await rig();
  await admit("tenant-b", "job-b");
  await claim(nodeB);
  for (const [route, send] of Object.entries(attemptRoutes)) {
    const message = async (res: Response) => (await res.json() as { error: string }).error;
    const foreign = await send(nodeB, leaseA), unknown = await send(nodeB, { jobId: "none", attemptId: "none" });
    expect([route, foreign.status]).toEqual([route, 409]);
    expect([route, unknown.status, await message(unknown)]).toEqual([route, 409, await message(foreign)]);
    const anonymous = await send({ id: "", secret: generateToken() }, leaseA);
    expect([route, anonymous.status]).toEqual([route, 401]);
  }
  expect(await jobStatus("job-a")).toBe("leased");
  // The refusals were about the caller: the owner's node still finishes.
  expect((await finish(nodeA, leaseA, [await still()])).status).toBe(200);
  // A node that has worked for tenant A is never offered tenant B's job.
  await admit("tenant-b", "job-b2");
  expect((await post(nodeA, "/claim", {})).status).toBe(204);
});

it("names every node route in one of the two lists above", () => {
  const registered = new Set(createApp().routes.filter(r => r.path.startsWith(`${v1}/`) && r.method !== "ALL").map(r => `${r.method} ${r.path}`));
  expect(Array.from(registered).sort()).toEqual([...Object.keys(attemptRoutes), ...selfRoutes].sort());
});

it("refuses wrong, oversized, unassigned, missing and undeclared outputs", async () => {
  const node = await rig();
  await admit("tenant-a", "one");
  const lease = await claim(node), output = await still(), big = new Uint8Array(65);
  expect((await put(node, lease, "still", image, "b".repeat(64))).status).toBe(422);
  expect((await put(node, lease, "still", big, await sha256Hex(big))).status).toBe(413);
  expect((await put(node, lease, "other", image, output.sha256)).status).toBe(404);
  expect((await call(node, `${at(lease)}/inputs/other`)).status).toBe(404);
  expect((await finish(node, lease, [output])).status).toBe(422);
  await put(node, lease, "still", image, output.sha256);
  expect((await finish(node, lease, [])).status).toBe(422);
  expect((await finish(node, lease, [{ ...output, bytes: output.bytes + 1 }])).status).toBe(422);
  expect((await finish(node, lease, [output, { ...output, name: "extra" }])).status).toBe(422);
  // The digest-only completion cannot be used to skip these checks.
  expect((await post(node, "/complete", { jobId: lease.jobId, attemptId: lease.attemptId, resultSha256: "c".repeat(64) })).status).toBe(409);
  expect(await jobStatus("one")).toBe("leased");
});

it("stops a node that lost its lease, and keeps its late upload out of the accepted result", async () => {
  const slow = await rig();
  await admit("tenant-a", "one");
  const old = await claim(slow);
  await env.DB.prepare("UPDATE fleet_fixture_jobs SET deadline_ms=1").run();
  const next = await rig(), current = await claim(next);
  for (const send of Object.values(attemptRoutes)) expect((await send(slow, old)).status).toBe(409);
  expect((await finish(slow, old, [], "failed")).status).toBe(409);
  const output = await still();
  await put(next, current, "still", image, output.sha256);
  expect((await finish(next, current, [output])).status).toBe(200);
  expect((await put(next, current, "still", new Uint8Array(4), await sha256Hex(new Uint8Array(4)))).status).toBe(409);
  expect(new Uint8Array(await (await openRenderOutput(env, "tenant-a", "one", "still")).arrayBuffer())).toEqual(image);
  expect(await attempts()).toEqual([{ number: 1, outcome: "expired" }, { number: 2, outcome: "succeeded" }]);
});

it("refuses an upload whose lease ended while its bytes were arriving", async () => {
  const node = await rig();
  await admit("tenant-a", "one");
  const lease = await claim(node), identity = await authenticateFleetNode(env, `Bearer ${node.secret}`);
  let calls = 0;
  const body = new Response(image).body!, { sha256 } = await still();
  const fixed = new FixedLengthStream(image.length);
  void body.pipeTo(fixed.writable);
  await expect(storeOutput(env, identity, lease.jobId, lease.attemptId, "still", { body: fixed.readable, bytes: image.length, sha256 },
    () => Date.now() + (calls++ ? 31_000 : 0))).rejects.toMatchObject({ status: 409 });
});

it("gives a failed job back at once, records why the attempt ended, and stops at the attempt limit", async () => {
  const node = await rig();
  await admit("tenant-a", "one");
  const first = await claim(node);
  expect((await finish(node, first, [], "failed")).status).toBe(200);
  expect((await finish(node, first, [], "failed")).status).toBe(200);
  expect(await jobStatus("one")).toBe("queued");
  const second = await claim(node);
  expect(second.attemptId).not.toBe(first.attemptId);
  expect((await finish(node, second, [], "cancelled")).status).toBe(200);
  expect(await jobStatus("one")).toBe("exhausted");
  expect(await attempts()).toEqual([{ number: 1, outcome: "failed" }, { number: 2, outcome: "cancelled" }]);
});

it("a cancelled job accepts nothing more from its node", async () => {
  const node = await rig();
  await admit("tenant-a", "one");
  const lease = await claim(node);
  await cancelFixtureJob(env, "tenant-a", "one");
  for (const send of Object.values(attemptRoutes)) expect((await send(node, lease)).status).toBe(409);
  expect(await jobStatus("one")).toBe("cancelled");
});

it("admits only matching scene packages: datasets and weights have no way in", async () => {
  await expect(admit("tenant-a", "changed", {}, { take: image })).rejects.toMatchObject({ status: 422 });
  const base = await assignment();
  for (const kind of ["dataset", "weights", undefined])
    expect(fleetAssignmentSchema.safeParse({ ...base, inputs: [{ ...base.inputs[0], kind }] }).success).toBe(false);
  expect(fleetAssignmentSchema.safeParse({ ...base, inputs: [base.inputs[0], base.inputs[0]] }).success).toBe(false);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM fleet_fixture_jobs").first("n")).toBe(0);
});

it("keeps a signed receipt of success and of failure, and refuses an unsigned, altered or foreign one", async () => {
  const key = createReceiptKey(), node = await rig(key.publicKey);
  const send = async (lease: Lease, result: FleetReceipt["result"], signer: ReceiptKey | null, patch: Partial<FleetReceipt> = {}) => {
    const { manifestSha256 } = lease as unknown as { manifestSha256: string };
    const receipt: FleetReceipt = { schema: "scenographist.fleet-receipt/v1", nodeId: node.id, jobId: lease.jobId, attemptId: lease.attemptId, assignmentSha256: manifestSha256, runtimeSha256: runtime, result, ...patch };
    return post(node, `${at(lease)}/result`, { ...result, ...(signer ? { signature: signReceipt(receipt, signer) } : {}) });
  };
  await admit("tenant-a", "one");
  const first = await claim(node), failed = { status: "failed", failure: "timeout", outputs: [] } as const;
  expect((await send(first, { ...failed, outputs: [] }, null)).status).toBe(422);
  expect((await send(first, { ...failed, outputs: [] }, createReceiptKey())).status).toBe(422);
  expect((await send(first, { ...failed, outputs: [] }, key, { attemptId: "another" })).status).toBe(422);
  expect(await attemptReceipt(env, first.attemptId)).toBeNull();
  expect((await send(first, { ...failed, outputs: [] }, key)).status).toBe(200);
  expect(await attemptReceipt(env, first.attemptId)).toMatchObject({ receipt: { result: failed, nodeId: node.id }, publicKey: key.publicKey });

  const second = await claim(node), output = await still();
  await put(node, second, "still", image, output.sha256);
  // A signed claim of success is still checked against the stored bytes.
  expect((await send(second, { status: "succeeded", outputs: [{ ...output, bytes: 1 }] }, key)).status).toBe(422);
  expect(await attemptReceipt(env, second.attemptId)).toBeNull();
  expect((await send(second, { status: "succeeded", outputs: [output] }, key)).status).toBe(200);
  const kept = (await attemptReceipt(env, second.attemptId))!;
  expect(await verifyFleetReceipt(kept.receipt, kept.publicKey, kept.signature)).toBe(true);
  kept.receipt.result.outputs[0].sha256 = "0".repeat(64);
  expect(await verifyFleetReceipt(kept.receipt, kept.publicKey, kept.signature)).toBe(false);
});

it("does not release bytes that are not the assigned kind of file", async () => {
  const script = new TextEncoder().encode("<script>"), json = new TextEncoder().encode('{"ok":true}');
  // An attempt has one file for each output, so every try is its own job and node.
  const attempt = async (id: string, still: Uint8Array, meta: Uint8Array) => {
    const node = await rig();
    await admit("tenant-a", id, { outputs: [{ name: "still", maxBytes: 64, mediaType: "image/png" }, { name: "meta", maxBytes: 64, mediaType: "application/json" }] });
    const lease = await claim(node);
    const file = async (name: string, bytes: Uint8Array) => { const sha256 = await sha256Hex(bytes); await put(node, lease, name, bytes, sha256); return { name, bytes: bytes.length, sha256 }; };
    return (await finish(node, lease, [await file("still", still), await file("meta", meta)])).status;
  };
  expect(await attempt("one", script, json)).toBe(422);
  expect(await attempt("two", image, script)).toBe(422);
  for (const id of ["one", "two"]) await expect(openRenderOutput(env, "tenant-a", id, "still")).rejects.toMatchObject({ status: 404 });
  expect(await attempt("three", image, json)).toBe(200);
});

it("charges a reserved job from the use its node signed, and from nothing else", async () => {
  await resetDatabase();
  const user = await registerUser("metered@example.test"), M = 1_000_000;
  await env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test',?,5,86400000)").bind(user.id).run();
  await fundWallet(user.id, 10 * M);
  tariffs.push({ version: "fixture", effectiveFrom: "2026-01-01T00:00:00.000Z", approval: null, failedAttempts: "operator",
    rows: [{ model: "still", unit: "gpu-millisecond", per: 1, credits: "0.5" }] });
  try {
    expect(await reserveWorkspaceCredits(env.DB, user.id, "metered", { id: "q", version: "v", capMicrocredits: 8 * M, rateVersion: "fixture", usageLimits: { "still gpu-millisecond": 16 } })).toBe("reserved");
    const key = createReceiptKey(), node = await rig(key.publicKey);
    await admit(user.id, "metered");
    const usage = (quantity: number) => ({ model: "still", modelVersion: "1", startedMs: 0, endedMs: 0, meters: [{ unit: "gpu-millisecond" as const, quantity }] });
    const send = (lease: Lease, result: FleetReceipt["result"], signed = result) => post(node, `${at(lease)}/result`, { ...result,
      signature: signReceipt({ schema: "scenographist.fleet-receipt/v1", nodeId: node.id, jobId: lease.jobId, attemptId: lease.attemptId,
        assignmentSha256: (lease as unknown as { manifestSha256: string }).manifestSha256, runtimeSha256: runtime, result: signed }, key) });
    const rows = async () => (await env.DB.prepare("SELECT outcome, quantity, reported_by FROM usage_events WHERE user_id=? ORDER BY outcome").bind(user.id).all()).results;
    // The lease is moved back so that both attempts have held the job for a while.
    const age = (lease: Lease) => env.DB.prepare("UPDATE fleet_fixture_attempts SET started_ms=started_ms-1000 WHERE id=?").bind(lease.attemptId).run();

    const first = await claim(node); await age(first);
    expect((await send(first, { status: "failed", failure: "memory", outputs: [], usage: usage(6) })).status).toBe(200);
    expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: 2 * M, reserved: 8 * M, spent: 0 });

    // Waiting for its second attempt: old, but not held, so no admin can settle it.
    await ageReservations(3600);
    expect((await heldReservations(env.DB, user.id)).count).toBe(0);
    const second = await claim(node), output = await still(); await age(second);
    await put(node, second, "still", image, output.sha256);
    const result = { status: "succeeded" as const, outputs: [output], usage: usage(4) };
    // Changed after signing, or longer than the attempt itself.
    expect((await send(second, { ...result, usage: usage(5) }, result)).status).toBe(422);
    expect((await send(second, { ...result, usage: usage(60_000_000) })).status).toBe(422);
    // A signed-in person has no way in, not even for their own job.
    expect((await requestAs(user, `${v1}${at(second)}/result`, json("POST", result))).status).toBe(401);
    expect(await rows()).toHaveLength(1);

    expect((await Promise.all([send(second, result), send(second, result)])).map(r => r.status)).toEqual([200, 200]);
    expect(await rows()).toEqual([{ outcome: "completed", quantity: 4, reported_by: `node:${node.id}` }, { outcome: "failed", quantity: 6, reported_by: `node:${node.id}` }]);
    expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: 8 * M, reserved: 0, spent: 2 * M });
  } finally { tariffs.length = 0; }
});
