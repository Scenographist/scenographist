/** Signed releases, key changes and key revocation with work running, on local D1. The keys exist only in this test. */
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, expect, it } from "vitest";
import { generateToken, hashToken } from "../auth/session";
import { statementText, type BundleStatement, type TrustedKey } from "../../shared/fleet-release";
import { admitFixtureJob, claimFixtureLease, completeFixtureLease, renewFixtureLease } from "../services/fleet/leases";
import { approveSignedRelease, runFleetOperation } from "../services/fleet/operations";
import { authenticateFleetNode, enrollFleetNode, fleetOverview, heartbeatFleetNode, rotateFleetNode } from "../services/fleet/registry";
import { registerUser } from "./helpers";

const at = Date.now(), digest = "d".repeat(64), recipe = "b".repeat(64), refused = { status: 401 }, notCurrent = { status: 409 };
const statement = (c: string): BundleStatement => ({ schema: "scenographist.worker-bundle-signature/1", bundleSha256: c.repeat(64), bytes: 10, revision: "test" });
const url64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
async function holder(keyId: string) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
  const trusted: TrustedKey = { keyId, publicKey: url64(await crypto.subtle.exportKey("raw", pair.publicKey) as ArrayBuffer) };
  return { trusted, sign: async (s: BundleStatement) => ({ keyId, signature: url64(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(statementText(s)))) }) };
}
let one: Awaited<ReturnType<typeof holder>>, two: typeof one, operator: string;
beforeAll(async () => { [one, two] = [await holder("key-one"), await holder("key-two")]; });

const why = () => ({ operationId: crypto.randomUUID(), reason: "Key test" });
const approve = async (c: string, by = one, keys = [one.trusted, two.trusted]) => approveSignedRelease(env, operator, why(), statement(c), await by.sign(statement(c)), keys, at);
const revokeKey = (target: string, now = at) => runFleetOperation(env, operator, { ...why(), action: "key.revoke", target }, now);
const state = (c: string) => env.DB.prepare("SELECT state FROM fleet_releases WHERE digest=?").bind(c.repeat(64)).first<string>("state");
async function rig(c: string, now = at) {
  const code = generateToken(), runtimeSha256 = c.repeat(64);
  await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, 'gpu')").bind(await hashToken(code), now + 60_000).run();
  const { credential } = await enrollFleetNode(env, { code, environment: "test", pool: "local", name: "Rig", agentBuild: "test", runtimeSha256 }, now);
  const node = { ...await authenticateFleetNode(env, `Bearer ${credential}`, now), secret: credential };
  await heartbeatFleetNode(env, node, { sequence: 1, agentBuild: "test", slots: [{ id: "slot-0", deviceId: "cpu", deviceClass: "cpu", vramBytes: 0, runtimeDigests: [runtimeSha256], recipeDigests: [recipe] }] }, now);
  return node;
}
const admit = (id: string, c: string) => admitFixtureJob(env, "tenant-a", { id, pool: "local", requestId: `r-${id}`, manifestSha256: digest, recipeSha256: recipe,
  runtimeSha256: c.repeat(64), minimumVram: 0, slots: 1, maxAttempts: 2, deviceClass: "cpu" }, at);
const job = (id: string) => env.DB.prepare("SELECT j.status, a.outcome, a.finished_ms-a.started_ms AS ms FROM fleet_fixture_jobs j JOIN fleet_fixture_attempts a ON a.job_id=j.id WHERE j.id=?").bind(id).first();

beforeEach(async () => {
  await env.DB.batch([
    ...["fleet_fixture_attempts", "fleet_fixture_jobs", "fleet_fixture_quotas", "fleet_nodes", "fleet_enrollment_grants", "fleet_pools", "fleet_release_signatures", "fleet_revoked_keys", "fleet_releases"].map(t => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT INTO fleet_pools VALUES ('test','local','studio',1)"),
    env.DB.prepare("INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',5,86400000)"),
  ]);
  operator = (await registerUser(`${crypto.randomUUID()}@example.com`)).id;
});

it("approves only what a trusted key signed", async () => {
  const good = await one.sign(statement("1"));
  const attempt = (s: BundleStatement, signature: typeof good, keys: TrustedKey[]) => approveSignedRelease(env, operator, why(), s, signature, keys, at);
  await expect(attempt(statement("1"), good, [])).rejects.toMatchObject({ status: 422 });
  await expect(attempt(statement("1"), good, [two.trusted])).rejects.toMatchObject({ status: 422 });
  await expect(attempt(statement("1"), { ...good, keyId: "key-two" }, [one.trusted, two.trusted])).rejects.toMatchObject({ status: 422 });
  await expect(attempt(statement("2"), good, [one.trusted])).rejects.toMatchObject({ status: 422 });
  await expect(attempt(statement("1"), good, [one.trusted, { ...one.trusted, revoked: true }])).rejects.toMatchObject({ status: 422 });
  expect(await env.DB.prepare("SELECT count(*) AS n FROM fleet_releases").first("n")).toBe(0);
  // No production key exists, so nothing can be approved with the built-in list.
  await expect(approveSignedRelease(env, operator, why(), statement("1"), good)).rejects.toMatchObject({ status: 422 });
  await approve("1");
  expect(await state("1")).toBe("approved");
});

it("revoking a key stops its runtime at once: running work, every call, renewal of the identity and new nodes", async () => {
  await approve("1");
  await approve("2", two);
  const [bad, good] = [await rig("1"), await rig("2")];
  await admit("bad", "1");
  await admit("good", "2");
  const [work, fine] = [(await claimFixtureLease(env, bad, at))!, (await claimFixtureLease(env, good, at))!];
  await revokeKey("key-one", at + 5000);
  expect([await state("1"), await state("2")]).toEqual(["withdrawn", "approved"]);
  // The job is free again without anyone asking for work, and the tenant pays for five seconds.
  expect(await job("bad")).toEqual({ status: "queued", outcome: "expired", ms: 5000 });
  await expect(authenticateFleetNode(env, `Bearer ${bad.secret}`, at + 5001)).rejects.toMatchObject(refused);
  await expect(rotateFleetNode(env, bad, at + 5001)).rejects.toMatchObject(refused);
  await expect(heartbeatFleetNode(env, bad, { sequence: 2, agentBuild: "test", slots: [] }, at + 5001)).rejects.toMatchObject(notCurrent);
  await expect(renewFixtureLease(env, bad, work.jobId, work.attemptId, at + 5001)).rejects.toMatchObject(notCurrent);
  await expect(completeFixtureLease(env, bad, work.jobId, work.attemptId, digest, at + 5001)).rejects.toMatchObject(notCurrent);
  expect(await claimFixtureLease(env, bad, at + 5001)).toBeNull();
  await expect(rig("1", at + 5001)).rejects.toMatchObject(refused);
  expect((await fleetOverview(env, at + 5001)).nodes.find(n => n.id === bad.id)).toMatchObject({ credentialStatus: "revoked" });
  // The other key's runtime goes on.
  await expect(completeFixtureLease(env, good, fine.jobId, fine.attemptId, digest, at + 5001)).resolves.toBeTruthy();
});

it("changes keys without stopping work: a release signed by both survives the end of the first", async () => {
  await approve("1");
  const node = await rig("1");
  await approve("1", two);
  await revokeKey("key-one");
  expect(await state("1")).toBe("approved");
  await expect(authenticateFleetNode(env, `Bearer ${node.secret}`, at + 1)).resolves.toBeTruthy();
  await revokeKey("key-two");
  expect(await state("1")).toBe("withdrawn");
});

it("revocation is final, works before a key is used, and leaves one audit row", async () => {
  await revokeKey("key-one");
  await expect(approve("1")).rejects.toMatchObject(notCurrent);
  expect(await state("1")).toBeNull();
  await expect(revokeKey("key-one")).rejects.toMatchObject(notCurrent);
  await approve("2", two);
  await runFleetOperation(env, operator, { ...why(), action: "release.withdraw", target: "2".repeat(64) }, at);
  // A fresh signature does not bring a withdrawn release back.
  await expect(approve("2", one)).rejects.toMatchObject(notCurrent);
  await env.DB.prepare("DELETE FROM fleet_revoked_keys").run();
  await expect(approve("2", one)).rejects.toMatchObject(notCurrent);
  expect(await state("2")).toBe("withdrawn");
  expect((await env.DB.prepare("SELECT outcome FROM admin_audit WHERE actor_user_id=? AND action='fleet.key.revoke' ORDER BY outcome").bind(operator).all()).results).toEqual([{ outcome: "refused" }, { outcome: "success" }]);
});

it("approval and revocation at the same moment never leave the release approved", async () => {
  for (const c of ["3", "4", "5"]) {
    await env.DB.prepare("DELETE FROM fleet_revoked_keys").run();
    await Promise.allSettled([approve(c), revokeKey("key-one")]);
    expect(await state(c)).not.toBe("approved");
  }
});
