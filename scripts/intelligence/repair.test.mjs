// Failure fingerprints and verified repair linkage (SCENO-INT-25, #605).
// Synthetic test-events documents and temporary Git repositories only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA,
  canonical,
  checkLedger,
  fingerprintId,
  fingerprints,
  judgeRepair,
  patchDigest,
  readEvents,
  rejectAttempt,
  rejectedApproaches,
  validateRepair,
} from './repair.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, 'fixtures/repair');
const roots = [];
after(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const REPO = 'Scenographist/scenographist';
const A = 'a_' + '1'.repeat(32);
const B = 'a_' + '2'.repeat(32);
const C = 'a_' + '3'.repeat(32);
const SHA_BEFORE = '1'.repeat(40);
const SHA_AFTER = '2'.repeat(40);
const PATCH = { digest: 'c'.repeat(64), empty: false };

/** A minimal, complete test-events/v1 document (the fields SCENO-INT-04 writes). */
function events({ sha, run = { id: '100', attempt: 1, job: 'validate' }, outcomes, setupFailed = [] }) {
  const files = new Map();
  const evs = [];
  for (const [id, outcome, file = 'worker/test/fixture.test.ts'] of outcomes) {
    evs.push({ id, file, titlePath: [id], occurrence: 1, outcome, durationMs: 1 });
    const prev = files.get(file);
    files.set(file, outcome === 'assertion-failure' || prev === 'failed' ? 'failed' : 'passed');
  }
  for (const file of setupFailed) files.set(file, 'setup-failure');
  return {
    schema: 'sceno.intelligence.test-events/v1',
    repository: REPO,
    testedSha: sha,
    suite: 'worker',
    run,
    counts: { files: files.size, assertions: evs.length, passed: 0, skipped: 0, todo: 0, assertionFailures: 0, setupFailures: 0, setupBlocked: 0 },
    files: [...files].sort().map(([file, outcome]) => ({ file, outcome })),
    events: evs,
    check: { ok: true, problems: [] },
  };
}
const failing = events({ sha: SHA_BEFORE, outcomes: [[A, 'assertion-failure'], [B, 'passed'], [C, 'passed']] });
const fpA = fingerprintId({ repository: REPO, suite: 'worker', failureClass: 'assertion-failure', file: 'worker/test/fixture.test.ts', assertionId: A });
const fixed = (over = {}) => events({ sha: SHA_AFTER, run: { id: '200', attempt: 1, job: 'validate' }, outcomes: [[A, 'passed'], [B, 'passed'], [C, 'passed']], ...over });

test('a fingerprint ignores commit, run, duration and order, and changes with the test identity', () => {
  const f1 = fingerprints(failing);
  const moved = events({ sha: SHA_AFTER, run: null, outcomes: [[C, 'passed'], [A, 'assertion-failure']] });
  moved.events[1].durationMs = 9999;
  assert.deepEqual(fingerprints(moved), f1);
  assert.equal(f1.length, 1);
  assert.equal(f1[0].id, fpA);
  assert.match(f1[0].id, /^f_[0-9a-f]{32}$/);
  const otherFile = events({ sha: SHA_BEFORE, outcomes: [[A, 'assertion-failure', 'worker/test/other.test.ts']] });
  assert.notEqual(fingerprints(otherFile)[0].id, fpA);
  // A setup failure is fingerprinted by its file, with no assertion.
  const setup = events({ sha: SHA_BEFORE, outcomes: [[B, 'setup-blocked', 'worker/test/setup.test.ts']], setupFailed: ['worker/test/setup.test.ts'] });
  assert.deepEqual(fingerprints(setup).map((f) => [f.failureClass, f.assertionId]), [['setup-failure', null]]);
});

test('a reproduced failure that passes in an independent run with a real patch is verified', () => {
  const r = judgeRepair(fpA, failing, fixed(), PATCH);
  assert.deepEqual(validateRepair(r), []);
  assert.equal(r.schema, SCHEMA);
  assert.equal(r.status, 'verified');
  assert.equal(r.reason, null);
  assert.equal(r.beforeSha, SHA_BEFORE);
  assert.equal(r.afterSha, SHA_AFTER);
  assert.equal(r.reproduction.run.id, '100');
  assert.equal(r.regression.run.id, '200');
  // Golden: the record is byte-stable.
  const golden = JSON.parse(readFileSync(join(FIXTURES, 'verified.repair.json'), 'utf8'));
  assert.equal(canonical(r), canonical(golden));
});

test('each weaker outcome is rejected or unverified with its own reason', () => {
  const cases = [
    ['still failing', fixed({ outcomes: [[A, 'assertion-failure'], [B, 'passed'], [C, 'passed']] }), PATCH, 'rejected', 'still-failing'],
    ['new failure elsewhere', fixed({ outcomes: [[A, 'passed'], [B, 'assertion-failure'], [C, 'passed']] }), PATCH, 'rejected', 'introduced-failures'],
    ['empty patch', fixed(), { digest: 'e'.repeat(64), empty: true }, 'rejected', 'empty-patch'],
    ['test deleted', fixed({ outcomes: [[B, 'passed'], [C, 'passed']] }), PATCH, 'unverified', 'assertion-missing'],
    ['test skipped', fixed({ outcomes: [[A, 'skipped'], [B, 'passed'], [C, 'passed']] }), PATCH, 'unverified', 'skipped-after'],
    ['local after run', fixed({ run: null }), PATCH, 'unverified', 'regression-not-independent'],
    ['same CI run', fixed({ run: { id: '100', attempt: 2, job: 'validate' } }), PATCH, 'unverified', 'regression-not-independent'],
  ];
  for (const [name, afterDoc, patch, status, reason] of cases) {
    const r = judgeRepair(fpA, failing, afterDoc, patch);
    assert.deepEqual(validateRepair(r), [], name);
    assert.equal(r.status, status, name);
    assert.equal(r.reason, reason, name);
  }
  // A failure the before run does not show is not reproduced.
  const clean = events({ sha: SHA_BEFORE, outcomes: [[A, 'passed']] });
  const nr = judgeRepair(fpA, clean, fixed(), PATCH);
  assert.equal(nr.status, 'unverified');
  assert.equal(nr.reason, 'not-reproduced');
  assert.deepEqual(validateRepair(nr), []);
  // Rejection outranks a missing independent run: a still-failing local run is rejected.
  assert.equal(judgeRepair(fpA, failing, fixed({ run: null, outcomes: [[A, 'assertion-failure']] }), PATCH).status, 'rejected');
});

test('incomplete or foreign test-events input is refused, not judged', () => {
  const bad = [
    { ...failing, check: { ok: false, problems: [{ code: 'count-mismatch' }] } },
    { ...failing, schema: 'sceno.intelligence.test-events/v2' },
    { ...failing, testedSha: 'HEAD' },
    { ...failing, events: [...failing.events, failing.events[0]] },
    { ...failing, events: [{ ...failing.events[0], file: '../outside.test.ts' }] },
  ];
  for (const doc of bad) assert.throws(() => readEvents(doc));
  assert.throws(() => judgeRepair(fpA, failing, { ...fixed(), suite: 'client' }, PATCH), /same repository and suite/);
  assert.throws(() => judgeRepair('f_nope', failing, fixed(), PATCH), /fingerprint/);
});

test('the validator refuses tampered, unknown-field and evidence-free verified records', () => {
  const r = judgeRepair(fpA, failing, fixed(), PATCH);
  const reseal = (v) => {
    const { digest: _d, ...rest } = v;
    return { ...rest, digest: createDigest(rest) };
  };
  const bad = [
    ['tampered', { ...r, afterSha: '3'.repeat(40) }, 'digest-mismatch'],
    ['unknown field', reseal({ ...r, message: 'stack trace' }), 'fields'],
    ['verified with one run', reseal({ ...r, regression: { ...r.regression, run: r.reproduction.run } }), 'verified-without-evidence'],
    ['verified with introduced', reseal({ ...r, introduced: ['f_' + 'a'.repeat(32)] }), 'verified-without-evidence'],
    ['verified with a reason', reseal({ ...r, reason: 'still-failing' }), 'reason'],
    ['rejected without reason', reseal({ ...r, status: 'rejected', reason: null }), 'reason'],
    ['wrong fingerprint', reseal({ ...r, fingerprint: { ...r.fingerprint, file: 'worker/test/other.test.ts' } }), 'fingerprint-mismatch'],
    ['unsorted introduced', reseal({ ...r, status: 'rejected', reason: 'introduced-failures', introduced: ['f_' + 'b'.repeat(32), 'f_' + 'a'.repeat(32)] }), 'introduced'],
  ];
  for (const [name, value, code] of bad) assert.ok(validateRepair(value).includes(code), `${name}: ${validateRepair(value)}`);
});

test('a rejected approach stays rejected: the ledger refuses a later verified record for it', () => {
  const attempt = judgeRepair(fpA, failing, fixed({ outcomes: [[A, 'assertion-failure']] }), PATCH);
  assert.equal(attempt.status, 'rejected');
  const verified = judgeRepair(fpA, failing, fixed(), PATCH);
  assert.deepEqual(checkLedger([verified]), { ok: true, problems: [] });
  assert.deepEqual(checkLedger([attempt, verified]).problems, [{ code: 'verified-after-rejection', index: 1 }]);
  // A different patch for the same failure is a different approach.
  const other = judgeRepair(fpA, failing, fixed(), { digest: 'd'.repeat(64), empty: false });
  assert.equal(checkLedger([attempt, other]).ok, true);
  assert.deepEqual(rejectedApproaches([attempt, other], fpA), ['c'.repeat(64)]);
  // A reviewer can reject an approach that passed its tests.
  const reviewed = rejectAttempt(other);
  assert.equal(reviewed.reason, 'reviewer-rejected');
  assert.deepEqual(validateRepair(reviewed), []);
  assert.equal(checkLedger([reviewed, other]).problems[0].code, 'verified-after-rejection');
  assert.equal(checkLedger([verified, verified]).problems[0].code, 'duplicate-record');
  assert.equal(checkLedger([{ ...verified, status: 'maybe' }]).problems[0].code, 'invalid-record');
});

// ---- patch digests from real Git objects ----
function git(root, ...args) {
  const r = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test', GIT_AUTHOR_DATE: '2026-12-19T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-19T00:00:00Z' },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'repair-test-'));
  roots.push(root);
  git(root, 'init', '--quiet');
  const commit = (file, text) => {
    writeFileSync(join(root, file), text);
    git(root, 'add', '-A');
    git(root, 'commit', '--quiet', '--allow-empty', '-m', file);
    return git(root, 'rev-parse', 'HEAD');
  };
  const broken = commit('sum.mjs', 'export const sum = (a, b) => a - b;\n');
  const repaired = commit('sum.mjs', 'export const sum = (a, b) => a + b;\n');
  git(root, 'commit', '--quiet', '--allow-empty', '-m', 'empty');
  const empty = git(root, 'rev-parse', 'HEAD');
  return { root, broken, repaired, empty };
}

test('the patch digest is the SHA-256 of the binary diff and is stable', () => {
  const r = repo();
  const p1 = patchDigest(r.root, r.broken, r.repaired);
  assert.match(p1.digest, /^[0-9a-f]{64}$/);
  assert.equal(p1.empty, false);
  assert.deepEqual(patchDigest(r.root, r.broken, r.repaired), p1);
  assert.notEqual(patchDigest(r.root, r.repaired, r.broken).digest, p1.digest);
  assert.equal(patchDigest(r.root, r.repaired, r.empty).empty, true);
  assert.throws(() => patchDigest(r.root, 'HEAD', r.repaired));
  assert.throws(() => patchDigest(r.root, 'f'.repeat(40), r.repaired));
});

test('the CLI writes a record, exits 1 when not verified and 2 on bad input', () => {
  const r = repo();
  const dir = r.root;
  const before = events({ sha: r.broken, outcomes: [[A, 'assertion-failure']] });
  const afterDoc = events({ sha: r.repaired, run: { id: '200', attempt: 1, job: 'validate' }, outcomes: [[A, 'passed']] });
  writeFileSync(join(dir, 'before.json'), JSON.stringify(before));
  writeFileSync(join(dir, 'after.json'), JSON.stringify(afterDoc));
  writeFileSync(join(dir, 'after-local.json'), JSON.stringify({ ...afterDoc, run: null }));
  const cli = (...args) => spawnSync(process.execPath, [join(here, 'repair.mjs'), ...args, '--root', dir], { encoding: 'utf8' });
  const ok = cli('verify', join(dir, 'before.json'), join(dir, 'after.json'), fpA, join(dir, 'out.json'));
  assert.equal(ok.status, 1, ok.stderr);
  const record = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
  assert.equal(record.status, 'unverified');
  assert.equal(record.patchDigest, patchDigest(dir, r.broken, r.repaired).digest);
  const local = cli('verify', join(dir, 'before.json'), join(dir, 'after-local.json'), fpA, join(dir, 'local.json'));
  assert.equal(local.status, 1);
  assert.equal(JSON.parse(readFileSync(join(dir, 'local.json'), 'utf8')).reason, 'regression-not-independent');
  const fp = cli('fingerprints', join(dir, 'before.json'));
  assert.equal(fp.status, 0);
  assert.equal(JSON.parse(fp.stdout)[0].id, fpA);
  const bad = cli('verify', join(dir, 'missing.json'), join(dir, 'after.json'), fpA);
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /missing\.json|repair-test-/);
});

function createDigest(rest) {
  return createHash('sha256').update(canonical(rest)).digest('hex');
}
