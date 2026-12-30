// A repair proved from one pull request's own CI runs (#605, decided 28 December 2026).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { isolatedProof } from './learning-loop.mjs';
import { fingerprints } from './repair.mjs';
import { knownQualification, qualifyRepair } from './repair-qualification.mjs';
import { recordDigest, validate } from './schemas.mjs';
import { digest } from './sealed-eval.mjs';
import { testEvents } from './test-events.mjs';

const REPO = 'Scenographist/scenographist';
const FILE = 'worker/test/sum.test.ts';
const OTHER = 'worker/test/other.test.ts';
const MEMBER = 'worker-test-events.json';
const TIME = '2026-12-28T20:00:00Z';
const PACKAGE = (scripts) => JSON.stringify({ name: 'fixture', scripts });

/** `main` with a base commit, and a branch whose first commit breaks the product. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sceno-pull-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: TIME,
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_DATE: TIME,
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  const commit = (files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const base = commit({
    [FILE]: 'test one\n', [OTHER]: 'test two\n', 'worker/sum.ts': 'right\n', 'worker/test/helpers.ts': 'help\n',
    'vitest.config.ts': 'config\n', 'package.json': PACKAGE({ 'test:worker': 'vitest run' }), 'docs/a.md': 'a\n',
  });
  git('checkout', '-q', '-b', 'topic');
  const broken = commit({ 'worker/sum.ts': 'wrong\n' });
  /** What GitHub tests: a merge of the branch into its base, base first, on no branch. */
  const merge = (onto, head) => git('commit-tree', git('merge-tree', '--write-tree', onto, head), '-p', onto, '-p', head, '-m', 'test merge');
  /** Merges the branch, as the owner does. */
  const land = (head) => {
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'land', head);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit, base, broken, merge, land };
}

function events(sha, runId, status) {
  const file = (name, verdict) => ({
    name, status: verdict,
    assertionResults: [{ ancestorTitles: ['fixture'], title: 'keeps result', status: verdict, duration: 1 }],
  });
  return testEvents({ numTotalTests: 2, testResults: [file(FILE, status), file(OTHER, 'passed')] },
    { suite: 'worker', testedSha: sha, repository: REPO, run: { id: runId, attempt: 1, job: 'validate' } });
}

function artifact(doc, pull) {
  const bytes = Buffer.from(JSON.stringify(doc));
  const manifest = {
    schema: 'sceno.intelligence.manifest/v1', repository: REPO, testedSha: doc.testedSha,
    workflow: { path: '.github/workflows/ci.yml', runId: doc.run.id, runAttempt: 1, job: 'validate' },
    artifact: { name: 'intelligence-tests' },
    members: [{ path: MEMBER, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }],
  };
  return { bundle: { manifest, bytes }, trusted: {
    digest: recordDigest(manifest), repository: REPO, testedSha: doc.testedSha, workflow: { ...manifest.workflow },
    artifact: { ...manifest.artifact }, member: MEMBER, ...(pull ? { pull } : {}),
  } };
}
const pr = (headSha, extra = {}) => ({ number: 7, headSha, headRepository: REPO, ...extra });

/** A failure at the broken head and a later run at `fixed`; `main` holds the branch unless told otherwise. */
function input(f, fixed, { status = 'passed', onto = f.base, mainSha, before = pr(f.broken), after = pr(fixed), runId = '200', history } = {}) {
  const pre = events(f.merge(f.base, f.broken), '100', 'failed');
  const p = artifact(pre, before);
  const q = artifact(events(f.merge(onto, fixed), runId, status), after);
  return {
    root: f.root, fingerprint: fingerprints(pre)[0].id, reproduction: p.bundle, regression: q.bundle,
    trusted: { reproduction: p.trusted, regression: q.trusted, mainSha: mainSha ?? f.land(fixed) }, recordedAt: TIME, history,
  };
}

test('two runs of one merged pull request prove a repair, and the record names the pull request', (t) => {
  const f = fixture(t);
  const fixed = f.commit({ 'worker/sum.ts': 'right again\n' });
  const info = input(f, fixed);
  const result = qualifyRepair(info);
  assert.deepEqual([result.status, result.reason], ['verified', null]);
  assert.equal(result.schema, 'sceno.intelligence.repair-qualification/v2');
  assert.deepEqual(result.pull, { number: 7, baseSha: f.base, beforeHeadSha: f.broken, afterHeadSha: fixed, mainSha: info.trusted.mainSha });
  assert.deepEqual(validate('repair', result.record), []);
  // The fix is the branch's commit; the test merge, where the check ran, ends the list.
  assert.deepEqual(result.record.fix.commits, [fixed, result.afterSha]);
  assert.equal(result.record.testedSha, result.afterSha);
  assert.ok(knownQualification(result));
  assert.deepEqual(qualifyRepair(info), result);

  // The learning loop accepts it on the same terms as a repair on main.
  const receipt = {
    schema: 'sceno.intelligence.isolated-verification/v1', outcome: 'pass', producedBy: 'author', verifiedBy: 'verifier',
    isolation: { filesystem: 'read-only-projection', network: 'namespace' },
    startSha: result.beforeSha, resultTree: f.git('rev-parse', `${result.afterSha}^{tree}`),
  };
  const proof = isolatedProof({ root: f.root, receipt, trustedDigest: digest(receipt), qualification: result, sourceTasks: ['task-1'] });
  assert.deepEqual(proof, { verifier: 'verifier', author: 'author', sourceTasks: ['task-1'] });
});

test('a repair that never reached main is not verified, but a failed attempt is still remembered', (t) => {
  const f = fixture(t);
  const fixed = f.commit({ 'worker/sum.ts': 'right again\n' });
  const open = qualifyRepair(input(f, fixed, { mainSha: f.base }));
  assert.deepEqual([open.status, open.reason, open.record], ['unverified', 'not-on-main', null]);
  const failed = qualifyRepair(input(f, fixed, { mainSha: f.base, status: 'failed' }));
  assert.deepEqual([failed.status, failed.reason], ['rejected', 'still-failing']);
  assert.deepEqual(validate('repair', failed.record), []);
  // Running the same patch until it passes doesn't bless it.
  assert.equal(qualifyRepair(input(f, fixed, { history: [failed.record], runId: '300' })).reason, 'previously-rejected');
});

test('a pass that something other than the product could explain is not a repair', (t) => {
  const cases = [
    ['test-source-changed', { [FILE]: 'easier\n', 'worker/sum.ts': 'right again\n' }],
    ['test-setup-changed', { '.github/workflows/ci.yml': 'retry\n', 'worker/sum.ts': 'right again\n' }],
    ['test-setup-changed', { 'vitest.config.ts': 'retry: 3\n', 'worker/sum.ts': 'right again\n' }],
    ['test-setup-changed', { 'worker/test/helpers.ts': 'easier\n', 'worker/sum.ts': 'right again\n' }],
    ['test-setup-changed', { 'package.json': PACKAGE({ 'test:worker': 'vitest run --retry 3' }), 'worker/sum.ts': 'right again\n' }],
    ['test-setup-changed', { 'scripts/intelligence/test-events.mjs': 'says passed\n', 'worker/sum.ts': 'right again\n' }],
    ['no-product-change', { 'docs/a.md': 'b\n', 'worker/test/new.test.ts': 'test three\n' }],
  ];
  for (const [reason, files] of cases) {
    const f = fixture(t);
    const result = qualifyRepair(input(f, f.commit(files)));
    assert.deepEqual([result.status, result.reason, result.record], ['unverified', reason, null], Object.keys(files).join());
  }
  // A new dependency can be the fix: only the commands in package.json are part of the setup.
  const f = fixture(t);
  const files = { 'package.json': JSON.stringify({ name: 'fixture', scripts: { 'test:worker': 'vitest run' }, dependencies: { a: '2' } }) };
  assert.equal(qualifyRepair(input(f, f.commit(files))).status, 'verified');
});

test('when the base moved between the runs, neither a pass nor a failure is held for or against the fix', (t) => {
  for (const status of ['passed', 'failed']) {
    const f = fixture(t);
    const fixed = f.commit({ 'worker/sum.ts': 'right again\n' });
    f.git('checkout', '-q', 'main');
    const onto = f.commit({ 'worker/unrelated.ts': 'someone else\n' });
    const result = qualifyRepair(input(f, fixed, { onto, status }));
    assert.deepEqual([result.status, result.reason, result.record], ['unverified', 'base-moved', null]);
  }
});

test('runs that are not from one reviewed pull request of this repository are refused outright', (t) => {
  const f = fixture(t);
  const fixed = f.commit({ 'worker/sum.ts': 'right again\n' });
  const mainSha = f.land(fixed);
  const refuse = (options, message) => assert.throws(() => qualifyRepair(input(f, fixed, { mainSha, ...options })), message);
  refuse({ after: pr(fixed, { number: 8 }) }, /one pull request/);
  refuse({ before: null }, /one pull request/);
  refuse({ after: pr(fixed, { note: 'extra' }) }, /one pull request/);
  refuse({ after: pr(fixed, { headRepository: 'someone/scenographist' }) }, /from a fork/);
  refuse({ before: pr(f.broken, { headRepository: 'someone/scenographist' }) }, /from a fork/);
  refuse({ after: pr(f.broken) }, /does not match the pull request head/);
  refuse({ mainSha: 'main' }, /full commit SHA/);
  // Without the pull request named, a test merge is still outside main's history.
  refuse({ before: null, after: null }, /outside the bounded fix lineage/);
  // An ordinary commit can't be passed off as a test merge.
  const info = input(f, fixed, { mainSha });
  const plain = artifact(events(fixed, '200', 'passed'), pr(fixed));
  assert.throws(() => qualifyRepair({ ...info, regression: plain.bundle, trusted: { ...info.trusted, regression: plain.trusted } }), /not a pull request test merge/);
  // One run can't be both sides.
  assert.equal(qualifyRepair(input(f, fixed, { mainSha, runId: '100' })).reason, 'regression-not-independent');
});

test('readers accept only the two layouts this module writes', (t) => {
  const f = fixture(t);
  const result = qualifyRepair(input(f, f.commit({ 'worker/sum.ts': 'right again\n' })));
  const { pull, ...rest } = result;
  const v1 = { ...rest, schema: 'sceno.intelligence.repair-qualification/v1' };
  assert.ok(knownQualification(v1));
  for (const bad of [null, [], rest, { ...v1, pull }, { ...result, extra: 1 }, { ...result, pull: { ...pull, number: 0 } },
    { ...result, pull: { ...pull, baseSha: 'main' } }, { ...result, schema: 'sceno.intelligence.repair-qualification/v3' }])
    assert.equal(knownQualification(bad), false);
});
