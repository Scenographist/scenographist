// Consistent and intermittent failures (SCENO-INT-25, #605). Synthetic events only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { classifyRuns, repairSupport, validateIntermittence } from './intermittence.mjs';
import { recordDigest } from './schemas.mjs';
import { testEvents } from './test-events.mjs';

const REPO = 'Scenographist/scenographist';
const SHA = '1'.repeat(40);
const MEMBER = 'worker-test-events.json';

/** One CI run in which `flaky` and `steady` have the given statuses. Other options change its origin. */
function run(id, flaky, steady = 'passed', { attempt = 1, sha = SHA, job = 'validate', path = '.github/workflows/ci.yml' } = {}) {
  const file = (name, status) => status === 'setup'
    ? { name, status: 'failed', message: 'import failed', assertionResults: [] }
    : { name, status: status === 'failed' ? 'failed' : 'passed', assertionResults: [{ ancestorTitles: [], title: 'works', status, duration: 1 }] };
  const testResults = [file('worker/flaky.test.ts', flaky), ...(steady ? [file('worker/steady.test.ts', steady)] : [])];
  const doc = testEvents({ numTotalTests: testResults.reduce((n, f) => n + f.assertionResults.length, 0), testResults },
    { suite: 'worker', testedSha: sha, repository: REPO, run: { id, attempt, job } });
  const bytes = Buffer.from(JSON.stringify(doc));
  const manifest = {
    schema: 'sceno.intelligence.manifest/v1', repository: REPO, testedSha: sha, workflow: { path, runId: id, runAttempt: attempt, job },
    artifact: { name: 'intelligence-validate' }, members: [{ path: MEMBER, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }],
  };
  return { package: { manifest, bytes }, trusted: { digest: recordDigest(manifest), repository: REPO, testedSha: sha,
    workflow: { ...manifest.workflow }, artifact: { ...manifest.artifact }, member: MEMBER } };
}
const only = (report) => { assert.equal(report.failures.length, 1); return report.failures[0]; };

test('a failure that also passes at the same commit is intermittent, including on a re-run', () => {
  const report = classifyRuns([run('100', 'failed'), run('100', 'passed', 'passed', { attempt: 2 }), run('101', 'failed')]);
  const f = only(report);
  assert.deepEqual([f.verdict, f.failed, f.passed, f.notRun, f.file], ['intermittent', 2, 1, 0, 'worker/flaky.test.ts']);
  assert.deepEqual(validateIntermittence(report), []);
});

test('consistent needs three failing runs and no pass; fewer is not established', () => {
  assert.equal(only(classifyRuns([run('1', 'failed'), run('2', 'failed')])).verdict, 'not-established');
  assert.equal(only(classifyRuns([run('1', 'failed'), run('2', 'failed'), run('3', 'failed')])).verdict, 'consistent');
  assert.deepEqual(classifyRuns([run('1', 'passed'), run('2', 'passed')]).failures, []);
});

test('a skipped, absent or setup-blocked test is not counted as a pass', () => {
  const f = only(classifyRuns([run('1', 'failed'), run('2', 'failed'), run('3', 'skipped')]));
  assert.deepEqual([f.verdict, f.failed, f.passed, f.notRun], ['not-established', 2, 0, 1]);
  const report = classifyRuns([run('1', 'failed'), run('2', 'setup')]);
  assert.deepEqual(report.failures.map((x) => [x.failureClass, x.failed, x.passed, x.notRun]).sort(),
    [['assertion-failure', 1, 0, 1], ['setup-failure', 1, 1, 0]]);
  // A file whose tests ran, even if one failed, did not have the setup failure.
  const setup = classifyRuns([run('1', 'setup'), run('2', 'passed')]).failures[0];
  assert.deepEqual([setup.failureClass, setup.verdict], ['setup-failure', 'intermittent']);
});

test('order does not change the report', () => {
  const runs = [run('9', 'failed'), run('10', 'passed'), run('11', 'failed')];
  const report = classifyRuns(runs);
  assert.deepEqual(classifyRuns([...runs].reverse()), report);
  assert.deepEqual(report.runs.map((r) => r.id), ['9', '10', '11']);
});

test('runs that cannot be compared, repeated runs and altered evidence are refused', () => {
  const a = run('1', 'failed');
  assert.throws(() => classifyRuns([a]), /between 2 and 64/);
  assert.throws(() => classifyRuns([a, run('1', 'failed')]), /given twice/);
  for (const other of [{ sha: '2'.repeat(40) }, { job: 'other' }, { path: '.github/workflows/other.yml' }])
    assert.throws(() => classifyRuns([a, run('2', 'passed', 'passed', other)]), /not of the same commit/);
  const b = run('2', 'passed');
  assert.throws(() => classifyRuns([a, { ...b, package: { ...b.package, bytes: Buffer.from('{}') } }]), /member mismatch/);
  assert.throws(() => classifyRuns([a, { ...b, trusted: { ...b.trusted, workflow: { ...b.trusted.workflow, runId: '3' } } }]), /origin mismatch/);
});

test('a report whose verdict does not follow from its counts is refused', () => {
  const report = classifyRuns([run('1', 'failed'), run('2', 'passed')]);
  const edit = (change) => {
    const { digest: _, ...body } = structuredClone(report);
    change(body);
    return { ...body, digest: recordDigest(body) };
  };
  assert.deepEqual(validateIntermittence({ ...report, suite: 'client' }), ['digest']);
  assert.deepEqual(validateIntermittence(edit((r) => { r.failures[0].verdict = 'consistent'; })), ['failures']);
  assert.deepEqual(validateIntermittence(edit((r) => { r.failures[0].passed = 0; })), ['failures']);
  assert.deepEqual(validateIntermittence(edit((r) => { r.failures[0].file = 'worker/steady.test.ts'; })), ['failures']);
  assert.deepEqual(validateIntermittence(edit((r) => { r.extra = 1; })), ['fields']);
  assert.deepEqual(validateIntermittence(null), ['malformed']);
});

test('a verified repair is supported only when its failure repeats before the change', () => {
  const steady = classifyRuns([run('1', 'failed'), run('2', 'failed'), run('3', 'failed')]);
  const flaky = classifyRuns([run('1', 'failed'), run('2', 'passed')]);
  const few = classifyRuns([run('1', 'failed'), run('2', 'failed')]);
  const repair = { status: 'verified', repository: REPO, failure: { beforeSha: SHA, fingerprint: steady.failures[0].fingerprint } };
  assert.deepEqual(repairSupport(repair, steady), { support: 'supported', reason: null });
  assert.deepEqual(repairSupport(repair, flaky), { support: 'weak', reason: 'intermittent-before-repair' });
  assert.deepEqual(repairSupport(repair, few), { support: 'weak', reason: 'too-few-runs' });
  assert.equal(repairSupport({ ...repair, status: 'rejected' }, steady).reason, 'repair-not-verified');
  assert.equal(repairSupport({ ...repair, failure: { ...repair.failure, beforeSha: '2'.repeat(40) } }, steady).reason, 'different-commit');
  assert.equal(repairSupport(repair, classifyRuns([run('1', 'passed'), run('2', 'passed')])).reason, 'failure-not-observed');
  assert.throws(() => repairSupport(repair, { ...steady, digest: '0'.repeat(64) }), /invalid intermittence report/);
});
