import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOT_EVALUATED, SEVERITIES, fromDependencyReview, fromNpmAudit } from './dependency-findings.mjs';
import { LEVELS, TRANSITIVE_RULE, toSarif } from './dependency-sarif.mjs';

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const findings = JSON.parse(readFileSync(path('./fixtures/dependency-findings/npm-audit.findings.json'), 'utf8'));
const base = { repository: 'Scenographist/scenographist', sha: '2'.repeat(40) };
const outage = (reason) => fromDependencyReview(null, { ...base, unavailable: reason });

test('each finding becomes one result bound to its rule, revision and stable ID', () => {
  const log = toSarif(findings);
  assert.deepEqual(log, JSON.parse(readFileSync(path('./fixtures/dependency-findings/npm-audit.sarif'), 'utf8')));
  const [run] = log.runs;
  assert.equal(run.results.length, findings.findings.length);
  run.results.forEach((r, i) => {
    const f = findings.findings[i];
    assert.equal(run.tool.driver.rules[r.ruleIndex].id, r.ruleId);
    assert.equal(r.ruleId, f.ghsa ?? TRANSITIVE_RULE);
    assert.equal(r.level, LEVELS[f.severity]);
    assert.equal(r.partialFingerprints['scenoFindingId/v1'], f.id);
  });
  assert.equal(run.versionControlProvenance[0].revisionId, findings.sha);
  assert.equal(run.properties.findingsDigest, findings.digest);
  assert.deepEqual(Object.keys(LEVELS), SEVERITIES);
});

test('an outage is a failed run without results; a clean audit is a successful run with none found', () => {
  for (const reason of NOT_EVALUATED) {
    const [run] = toSarif(outage(reason)).runs;
    assert.equal(Object.hasOwn(run, 'results'), false, reason);
    assert.equal(run.invocations[0].executionSuccessful, false);
    assert.equal(run.invocations[0].toolExecutionNotifications[0].descriptor.id, reason);
  }
  const [clean] = toSarif(fromDependencyReview([], base)).runs;
  assert.deepEqual(clean.results, []);
  assert.deepEqual(clean.invocations, [{ executionSuccessful: true }]);
});

test('free text from a report never reaches the SARIF', () => {
  const canary = 'CANARY-9f2c https://internal.example/?token=abc';
  const report = {
    kind: 'findings',
    message: canary,
    counts: { critical: 0, high: 1, moderate: 0, low: 0, info: 0, total: 1 },
    packages: [{ name: 'example-direct', severity: 'high', range: '<1.2.3', direct: true, fix: canary, via: [],
      advisories: [{ title: canary, url: 'https://github.com/advisories/GHSA-2p57-rm9w-gvfp', severity: 'high', range: '<1.2.3' }] }],
  };
  const doc = fromNpmAudit(report, base);
  assert.equal(doc.evaluation, 'evaluated');
  assert.equal(toSarif(doc).runs[0].results.length, 1);
  assert.doesNotMatch(JSON.stringify(toSarif(doc)), /CANARY|internal\.example|token/);
});

test('an invalid or altered findings document is refused', () => {
  const altered = structuredClone(findings);
  altered.findings[0].severity = 'low';
  for (const bad of [altered, { ...findings, note: 'x' }, { ...outage('no-report'), findings: findings.findings }, null, []])
    assert.throws(() => toSarif(bad), /not a dependency-findings document/);
});

test('the CLI separates evaluated, not evaluated and refused by exit code', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dependency-sarif-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (name, content) => {
    writeFileSync(join(dir, name), content);
    return spawnSync(process.execPath, [path('./dependency-sarif.mjs'), join(dir, name), join(dir, `${name}.sarif`)], { encoding: 'utf8' }).status;
  };
  assert.equal(run('ok', JSON.stringify(findings)), 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'ok.sarif'), 'utf8')), toSarif(findings));
  assert.equal(run('outage', JSON.stringify(outage('registry-unavailable'))), 1);
  assert.equal(run('bad', '{"schema":'), 2);
  assert.equal(existsSync(join(dir, 'bad.sarif')), false);
});
