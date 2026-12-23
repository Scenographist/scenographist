import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { observedReleaseEvidence, simulatedReleaseEvidence, validateReleaseEvidence, type TrustedDeployment } from "./release-evidence";
import { canonical, historyAt, identityReceipt, receiptDigest, type HealthReceipt } from "./receipt";

const REPO = "Scenographist/scenographist";
const WHEN = "2026-12-20T12:00:00.000Z";
const BUILD = { buildId: "fixture-build", entry: "/assets/index.js", entrySha256: "a".repeat(64) };
const HEALTH: Pick<HealthReceipt, "outcome" | "code" | "checks" | "releasePair"> = {
  outcome: "passed", code: null, releasePair: "compatible",
  checks: { health: true, unauthorized: true, spa: true, buildId: true, asset: true, deepLink: true, hydration: "passed" },
};
const SHA = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

function history(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sceno-release-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      GIT_AUTHOR_DATE: WHEN, GIT_COMMITTER_DATE: WHEN,
    },
  }).trim();
  git("init", "-q");
  const add = () => {
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "0001_init.sql"), "CREATE TABLE fixture (id TEXT);");
  writeFileSync(join(root, "wrangler.toml"), `name = "fixture"
[[migrations]]
tag = "default"
new_sqlite_classes = ["Default"]
[[env.preview.migrations]]
tag = "preview-first"
new_sqlite_classes = ["Preview"]
[[env.preview.migrations]]
tag = "preview-second"
new_sqlite_classes = ["PreviewTwo"]
[[env.production.migrations]]
tag = "production-first"
new_sqlite_classes = ["Production"]
`);
  const before = add();
  writeFileSync(join(root, "migrations", "0002_retry.sql"), "CREATE TABLE retry (id TEXT);");
  return { root, before, after: add() };
}

function witness(commit: string, opts: Partial<TrustedDeployment> = {}, observed: Record<string, unknown> = {}) {
  const trusted: TrustedDeployment = {
    repository: REPO, testedSha: commit,
    workflow: { path: ".github/workflows/release-fixture.yml", runId: "541", runAttempt: 2, job: "record-release" },
    artifact: { name: "fixture-release-evidence" }, member: "deployment-observation.json", digest: "",
    environment: "staging", operation: "deploy", deploymentId: "fixture-801", observedAt: WHEN,
    fromCommit: null, build: BUILD, execution: "observed", ...opts,
  };
  const { repository, testedSha, workflow, artifact, member, environment, operation, deploymentId, observedAt, fromCommit, build } = trusted;
  const bytes = Buffer.from(JSON.stringify({
    schema: "sceno.intelligence.deployment-observation/v1", repository, testedSha, environment, operation, deploymentId, observedAt,
    fromCommit, build, health: HEALTH, ...observed,
  }));
  const manifest = {
    schema: "sceno.intelligence.manifest/v1", repository, testedSha, workflow, artifact,
    members: [{ path: member, size: bytes.length, sha256: SHA(bytes) }],
  };
  return { input: { manifest, bytes }, trusted: { ...trusted, digest: SHA(canonical(manifest)) } };
}

test("offline receipts keep simulated, staging and production provenance distinct", (t) => {
  const r = history(t);
  const fixture = identityReceipt(r.after, BUILD, historyAt(r.root, r.after));
  const simulated = simulatedReleaseEvidence(fixture);
  assert.equal(simulated.evidence, "simulated");
  assert.equal(simulated.qualification, "fixture-only");
  const staging = witness(r.after);
  const production = witness(r.after, { environment: "production" });
  const s = observedReleaseEvidence(r.root, staging.input, staging.trusted);
  const p = observedReleaseEvidence(r.root, production.input, production.trusted);
  assert.equal(s.evidence, "staging");
  assert.equal(s.target, "preview");
  assert.equal(p.evidence, "production");
  assert.equal(p.qualification, "verified");
  assert.deepEqual(s.identity.migrations.durableObjectCount, 2);
  assert.deepEqual(p.identity.migrations.durableObjectCount, 1);
  assert.notEqual(s.digest, p.digest);
  assert.equal(s.identity.migrations.d1Count, 2);
  assert.equal(s.identity.commit, r.after);
  assert.equal(s.provenance.workflow.runAttempt, 2);
  assert.deepEqual(observedReleaseEvidence(r.root, staging.input, staging.trusted), s);
});

test("cannot relabel a fixture or staging artifact, swap a build or supply tampered bytes", (t) => {
  const r = history(t);
  const { input, trusted } = witness(r.after);
  assert.throws(() => observedReleaseEvidence(r.root, input, { ...trusted, environment: "production" }), /observation origin mismatch/);
  assert.throws(() => observedReleaseEvidence(r.root, input, { ...trusted, workflow: { ...trusted.workflow, runAttempt: 3 } }), /artifact origin mismatch/);
  assert.throws(() => observedReleaseEvidence(r.root, input, { ...trusted, build: { ...BUILD, buildId: "other-build" } }), /build mismatch/);
  assert.throws(() => observedReleaseEvidence(r.root, { ...input, bytes: Buffer.from("{}") }, trusted), /member mismatch/);
  const wrong = witness(r.after, {}, { schema: "sceno.intelligence.deployment-receipt/v1", mode: "fixture" });
  assert.throws(() => observedReleaseEvidence(r.root, wrong.input, wrong.trusted), /invalid deployment observation/);
  const signedButWrong = witness(r.after, {}, { testedSha: r.before });
  assert.throws(() => observedReleaseEvidence(r.root, signedButWrong.input, signedButWrong.trusted), /observation origin mismatch/);
});

test("records rollback to the named Git revision and keeps static or unhealthy checks separate", (t) => {
  const r = history(t);
  const w = witness(r.before, { operation: "rollback", fromCommit: r.after }, {
    health: { ...HEALTH, releasePair: "unknown", checks: { ...HEALTH.checks, hydration: "not-run" } },
  });
  const result = observedReleaseEvidence(r.root, w.input, w.trusted);
  assert.equal(result.operation, "rollback");
  assert.equal(result.fromCommit, r.after);
  assert.equal(result.identity.commit, r.before);
  assert.equal(result.qualification, "inconclusive");
  const staticOnly = witness(r.after, {}, { health: { ...HEALTH, checks: { ...HEALTH.checks, hydration: "not-run" } } });
  assert.equal(observedReleaseEvidence(r.root, staticOnly.input, staticOnly.trusted).qualification, "inconclusive");
  const failed = witness(r.after, {}, { health: { ...HEALTH, outcome: "failed", code: "SMOKE_DEEP_LINK",
    checks: { ...HEALTH.checks, deepLink: false, hydration: "not-run" } } });
  assert.equal(observedReleaseEvidence(r.root, failed.input, failed.trusted).qualification, "failed");
  assert.throws(() => observedReleaseEvidence(r.root, w.input, { ...w.trusted, fromCommit: r.before }), /trusted deployment identity/);
});

test("a stored document is refused when it is relabelled, upgraded or stripped, even with a fresh digest", (t) => {
  const r = history(t);
  const simulated = simulatedReleaseEvidence(identityReceipt(r.after, BUILD, historyAt(r.root, r.after)));
  const { input, trusted } = witness(r.after, {}, { health: { ...HEALTH, checks: { ...HEALTH.checks, hydration: "not-run" } } });
  const staging = observedReleaseEvidence(r.root, input, trusted);
  const back = witness(r.before, { operation: "rollback", fromCommit: r.after });
  const rollback = observedReleaseEvidence(r.root, back.input, back.trusted);
  for (const ok of [simulated, staging, rollback]) assert.deepEqual(validateReleaseEvidence(JSON.parse(JSON.stringify(ok))), []);

  const reseal = (doc: object, patch: object) => { const d = { ...doc, ...patch } as Record<string, unknown>; return { ...d, digest: receiptDigest(d) }; };
  const without = (doc: object, field: string) => { const { [field]: _gone, ...rest } = doc as Record<string, unknown>; return reseal(rest, {}); };
  const cases: [string, unknown, string][] = [
    ["simulation called staging", reseal(simulated, { evidence: "staging" }), "fields"],
    ["simulation called verified", reseal(simulated, { qualification: "verified" }), "qualification"],
    ["simulation with an environment", reseal(simulated, { target: "production" }), "fields"],
    ["staging called production", reseal(staging, { evidence: "production" }), "target"],
    ["inconclusive called verified", reseal(staging, { qualification: "verified" }), "qualification"],
    ["observation without provenance", without(staging, "provenance"), "provenance"],
    ["provenance of another commit", reseal(staging, { provenance: { ...staging.provenance, testedSha: r.before } }), "provenance"],
    ["member outside the artifact", reseal(staging, { provenance: { ...staging.provenance, member: "a/../../b.json" } }), "provenance"],
    ["free text as the job name", reseal(staging, { provenance: { ...staging.provenance, workflow: { ...staging.provenance.workflow, job: "a <b>job</b>" } } }), "provenance"],
    ["deploy that names an earlier commit", reseal(staging, { fromCommit: r.before }), "operation"],
    ["rollback to the same commit", reseal(rollback, { fromCommit: r.before }), "operation"],
    ["health with a false check that passed", reseal(staging, { health: { ...staging.health, checks: { ...staging.health.checks, spa: false } } }), "health"],
    ["incompatible release that passed", reseal(staging, { health: { ...staging.health, releasePair: "incompatible" } }), "health"],
    ["unknown environment", reseal(staging, { evidence: "preview" }), "evidence"],
    ["extra field", reseal(staging, { note: "x" }), "fields"],
    ["old digest", { ...staging, deploymentId: "other" }, "digest"],
    ["list", [], "not-an-object"],
  ];
  for (const [name, doc, code] of cases) assert.ok(validateReleaseEvidence(doc).includes(code), `${name}: ${validateReleaseEvidence(doc)}`);
});
