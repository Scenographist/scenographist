// The macOS visual receipt (#477): what it accepts, and that it cannot be made anywhere else.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge, readRun, refusal, rows, runEnv } from './visual-qualification.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const TITLES = ['a', 'b', 'c', 'd'];
const report = (list) => ({ suites: [{ specs: [], suites: [{ specs: list.map(([title, status, message, attachments]) => ({ title, tests: [{ annotations: [{ type: 'browser', description: '159.0' }], results: [{ status, errors: message ? [{ message }] : [], attachments }] }] })) }] }] });
const DIFF = '\u001b[2mexpect(\u001b[22mlocator).toHaveScreenshot(expected) failed\n\n  628 pixels (ratio 0.01 of all image pixels) are different.\n';
const UNSTABLE = 'expect(locator).toHaveScreenshot(expected) failed\n\nTimeout: 5000ms\n  Failed to take two consecutive stable screenshots.\n\nCall log:\n  - 400 pixels (ratio 0.02 of all image pixels) are different.\n';
const good = () => rows(report(TITLES.map((t) => [t, 'passed'])));
const moved = (over = {}) => rows(report(TITLES.map((t) => over[t] ?? [t, 'failed', DIFF])));
const measured = (over = {}) => rows(report([['500 objects', 'passed', null, [{ name: 'scene-measurements', body: Buffer.from(JSON.stringify({ budget: { frameP95Ms: 67 }, controlCeilingMs: 67, slowedControlMs: 100, ...over })).toString('base64') }]]]));
const MAC = { chip: 'Apple M3', model: 'Mac15,7', macos: '26.5.2', virtual: false };
const run = (list, exit, runErrors = 0) => ({ exit, runErrors, rows: list });
const decide = ({ views = 4, machine = MAC, browser = '159.0', normal = good(), shifted = moved(), budget, runs = {} } = {}) =>
  judge({ views, machine, browser, runs: { normal: run(normal, 0), shifted: run(shifted, 1), ...(budget ? { budget: run(budget, 0) } : {}), ...runs } });
const verdict = (over) => decide(over).verdict;

test('all views match, and each fails by its pixels when moved', () => {
  assert.deepEqual(decide(), { verdict: 'verified', criteria: { onePixelChangeFails: true, slowedControlFailsBudget: null }, problems: [] });
  assert.equal(moved()[0].pixels, 628);
  assert.equal(decide({ budget: measured() }).criteria.slowedControlFailsBudget, true);
  assert.equal(verdict({ machine: { ...MAC, virtual: true } }), 'verified');
});

test('anything less is not verified', () => {
  const cases = {
    'nothing ran': { normal: [], shifted: [] },
    'no baselines': { views: 0, normal: [], shifted: [] },
    'a view is missing': { normal: good().slice(1), shifted: moved().slice(1) },
    'a view was skipped': { normal: rows(report(TITLES.map((t) => [t, t === 'a' ? 'skipped' : 'passed']))) },
    'a snapshot differs': { normal: moved() },
    'the control passed': { shifted: good() },
    'the control did not run': { shifted: [] },
    'the control failed because the page did not open': { shifted: moved({ a: ['a', 'failed', 'page.goto: net::ERR_CONNECTION_REFUSED'] }) },
    'the control timed out': { shifted: moved({ a: ['a', 'timedOut', DIFF] }) },
    'the control failed by its size': { shifted: moved({ a: ['a', 'failed', 'expect(locator).toHaveScreenshot(expected) failed\n\n  Expected an image 300px by 200px, received 301px by 200px. 200 pixels (ratio 0.01 of all image pixels) are different.\n'] }) },
    'the control never held still': { shifted: moved({ a: ['a', 'failed', UNSTABLE] }) },
    'the first run crashed after its tests': { runs: { normal: run(good(), null) } },
    'the first run failed outside its tests': { runs: { normal: run(good(), 1, 1) } },
    'the first run says it ended well but had errors': { runs: { normal: run(good(), 0, 1) } },
    'the control crashed after its tests': { runs: { shifted: run(moved(), null) } },
    'the control had errors outside its tests': { runs: { shifted: run(moved(), 1, 1) } },
    'the budget run crashed': { runs: { budget: run(measured(), null) } },
    'a view passed on a second try': { normal: good().map((r) => (r.title === 'a' ? { ...r, attempts: 2 } : r)) },
    'another browser ran': { browser: '160.0' },
    'one view ran in another browser': { shifted: moved().map((r) => (r.title === 'b' ? { ...r, browser: '158.0' } : r)) },
    'the browser is unknown': { browser: null, normal: good().map((r) => ({ ...r, browser: null })), shifted: moved().map((r) => ({ ...r, browser: null })) },
    'the chip is unknown': { machine: { ...MAC, chip: null } },
    'it is not known whether the Mac is virtual': { machine: { ...MAC, virtual: null } },
    'the budget did not run': { budget: [] },
    'the budget was not set': { budget: measured({ budget: null }) },
    'the slowed control met the budget': { budget: measured({ slowedControlMs: 60 }) },
    'the slowed control was held to another limit': { budget: measured({ controlCeilingMs: 40 }) },
  };
  for (const [name, over] of Object.entries(cases)) assert.equal(verdict(over), 'not-verified', name);
});

test('a report is read with its errors, and an absent or broken one is no result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'visual-'));
  try {
    const path = join(dir, 'results.json');
    const missing = { exit: 1, runErrors: null, rows: [] };
    assert.deepEqual(readRun(path, 1), missing);
    writeFileSync(path, '{"suites": [');
    assert.deepEqual(readRun(path, 1), missing);
    writeFileSync(path, JSON.stringify({ ...report([['a', 'passed']]), errors: [{ message: 'teardown' }] }));
    const read = readRun(path, 1);
    assert.deepEqual([read.exit, read.runErrors, read.rows.length], [1, 1, 1]);
    assert.equal(verdict({ runs: { normal: readRun(join(dir, 'none'), 0) } }), 'not-verified');
  } finally { rmSync(dir, { recursive: true }); }
});

test('a run ignores another browser, report path, shift or budget set in the shell', () => {
  const env = runEnv({ PATH: '/bin', PWD: '/x', PWDEBUG: '1', PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: '/other', PLAYWRIGHT_BROWSERS_PATH: '/other', PLAYWRIGHT_JSON_OUTPUT_FILE: 'x', PW_TEST_CONNECT_WS_ENDPOINT: 'ws://other', SELENIUM_REMOTE_URL: 'http://other', SCENOGRAPHIST_VISUAL_SHIFT: '1', SCENOGRAPHIST_ADVISORY_BUDGET: '1' }, {});
  assert.deepEqual(env, { PATH: '/bin', PWD: '/x', SCENOGRAPHIST_VISUAL_SHIFT: '', SCENOGRAPHIST_ADVISORY_BUDGET: '' });
  assert.equal(runEnv({}, { SCENOGRAPHIST_VISUAL_SHIFT: '1' }).SCENOGRAPHIST_VISUAL_SHIFT, '1');
});

test('another machine, a changed checkout or no commit is refused', () => {
  const mac = { platform: 'darwin', arch: 'arm64', dirty: '', commit: 'a'.repeat(40) };
  assert.equal(refusal(mac), null);
  for (const over of [{ platform: 'linux' }, { arch: 'x64' }, { dirty: ' M x' }, { dirty: null }, { commit: null }]) assert.ok(refusal({ ...mac, ...over }), JSON.stringify(over));
});

test('the command writes no receipt on this machine unless it is such a Mac', { skip: process.platform === 'darwin' && process.arch === 'arm64' }, () => {
  const out = join(tmpdir(), `visual-${process.pid}.json`);
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./visual-qualification.mjs', import.meta.url)), '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /needs a Mac with Apple silicon/);
  assert.equal(existsSync(out), false);
});

test('the workflow starts only by hand, reads only, and is no part of the gate', () => {
  const workflow = read('.github/workflows/visual-macos.yml');
  assert.match(workflow, /^on:\n {2}workflow_dispatch:\npermissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(workflow, /pull_request|schedule|push:|secrets\.|continue-on-error/);
  assert.match(workflow, /node scripts\/ci\/visual-qualification\.mjs --out/);
  for (const file of ['.github/workflows/ci.yml', 'scripts/ci/gate.mjs']) assert.ok(!read(file).includes('visual-macos'), file);
});
