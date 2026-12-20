import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { collectEngineeringGraph, testImpact, traverse, verifyEngineeringGraph } from "./engineering-graph";
import { coverageDocument, validateCoverage } from "./coverage.mjs";
import { mutate, validateMutation } from "./mutation.mjs";
import { digestOf } from "./repo-graph";

const target = "scripts/subject.mjs";
const suite = "scripts/subject.suite.mjs";
const staticSuite = "scripts/static.test.mjs";
const source = `export function compare(n) {
  return n === 2;
}
export function unused() {
  return true;
}
if (true) { /* no declaration owns this mutant */ }
`;

function fixture(t: TestContext, extra: Record<string, string> = {}) {
  const repo = mkdtempSync(join(tmpdir(), "sceno-engineering-test-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: repo,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  };
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env }).toString().trim();
  const write = (file: string, contents: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), contents);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "snapshot");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  for (const [file, body] of Object.entries({
    "package.json": '{"type":"module"}\n',
    [target]: source,
    [suite]: `import { test } from 'node:test';
import assert from 'node:assert/strict';
const subject = './subject.mjs';
const { compare } = await import(subject);
test('compare', () => {
  assert.equal(compare(2), true);
  assert.equal(compare(3), false);
  assert.equal(process.env.SCENO_SYNTHETIC_CREDENTIAL, undefined);
});
`,
    [staticSuite]: "import './cycle.mjs';\n",
    "scripts/cycle.mjs": "import './other.mjs';\nexport { compare } from './subject.mjs';\n",
    "scripts/other.mjs": "import './cycle.mjs';\nimport '../docs/external.mjs';\n",
    "docs/external.mjs": "export const x = 1;\n",
    "worker/routes.ts": 'const app = {}; app.get("/fixture", () => null);\n',
    "migrations/0001_fixture.sql": "CREATE TABLE fixture (id TEXT);\n",
    ...extra,
  })) write(file, body);
  return { repo, sha: commit(), commit, write, git };
}

test("collects a deterministic graph and evidence from Git, ignoring dirty and untracked files", (t) => {
  const { repo, sha, write } = fixture(t);
  const original = process.env.SCENO_SYNTHETIC_CREDENTIAL;
  process.env.SCENO_SYNTHETIC_CREDENTIAL = "synthetic-parent-only";
  t.after(() => {
    if (original === undefined) delete process.env.SCENO_SYNTHETIC_CREDENTIAL;
    else process.env.SCENO_SYNTHETIC_CREDENTIAL = original;
  });
  const first = collectEngineeringGraph(repo, sha, [suite], { mutationTarget: target, maxMutants: 2 });
  write(target, "throw new Error('dirty code must never run');\n");
  write("scripts/untracked.mjs", "throw new Error('untracked source');\n");
  const report = collectEngineeringGraph(repo, sha, [suite], { mutationTarget: target, maxMutants: 2 });
  assert.deepEqual(report, first);
  assert.equal(report.graph.commit, sha);
  assert.ok(report.graph.routes.some((r) => r.path === "/fixture"));
  assert.ok(report.graph.symbols.some((s) => s.kind === "table" && s.name === "fixture"));
  assert.equal(report.coverage.tests[0].exitCode, 0);
  assert.equal(report.execution.find((e) => e.lcovSymbol.endsWith("#compare:1"))?.symbolId,
    report.symbols.find((s) => s.file === target && s.name === "compare")?.id);
  assert.ok(report.execution.some((e) => e.file === target && e.symbolId));
  assert.deepEqual(report.mutation?.counts, { generated: 3, tested: 2, killed: 1, survived: 1, timedOut: 0, excluded: 1 });
  assert.deepEqual(report.mutation?.mutants.map((m) => [m.line, m.outcome, m.exclusion]),
    [[2, "killed", null], [5, "survived", null], [7, "excluded", "budget"]]);
  assert.equal(report.sensitivity[0].symbolId, report.execution.find((e) => e.lcovSymbol.endsWith("#compare:1"))?.symbolId);
  assert.deepEqual(report.sensitivity[2], {
    file: target, mutantId: report.mutation!.mutants[2].id, symbolId: null, unresolved: "symbol-unresolved",
  });
  assert.deepEqual(verifyEngineeringGraph(repo, JSON.parse(JSON.stringify(report))), report);
  assert.throws(() => collectEngineeringGraph(repo, "HEAD", [suite]), /unpinned-revision/);
  assert.throws(() => collectEngineeringGraph(repo, sha, ["scripts/untracked.mjs"]), /tracked Node test/);
  assert.throws(() => collectEngineeringGraph(repo, sha, [suite], { mutationTarget: "scripts/untracked.mjs" }), /tracked JavaScript/);

  const falseLink = { ...report, sensitivity: report.sensitivity.map((s) => ({ ...s, symbolId: "different" })) };
  assert.throws(() => verifyEngineeringGraph(repo, { ...falseLink, digest: digestOf(falseLink) }), /differs/);
  const falseSource = { ...report.mutation!, target: { file: target, sourceDigest: "1".repeat(64) } };
  assert.throws(() => verifyEngineeringGraph(repo, { ...report, mutation: { ...falseSource, digest: digestOf(falseSource) } }), /source digest/);
});

test("traversal terminates at cycles and explicit unknowns and impact includes removed edges and dynamic observations", (t) => {
  const { repo, sha, commit, write, git } = fixture(t);
  const report = collectEngineeringGraph(repo, sha, [suite]);
  assert.deepEqual(traverse(report.graph, "scripts/cycle.mjs", "imports").files, ["docs/external.mjs", "scripts/other.mjs", target]);
  assert.deepEqual(traverse(report.graph, "scripts/cycle.mjs", "imports").unindexed, ["docs/external.mjs"]);
  assert.ok(traverse(report.graph, suite, "imports").unknowns.some((u) => u.reason === "dynamic-import"));
  assert.ok(traverse(report.graph, target, "importers").files.includes(staticSuite));
  assert.equal(testImpact(repo, report, sha).staleEvidence, false);
  git("rm", "-q", target);
  write("scripts/cycle.mjs", "import './other.mjs';\n");
  const newSha = commit();
  const changed = testImpact(repo, report, newSha);
  assert.ok(changed.affected.includes(staticSuite));
  assert.ok(changed.tests.some((x) => x.file === staticSuite));
  assert.ok(changed.observedTests.includes(suite));
  assert.equal(changed.staleEvidence, true);
  assert.equal(changed.completeness, "partial");

  write("docs/external.mjs", "export const x = 2;\n");
  const external = testImpact(repo, report, commit());
  assert.equal(external.full, true);
  assert.ok(external.reasons.includes("global input docs/external.mjs changed"));
  assert.throws(() => verifyEngineeringGraph(repo, { ...report, graph: { ...report.graph, commit: newSha } }), /revision mismatch/);
});

test("mutation reports module-not-loaded and process errors outside tested denominators", (t) => {
  const { repo, sha } = fixture(t, {
    "scripts/independent.suite.mjs": "import { test } from 'node:test'; test('independent', () => {});\n",
    "scripts/empty.suite.mjs": "export const marker = 1;\n",
    "scripts/exit-target.mjs": "if (false) process.exit(7);\n",
    "scripts/exit.suite.mjs": "import './exit-target.mjs'; import { test } from 'node:test'; test('setup succeeded', () => {});\n",
  });
  const options = { root: repo, repository: "Scenographist/scenographist", sha, max: 1 };
  for (const [file, testFile, reason] of [
    [target, "scripts/independent.suite.mjs", "not-loaded"],
    ["scripts/exit-target.mjs", "scripts/exit.suite.mjs", "runner-error"],
  ]) {
    const report = mutate({ ...options, target: file, testFiles: [testFile] });
    assert.deepEqual(validateMutation(report), []);
    assert.equal(report.mutants[0].exclusion, reason);
    assert.equal(report.counts?.tested, 0);
    assert.equal(report.counts?.excluded, report.counts?.generated);
  }
  const empty = mutate({ ...options, target, testFiles: ["scripts/empty.suite.mjs"] });
  assert.equal(empty.baseline, "failed");
  assert.equal(empty.counts, null);
});

test("ambiguous LCOV names never become precise symbol observations", () => {
  const lcov = "SF:scripts/subject.mjs\nFN:1,compare\nFN:4,compare\nFNDA:1,compare\nFNDA:0,compare\nend_of_record\n";
  const report = coverageDocument([{ testFile: suite, lcov, exitCode: 0, timedOut: false }], {
    root: "/synthetic", repository: "Scenographist/scenographist", sha: "1".repeat(40),
  });
  assert.deepEqual(validateCoverage(report), []);
  assert.deepEqual(report.problems, ["ambiguous-function"]);
  assert.deepEqual(report.tests[0].symbols, []);
});

test("refuses a test that leaves the pinned snapshot changed", (t) => {
  const { repo, sha } = fixture(t, {
    [suite]: `import { test } from 'node:test'; import { writeFileSync } from 'node:fs';
test('accidental write', () => writeFileSync(new URL('./subject.mjs', import.meta.url), 'changed'));
`,
  });
  assert.throws(() => collectEngineeringGraph(repo, sha, [suite]), /test changed the Git snapshot/);
});
