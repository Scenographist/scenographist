// Upload checks for scripts/ci/artifact-check.mjs (#467).
// Run with `node --test scripts/ci/*.test.mjs` (no npm install needed).
// Synthetic data only: the markers below are fixed test strings, not secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACTS, MARKERS, checkArtifact, globToRegExp, listFiles, scanFile } from './artifact-check.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./artifact-check.mjs', import.meta.url));
const MARKER = 'SYNTHETIC-SECRET-MARKER';

/** A temporary root holding the given { path: content } files. */
function tree(files, fn) {
  const root = mkdtempSync(join(tmpdir(), 'artifact-check-test-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const CAD = { 'test-results/cad/custom/readback.json': '{"ok":true}', 'test-results/cad/templates/readback.json': '{"ok":true}', 'test-results/cad/custom/part.step': 'ISO-10303-21;' };

test('pass: a complete artifact with no marker (negative control)', () => {
  tree(CAD, (root) => {
    const r = checkArtifact('cad-readback', root);
    assert.deepEqual(r.problems, []);
    assert.equal(r.safe, true);
    assert.equal(r.files.length, 3);
  });
  tree({ 'test-results/public-summary.json': '{"version":4}' }, (root) => assert.deepEqual(checkArtifact('studio-e2e-results', root).problems, []));
  // The word alone, or a near miss, is not a marker.
  tree({ ...CAD, 'test-results/cad/custom/notes.txt': 'synthetic secret marker; SYNTHETIC_SECRET_MARKER; ghp_short; -----BEGIN CERTIFICATE-----' }, (root) => assert.deepEqual(checkArtifact('cad-readback', root).problems, []));
});

test('fail: an artifact holding the synthetic secret marker is not safe to upload', () => {
  tree({ ...CAD, 'test-results/cad/custom/log.txt': `before ${MARKER} after` }, (root) => {
    const r = checkArtifact('cad-readback', root);
    assert.deepEqual(r.problems, ['sensitive marker: test-results/cad/custom/log.txt (synthetic-secret-marker)']);
    assert.equal(r.safe, false);
  });
  // In the single published file of the e2e artifact too.
  tree({ 'test-results/public-summary.json': JSON.stringify({ note: MARKER }) }, (root) => assert.equal(checkArtifact('studio-e2e-results', root).safe, false));
});

test('fail: every marker kind, in binary data and across a read boundary', () => {
  const samples = {
    'synthetic-secret-marker': MARKER,
    canary: 'PRIVATE-CANARY',
    'private-key': '-----BEGIN OPENSSH PRIVATE KEY-----',
    'github-token': `ghp_${'a1B2'.repeat(9)}`,
  };
  assert.deepEqual(Object.keys(samples).sort(), MARKERS.map((m) => m.id).sort());
  for (const [id, sample] of Object.entries(samples)) {
    tree({ 'f.bin': Buffer.concat([Buffer.from([0, 255, 1, 254]), Buffer.from(sample), Buffer.from([0])]) }, (root) => assert.deepEqual(scanFile(join(root, 'f.bin')), [id], id));
  }
  // The marker straddles the 1 MiB chunk boundary.
  tree({ 'big.bin': Buffer.concat([Buffer.alloc((1 << 20) - 10, 0x41), Buffer.from(MARKER), Buffer.alloc(100, 0x42)]) }, (root) => assert.deepEqual(scanFile(join(root, 'big.bin')), ['synthetic-secret-marker']));
  tree({ 'clean.bin': Buffer.alloc((1 << 20) + 50, 0x41) }, (root) => assert.deepEqual(scanFile(join(root, 'clean.bin')), []));
});

test('fail: a missing report, which still leaves the rest uploadable', () => {
  tree({ 'test-results/cad/custom/readback.json': '{}' }, (root) => {
    const r = checkArtifact('cad-readback', root);
    assert.deepEqual(r.problems, ['missing report: test-results/cad/templates/readback.json']);
    assert.equal(r.safe, true);
  });
  tree({}, (root) => {
    for (const name of Object.keys(ARTIFACTS)) {
      const r = checkArtifact(name, root);
      assert.equal(r.missing.length, ARTIFACTS[name].require.length, name);
      assert.equal(r.safe, true, name);
    }
  });
  // A report under another name does not satisfy the requirement.
  tree({ 'publication/notes.txt': 'x' }, (root) => assert.deepEqual(checkArtifact('publication-readback', root).missing, ['publication/*.json']));
  tree({ 'publication/a-glb-z-up-right.json': '{}' }, (root) => assert.deepEqual(checkArtifact('publication-readback', root).problems, []));
});

test('fail: unexpected files', () => {
  for (const name of ['.env', '.env.local', '.dev.vars', '.npmrc', 'server.pem', 'signing.key', 'id_ed25519', 'credentials.json']) {
    tree({ ...CAD, [`test-results/cad/custom/${name}`]: 'x' }, (root) => {
      const r = checkArtifact('cad-readback', root);
      assert.deepEqual(r.problems, [`unexpected file: test-results/cad/custom/${name} (env, credential or key file)`], name);
      assert.equal(r.safe, false, name);
    });
  }
  tree({ ...CAD, 'test-results/cad/.git/config': 'x' }, (root) => assert.match(checkArtifact('cad-readback', root).problems[0], /\(under \.git\)$/));
  // A symlink is never followed and never uploaded as if it were a file.
  tree({ ...CAD, 'outside.txt': MARKER }, (root) => {
    symlinkSync(join(root, 'outside.txt'), join(root, 'test-results/cad/custom/link.txt'));
    const r = checkArtifact('cad-readback', root);
    assert.deepEqual(r.problems, ['unexpected file: test-results/cad/custom/link.txt (symlink)']);
    assert.equal(r.safe, false);
  });
  // Where an artifact lists its files exactly, anything else is unexpected.
  const exact = { demo: { path: 'out/', require: ['out/report.json'], only: ['out/report.json', 'out/models/*.glb'] } };
  tree({ 'out/report.json': '{}', 'out/models/a.glb': 'glTF' }, (root) => assert.deepEqual(checkArtifact('demo', root, exact).problems, []));
  tree({ 'out/report.json': '{}', 'out/models/a.glb': 'glTF', 'out/models/deep/b.glb': 'glTF', 'out/trace.zip': 'PK' }, (root) => {
    const r = checkArtifact('demo', root, exact);
    assert.deepEqual(r.problems, ["unexpected file: out/models/deep/b.glb (not in this artifact's file list)", "unexpected file: out/trace.zip (not in this artifact's file list)"]);
    assert.equal(r.safe, false);
  });
  // Negative control: ordinary names that merely resemble the patterns.
  tree({ ...CAD, 'test-results/cad/custom/keyboard.json': '{}', 'test-results/cad/custom/environment.txt': 'x' }, (root) => assert.deepEqual(checkArtifact('cad-readback', root).problems, []));
});

test('paths: the upload patterns select what upload-artifact would', () => {
  tree({ 'test-results/export-validation/khronos-report.json': '{}', 'test-results/export-validation/khronos-negative-report.json': '[]', 'test-results/export-validation/layout.glb': 'glTF', 'test-results/export-validation/sub/x-report.json': '{}' }, (root) => {
    assert.deepEqual(listFiles(root, ARTIFACTS['khronos-validation'].path), ['test-results/export-validation/khronos-negative-report.json', 'test-results/export-validation/khronos-report.json']);
    assert.deepEqual(checkArtifact('khronos-validation', root).problems, []);
  });
  assert.ok(globToRegExp('a/*.json').test('a/b.json'));
  assert.ok(!globToRegExp('a/*.json').test('a/b/c.json'));
  assert.ok(globToRegExp('a/**').test('a/b/c.json'));
  assert.ok(!globToRegExp('a/b.json').test('a/bxjson'));
  assert.throws(() => checkArtifact('no-such-artifact', '.'), /unknown artifact/);
});

test('CLI: exit status and the `safe` output the upload step reads', () => {
  const run = (root, name) => {
    const out = join(root, 'github-output.txt');
    writeFileSync(out, '');
    const child = spawnSync(process.execPath, [SCRIPT, name, '--root', root], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: '' } });
    return { status: child.status, output: readFileSync(out, 'utf8'), stderr: child.stderr };
  };
  tree(CAD, (root) => assert.deepEqual({ ...run(root, 'cad-readback'), stderr: '' }, { status: 0, output: 'safe=true\n', stderr: '' }));
  tree({ ...CAD, 'test-results/cad/custom/log.txt': MARKER }, (root) => {
    const r = run(root, 'cad-readback');
    assert.equal(r.status, 1);
    assert.equal(r.output, 'safe=false\n');
    assert.ok(r.stderr.includes('sensitive marker: test-results/cad/custom/log.txt (synthetic-secret-marker)'));
    assert.ok(!r.stderr.includes(MARKER), 'the matched text is not printed');
  });
  tree({ 'test-results/cad/custom/readback.json': '{}' }, (root) => assert.deepEqual({ ...run(root, 'cad-readback'), stderr: '' }, { status: 1, output: 'safe=true\n', stderr: '' }));
  // An unknown artifact name writes no output at all, so nothing is uploaded.
  tree(CAD, (root) => assert.deepEqual({ ...run(root, 'typo'), stderr: '' }, { status: 1, output: '', stderr: '' }));
});

test('ci.yml: every upload is preceded by its check and runs only when it is safe', () => {
  const lines = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8').split('\n');
  const seen = [];
  lines.forEach((line, i) => {
    if (!/^ {6}- uses: actions\/upload-artifact@/.test(line)) return;
    // The check step's id is `artifact`, or `artifact-<suffix>` where one job uploads twice; the upload reads that same id.
    const id = /^ {6}- id: (artifact(?:-[a-z]+)?)$/.exec(lines[i - 3])?.[1];
    assert.ok(id, `line ${i - 2}: ${lines[i - 3]}`);
    const withIndex = id === 'artifact-intelligence' ? i + 4 : i + 2;
    const readiness = id === 'artifact-intelligence' ? "steps.intelligence-evidence.outputs.manifest-ready == 'true' && " : '';
    assert.equal(lines[i + 1], `        if: always() && ${readiness}steps.${id}.outputs.safe == 'true'`, `line ${i + 2}`);
    assert.equal(lines[withIndex], '        with:');
    const name = /^ {10}name: (\S+?)(?:-\$\{\{ matrix\.shard \}\})?$/.exec(lines[withIndex + 1])?.[1];
    assert.ok(name in ARTIFACTS, `line ${withIndex + 2}: ${lines[withIndex + 1]}`);
    assert.deepEqual(lines.slice(i - 3, i), [`      - id: ${id}`, '        if: always()', `        run: node scripts/ci/artifact-check.mjs ${name}`], name);
    const end = lines.findIndex((l, k) => k > i && /^ {0,6}\S/.test(l) && !l.trimStart().startsWith('#'));
    const path = lines.slice(i, end < 0 ? undefined : end).map((l) => /^ {10}path: (.+)$/.exec(l)?.[1]).find(Boolean);
    assert.equal(path, ARTIFACTS[name].path, name);
    seen.push(name);
  });
  assert.deepEqual(seen.sort(), Object.keys(ARTIFACTS).sort());
});
