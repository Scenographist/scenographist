// SCENO-INT-06 (#586). Run with `node --test scripts/intelligence/*.test.mjs`.
// Fixtures: fixtures/manifest/artifact/ is a three-file artifact with the
// manifest.json `build` wrote for it; fixtures/manifest/trusted.json is what a
// verifier knows from trusted metadata (the producing job's output, or the
// collector's own request): the digest, identity and artifact name. The
// fixture digest was also reproduced with Python's json.dumps(sort_keys=True,
// separators=(',', ':')) and hashlib, and the member hashes with sha256sum.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, canonical, manifestDigest, safePath, validateManifest, verifyArtifact, MANIFEST_FILE } from './manifest.mjs';

const fixture = fileURLToPath(new URL('./fixtures/manifest/artifact', import.meta.url));
const trusted = () => JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/manifest/trusted.json', import.meta.url)), 'utf8'));
const stored = () => JSON.parse(readFileSync(join(fixture, MANIFEST_FILE), 'utf8'));
const copy = () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
  cpSync(fixture, dir, { recursive: true });
  return dir;
};
const codes = (r) => r.problems.map((p) => p.code);
const identity = () => {
  const t = trusted();
  return { repository: t.repository, testedSha: t.testedSha, workflow: t.workflow, artifact: t.artifact };
};

test('golden: the stored artifact verifies against the trusted digest and identity', async () => {
  const r = await verifyArtifact(fixture, stored(), trusted());
  assert.deepEqual(r, { ok: true, problems: [] });
  assert.deepEqual(validateManifest(stored()), []);
  assert.equal(manifestDigest(stored()), trusted().digest);
});

test('build is deterministic and reproduces the stored manifest and digest', async () => {
  const dir = copy();
  const a = await buildManifest(dir, identity());
  const b = await buildManifest(dir, identity());
  assert.deepEqual(a, b);
  assert.deepEqual(a.manifest, stored());
  assert.equal(a.digest, trusted().digest);
  // Key order in the file does not matter: the digest is over canonical JSON.
  const reordered = Object.fromEntries(Object.entries(stored()).reverse());
  assert.equal(manifestDigest(reordered), trusted().digest);
  assert.equal(canonical({ b: 1, a: [{ d: 2, c: 'x' }] }), '{"a":[{"c":"x","d":2}],"b":1}');
});

test('the expected digest comes from trusted metadata: a self-consistent forged manifest is refused', async () => {
  const dir = copy();
  writeFileSync(join(dir, 'public-summary.json'), '{"schema":"example","outcome":"failed"}\n');
  // The attacker rebuilds the manifest so it matches the changed files...
  const forged = await buildManifest(dir, identity());
  writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(forged.manifest));
  // ...and it would verify against its own digest,
  assert.equal((await verifyArtifact(dir, forged.manifest, { ...trusted(), digest: forged.digest })).ok, true);
  // but not against the digest the trusted side recorded.
  assert.deepEqual(codes(await verifyArtifact(dir, forged.manifest, trusted())), ['digest-mismatch']);
});

test('negative: a valid manifest of another run, attempt, job, commit, repository, workflow or artifact is refused', async () => {
  const cases = [
    [{ testedSha: '0'.repeat(40) }, 'commit-mismatch'],
    [{ repository: 'someone/else' }, 'repository-mismatch'],
    [{ artifact: { name: 'studio-e2e-2' } }, 'artifact-mismatch'],
    [{ workflow: { ...trusted().workflow, runId: '556' } }, 'run-id-mismatch'],
    [{ workflow: { ...trusted().workflow, runAttempt: 2 } }, 'run-attempt-mismatch'],
    [{ workflow: { ...trusted().workflow, job: 'validate' } }, 'job-mismatch'],
    [{ workflow: { ...trusted().workflow, path: '.github/workflows/other.yml' } }, 'workflow-mismatch'],
  ];
  for (const [change, code] of cases) {
    const r = await verifyArtifact(fixture, stored(), { ...trusted(), ...change });
    assert.ok(codes(r).includes(code), `${code}: ${JSON.stringify(codes(r))}`);
    assert.equal(r.ok, false);
  }
});

test('negative: a changed, missing or extra member is refused and named', async () => {
  const changed = copy();
  writeFileSync(join(changed, 'receipts/notes.txt'), 'line one\nline 2!!\n'); // same size, other bytes
  assert.deepEqual((await verifyArtifact(changed, stored(), trusted())).problems, [{ code: 'member-mismatch', path: 'receipts/notes.txt' }]);

  const missing = copy();
  rmSync(join(missing, 'receipts/slot-1.json'));
  assert.deepEqual((await verifyArtifact(missing, stored(), trusted())).problems, [{ code: 'missing-member', path: 'receipts/slot-1.json' }]);

  const extra = copy();
  writeFileSync(join(extra, 'receipts/slot-2.json'), '{}');
  assert.deepEqual((await verifyArtifact(extra, stored(), trusted())).problems, [{ code: 'extra-member', path: 'receipts/slot-2.json' }]);
});

test('negative: symlinks and unsafe names are reported and never followed; build refuses them', async () => {
  const dir = copy();
  symlinkSync('/etc/passwd', join(dir, 'receipts/link.json'));
  assert.deepEqual(codes(await verifyArtifact(dir, stored(), trusted())), ['unsafe-member']);
  await assert.rejects(buildManifest(dir, identity()), /unsafe-member/);

  const odd = copy();
  writeFileSync(join(odd, 'has space.json'), '{}');
  const r = await verifyArtifact(odd, stored(), trusted());
  assert.deepEqual(r.problems, [{ code: 'unsafe-member' }]);
  for (const bad of ['../x', '/abs', 'a//b', './a', 'a/./b', 'a\\b', '', 'a\nb', 'x'.repeat(513), '-rf.json', 'dir/-x', 'CON', 'con.txt', 'receipts/Nul.json', 'aux.tar.gz', 'COM1', 'lpt9.log'])
    assert.equal(safePath(bad), false, JSON.stringify(bad));
  for (const good of ['receipts/slot-1.json', 'a-b', 'console.json', 'com10.txt', 'icon.png', 'x.con', 'com0'])
    assert.equal(safePath(good), true, good);
});

test('negative: missing, malformed or open manifests and missing trusted metadata are refused', async () => {
  assert.deepEqual(codes(await verifyArtifact(fixture, null, trusted())), ['missing-manifest']);
  const broken = (mutate) => {
    const m = stored();
    mutate(m);
    return m;
  };
  for (const m of [
    broken((m) => (m.extra = 1)),
    broken((m) => (m.members[0].mode = '0644')),
    broken((m) => m.members.reverse()),
    broken((m) => m.members.push({ ...m.members[0] })),
    broken((m) => (m.members[0].path = '../escape.json')),
    broken((m) => (m.members[0].path = MANIFEST_FILE)),
    broken((m) => (m.members[0].sha256 = 'abc')),
    broken((m) => (m.testedSha = 'HEAD')),
    broken((m) => (m.workflow.runAttempt = 0)),
    broken((m) => m.members.push({ path: 'PUBLIC-SUMMARY.json', size: 1, sha256: '0'.repeat(64) })),
  ]) {
    assert.notDeepEqual(validateManifest(m), []);
    assert.deepEqual(codes(await verifyArtifact(fixture, m, trusted())), ['invalid-manifest']);
  }
  assert.deepEqual(codes(await verifyArtifact(fixture, stored(), { ...trusted(), digest: undefined })), ['no-trusted-digest']);
  assert.deepEqual(codes(await verifyArtifact(fixture, stored(), { ...trusted(), digest: 'short' })), ['no-trusted-digest']);
  assert.deepEqual(codes(await verifyArtifact(fixture, stored(), { digest: trusted().digest })), ['no-trusted-identity']);
});

test('build refuses an identity that does not name a workflow run', async () => {
  const dir = copy();
  await assert.rejects(buildManifest(dir, { ...identity(), testedSha: 'abc' }), /tested commit/);
  await assert.rejects(buildManifest(dir, { ...identity(), workflow: { ...identity().workflow, runId: undefined } }), /workflow/);
  await assert.rejects(buildManifest(dir, { ...identity(), artifact: { name: '../x' } }), /artifact/);
  const empty = mkdtempSync(join(tmpdir(), 'manifest-empty-'));
  mkdirSync(join(empty, 'sub'));
  assert.deepEqual((await buildManifest(empty, identity())).manifest.members, []);
});

test('CLI: build prints the digest; verify exits 0 verified, 1 not verified, 2 unusable', () => {
  const script = fileURLToPath(new URL('./manifest.mjs', import.meta.url));
  const t = trusted();
  const env = { PATH: process.env.PATH, GITHUB_REPOSITORY: t.repository, GITHUB_RUN_ID: '555', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'studio-e2e-shard' };
  const cli = (args, e = env) => spawnSync(process.execPath, [script, ...args], { env: e, encoding: 'utf8' });
  const dir = copy();
  rmSync(join(dir, MANIFEST_FILE));
  const built = cli(['build', dir, '--name', 'studio-e2e-1', '--sha', t.testedSha]);
  assert.equal(built.status, 0, built.stderr);
  assert.equal(built.stdout.trim(), `manifest-digest=${t.digest}`);

  const verify = (digest, extra = []) => cli(['verify', dir, '--digest', digest, '--name', 'studio-e2e-1', '--sha', t.testedSha, '--run', '555', '--attempt', '1', '--job', 'studio-e2e-shard', ...extra]);
  assert.equal(verify(t.digest).status, 0);
  assert.equal(verify('0'.repeat(64)).status, 1);
  assert.equal(verify(t.digest, ['--repository', 'someone/else']).status, 1);
  assert.equal(cli(['verify', dir, '--digest', t.digest]).status, 2);
  assert.equal(cli(['build', dir, '--name', 'x', '--sha', t.testedSha], { PATH: process.env.PATH, GITHUB_REPOSITORY: t.repository }).status, 2);
  assert.equal(cli(['nope']).status, 2);
});

test('validateManifest runs the shared closed schema (#583); digests are the shared ones', async () => {
  const m = stored();
  assert.deepEqual(validateManifest(m), []);
  const errors = validateManifest({ ...m, extra: 1 });
  assert.ok(errors.includes('UNKNOWN_FIELD at /'), errors.join('; '));
  const shared = await import('./schemas.mjs');
  assert.equal(manifestDigest(m), shared.manifestDigest(m));
  assert.equal(manifestDigest(m), trusted().digest);
  assert.equal(canonical, shared.canonicalJson);
});
