import { env } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { hashToken } from "../auth/session";
import type { FileVerifier, MediaVersion } from "../services/project-media-policy";
import {
  readReleasedProjectMediaVersion, revokeProjectMediaVersion, stageProjectMediaVersion, verifyProjectMediaVersion,
} from "../services/project-media-versions";
import { writeNativeGlb } from "../../shared/native/glb";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const mediaType = "model/gltf-binary";
const policy = { version: "upload-v1", verifier: "synthetic-v1", maxBytes: 64 * 1024, mediaTypes: [mediaType], timeoutMs: 2000 };
const file = writeNativeGlb({
  version: 1, units: "m", id: "asset", revision: 0, kind: "panel", name: "Synthetic panel", width: 1, depth: 0.1, height: 2,
}).bytes;
const scannerResult = { contentValid: true, clean: true, verifier: policy.verifier, detectedMediaType: mediaType };
const scanner = { verify: vi.fn(async (bytes: Uint8Array) => {
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("glTF");
  return scannerResult;
}) };

beforeEach(async () => {
  await resetDatabase();
  scanner.verify.mockClear();
});

async function project(owner: TestUser, title: string) {
  const response = await requestAs(owner, "/api/projects", json("POST", { title, category: "stage-design", chatType: "concept" }));
  expect(response.status).toBe(201);
  const { id } = await response.json() as { id: string };
  return { projectId: id, tenantId: owner.id, revision: "version-1", sourceId: "panel" };
}
const approval = (version: MediaVersion) => ({
  purpose: "planning" as const, audience: "internal", venue: "studio",
  approvals: [{ ...version, purpose: "planning" as const, audience: "internal", venue: "studio", outcome: "approved" as const, expiresAt: null }],
});

it("releases exact verified bytes for the authorized project and approved purpose", async () => {
  const owner = await registerUser("media-owner@example.test");
  const other = await registerUser("media-outsider@example.test");
  const scope = await project(owner, "Design A");
  const sibling = await project(owner, "Design B");
  await expect(stageProjectMediaVersion(env, { ...scope, tenantId: other.id }, file, policy)).rejects.toMatchObject({ status: 404 });
  await expect(stageProjectMediaVersion(env, scope, file, policy, "0".repeat(64))).rejects.toMatchObject({ status: 422 });
  const candidate = await stageProjectMediaVersion(env, scope, file, policy);
  const version = candidate.version;
  const sameBytes = await stageProjectMediaVersion(env, sibling, file, policy);
  expect(sameBytes.version.digest).toBe(version.digest);
  expect(candidate).toMatchObject({ state: "pending", bytes: file.byteLength, mediaType: null });
  await expect(readReleasedProjectMediaVersion(env, version, policy, approval(version))).rejects.toMatchObject({ status: 409 });
  const [a, b] = await Promise.all([
    verifyProjectMediaVersion(env, version, policy, scanner),
    verifyProjectMediaVersion(env, version, policy, scanner),
  ]);
  expect([a.state, b.state]).toContain("released");
  expect(scanner.verify).toHaveBeenCalledOnce();
  expect(await verifyProjectMediaVersion(env, version, policy, scanner)).toMatchObject({ state: "released", attempts: 1, mediaType });
  expect(scanner.verify).toHaveBeenCalledOnce();
  expect(await stageProjectMediaVersion(env, scope, file, policy)).toMatchObject({ state: "released", version });
  const changed = new Uint8Array(file);
  changed[changed.length - 1] ^= 1;
  await expect(stageProjectMediaVersion(env, scope, changed, policy)).rejects.toMatchObject({ status: 409 });
  expect((await stageProjectMediaVersion(env, { ...scope, revision: "version-2" }, changed, policy)).state).toBe("pending");
  await expect(readReleasedProjectMediaVersion(env, sameBytes.version, policy, approval(sameBytes.version))).rejects.toMatchObject({ status: 409 });
  await expect(readReleasedProjectMediaVersion(env, { ...version, tenantId: other.id }, policy, approval(version))).rejects.toMatchObject({ status: 404 });
  await expect(readReleasedProjectMediaVersion(env, version, { ...policy, version: "upload-v2" }, approval(version))).rejects.toMatchObject({ status: 409 });
  await expect(readReleasedProjectMediaVersion(env, version, policy, { ...approval(version), approvals: [] })).rejects.toMatchObject({ status: 409 });
  expect(await readReleasedProjectMediaVersion(env, version, policy, approval(version))).toEqual({ bytes: file, mediaType });
  expect((await verifyProjectMediaVersion(env, sameBytes.version, policy, scanner)).state).toBe("released");
  await expect(readReleasedProjectMediaVersion(env, sameBytes.version, policy, approval(version))).rejects.toMatchObject({ status: 409 });

  const key = `quarantine/project-media/${await hashToken(JSON.stringify([scope.tenantId, scope.projectId, scope.sourceId, scope.revision, version.digest]))}`;
  await env.BUCKET.put(key, changed);
  await expect(readReleasedProjectMediaVersion(env, version, policy, approval(version))).rejects.toMatchObject({ status: 409 });
});

it("holds missing or timed-out checks, bounds attempts and rejects unsupported detected types", async () => {
  const owner = await registerUser("media-timeout@example.test");
  const scope = await project(owner, "Pending media");
  const { version } = await stageProjectMediaVersion(env, scope, file, policy);
  const timeout = { verify: vi.fn((_bytes: Uint8Array, signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("timed out")), { once: true }))) };
  expect(await verifyProjectMediaVersion(env, version, policy)).toMatchObject({ state: "unavailable", attempts: 1 });
  expect(await verifyProjectMediaVersion(env, version, { ...policy, timeoutMs: 5 }, timeout)).toMatchObject({ state: "unavailable", attempts: 2 });
  expect(timeout.verify).toHaveBeenCalledOnce();
  const wrongVerifier = { verify: async () => ({ ...scannerResult, verifier: "obsolete" }) };
  expect(await verifyProjectMediaVersion(env, version, policy, wrongVerifier)).toMatchObject({ state: "unavailable", attempts: 3 });
  expect(await verifyProjectMediaVersion(env, version, policy, scanner)).toMatchObject({ state: "unavailable", attempts: 3 });
  expect(scanner.verify).not.toHaveBeenCalled();
  await expect(readReleasedProjectMediaVersion(env, version, policy, approval(version))).rejects.toMatchObject({ status: 409 });

  const replacement = await stageProjectMediaVersion(env, { ...scope, revision: "version-2" }, file, policy);
  const wrongType = { verify: async () => ({ ...scannerResult, detectedMediaType: "text/plain" }) };
  expect(await verifyProjectMediaVersion(env, replacement.version, policy, wrongType)).toMatchObject({ state: "rejected", mediaType: null });
});

it("fences a stale verifier completion after revocation", async () => {
  const owner = await registerUser("media-revoke@example.test");
  const scope = await project(owner, "Revoked media");
  const { version } = await stageProjectMediaVersion(env, scope, file, policy);
  let entered!: () => void, finish!: (result: typeof scannerResult) => void;
  const called = new Promise<void>(resolve => { entered = resolve; });
  const delayed: FileVerifier = { verify: () => new Promise(resolve => { finish = resolve; entered(); }) };
  const pending = verifyProjectMediaVersion(env, version, { ...policy, timeoutMs: 30_000 }, delayed);
  await called;
  try {
    expect(await revokeProjectMediaVersion(env, version)).toMatchObject({ state: "revoked" });
  } finally {
    finish(scannerResult);
  }
  expect(await pending).toMatchObject({ state: "revoked", mediaType: null });
  expect(await stageProjectMediaVersion(env, scope, file, policy)).toMatchObject({ state: "revoked" });
  await expect(readReleasedProjectMediaVersion(env, version, policy, approval(version))).rejects.toMatchObject({ status: 409 });
});
