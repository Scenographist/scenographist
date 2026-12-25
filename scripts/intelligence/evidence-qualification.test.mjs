import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { dependencyRevisions } from './dependency-revisions.mjs';
import { fingerprints } from './repair.mjs';
import { qualifyRepair } from './repair-qualification.mjs';
import { recordDigest, validate } from './schemas.mjs';
import { testEvents } from './test-events.mjs';

const REPO = 'Scenographist/scenographist';
const FILE = 'worker/fixture.test.ts';
const OTHER = 'worker/another-fixture.test.ts';
const MEMBER = 'worker-test-events.json';
const TIME = '2026-12-20T12:30:00Z';
const hash = (buffer) => createHash('sha256').update(buffer).digest('hex');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sceno-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: TIME, GIT_COMMITTER_DATE: TIME,
  };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env }).toString().trim();
  git('init', '-q');
  function change(files) {
    for (const [path, content] of Object.entries(files)) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  const before = change({ [FILE]: 'export const example = 2;\n', [OTHER]: 'export const sentinel = 0;\n', 'math.ts': 'export const sum = 1;\n' });
  const after = change({ 'math.ts': 'export const sum = 2;\n' });
  return { root, git, change, before, after };
}

function events(sha, runId, status, extra = true, options = {}) {
  const file = (name, verdict) => ({
    name, status: verdict,
    assertionResults: [{ ancestorTitles: ['fixture'], title: 'keeps result', status: verdict, duration: 1 }],
  });
  return testEvents({
    numTotalTests: extra ? 2 : 1,
    testResults: [file(FILE, status), ...(extra ? [file(OTHER, 'passed')] : [])],
  }, { suite: 'worker', testedSha: sha, repository: REPO, run: { id: runId, attempt: 1, job: 'validate' }, ...options });
}

function package_(doc) {
  const bytes = Buffer.from(JSON.stringify(doc));
  const manifest = {
    schema: 'sceno.intelligence.manifest/v1', repository: REPO, testedSha: doc.testedSha,
    workflow: { path: '.github/workflows/ci.yml', runId: doc.run.id, runAttempt: doc.run.attempt, job: doc.run.job },
    artifact: { name: 'intelligence-validate' },
    members: [{ path: MEMBER, size: bytes.length, sha256: hash(bytes) }],
  };
  return { bundle: { manifest, bytes }, trusted: {
    digest: recordDigest(manifest), repository: REPO, testedSha: doc.testedSha, workflow: { ...manifest.workflow },
    artifact: { ...manifest.artifact }, member: MEMBER,
  } };
}

function input(f, pre, post, history) {
  const p = package_(pre);
  const q = package_(post);
  return {
    root: f.root, fingerprint: fingerprints(pre)[0].id, reproduction: p.bundle, regression: q.bundle,
    trusted: { reproduction: p.trusted, regression: q.trusted }, recordedAt: TIME, history,
  };
}

test('publishes the closed repair shape from independent pinned artifacts and a real fix lineage', (t) => {
  const f = fixture(t);
  const pre = events(f.before, '100', 'failed');
  const post = events(f.after, '200', 'passed');
  const info = input(f, pre, post);
  const result = qualifyRepair(info);
  assert.equal(result.status, 'verified');
  assert.deepEqual(validate('repair', result.record), []);
  assert.equal(result.record.failure.beforeSha, f.before);
  assert.equal(result.record.testedSha, f.after);
  assert.equal(result.record.fix.patchSha256, result.patchSha256);
  assert.deepEqual(result.record.fix.commits, [f.after]);
  assert.deepEqual(result.record.failure.evidence, [recordDigest(pre)]);
  assert.deepEqual(result.record.verification.evidence, [recordDigest(post)]);
  assert.equal(result.regression.workflow.runId, '200');
  assert.deepEqual(result, qualifyRepair(info));
});

test('event bytes, trusted attempt, and full normalized suite must agree', (t) => {
  const f = fixture(t);
  const pre = events(f.before, '100', 'failed');
  const post = events(f.after, '200', 'passed');
  const info = input(f, pre, post);
  assert.throws(() => qualifyRepair({ ...info, regression: { ...info.regression, bytes: Buffer.from('{}') } }), /member mismatch/);
  const regression = { ...info.trusted.regression, workflow: { ...info.trusted.regression.workflow, runAttempt: 2 } };
  assert.throws(() => qualifyRepair({ ...info, trusted: { ...info.trusted, regression } }), /origin mismatch/);
  const malformed = structuredClone(post);
  malformed.counts.passed = 99;
  assert.throws(() => qualifyRepair(input(f, pre, malformed)), /incomplete test evidence/);
  const origin = input(f, pre, post);
  const relabel = { ...origin.regression.manifest, workflow: { ...origin.regression.manifest.workflow, runId: '300' } };
  origin.regression.manifest = relabel;
  origin.trusted.regression = { ...origin.trusted.regression, workflow: relabel.workflow, digest: recordDigest(relabel) };
  assert.throws(() => qualifyRepair(origin), /test evidence origin mismatch/);
  assert.equal(qualifyRepair(input(f, pre, events(f.after, '200', 'passed', false))).reason, 'regression-scope-reduced');
});

test('rejected attempts are negative evidence; rerun, weakened test, and unrelated commits cannot promote', (t) => {
  const f = fixture(t);
  const pre = events(f.before, '100', 'failed');
  const failure = qualifyRepair(input(f, pre, events(f.after, '200', 'failed')));
  assert.equal(failure.status, 'rejected');
  assert.deepEqual(validate('repair', failure.record), []);
  const passed = events(f.after, '300', 'passed');
  assert.equal(qualifyRepair(input(f, pre, passed, [failure.record])).reason, 'previously-rejected');
  assert.equal(qualifyRepair(input(f, pre, events(f.after, '100', 'passed'))).reason, 'regression-not-independent');
  const weakened = f.change({ [FILE]: 'export const example = 9;\n' });
  assert.equal(qualifyRepair(input(f, pre, events(weakened, '200', 'passed'))).reason, 'test-source-changed');
  const bad = input(f, events(weakened, '400', 'failed'), events(f.before, '500', 'passed'));
  assert.throws(() => qualifyRepair(bad), /outside the bounded fix lineage/);
});

test('dependency-change evidence is bound to committed lock bytes and distinguishes unknown workspaces', (t) => {
  const f = fixture(t);
  const pre = { lockfileVersion: 3, packages: {
    '': { dependencies: { alpha: '1', gone: '1' } },
    'node_modules/alpha': { version: '1.0.0' },
    'node_modules/gone': { version: '1.0.0' },
    'node_modules/unchanged': { version: '2.0.0', resolved: 'https://example.invalid/private-one' },
    'node_modules/linked': { version: '1.0.0' },
  } };
  const post = { lockfileVersion: 3, packages: {
    '': { dependencies: { alpha: '2', added: '1' } },
    'node_modules/alpha': { version: '2.0.0' },
    'node_modules/added': { version: '1.0.0' },
    'node_modules/unchanged': { version: '2.0.0', resolved: 'https://example.invalid/private-two' },
    'node_modules/linked': { link: true, resolved: 'packages/private' },
  } };
  const a = f.change({ 'package-lock.json': JSON.stringify(pre) });
  const b = f.change({ 'package-lock.json': JSON.stringify(post) });
  writeFileSync(join(f.root, 'package-lock.json'), '{}');
  const receipt = dependencyRevisions(f.root, a, b);
  assert.equal(receipt.before.lockfileDigest, hash(JSON.stringify(pre)));
  assert.equal(receipt.after.lockfileDigest, hash(JSON.stringify(post)));
  assert.deepEqual(receipt.added.map((row) => row.name), ['added']);
  assert.deepEqual(receipt.removed.map((row) => row.name), ['gone']);
  assert.deepEqual(receipt.changed.map((row) => [row.after.name, row.artifactChanged]), [['alpha', false], ['unchanged', true]]);
  assert.deepEqual(receipt.unknown.after, [{ path: 'node_modules/linked', reason: 'unsupported-package-record' }]);
  assert.doesNotMatch(JSON.stringify(receipt), /private-two/);
  assert.deepEqual(dependencyRevisions(f.root, a, b), receipt);
});

test('the stored qualification from two real CI runs still meets both contracts', () => {
  // docs/intelligence/repair.md, "Evidence (real CI, 23 December 2026)".
  const stored = JSON.parse(readFileSync(new URL('./fixtures/repair/ci-still-failing.qualification.json', import.meta.url), 'utf8'));
  const { digest, ...body } = stored;
  assert.equal(digest, recordDigest(body));
  assert.deepEqual(validate('repair', stored.record), []);
  assert.deepEqual([stored.status, stored.reason, stored.record.status], ['rejected', 'still-failing', 'rejected']);
  assert.deepEqual([stored.reproduction.workflow.runId, stored.regression.workflow.runId], ['51029118712', '51296712091']);
  assert.equal(stored.record.fix.commits.length, 26);
  assert.ok(stored.record.verification.failed.includes(stored.record.failure.assertions[0]));
});
