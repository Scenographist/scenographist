// #463: tests that exist must be run by CI, and the Draw spec selection is
// checked on every pull request. Run with `node --test scripts/ci/*.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOT_RUN_BY_CI, ciSources, drawPathsMissing, drawSelection, globPattern, invokedScripts, runCommands, shellCalls, testFiles, trackedFiles, unrun } from './test-discovery.mjs';
import { jobBlock } from './shards.mjs';
import { decide, ALWAYS, ROUTED } from './gate.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
const steps = (job) => jobBlock(ci, job).map((l) => l.trim());
const drawSpecs = join(root, 'scripts/ci/draw-specs.sh');

test('every test file is run by a command a workflow executes, except the listed gap', () => {
  const tests = testFiles(trackedFiles(root));
  assert.ok(tests.includes('scripts/device/collector.test.mjs') && tests.includes('scripts/study/score.test.mjs'));
  // Beyond scripts/: the vitest suites, the native suites and the Python tests are test files too.
  for (const file of ['native/render/still.test.ts', 'gpu/sam3d/test_handler.py', 'scripts/test_experience_geometry_summary.py'])
    assert.ok(tests.includes(file), file);
  assert.ok(tests.some((f) => f.startsWith('worker/')) && tests.some((f) => f.startsWith('client/')) && tests.some((f) => f.endsWith('.py')));
  // Exactly the listed gap: a new unrun file fails, and so does a stale entry.
  const sources = ciSources(root);
  assert.deepEqual(unrun(tests, sources), [...NOT_RUN_BY_CI].sort());
  // The same workflows without the two validate steps: both suites are reported again.
  const step = /^ *- run: node --test scripts\/(?:device\/collector|study\/score)\.test\.mjs\n/gm;
  const without = { ...sources, workflows: sources.workflows.map((w) => w.replace(step, '')) };
  assert.deepEqual(unrun(tests, without).filter((f) => !NOT_RUN_BY_CI.includes(f)), ['scripts/device/collector.test.mjs', 'scripts/study/score.test.mjs']);
});

const workflow = (...steps) => `on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n${steps.map((s) => `      - ${s}\n`).join('')}`;

test('negative control: a test file nothing references is reported, a glob covers its own folder only', () => {
  const sources = {
    workflows: [workflow('run: node --test scripts/ci/*.test.mjs', 'run: node --test scripts/device/evidence.test.mjs', 'run: npm run test:deployment')],
    scripts: { 'test:deployment': 'node --import tsx --test scripts/deployment/*.test.ts' },
  };
  const tests = ['scripts/ci/gate.test.mjs', 'scripts/device/evidence.test.mjs', 'scripts/device/collector.test.mjs', 'scripts/study/score.test.mjs', 'scripts/deployment/local.test.ts', 'scripts/ci/nested/deep.test.mjs'];
  assert.deepEqual(unrun(tests, sources), ['scripts/device/collector.test.mjs', 'scripts/study/score.test.mjs', 'scripts/ci/nested/deep.test.mjs']);
  // A path that merely ends with the same words is not the file.
  const other = { workflows: [workflow('run: node --test worker/scripts/device/collector.test.mjs notscripts/x.test.mjs')] };
  assert.deepEqual(unrun(['scripts/device/collector.test.mjs', 'scripts/x.test.mjs'], other), ['scripts/device/collector.test.mjs', 'scripts/x.test.mjs']);
});

test('negative control: a paths filter, a comment, a step name or an unused npm script does not count as run', () => {
  const tests = ['scripts/ci/new.test.ts', 'scripts/x/y.test.mjs', 'scripts/z.test.mjs', 'scripts/named.test.mjs', 'scripts/npm-only.test.mjs', 'scripts/printed.test.mjs'];
  const text = [
    'on:',
    '  pull_request:',
    '    paths:',
    "      - 'scripts/ci/**'",
    '      - scripts/x/y.test.mjs',
    'jobs:',
    '  a:',
    '    runs-on: x',
    '    env:',
    '      NOTE: node --test scripts/x/y.test.mjs',
    '    steps:',
    '      # - run: node --test scripts/z.test.mjs',
    '      - name: node --test scripts/named.test.mjs',
    '        run: |',
    '          # node --test scripts/z.test.mjs',
    '          echo done # node --test scripts/z.test.mjs',
    '          cat scripts/printed.test.mjs',
    '      - run: npm run check',
    '',
  ].join('\n');
  const scripts = { check: 'tsc', orphan: 'node --test scripts/npm-only.test.mjs' };
  assert.deepEqual(runCommands(text), ['echo done', 'cat scripts/printed.test.mjs', 'npm run check']);
  assert.deepEqual(unrun(tests, { workflows: [text], scripts }), tests);
  // Each becomes run only when a workflow command runs it.
  const fixed = text + '      - run: node --import tsx --test scripts/ci/*.test.ts scripts/x/y.test.mjs && node --test scripts/z.test.mjs\n      - run: npm run orphan\n';
  assert.deepEqual(unrun(tests, { workflows: [fixed], scripts }), ['scripts/named.test.mjs', 'scripts/printed.test.mjs']);
});

test('npm scripts count only when reached from a workflow, through other scripts too', () => {
  const scripts = { test: 'npm run test:worker && npm run test:client', 'test:worker': 'vitest run', 'test:client': 'vitest run --config vitest.client.config.ts', 'test:watch': 'vitest', dev: 'node x' };
  const vitest = { 'vitest.config.ts': 'test: { include: ["worker/**/*.test.ts"] }', 'vitest.client.config.ts': 'include: ["client/**/*.test.ts", "client/**/*.test.tsx"],' };
  const tests = ['worker/test/a.test.ts', 'worker/a.test.ts', 'client/src/lib/b.test.tsx', 'client/src/c.test.ts', 'native/render/still.test.ts', 'worker/test/a.test.mjs'];
  assert.deepEqual([...invokedScripts(['npm test'], scripts).keys()], ['test', 'test:worker', 'test:client']);
  assert.deepEqual([...invokedScripts(['npm ci', 'npm run build'], scripts).keys()], []);
  const missed = ['native/render/still.test.ts', 'worker/test/a.test.mjs'];
  assert.deepEqual(unrun(tests, { workflows: [workflow('run: npm test')], scripts, vitest }), missed);
  // Only the worker half is called: the client tests are not run.
  assert.deepEqual(unrun(tests, { workflows: [workflow('run: npm run test:worker')], scripts, vitest }), ['client/src/lib/b.test.tsx', 'client/src/c.test.ts', ...missed]);
  // No workflow calls the script at all.
  assert.deepEqual(unrun(tests, { workflows: [workflow('run: npm ci')], scripts, vitest }), tests);
  assert.equal(globPattern('worker/**/*.test.ts').test('worker/test/deep/x.test.ts'), true);
  assert.equal(globPattern('scripts/ci/*.test.mjs').test('scripts/ci/nested/x.test.mjs'), false);
});

test('Python tests count when a workflow runs the file or discovers its folder', () => {
  const tests = ['gpu/sam3d/test_handler.py', 'gpu/sam3d/nested/test_deep.py', 'scripts/test_summary.py', 'scripts/test_other.py'];
  const sources = { workflows: [workflow('run: python -m unittest discover -s gpu/sam3d -v', 'run: python -I scripts/test_summary.py', 'run: python -m pip install scripts/test_other.py')] };
  assert.deepEqual(unrun(tests, sources), ['gpu/sam3d/nested/test_deep.py', 'scripts/test_other.py']);
});

test('validate runs the device collector and study scoring suites', () => {
  const validate = steps('validate');
  assert.ok(validate.includes('- run: node --test scripts/device/collector.test.mjs'));
  assert.ok(validate.includes('- run: node --test scripts/study/score.test.mjs'));
});

test('the two suites hold the 26 tests and all pass', () => {
  // A fresh environment: a nested `node --test` otherwise reports to its parent.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'scripts/device/collector.test.mjs', 'scripts/study/score.test.mjs'], { cwd: root, encoding: 'utf8', env });
  assert.match(out, /^# tests 26$/m);
  assert.match(out, /^# pass 26$/m);
  assert.match(out, /^# skipped 0$/m);
});

test('workflow-lint runs the Draw spec selector on every pull request', () => {
  assert.ok(steps('workflow-lint').includes('- run: bash scripts/ci/draw-specs.sh'));
  // Not routed: workflow-lint has no `if:` and the gate requires it on every route.
  assert.equal(steps('workflow-lint').some((l) => l.startsWith('if:')), false);
  assert.ok(ALWAYS.includes('workflow-lint'));
});

// ---- Draw spec selection fixtures -----------------------------------------

// The selection is written once, in scripts/ci/draw-specs.sh; the fixtures and the paths check read it from there.
const SELECTED = drawSelection(readFileSync(drawSpecs, 'utf8'));
function fixture(extra = {}, omit = []) {
  const dir = mkdtempSync(join(tmpdir(), 'draw-specs-'));
  for (const name of SELECTED) if (!omit.includes(name)) writeFileSync(join(dir, name), "await page.goto('/draw');\n");
  writeFileSync(join(dir, 'plan-draw-cancel.spec.ts'), "await page.goto('/studio');\n");
  for (const [name, body] of Object.entries(extra)) writeFileSync(join(dir, name), body);
  return dir;
}
function select(dir) {
  const run = spawnSync('bash', [drawSpecs, dir], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  return run;
}

test('draw-specs: the repository selection is current, and it is what the script prints', () => {
  const out = execFileSync('bash', [drawSpecs], { cwd: root, encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), SELECTED.map((s) => `tests/e2e/${s}`));
  assert.ok(SELECTED.length >= 4 && new Set(SELECTED).size === SELECTED.length);
  for (const spec of SELECTED) assert.match(spec, /^[a-z0-9-]+\.spec\.ts$/);
  // The Studio Plan spec opens /studio and stays out of the Draw selection.
  assert.equal(SELECTED.includes('plan-draw-cancel.spec.ts'), false);
  assert.throws(() => drawSelection('selected=(a.spec.ts)\nselected=(b.spec.ts)\n'));
  assert.throws(() => drawSelection('echo none\n'));
  assert.deepEqual(drawSelection('set -e\nselected=(a.spec.ts b.spec.ts)\n'), ['a.spec.ts', 'b.spec.ts']);
});

test('draw-specs fixture: a full code change that keeps the selection passes', () => {
  const run = select(fixture({ 'studio.spec.ts': "await page.goto('/studio');\n" }));
  assert.equal(run.status, 0, run.stderr);
});

test('draw-specs fixture: an allowed prose-only change passes', () => {
  const run = select(fixture({ 'notes.md': "The draw specs call goto('/draw') first.\n" }));
  assert.equal(run.status, 0, run.stderr);
});

test('draw-specs fixture: a deliberate selection mismatch fails and names the spec', () => {
  const added = select(fixture({ 'draw-new-tool.spec.ts': "await page.goto('/draw?tool=pen');\n" }));
  assert.equal(added.status, 1);
  assert.match(added.stderr, /Draw spec selection is out of date/);
  assert.match(added.stderr, /draw-new-tool\.spec\.ts/);
  assert.equal(added.stdout, '');
  const removed = select(fixture({}, ['draw-targets.spec.ts']));
  assert.equal(removed.status, 1);
});

test('draw-input.yml: both path lists name every selected spec', () => {
  const workflow = readFileSync(join(root, '.github/workflows/draw-input.yml'), 'utf8');
  const selected = SELECTED.map((s) => `tests/e2e/${s}`);
  const harness = ['package.json', 'package-lock.json', 'tests/e2e/fixture-auth.ts', 'tests/e2e/registration-pacing.ts'];
  assert.deepEqual(drawPathsMissing(harness, workflow), []);
  assert.deepEqual(drawPathsMissing(selected, workflow), []);
  // Negative control: the push list loses one spec.
  const last = workflow.lastIndexOf('      - tests/e2e/draw-targets.spec.ts\n');
  const altered = workflow.slice(0, last) + workflow.slice(last).replace('      - tests/e2e/draw-targets.spec.ts\n', '');
  assert.deepEqual(drawPathsMissing(selected, altered), ['tests/e2e/draw-targets.spec.ts (paths list 2)']);
  assert.equal(drawPathsMissing(selected, 'on: push\n').length, selected.length);
});

// ---- The gate with these jobs ---------------------------------------------

test('gate: an accidental skip or a cancellation of validate or workflow-lint still fails', () => {
  const needs = (full, overrides = {}) => {
    const n = Object.fromEntries([...ALWAYS, ...ROUTED].map((j) => [j, { result: 'success', outputs: {} }]));
    n.changes.outputs = { full };
    return { ...n, ...overrides };
  };
  const prose = Object.fromEntries(ROUTED.map((j) => [j, { result: 'skipped' }]));
  // Full code change: everything ran.
  assert.equal(decide(needs('true'), { event: 'pull_request' }).ok, true);
  // Allowed prose-only change: validate is skipped on purpose, workflow-lint still ran.
  assert.equal(decide(needs('false', prose), { event: 'pull_request' }).ok, true);
  // Accidental skip of validate on a code change, and cancellations.
  assert.equal(decide(needs('true', { validate: { result: 'skipped' } }), { event: 'pull_request' }).ok, false);
  assert.equal(decide(needs('true', { validate: { result: 'cancelled' } }), { event: 'pull_request' }).ok, false);
  // The selector step failing, or workflow-lint being skipped, fails even the prose route.
  for (const result of ['failure', 'cancelled', 'skipped'])
    assert.equal(decide(needs('false', { ...prose, 'workflow-lint': { result } }), { event: 'pull_request' }).ok, false, result);
});

test('a shell script a workflow runs counts, with $here read as its folder', () => {
  const tests = ['scripts/receiving/test_drop.py', 'scripts/receiving/test_other.py', 'scripts/nested/test_deep.py', 'scripts/receiving/test_commented.py'];
  const here = 'here=$(cd "$(dirname "$0")" && pwd)';
  const shell = {
    'scripts/receiving/run.sh': ['#!/usr/bin/env bash', here, 'DROP="$out/x.json" python "$here/test_drop.py"', '# python "$here/test_commented.py"', 'bash scripts/nested/inner.sh'].join('\n'),
    'scripts/nested/inner.sh': [here, 'python3 ${here}/test_deep.py'].join('\n'),
    'scripts/receiving/unreached.sh': [here, 'python "$here/test_other.py"'].join('\n'),
  };
  const run = workflow('run: bash scripts/receiving/run.sh out --blender');
  assert.deepEqual(shellCalls(['bash scripts/a.sh x', 'cd y && sh ./b.sh', 'echo bash', 'bash -e c.sh']), ['scripts/a.sh', 'b.sh', 'c.sh']);
  // Followed into run.sh and on into inner.sh; a commented line and a script no workflow runs do not count.
  assert.deepEqual(unrun(tests, { workflows: [run], shell }), ['scripts/receiving/test_other.py', 'scripts/receiving/test_commented.py']);
  // Negative controls: without the script text, or when $here is not the script's folder, nothing is counted.
  assert.deepEqual(unrun(tests, { workflows: [run] }), tests);
  const elsewhere = { 'scripts/receiving/run.sh': shell['scripts/receiving/run.sh'].replace(here, 'here=/tmp') };
  assert.deepEqual(unrun(tests, { workflows: [run], shell: elsewhere }), tests);
  // The real repository: the stored-drop tests are run through run_stored_publication.sh.
  const sources = ciSources(root);
  assert.ok('scripts/receiving/run_stored_publication.sh' in sources.shell);
  assert.deepEqual(unrun(['scripts/receiving/test_stored_drop.py'], sources), []);
});
