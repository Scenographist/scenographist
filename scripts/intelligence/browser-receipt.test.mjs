// SCENO-INT-05 (#585). Run with `node --test scripts/intelligence/*.test.mjs`.
// Fixtures: a two-slot shard plan and one synthetic Playwright report per slot
// (two passes and one approved skip; two passes). Their titles, stdout,
// attachments and annotation paths hold private strings that must not come out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserReceipt, runFromEnv, totalFromWorkflow, validateReceipt, verifyReceipts } from './browser-receipt.mjs';
import { assignmentDigest, SHARD_JOB } from '../ci/shards.mjs';

const fx = (name) => fileURLToPath(new URL(`./fixtures/browser-receipt/${name}`, import.meta.url));
const read = (name) => JSON.parse(readFileSync(fx(name), 'utf8'));
const SHA = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const REPO = 'Scenographist/scenographist';
const approved = read('approved-skips.json').approved;
const run = (attempt = 1, job = SHARD_JOB) => ({ id: '555', attempt, job });
const receipt = (slot, { report = read(`shard-${slot}.results.json`), plan = read('plan.json'), ...o } = {}) =>
  browserReceipt(report, { plan, slot, approved, repository: REPO, testedSha: SHA, run: run(), ...o });
const expected = { total: 2, repository: REPO, testedSha: SHA, runId: '555', attempt: 1 };
/** The workflow with another shard list, however many it has now. */
const withShards = (ci, list) => {
  assert.equal(ci.match(/shard: \[[\d, ]+\]/g)?.length, 1);
  return ci.replace(/shard: \[[\d, ]+\]/, `shard: ${list}`);
};
const codes = (x) => x.problems.map((p) => p.code);

test('a normal shard gives a verified receipt bound to repository, commit, run, attempt, job and plan', () => {
  const r = receipt(1);
  assert.deepEqual(validateReceipt(r), []);
  assert.equal(r.check.ok, true);
  assert.equal(r.outcome, 'passed');
  assert.deepEqual(r.run, { id: '555', attempt: 1, job: 'studio-e2e-shard' });
  assert.deepEqual(r.shard, { slot: 1, total: 2, planDigest: read('plan.json').digest });
  assert.deepEqual(r.planned, ['aa-01|', 'bb-02|', 'cc-03|']);
  assert.deepEqual(r.completed, ['aa-01|', 'bb-02|', 'cc-03|']);
  assert.equal(r.counts.skipped, 1);
});

test('the safe summary only: titles, stdout, attachments and annotation paths do not come out', () => {
  const text = JSON.stringify([receipt(1), receipt(2)]);
  for (const leaked of ['PRIVATE', 'ghp_', 'screenshot', 'SYNTHETIC_HARNESS']) assert.ok(!text.includes(leaked), leaked);
});

test('deterministic: the same inputs give the same receipt', () => {
  assert.deepEqual(receipt(2), receipt(2));
});

test('exact partition: both slots verify, and the total comes from the workflow matrix', () => {
  const v = verifyReceipts([receipt(1), receipt(2)], expected);
  assert.deepEqual(v.problems, []);
  assert.equal(v.ok, true);
  assert.equal(v.cases, 5);
  const ci = readFileSync(fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url)), 'utf8');
  assert.equal(totalFromWorkflow(ci), 3);
  assert.equal(totalFromWorkflow(withShards(ci, '[1]')), 1);
  assert.equal(totalFromWorkflow(withShards(ci, '[1, 3]')), null);
});

test('negative: a missing slot, a duplicate slot and an extra slot are refused', () => {
  assert.ok(codes(verifyReceipts([receipt(1)], expected)).includes('missing-slot'));
  assert.ok(codes(verifyReceipts([receipt(1), receipt(1), receipt(2)], expected)).includes('duplicate-slot'));
  assert.ok(codes(verifyReceipts([receipt(1), receipt(2)], { ...expected, total: 1 })).includes('total-mismatch'));
  assert.ok(codes(verifyReceipts([], expected)).includes('missing-slot'));
});

test('negative: a missing report gives an unavailable receipt that cannot verify the set', () => {
  const r = receipt(2, { report: null });
  assert.deepEqual(validateReceipt(r), []);
  assert.equal(r.outcome, 'unavailable');
  assert.deepEqual(codes(r.check), ['missing-report']);
  assert.ok(!verifyReceipts([receipt(1), r], expected).ok);
});

test('negative: an unapproved skip, an all-skipped set and an over-limit skip are refused', () => {
  const unapproved = receipt(1, { approved: [] });
  assert.ok(codes(unapproved.check).includes('unapproved-skip'));
  assert.ok(codes(verifyReceipts([unapproved, receipt(2)], expected)).includes('unverified'));

  const skipAll = (slot) => {
    const rep = read(`shard-${slot}.results.json`);
    for (const s of rep.suites[0].specs) {
      s.tests[0].results[0].status = 'skipped';
      s.tests[0].expectedStatus = 'skipped';
      s.tests[0].annotations = [{ type: 'skip', description: 'opt-in: SYNTHETIC_HARNESS=1' }];
      s.file = 'harness.spec.ts';
    }
    return receipt(slot, { report: rep, approved: [{ file: 'harness.spec.ts', reason: 'opt-in: SYNTHETIC_HARNESS=1', max: 1000 }] });
  };
  const v = verifyReceipts([skipAll(1), skipAll(2)], expected);
  assert.ok(codes(v).includes('all-skipped'), JSON.stringify(codes(v)));
});

test('negative: a case run twice or run in the wrong shard is refused, and the receipt is still written', () => {
  const dup = read('shard-1.results.json');
  dup.suites[0].specs.push(structuredClone(dup.suites[0].specs[0]));
  const r = receipt(1, { report: dup });
  assert.deepEqual(validateReceipt(r), []);
  assert.ok(codes(r.check).includes('duplicate-test-id'));

  const wrong = read('shard-2.results.json');
  wrong.suites[0].specs.push(structuredClone(read('shard-1.results.json').suites[0].specs[0]));
  const w = receipt(2, { report: wrong });
  assert.deepEqual(validateReceipt(w), []);
  assert.ok(codes(w.check).includes('executed-not-planned'));
  assert.ok(!w.completed.includes('aa-01|'));
  assert.ok(!verifyReceipts([receipt(1), w], expected).ok);
});

test('negative: a missing or tampered plan, or the wrong slot, gives no shard binding', () => {
  assert.equal(receipt(1, { plan: null }).shard, null);
  assert.ok(codes(receipt(1, { plan: null }).check).includes('plan-missing'));
  const tampered = read('plan.json');
  tampered.assignment[1].push('ff-06|');
  assert.equal(receipt(1, { plan: tampered }).shard, null);
  assert.ok(codes(receipt(1, { plan: tampered }).check).includes('plan-invalid'));
  assert.ok(codes(receipt(2, { report: read('shard-1.results.json') }).check).includes('shard-mismatch'));
  assert.ok(codes(verifyReceipts([receipt(1, { plan: null }), receipt(2)], expected)).includes('no-shard'));
});

test('negative: receipts from another commit, run, attempt, job or repository are refused', () => {
  const other = (o) => verifyReceipts([receipt(1, o), receipt(2)], expected);
  assert.ok(codes(other({ testedSha: '0'.repeat(40) })).includes('commit-mismatch'));
  assert.ok(codes(other({ run: { id: '556', attempt: 1, job: SHARD_JOB } })).includes('run-mismatch'));
  assert.ok(codes(other({ run: run(2) })).includes('attempt-mismatch'));
  assert.ok(codes(other({ run: run(1, 'validate') })).includes('job-mismatch'));
  assert.ok(codes(other({ repository: 'someone/else' })).includes('repository-mismatch'));
  assert.ok(codes(other({ run: null })).includes('no-run-identity'));
  // A partial re-run reuses the earlier attempt's verified record, as e2e-reconcile allows.
  assert.equal(verifyReceipts([receipt(1), receipt(2, { run: run(2) })], { ...expected, attempt: 2 }).ok, true);
  assert.ok(codes(verifyReceipts([receipt(1), receipt(2)], { ...expected, runId: undefined })).includes('no-expected-identity'));
});

test('negative: the planned IDs of the slots must reproduce the plan digest', () => {
  const forged = { version: 1, total: 2, tests: 4, assignment: [['aa-01|', 'bb-02|', 'cc-03|'], ['dd-04|']] };
  forged.digest = assignmentDigest(2, forged.assignment);
  const v = verifyReceipts([receipt(1), receipt(2, { plan: forged })], expected);
  assert.ok(codes(v).includes('digest-mismatch'));
});

test('closed check: unknown fields and inconsistent receipts are rejected', () => {
  const broken = (mutate) => {
    const r = receipt(1);
    mutate(r);
    return validateReceipt(r);
  };
  assert.notDeepEqual(broken((r) => (r.extra = 1)), []);
  assert.notDeepEqual(broken((r) => (r.counts.extra = 1)), []);
  assert.notDeepEqual(broken((r) => (r.check.problems = [{ code: 'x', message: 'free text' }])), []);
  assert.notDeepEqual(broken((r) => (r.check.ok = false)), []);
  assert.notDeepEqual(broken((r) => (r.completed = ['zz-99|'])), []);
  assert.notDeepEqual(broken((r) => (r.planned = [...r.planned].reverse())), []);
  assert.notDeepEqual(broken((r) => (r.outcome = 'failed')), []);
  assert.notDeepEqual(broken((r) => (r.testedSha = 'main')), []);
  assert.notDeepEqual(broken((r) => (r.shard.planDigest = 'short')), []);
  assert.deepEqual(verifyReceipts([null, receipt(2)], expected).problems[0].code, 'invalid-receipt');
});

test('identity: commit, repository and run are checked; the run comes from GitHub only when complete', () => {
  assert.throws(() => receipt(1, { testedSha: 'HEAD' }), /tested commit/);
  assert.throws(() => receipt(1, { repository: 'x' }), /repository/);
  assert.throws(() => receipt(1, { run: { id: '1', attempt: 1 } }), /run/);
  assert.throws(() => receipt(1, { approved: undefined }), /approved/);
  assert.deepEqual(runFromEnv({ GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '2', GITHUB_JOB: SHARD_JOB }), { id: '9', attempt: 2, job: SHARD_JOB });
  assert.equal(runFromEnv({ GITHUB_RUN_ID: '9', GITHUB_JOB: SHARD_JOB }), null);
});

test('CLI: receipt and verify exit 0 when verified, 1 when not, 2 when nothing usable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-receipt-'));
  const script = fileURLToPath(new URL('./browser-receipt.mjs', import.meta.url));
  const env = (attempt = '1') => ({ PATH: process.env.PATH, GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: '555', GITHUB_RUN_ATTEMPT: attempt, GITHUB_JOB: SHARD_JOB });
  const cli = (args, e = env()) => spawnSync(process.execPath, [script, ...args], { env: e, encoding: 'utf8' });
  const make = (slot, input = fx(`shard-${slot}.results.json`)) =>
    cli(['receipt', input, join(dir, `r${slot}.json`), '--plan', fx('plan.json'), '--shard', String(slot), '--sha', SHA, '--approved', fx('approved-skips.json')]);

  assert.equal(make(1).status, 0);
  assert.equal(make(2).status, 0);
  // The fixtures are a two-slot plan, so the count comes from a two-slot workflow.
  const workflow = join(dir, 'ci.yml');
  writeFileSync(workflow, withShards(readFileSync(fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url)), 'utf8'), '[1, 2]'));
  const verify = (files, extra = ['--workflow', workflow]) => cli(['verify', ...files, '--sha', SHA, '--run', '555', '--attempt', '1', ...extra]);
  const both = verify([join(dir, 'r1.json'), join(dir, 'r2.json')]);
  assert.equal(both.status, 0, both.stderr);
  assert.equal(verify([join(dir, 'r1.json')]).status, 1);
  // By default it is this repository's own: two receipts are not its three shards.
  assert.equal(verify([join(dir, 'r1.json'), join(dir, 'r2.json')], []).status, 1);
  assert.equal(verify([join(dir, 'r1.json'), join(dir, 'r1.json'), join(dir, 'r2.json')]).status, 1);

  writeFileSync(join(dir, 'garbage.json'), '{"PRIVATE_TOKEN": ');
  const missing = make(2, join(dir, 'garbage.json'));
  assert.equal(missing.status, 1);
  assert.ok(!missing.stderr.includes('PRIVATE') && !missing.stdout.includes('PRIVATE'));
  assert.equal(JSON.parse(readFileSync(join(dir, 'r2.json'), 'utf8')).outcome, 'unavailable');

  assert.equal(cli(['receipt', fx('shard-1.results.json'), join(dir, 'x.json'), '--plan', fx('plan.json'), '--shard', '1', '--sha', 'HEAD']).status, 2);
  assert.equal(cli(['verify', join(dir, 'r1.json'), '--sha', SHA, '--run', '555']).status, 2);
  assert.equal(cli(['unknown']).status, 2);
});

test('validateReceipt runs the shared closed schema (#583) before its own checks', () => {
  const errors = validateReceipt({ schema: 'sceno.intelligence.browser-receipt/v1', extra: 1 });
  assert.ok(errors.includes('UNKNOWN_FIELD at /'), errors.join('; '));
  assert.ok(errors.includes('MISSING_FIELD at /'), errors.join('; '));
  assert.ok(validateReceipt('{}').includes('WRONG_TYPE at /'));
});
