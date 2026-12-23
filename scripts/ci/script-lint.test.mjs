// Changed-script selection for scripts/ci/script-lint.mjs (#467).
// Run with `node --test scripts/ci/*.test.mjs` (no npm install needed).
// actionlint, shellcheck and pyflakes are replaced by a stub here, so these
// tests need none of them; the real linters are exercised by the CI step,
// which checks on each run that both really ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONLINT, CANARY, changedRanges, select, stepRange } from './script-lint.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./script-lint.mjs', import.meta.url));
const FILE = '.github/workflows/t.yml';

const WORKFLOW = [
  'name: T', //                         1
  'on: push', //                        2
  'jobs:', //                           3
  '  j:', //                            4
  '    runs-on: ubuntu-latest', //      5
  '    steps:', //                      6
  '      - run: echo $ONE', //          7
  '      - name: Two', //               8
  '        shell: python', //           9
  '        run: |', //                 10
  '          import os', //            11
  '', //                               12
  '          print("two")', //         13
  '      - run: |', //                 14
  '          echo $THREE', //          15
  '          echo done', //            16
  '',
].join('\n');
const finding = (line, column, kind) => ({ message: `${kind} reported issue in this script`, filepath: FILE, line, column, kind });
const ALL = [finding(7, 9, 'shellcheck'), finding(10, 9, 'pyflakes'), finding(14, 9, 'shellcheck')];

test('changedRanges: new-side line ranges from a -U0 diff', () => {
  const diff = ['diff --git a/x.yml b/x.yml', '--- a/x.yml', '+++ b/x.yml', '@@ -3 +3 @@ jobs:', '-a', '+b', '@@ -10,2 +10,4 @@', '@@ -20,3 +21,0 @@', 'diff --git a/n.yml b/n.yml', '--- /dev/null', '+++ b/n.yml', '@@ -0,0 +1,5 @@', 'diff --git a/gone.yml b/gone.yml', '--- a/gone.yml', '+++ /dev/null', '@@ -1,2 +0,0 @@'].join('\n');
  assert.deepEqual([...changedRanges(diff)], [['x.yml', [[3, 3], [10, 13], [21, 22]]], ['n.yml', [[1, 5]]]]);
  assert.deepEqual([...changedRanges('')], []);
});

test('stepRange: the step that holds a run key', () => {
  assert.deepEqual(stepRange(WORKFLOW, 7, 9), [7, 7]);
  assert.deepEqual(stepRange(WORKFLOW, 10, 9), [8, 13]);
  assert.deepEqual(stepRange(WORKFLOW, 14, 9), [14, 17]);
});

test('select: only findings in a changed step are reported', () => {
  const texts = new Map([[FILE, WORKFLOW]]);
  const pick = (...ranges) => select(ALL, new Map([[FILE, ranges]]), texts);
  // A change in the body of step three reports that step only.
  assert.deepEqual(pick([15, 15]), { reported: [ALL[2]], unchanged: 2 });
  // Changing `shell:` of step two changes how its script is read.
  assert.deepEqual(pick([9, 9]).reported, [ALL[1]]);
  assert.deepEqual(pick([7, 7], [13, 13]).reported, [ALL[0], ALL[1]]);
  // Negative control: a change outside every script reports nothing.
  assert.deepEqual(pick([1, 5]), { reported: [], unchanged: 3 });
  assert.deepEqual(select(ALL, new Map(), texts), { reported: [], unchanged: 3 });
  // Other actionlint kinds belong to the existing full step, not this one.
  assert.deepEqual(select([finding(7, 9, 'expression')], new Map([[FILE, [[7, 7]]]]), texts), { reported: [], unchanged: 0 });
});

// ---- the CLI in a temporary repository, with a stub actionlint ------------

const STUB = `
import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (!args.some((a) => a.startsWith('-shellcheck=')) || !args.some((a) => a.startsWith('-pyflakes='))) process.exit(3);
if (process.env.STUB_STATUS) { console.error('stub failure'); process.exit(Number(process.env.STUB_STATUS)); }
if (args.at(-1) === '-') {
  const text = readFileSync(0, 'utf8');
  const kinds = (process.env.STUB_CANARY ?? 'shellcheck,pyflakes').split(',').filter(Boolean);
  const out = [];
  if (kinds.includes('shellcheck') && text.includes('echo $CANARY_UNQUOTED')) out.push({ kind: 'shellcheck', filepath: 'canary.yml', line: 7, column: 9, message: 'x' });
  if (kinds.includes('pyflakes') && text.includes('import os')) out.push({ kind: 'pyflakes', filepath: 'canary.yml', line: 9, column: 9, message: 'x' });
  console.log(JSON.stringify(out));
  process.exit(out.length ? 1 : 0);
}
console.log(process.env.STUB_OUTPUT ?? '[]');
process.exit(process.env.STUB_OUTPUT && process.env.STUB_OUTPUT !== '[]' ? 1 : 0);
`;

function repo(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'script-lint-test-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
  try {
    writeFileSync(join(dir, 'stub.mjs'), STUB);
    git('init', '-q');
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    writeFileSync(join(dir, FILE), WORKFLOW);
    writeFileSync(join(dir, 'README.md'), 'one\n');
    git('add', FILE, 'README.md');
    git('commit', '-q', '-m', 'base');
    const commit = (files) => {
      for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
      git('add', ...Object.keys(files));
      git('commit', '-q', '-m', 'change');
    };
    const run = (env = {}, args = []) => {
      const child = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', ACTIONLINT_CMD: JSON.stringify([process.execPath, join(dir, 'stub.mjs')]), ...env } });
      return { status: child.status, stdout: child.stdout, stderr: child.stderr };
    };
    return fn({ dir, commit, run });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI: a finding in a changed script fails; the same finding in an untouched script does not', () => {
  repo(({ commit, run }) => {
    commit({ [FILE]: WORKFLOW.replace('echo done', 'echo finished') });
    const all = { STUB_OUTPUT: JSON.stringify(ALL) };
    const changed = run(all);
    assert.equal(changed.status, 1);
    assert.match(changed.stdout, /1 changed workflow file\(s\), 1 finding\(s\) in changed scripts, 2 in unchanged scripts/);
    assert.match(changed.stderr, /^\.github\/workflows\/t\.yml:14:9: \[shellcheck\] /m);
    assert.ok(!changed.stderr.includes(':7:9:'));
    // Negative control: findings exist, but only in steps this change left alone.
    const untouched = run({ STUB_OUTPUT: JSON.stringify(ALL.slice(0, 2)) });
    assert.equal(untouched.status, 0);
    assert.match(untouched.stdout, /0 finding\(s\) in changed scripts, 2 in unchanged scripts/);
    // Negative control: a clean lint passes.
    assert.equal(run().status, 0);
  });
});

test('CLI: no workflow change means nothing to lint (and no linter is needed)', () => {
  repo(({ commit, run }) => {
    commit({ 'README.md': 'two\n' });
    const r = run({ ACTIONLINT_CMD: JSON.stringify(['/nonexistent/actionlint']) });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /no workflow file changed/);
  });
});

test('CLI fail closed: a linter that did not run, a broken actionlint, or no base commit', () => {
  repo(({ commit, run }) => {
    commit({ [FILE]: WORKFLOW.replace('echo done', 'echo finished') });
    const noShell = run({ STUB_CANARY: 'pyflakes' });
    assert.equal(noShell.status, 1);
    assert.match(noShell.stderr, /shellcheck did not run on the known-bad workflow/);
    const noPython = run({ STUB_CANARY: 'shellcheck' });
    assert.equal(noPython.status, 1);
    assert.match(noPython.stderr, /pyflakes did not run/);
    assert.match(run({ STUB_CANARY: '' }).stderr, /shellcheck and pyflakes did not run/);
    assert.equal(run({ STUB_STATUS: '3' }).status, 1);
    assert.equal(run({ STUB_OUTPUT: 'not json' }).status, 1);
    assert.equal(run({ ACTIONLINT_CMD: JSON.stringify(['/nonexistent/actionlint']) }).status, 1);
    const noBase = run({}, ['--base', 'HEAD~5']);
    assert.equal(noBase.status, 1);
    assert.match(noBase.stderr, /fetch-depth: 2/);
    assert.equal(run({}, ['--base', '--output=x']).status, 1);
  });
});

test('workflow-lint runs this lint with its tools pinned and enough history', () => {
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const lint = ci.slice(ci.indexOf('\n  workflow-lint:\n'), ci.indexOf('\n  mvr-interop:\n'));
  assert.ok(lint.includes('      - run: node scripts/ci/script-lint.mjs\n'));
  // HEAD^1 must exist in the checkout.
  assert.match(lint, /\n {6}- uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}persist-credentials: false\n {10}fetch-depth: 2\n/);
  // The tests and this lint run on a named Node, not the runner image's.
  assert.match(lint, /\n {6}- uses: actions\/setup-node@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}node-version: 22\n/);
  assert.ok(lint.indexOf('actions/setup-node@') < lint.indexOf('node --test scripts/ci/*.test.mjs'));
  // pyflakes is hash-locked; the same actionlint version runs in both steps.
  assert.ok(lint.includes('      - run: python -m pip install --require-hashes -r scripts/ci/lint-requirements.txt\n'));
  assert.match(readFileSync(join(ROOT, 'scripts/ci/lint-requirements.txt'), 'utf8'), /^pyflakes==\d+\.\d+\.\d+ \\\n {4}--hash=sha256:[0-9a-f]{64}$/m);
  assert.ok(lint.includes(`      - run: ${ACTIONLINT.join(' ')} -shellcheck= -pyflakes=\n`));
  assert.ok(CANARY.includes('echo $CANARY_UNQUOTED') && CANARY.includes('import os'));
});
