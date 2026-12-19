// Coverage intelligence (SCENO-INT-26, #606). LCOV text fixtures, plus one
// real run of Node's built-in coverage over fixtures/mutation/sample.suite.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAIM, canonical, classifyPath, coverageDocument, parseLcov, runCovered, testsForSymbol, validateCoverage } from './coverage.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const SHA = '9'.repeat(40);
const SAMPLE = 'scripts/intelligence/fixtures/mutation/sample.mjs';
const SAMPLE_TEST = 'scripts/intelligence/fixtures/mutation/sample.suite.mjs';
const lcov = (file, extra = '') =>
  [`SF:${file}`, 'FN:1,used', 'FN:5,unused', 'FNDA:3,used', 'FNDA:0,unused', 'FNF:2', 'FNH:1', 'BRDA:2,0,0,1', 'BRDA:2,0,1,-', 'BRF:2', 'BRH:1', 'DA:1,3', 'DA:2,3', 'DA:5,0', 'LF:3', 'LH:2', extra, 'end_of_record'].filter(Boolean).join('\n');

test('LCOV is parsed into denominators recomputed from its own records', () => {
  const p = parseLcov(`TN:\n${lcov(join(ROOT, 'scripts/ci/x.mjs'))}\n`, ROOT);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.files, [
    {
      file: 'scripts/ci/x.mjs',
      lines: { found: 3, hit: 2 },
      functions: [
        { name: 'used', line: 1, hits: 3 },
        { name: 'unused', line: 5, hits: 0 },
      ],
      branches: { found: 2, hit: 1 },
    },
  ]);
});

test('a summary that disagrees with the records is a problem, not trusted', () => {
  const p = parseLcov(lcov('scripts/ci/x.mjs').replace('LH:2', 'LH:3').replace('FNH:1', 'FNH:2'), ROOT);
  assert.deepEqual(p.problems, ['function-summary-mismatch', 'line-summary-mismatch']);
  assert.deepEqual(parseLcov('DA:1,1\n', ROOT).problems, ['record-outside-file']);
  assert.deepEqual(parseLcov(`SF:scripts/ci/x.mjs\nDA:1,1\n`, ROOT).problems, ['unterminated-record']);
  assert.throws(() => parseLcov(42, ROOT));
});

test('anonymous functions are named by line, not by V8 discovery order', () => {
  const run = (a, b) => `SF:scripts/ci/x.mjs\nFN:3,${a}\nFN:3,${b}\nFN:7,anonymous_9\nFNDA:0,${a}\nFNDA:2,${b}\nFNDA:0,anonymous_9\nFNF:3\nFNH:1\nend_of_record\n`;
  const one = parseLcov(run('anonymous_1', 'anonymous_2'), ROOT);
  const two = parseLcov(run('anonymous_5', 'anonymous_4'), ROOT);
  assert.deepEqual(one.problems, []);
  assert.deepEqual(one.files[0].functions, [
    { name: 'anonymous', line: 3, hits: 2 },
    { name: 'anonymous', line: 7, hits: 0 },
  ]);
  assert.deepEqual(two.files, one.files);
});

test('test files, dependencies and files outside the repository are excluded with a reason', () => {
  assert.deepEqual(classifyPath('scripts/ci/x.test.mjs', ROOT), { reason: 'test-file', file: 'scripts/ci/x.test.mjs' });
  assert.deepEqual(classifyPath('node_modules/pkg/index.js', ROOT), { reason: 'dependency', file: 'node_modules/pkg/index.js' });
  assert.deepEqual(classifyPath('/etc/passwd.js', ROOT), { reason: 'outside-repository' });
  assert.deepEqual(classifyPath('../other/x.mjs', ROOT), { reason: 'outside-repository' });
  assert.deepEqual(classifyPath('scripts/ci/x.mjs', ROOT), { file: 'scripts/ci/x.mjs' });
});

test('a document maps test files to the symbols they executed, and claims execution only', () => {
  const runs = [
    { testFile: 'scripts/ci/a.test.mjs', exitCode: 0, timedOut: false, lcov: lcov('scripts/ci/x.mjs') },
    { testFile: 'scripts/ci/b.test.mjs', exitCode: 0, timedOut: false, lcov: lcov('scripts/ci/x.mjs').replace('FNDA:0,unused', 'FNDA:1,unused').replace('FNH:1', 'FNH:2').replace('DA:5,0', 'DA:5,1').replace('LH:2', 'LH:3') },
  ];
  const doc = coverageDocument(runs, { repository: 'Scenographist/scenographist', sha: SHA, root: ROOT });
  assert.deepEqual(validateCoverage(doc), []);
  assert.equal(doc.claim, CLAIM);
  assert.deepEqual(doc.tests.map((t) => [t.testFile, t.symbols]), [
    ['scripts/ci/a.test.mjs', ['scripts/ci/x.mjs#used:1']],
    ['scripts/ci/b.test.mjs', ['scripts/ci/x.mjs#unused:5', 'scripts/ci/x.mjs#used:1']],
  ]);
  assert.deepEqual(doc.files[0].functions, { found: 2, hit: 2 });
  assert.deepEqual(doc.files[0].unexecuted, []);
  assert.deepEqual(testsForSymbol(doc, 'scripts/ci/x.mjs#unused:5'), ['scripts/ci/b.test.mjs']);
  // Order of runs does not matter.
  assert.equal(coverageDocument([...runs].reverse(), { repository: 'Scenographist/scenographist', sha: SHA, root: ROOT }).digest, doc.digest);
});

test('a failed test file, a missing report or a changed denominator is recorded, not hidden', () => {
  const opts = { repository: 'Scenographist/scenographist', sha: SHA, root: ROOT };
  const failed = coverageDocument([{ testFile: 'scripts/ci/a.test.mjs', exitCode: 1, timedOut: false, lcov: lcov('scripts/ci/x.mjs') }], opts);
  assert.deepEqual(failed.problems, ['test-file-failed']);
  assert.deepEqual(validateCoverage(failed), []);
  const missing = coverageDocument([{ testFile: 'scripts/ci/a.test.mjs', exitCode: null, timedOut: true, lcov: null }], opts);
  assert.deepEqual(missing.problems, ['coverage-missing']);
  assert.equal(missing.tests[0].exitCode, null);
  const changed = coverageDocument(
    [
      { testFile: 'scripts/ci/a.test.mjs', exitCode: 0, timedOut: false, lcov: lcov('scripts/ci/x.mjs') },
      { testFile: 'scripts/ci/b.test.mjs', exitCode: 0, timedOut: false, lcov: lcov('scripts/ci/x.mjs').replace('DA:5,0', 'DA:5,0\nDA:6,0').replace('LF:3', 'LF:4') },
    ],
    opts,
  );
  assert.deepEqual(changed.problems, ['denominator-changed']);
  assert.throws(() => coverageDocument([{ testFile: 'node_modules/pkg/x.test.mjs', exitCode: 0, timedOut: false, lcov: '' }], opts), /test file/);
  assert.throws(() => coverageDocument([{ testFile: '../outside.test.mjs', exitCode: 0, timedOut: false, lcov: '' }], opts), /test file/);
  assert.throws(() => coverageDocument([], { ...opts, sha: 'HEAD' }), /sha/);
});

test('the validator refuses correctness claims, tampering and inconsistent symbols', () => {
  const doc = coverageDocument([{ testFile: 'scripts/ci/a.test.mjs', exitCode: 0, timedOut: false, lcov: lcov('scripts/ci/x.mjs') }], {
    repository: 'Scenographist/scenographist',
    sha: SHA,
    root: ROOT,
  });
  const reseal = (v) => {
    const { digest: _d, ...rest } = v;
    return { ...rest, digest: createHash('sha256').update(canonical(rest)).digest('hex') };
  };
  const bad = [
    ['a correctness field', reseal({ ...doc, verified: true }), 'fields'],
    ['another claim', reseal({ ...doc, claim: 'correct' }), 'claim'],
    ['tampered', { ...doc, sha: '8'.repeat(40) }, 'digest-mismatch'],
    ['hit above found', reseal({ ...doc, files: [{ ...doc.files[0], lines: { found: 3, hit: 4 } }] }), 'file'],
    ['executed and unexecuted', reseal({ ...doc, tests: [{ ...doc.tests[0], symbols: ['scripts/ci/x.mjs#unused:5', 'scripts/ci/x.mjs#used:1'] }] }), 'symbol-inconsistent'],
    ['symbol of an unmeasured file', reseal({ ...doc, tests: [{ ...doc.tests[0], symbols: ['scripts/ci/y.mjs#f:1'] }] }), 'symbol-inconsistent'],
    ['unknown problem', reseal({ ...doc, problems: ['looks-fine'] }), 'problems'],
  ];
  for (const [name, value, code] of bad) assert.ok(validateCoverage(value).includes(code), `${name}: ${validateCoverage(value)}`);
});

test('a real run of Node coverage over the fixture finds the function no test calls', () => {
  const run = runCovered(SAMPLE_TEST, ROOT);
  assert.equal(run.exitCode, 0);
  const doc = coverageDocument([{ testFile: SAMPLE_TEST, ...run }], { repository: 'Scenographist/scenographist', sha: SHA, root: ROOT });
  assert.deepEqual(validateCoverage(doc), []);
  assert.deepEqual(doc.problems, []);
  const sample = doc.files.find((f) => f.file === SAMPLE);
  assert.ok(sample, 'the fixture module is measured');
  assert.deepEqual(sample.unexecuted, [`${SAMPLE}#unused:12`]);
  assert.ok(doc.tests[0].symbols.includes(`${SAMPLE}#clamp:4`));
  assert.deepEqual(doc.exclusions, [{ file: SAMPLE_TEST, reason: 'test-file' }]);
});

test('the CLI writes a document and exits 2 on bad arguments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-cli-'));
  try {
    const script = join(here, 'coverage.mjs');
    const ok = spawnSync(process.execPath, [script, join(dir, 'c.json'), '--sha', SHA, SAMPLE_TEST, '--root', ROOT], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /execution only/);
    assert.deepEqual(validateCoverage(JSON.parse(readFileSync(join(dir, 'c.json'), 'utf8'))), []);
    const bad = spawnSync(process.execPath, [script, join(dir, 'x.json'), '--sha', 'HEAD', SAMPLE_TEST, '--root', ROOT], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
