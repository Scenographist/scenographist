// #463: tests that exist must be run by CI, and the Draw spec selection is
// checked on every pull request. Run with `node --test scripts/ci/*.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ciSources, drawPathsMissing, referencedPatterns, scriptTests, unreferenced } from './test-discovery.mjs';
import { jobBlock } from './shards.mjs';
import { decide, ALWAYS, ROUTED } from './gate.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
const steps = (job) => jobBlock(ci, job).map((l) => l.trim());
const drawSpecs = join(root, 'scripts/ci/draw-specs.sh');

test('every script test file is run by a workflow or an npm script', () => {
  const tests = scriptTests(root);
  assert.ok(tests.includes('scripts/device/collector.test.mjs') && tests.includes('scripts/study/score.test.mjs'));
  assert.deepEqual(unreferenced(tests, ciSources(root)), []);
});

test('negative control: a test file nothing references is reported, a glob covers its own folder only', () => {
  const sources = ['- run: node --test scripts/ci/*.test.mjs\n- run: node --test scripts/device/evidence.test.mjs', 'node --import tsx --test scripts/deployment/*.test.ts'];
  const tests = ['scripts/ci/gate.test.mjs', 'scripts/device/evidence.test.mjs', 'scripts/device/collector.test.mjs', 'scripts/study/score.test.mjs', 'scripts/deployment/local.test.ts', 'scripts/ci/nested/deep.test.mjs'];
  assert.deepEqual(unreferenced(tests, sources), ['scripts/device/collector.test.mjs', 'scripts/study/score.test.mjs', 'scripts/ci/nested/deep.test.mjs']);
  // A path that merely contains "scripts/" inside another word is not a reference.
  assert.equal(referencedPatterns('worker/scripts/device/collector.test.mjs notscripts/x.test.mjs').length, 0);
});

test('validate runs the device collector and study scoring suites', () => {
  const validate = steps('validate');
  assert.ok(validate.includes('- run: node --test scripts/device/collector.test.mjs'));
  assert.ok(validate.includes('- run: node --test scripts/study/score.test.mjs'));
});

test('the two suites hold the 24 tests and all pass', () => {
  // A fresh environment: a nested `node --test` otherwise reports to its parent.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'scripts/device/collector.test.mjs', 'scripts/study/score.test.mjs'], { cwd: root, encoding: 'utf8', env });
  assert.match(out, /^# tests 24$/m);
  assert.match(out, /^# pass 24$/m);
  assert.match(out, /^# skipped 0$/m);
});

test('workflow-lint runs the Draw spec selector on every pull request', () => {
  assert.ok(steps('workflow-lint').includes('- run: bash scripts/ci/draw-specs.sh'));
  // Not routed: workflow-lint has no `if:` and the gate requires it on every route.
  assert.equal(steps('workflow-lint').some((l) => l.startsWith('if:')), false);
  assert.ok(ALWAYS.includes('workflow-lint'));
});

// ---- Draw spec selection fixtures -----------------------------------------

const SELECTED = ['draw-control-names.spec.ts', 'draw-pointers.spec.ts', 'draw-targets.spec.ts', 'site-visit-handoff.spec.ts'];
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

test('draw-specs: the repository selection is current and names four specs', () => {
  const out = execFileSync('bash', [drawSpecs], { cwd: root, encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), SELECTED.map((s) => `tests/e2e/${s}`));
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
  assert.deepEqual(drawPathsMissing(selected, workflow), []);
  // Negative control: the push list loses one spec.
  const last = workflow.lastIndexOf('      - tests/e2e/draw-targets.spec.ts\n');
  const altered = workflow.slice(0, last) + workflow.slice(last).replace('      - tests/e2e/draw-targets.spec.ts\n', '');
  assert.deepEqual(drawPathsMissing(selected, altered), ['tests/e2e/draw-targets.spec.ts (paths list 2)']);
  assert.equal(drawPathsMissing(selected, 'on: push\n').length, 4);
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
