// #483: synthetic shard records for every way two green shards can still have
// skipped or repeated a case. Ids are synthetic hex; no titles or paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregateRoute, readSummaries, reconcile } from './e2e-reconcile.mjs';
import { assignmentDigest, jobBlock } from './shards.mjs';

const A = 'a0a0-0001|', B = 'b0b0-0002|', C = 'c0c0-0003|', D = 'd0d0-0004|';
const COMMIT = '1'.repeat(40), OTHER_COMMIT = '2'.repeat(40);
const expected = { total: 2, commit: COMMIT, run: '9001', attempt: 1 };

/** One shard's public summary: `planned` for its slot out of the whole `assignment`. */
function summary(slot, assignment, over = {}) {
  const planned = [...assignment[slot - 1]].sort();
  return {
    version: 4,
    available: true,
    outcome: 'passed',
    check: { ok: true, problems: [] },
    record: { version: 1, slot, total: assignment.length, digest: assignmentDigest(assignment.length, assignment), planned, completed: planned, commit: COMMIT, run: '9001', attempt: 1, verified: true, ...over },
  };
}
const split = [[A, B], [C, D]];
const pair = (over1 = {}, over2 = {}) => [summary(1, split, over1), summary(2, split, over2)];
const codes = (result) => result.problems.map((p) => p.code);
const text = (result) => result.problems.map((p) => p.message).join('\n');

test('a matching pair passes: four cases, each exactly once', () => {
  assert.deepEqual(reconcile(pair(), expected), { ok: true, problems: [], cases: 4, attempts: [1, 1] });
  // Artifact order does not matter.
  assert.equal(reconcile(pair().reverse(), expected).ok, true);
});

test('the audit replay: two runners with different valid splits ran A, B, B, D and never C', () => {
  // Runner 1 planned [A,B | C,D] and ran slot 1; runner 2 planned [A,C | B,D] and ran slot 2.
  const result = reconcile([summary(1, split), summary(2, [[A, C], [B, D]])], expected);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes('digest-mismatch'));
  assert.ok(codes(result).includes('duplicated-case'));
  assert.match(text(result), /ran more than once: b0b0-0002\| \(slots 1\+2\)/);
});

test('mismatched assignment digests fail even when the cases happen to cover everything', () => {
  const result = reconcile(pair({}, { digest: assignmentDigest(2, [[A], [B, C, D]]) }), expected);
  assert.deepEqual(codes(result), ['digest-mismatch']);
  assert.match(text(result), /different assignments/);
  // Equal digests that the planned ids do not reproduce are no better.
  const forged = assignmentDigest(2, [[A], [B, C, D]]);
  assert.deepEqual(codes(reconcile(pair({ digest: forged }, { digest: forged }), expected)), ['digest-mismatch']);
});

test('a duplicated case fails and is named', () => {
  const result = reconcile(pair({}, { completed: [B, C, D].sort() }), expected);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes('duplicated-case'));
  assert.match(text(result), /b0b0-0002\| \(slots 1\+2\)/);
});

test('a missing case fails and is named', () => {
  const result = reconcile(pair({}, { completed: [D] }), expected);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes('missing-case'));
  assert.match(text(result), /never ran: c0c0-0003\|/);
  assert.ok(codes(result).includes('slot-incomplete'));
});

test('a case that ran without being planned fails and is named', () => {
  const result = reconcile(pair({}, { completed: [C, D, 'e0e0-0005|'] }), expected);
  assert.ok(codes(result).includes('unplanned-case'));
  assert.match(text(result), /e0e0-0005\|/);
});

test('one result per expected slot: a missing, repeated or surplus slot fails', () => {
  assert.deepEqual(codes(reconcile([summary(1, split)], expected)).slice(0, 1), ['missing-slot']);
  assert.match(text(reconcile([summary(1, split)], expected)), /slot 2 of 2 has no result/);
  assert.ok(codes(reconcile([...pair(), summary(2, split)], expected)).includes('duplicate-slot'));
  assert.equal(reconcile([], expected).ok, false);
  // The matrix says two slots; three consistent shard records are not what the workflow asked for.
  const three = [[A], [B], [C, D]];
  const result = reconcile([1, 2, 3].map((slot) => summary(slot, three)), expected);
  assert.ok(codes(result).includes('unexpected-slot') && codes(result).includes('total-mismatch'));
  // And a single self-consistent shard cannot stand in for the pair.
  assert.ok(codes(reconcile([summary(1, [[A, B, C, D]])], expected)).includes('missing-slot'));
});

test('a different commit or workflow run fails', () => {
  assert.deepEqual(codes(reconcile(pair({}, { commit: OTHER_COMMIT }), expected)), ['commit-mismatch']);
  assert.deepEqual(codes(reconcile(pair({ run: '9002' }), expected)), ['run-mismatch']);
  assert.deepEqual(codes(reconcile(pair({ commit: null }), expected)), ['commit-mismatch']);
});

test('partial re-run: a verified prior result is accepted, anything else needs a fresh pair', () => {
  const second = { ...expected, attempt: 2 };
  // Slot 2 was re-run in attempt 2; slot 1 keeps its verified attempt-1 record.
  assert.deepEqual(reconcile(pair({}, { attempt: 2 }), second), { ok: true, problems: [], cases: 4, attempts: [1, 2] });
  // A fresh pair.
  assert.equal(reconcile(pair({ attempt: 2 }, { attempt: 2 }), second).ok, true);
  // The prior result was not verified by its shard.
  assert.deepEqual(codes(reconcile(pair({ verified: false }, { attempt: 2 }), second)), ['unverified-prior-result']);
  assert.deepEqual(codes(reconcile(pair({ verified: undefined }, { attempt: 2 }), second)), ['unverified-prior-result']);
  // The prior result claims to be verified but did not complete its plan.
  assert.ok(codes(reconcile(pair({ completed: [A] }, { attempt: 2 }), second)).includes('slot-incomplete'));
  // The re-run shard computed a different split from the prior one.
  assert.ok(codes(reconcile([summary(1, split), summary(2, [[A, C], [B, D]], { attempt: 2 })], second)).includes('digest-mismatch'));
  // A record from a later attempt than the aggregating job, or with no attempt, is not this run's.
  assert.deepEqual(codes(reconcile(pair({}, { attempt: 2 }), expected)), ['attempt-mismatch']);
  assert.ok(codes(reconcile(pair({ attempt: null }), expected)).includes('attempt-mismatch'));
  // The current attempt's own shard must be verified too.
  assert.deepEqual(codes(reconcile(pair({}, { verified: false }), expected)), ['unverified']);
});

test('summaries without a usable record fail', () => {
  const bare = { version: 4, available: true, outcome: 'passed' };
  for (const broken of [null, bare, { version: 4, available: false, reason: 'missing-or-invalid-report' }, summary(2, split, { planned: ['PRIVATE title'] }), summary(2, split, { completed: 'all' })]) {
    const result = reconcile([summary(1, split), broken], expected);
    assert.ok(codes(result).includes('unusable-record'), JSON.stringify(broken));
    assert.ok(codes(result).includes('missing-slot'));
    assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  }
});

test('an unknown matrix or job identity fails closed', () => {
  assert.deepEqual(codes(reconcile(pair(), { ...expected, total: undefined })), ['no-expected-total']);
  assert.deepEqual(codes(reconcile(pair(), { ...expected, commit: null })), ['no-identity']);
  assert.deepEqual(codes(reconcile(pair(), { ...expected, attempt: NaN })), ['no-identity']);
  assert.ok(codes(reconcile([summary(1, [[], []]), summary(2, [[], []])], expected)).includes('no-cases'));
});

test('route: green shards are reconciled, the documentation-only skip is kept, everything else fails', () => {
  assert.equal(aggregateRoute({ shards: 'success', changes: 'success', full: 'true' }).action, 'reconcile');
  assert.equal(aggregateRoute({ shards: 'skipped', changes: 'success', full: 'false' }).action, 'documentation-only');
  for (const [shards, changes, full] of [
    ['skipped', 'success', 'true'],
    ['skipped', 'failure', 'false'],
    ['skipped', 'success', ''],
    ['skipped', 'success', undefined],
    ['failure', 'success', 'true'],
    ['cancelled', 'success', 'true'],
    ['failure', 'success', 'false'],
    [undefined, undefined, undefined],
  ])
    assert.equal(aggregateRoute({ shards, changes, full }).action, 'fail', `${shards}/${changes}/${full}`);
});

// ---- CLI, as studio-e2e runs it ---------------------------------------------

const cli = fileURLToPath(new URL('./e2e-reconcile.mjs', import.meta.url));
function run(env, summaries) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-reconcile-'));
  try {
    (summaries ?? []).forEach((s, i) => {
      mkdirSync(join(dir, `studio-e2e-results-${i + 1}`));
      writeFileSync(join(dir, `studio-e2e-results-${i + 1}`, 'public-summary.json'), typeof s === 'string' ? s : JSON.stringify(s));
    });
    assert.equal(readSummaries(dir).length, (summaries ?? []).length);
    const out = spawnSync(process.execPath, [cli, dir], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
    return { status: out.status, out: out.stdout + out.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const green = { SHARDS: 'success', CHANGES: 'success', FULL: 'true', GITHUB_SHA: COMMIT, GITHUB_RUN_ID: '9001', GITHUB_RUN_ATTEMPT: '1' };

// The command reads the slot count from ci.yml, so these sets have its five.
const E = 'e0e0-0005|', F = 'f0f0-0006|';
const slots = [[A, B], [C], [D], [E], [F]];
const set = (over1 = {}, over2 = {}) => [summary(1, slots, over1), summary(2, slots, over2), summary(3, slots), summary(4, slots), summary(5, slots)];

test('CLI: a matching set exits 0; mismatched digests, a duplicate and a missing case exit 1 with the cause', () => {
  const ok = run(green, set());
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /studio-e2e: pass \(6 cases, each completed exactly once; shard attempts 1, 1, 1, 1, 1\)/);

  const digests = run(green, [...set().slice(0, 4), summary(5, [[A, C], [B], [D], [E], [F]])]);
  assert.equal(digests.status, 1);
  assert.match(digests.out, /::error::studio-e2e reconcile: digest-mismatch/);

  const duplicate = run(green, set({}, { completed: [B, C].sort() }));
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.out, /duplicated-case: ran more than once: b0b0-0002\|/);

  const missing = run(green, set({}, { completed: [] }));
  assert.equal(missing.status, 1);
  assert.match(missing.out, /missing-case: never ran: c0c0-0003\|/);

  // Four green shards of five are not the suite.
  const short = run(green, set().slice(0, 4));
  assert.equal(short.status, 1);
  assert.match(short.out, /missing-slot/);
});

test('CLI: no artifacts, an unreadable summary or a missing job identity exit 1', () => {
  assert.equal(run(green, []).status, 1);
  assert.equal(run(green, [...set().slice(0, 4), '{not json']).status, 1);
  assert.equal(run({ ...green, GITHUB_SHA: '' }, set()).status, 1);
  assert.equal(run({ ...green, GITHUB_RUN_ATTEMPT: undefined }, set()).status, 1);
  assert.equal(run({ ...green, GITHUB_SHA: OTHER_COMMIT }, set()).status, 1);
});

test('CLI: the documentation-only skip passes without records; failed or wrongly skipped shards fail', () => {
  const docs = run({ SHARDS: 'skipped', CHANGES: 'success', FULL: 'false' });
  assert.equal(docs.status, 0, docs.out);
  assert.match(docs.out, /documentation-only/);
  assert.equal(run({ SHARDS: 'skipped', CHANGES: 'success', FULL: 'true' }).status, 1);
  assert.equal(run({ SHARDS: 'failure', CHANGES: 'success', FULL: 'true' }, set()).status, 1);
  assert.equal(run({ SHARDS: 'cancelled', CHANGES: 'success', FULL: 'true' }, set()).status, 1);
  assert.equal(run({}).status, 1);
});

test('ci.yml: studio-e2e downloads the shard records and runs the reconcile step with the three job results', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = jobBlock(ci, 'studio-e2e').map((l) => l.trim());
  assert.ok(job.includes('run: node scripts/ci/e2e-reconcile.mjs shard-results'));
  assert.ok(job.includes('pattern: studio-e2e-results-*') && job.includes('path: shard-results'));
  for (const line of ['SHARDS: ${{ needs.studio-e2e-shard.result }}', 'CHANGES: ${{ needs.changes.result }}', 'FULL: ${{ needs.changes.outputs.full }}']) assert.ok(job.includes(line), line);
  // The step must run on every route, also after a failed shard, so the gate gets a verdict.
  assert.ok(job.includes('if: ${{ !cancelled() }}'));
  // The shard job uploads the summary that carries the record.
  const shard = jobBlock(ci, 'studio-e2e-shard').map((l) => l.trim());
  assert.ok(shard.includes('name: studio-e2e-results-${{ matrix.shard }}') && shard.includes('path: test-results/public-summary.json'));
});
