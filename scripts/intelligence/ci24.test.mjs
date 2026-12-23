import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CASES, SCENARIOS, SUPPORTING, bind, inspectControlResult, inspectTestResult, requireCompleteLists, withoutGuard } from './ci24.mjs';

const result = (line, counts) => ({
  status: 0,
  stdout: `TAP version 13\n${line}\n${Object.entries(counts).map(([key, value]) => `# ${key} ${value}`).join('\n')}\n`,
});
const onePass = { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 };

test('the qualification requires every named test to have actually passed', () => {
  assert.equal(inspectTestResult(result('ok 1 - expected', onePass), ['expected']), 'passed');
  assert.equal(inspectTestResult(result('ok 1 - another test', onePass), ['expected']), 'incomplete');
  assert.equal(inspectTestResult(result('', { ...onePass, tests: 0, pass: 0 }), ['expected']), 'incomplete');
  assert.equal(inspectTestResult(result('ok 1 - expected # SKIP', { ...onePass, pass: 0, skipped: 1 }), ['expected']), 'incomplete');
  assert.equal(inspectTestResult(result('ok 1 - expected # TODO', { ...onePass, pass: 0, todo: 1 }), ['expected']), 'incomplete');
  assert.equal(inspectTestResult({ ...result('not ok 1 - expected', onePass), status: 1 }, ['expected']), 'failed');
  assert.equal(inspectTestResult({ stdout: '', status: null, signal: 'SIGTERM' }, ['expected']), 'incomplete');
});

test('the twelve cases are all there, and every test they name exists exactly once', () => {
  const ids = Array.from({ length: 12 }, (_, i) => i + 1);
  assert.deepEqual(CASES.map((c) => c.id), ids);
  assert.deepEqual(SCENARIOS.map((c) => c.id), ids);
  for (const [file, ...names] of [...[...CASES, ...SCENARIOS].flatMap((c) => c.groups), ...SUPPORTING]) {
    assert.ok(names.length > 0, file);
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const declared = [...source.matchAll(/^test\((['"])(.*?)\1, /gm)].map((m) => m[2]);
    for (const name of names) assert.equal(declared.filter((d) => d === name).length, 1, `${file}: ${name}`);
  }
});

test('every case has a control that changes a guard still in the source and names one of the case\'s own tests', () => {
  for (const { id, groups, controls } of CASES) {
    assert.ok(controls.length > 0, `case ${id}`);
    for (const [source, find, replacement, file, name] of controls) {
      const text = readFileSync(new URL(`../../${source}`, import.meta.url), 'utf8');
      assert.notEqual(withoutGuard(text, find, replacement), text, `case ${id}: ${source}`);
      assert.ok(groups.some(([f, ...names]) => f === file && names.includes(name)), `case ${id}: ${name}`);
    }
  }
  assert.throws(() => withoutGuard('a a', 'a', 'b'), /exactly once/);
  assert.throws(() => withoutGuard('a', 'c', 'b'), /exactly once/);
  assert.equal(withoutGuard('x', 'x', '$&$&'), '$&$&', 'the replacement is literal');
});

test('a control counts only when the named test itself fails', () => {
  const run = (stdout, status = 1) => ({ stdout, status });
  assert.equal(inspectControlResult(run('not ok 1 - expected\n'), 'expected'), 'detected');
  assert.equal(inspectControlResult(run('ok 1 - expected\n', 0), 'expected'), 'not-detected');
  assert.equal(inspectControlResult(run('not ok 1 - scripts/intelligence/x.test.mjs\n'), 'expected'), 'incomplete');
  assert.equal(inspectControlResult(run('not ok 1 - expected\nnot ok 2 - another\n'), 'expected'), 'incomplete');
  assert.equal(inspectControlResult(run(''), 'expected'), 'incomplete');
  assert.equal(inspectControlResult({ stdout: 'not ok 1 - expected\n', status: null, signal: 'SIGTERM' }, 'expected'), 'incomplete');
});

test('the binding refuses another patch, commit or base, and an unclean checkout', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sceno-ci24-bind-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    assert.equal(r.status, 0, String(r.stderr));
    return r.stdout;
  };
  const commit = (text) => {
    writeFileSync(join(root, 'file.txt'), text);
    git('add', 'file.txt');
    git('commit', '-q', '-m', text);
    return git('rev-parse', 'HEAD').toString().trim();
  };
  git('init', '-q');
  const [baseSha, middle, testedSha] = ['one', 'two', 'three'].map(commit);
  const digest = (from, to) => createHash('sha256').update(git('diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', from, to, '--')).digest('hex');
  const good = { baseSha, testedSha, patchDigest: digest(baseSha, testedSha) };
  assert.deepEqual(bind(good, root), good);
  assert.throws(() => bind({ ...good, patchDigest: digest(baseSha, middle) }, root), /patch does not match/);
  assert.throws(() => bind({ ...good, baseSha: middle }, root), /patch does not match/);
  assert.throws(() => bind({ ...good, testedSha: middle }, root), /does not match the expected tested SHA/);
  assert.throws(() => bind({ ...good, baseSha: 'f'.repeat(40) }, root), /Git could not verify/);
  for (const bad of [{ baseSha: 'HEAD' }, { testedSha: testedSha.slice(0, 12) }, { patchDigest: '' }, { baseSha: testedSha }]) assert.throws(() => bind({ ...good, ...bad }, root), /supply full/);
  writeFileSync(join(root, 'stray.txt'), 'untracked');
  assert.throws(() => bind(good, root), /clean checkout/);
});

test('the binding reads the files and commits themselves, not what Git was told to believe', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sceno-ci24-believe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, env });
  const commit = (text) => {
    writeFileSync(join(root, 'guard.txt'), text);
    git('add', '-A');
    git('commit', '-qm', 'x');
    return git('rev-parse', 'HEAD').toString().trim();
  };
  git('init', '-q');
  const baseSha = commit('base\n');
  symlinkSync('guard.txt', join(root, 'link'));
  const testedSha = commit('guard removed\n');
  const patchDigest = createHash('sha256').update(git('diff', '--binary', '--full-index', '--no-renames', baseSha, testedSha, '--')).digest('hex');
  const good = { baseSha, testedSha, patchDigest };
  assert.deepEqual(bind(good, root), good, 'a symbolic link is compared too');

  for (const [on, off] of [['--assume-unchanged', '--no-assume-unchanged'], ['--skip-worktree', '--no-skip-worktree']]) {
    git('update-index', on, 'guard.txt');
    writeFileSync(join(root, 'guard.txt'), 'guard kept on disk only\n');
    assert.equal(git('status', '--porcelain').length, 0, 'Git calls it clean');
    assert.throws(() => bind(good, root), /differs from the tested commit/, on);
    git('update-index', off, 'guard.txt');
    git('checkout', '-q', '--', 'guard.txt');
  }

  // The tested commit replaced by one with the guard: checked out, and clean, under the tested commit's ID.
  const kept = commit('guard kept\n');
  git('checkout', '-q', '--detach', testedSha);
  git('replace', testedSha, kept);
  git('reset', '-q', '--hard', testedSha);
  assert.equal(readFileSync(join(root, 'guard.txt'), 'utf8'), 'guard kept\n');
  assert.throws(() => bind(good, root), /clean checkout|differs from the tested commit/);
});

test('a shortened list or a case without a control is refused before anything runs', () => {
  requireCompleteLists();
  const swap = (list, at, over) => list.map((x, i) => (i === at ? { ...x, ...over } : x));
  for (const [cases, scenarios] of [[[], SCENARIOS], [CASES.slice(1), SCENARIOS], [CASES, SCENARIOS.slice(0, 11)], [swap(CASES, 3, { controls: [] }), SCENARIOS], [swap(CASES, 3, { controls: undefined }), SCENARIOS], [swap(CASES, 3, { groups: [] }), SCENARIOS], [swap(CASES, 3, { groups: [['x']] }), SCENARIOS], [swap(CASES, 3, { id: 3 }), SCENARIOS]])
    assert.throws(() => requireCompleteLists(cases, scenarios), /not complete/);
});
