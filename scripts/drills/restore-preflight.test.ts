import test from "node:test";
import assert from "node:assert/strict";
import { BACKUP_CONTRACT, restorePreflight, type BackupManifest, type RestoreEndpoint, type TargetState } from "./restore-preflight";

const end = (env: string): RestoreEndpoint => ({
  environment: env, workerName: `${env}-worker`, databaseId: `${env}-d1`, bucketName: `${env}-r2`, queueName: `${env}-queue`, deadLetterQueue: `${env}-dlq`,
});
const source = end("staging-source"), target = end("staging-restore");
const manifest = (over: Partial<BackupManifest> = {}): BackupManifest => ({
  contract: BACKUP_CONTRACT,
  source: { environment: source.environment, databaseId: source.databaseId, bucketName: source.bucketName },
  exportSha256: "e1", createdAt: "2026-12-09T23:00:00Z", complete: true, objectCount: 2,
  objects: [{ key: "users/u/a", bytes: 1, sha256: "aa" }, { key: "users/u/b", bytes: 2, sha256: "bb" }],
  ...over,
});
const empty: TargetState = { d1Tables: 0, r2Objects: 0, journal: null };
const run = (over: Partial<Parameters<typeof restorePreflight>[0]> = {}) =>
  restorePreflight({ source, target, manifest: manifest(), exportSha256: "e1", targetState: empty, ...over });
const codes = (r: ReturnType<typeof restorePreflight>) => r.findings.filter((f) => f.level === "error").map((f) => f.code);

test("a distinct, empty target with a complete matching backup passes", () => {
  assert.deepEqual(run(), { ok: true, findings: [] });
});

test("production, the same environment and any shared or reused binding are refused", () => {
  assert.deepEqual(codes(run({ target: { ...target, environment: "production" } })), ["target_is_production"]);
  assert.ok(codes(run({ target: source })).includes("same_environment"));
  for (const binding of ["workerName", "databaseId", "bucketName", "queueName", "deadLetterQueue"] as const)
    assert.deepEqual(codes(run({ target: { ...target, [binding]: source[binding] } })), ["shared_binding"], binding);
  assert.deepEqual(codes(run({ target: { ...target, deadLetterQueue: target.queueName } })), ["shared_binding", "shared_binding"]);
  assert.deepEqual(codes(run({ target: { ...target, bucketName: "" } })), ["shared_binding"]);
});

test("a backup from another source, for another export, or stopped part-way is refused", () => {
  assert.deepEqual(codes(run({ manifest: manifest({ source: { ...manifest().source, databaseId: "other-d1" } }) })), ["manifest_source_mismatch"]);
  assert.deepEqual(codes(run({ exportSha256: "e2" })), ["export_mismatch"]);
  assert.deepEqual(codes(run({ manifest: manifest({ complete: false }) })), ["backup_incomplete"]);
  assert.deepEqual(codes(run({ manifest: manifest({ objects: manifest().objects.slice(0, 1) }) })), ["backup_incomplete"]);
  assert.deepEqual(codes(run({ manifest: manifest({ contract: "something/v0" }) })), ["unknown_manifest"]);
});

test("objects already missing in the source are a warning, not a refusal", () => {
  const r = run({ manifest: manifest({ objects: [{ key: "users/u/a", bytes: 1, sha256: "aa" }, { key: "users/u/b", bytes: null, sha256: null }] }) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.findings.map((f) => [f.level, f.code]), [["warning", "objects_missing_in_source"]]);
});

test("an interrupted run, a repeated run and a non-empty target are refused with what to do", () => {
  const started = { runId: "r1", phase: "started" as const, startedAt: "2026-12-09T23:01:00Z", exportSha256: "e1" };
  const interrupted = run({ targetState: { d1Tables: 12, r2Objects: 0, journal: started } });
  assert.deepEqual(codes(interrupted), ["interrupted_run", "target_not_empty"]);
  assert.match(interrupted.findings[0].message, /new empty one/);
  const repeated = run({ targetState: { d1Tables: 12, r2Objects: 3, journal: { ...started, phase: "finished", finishedAt: "2026-12-09T23:02:00Z" } } });
  assert.deepEqual(codes(repeated), ["repeated_run", "target_not_empty"]);
  assert.match(repeated.findings[0].message, /Verify it instead/);
  assert.deepEqual(codes(run({ targetState: { d1Tables: 0, r2Objects: 1, journal: null } })), ["target_not_empty"]);
});
