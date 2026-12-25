// The macOS visual receipt (#477): what it accepts, and that it cannot be made anywhere else.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge, refusal, rows } from './visual-qualification.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const TITLES = ['a', 'b', 'c', 'd'];
const report = (list) => ({ suites: [{ specs: [], suites: [{ specs: list.map(([title, status, message, attachments]) => ({ title, tests: [{ results: [{ status, errors: message ? [{ message }] : [], attachments }] }] })) }] }] });
const DIFF = '\u001b[2mexpect(\u001b[22mlocator).toHaveScreenshot(expected) failed\n\n  628 pixels (ratio 0.01 of all image pixels) are different.\n';
const good = () => rows(report(TITLES.map((t) => [t, 'passed'])));
const moved = (over = {}) => rows(report(TITLES.map((t) => over[t] ?? [t, 'failed', DIFF])));
const measured = (over = {}) => rows(report([['500 objects', 'passed', null, [{ name: 'scene-measurements', body: Buffer.from(JSON.stringify({ budget: { frameP95Ms: 67 }, controlCeilingMs: 67, slowedControlMs: 100, ...over })).toString('base64') }]]]));
const verdict = (over) => judge({ views: 4, normal: good(), shifted: moved(), ...over }).verdict;

test('all views match, and each fails by its pixels when moved', () => {
  const result = judge({ views: 4, normal: good(), shifted: moved() });
  assert.deepEqual(result, { verdict: 'verified', criteria: { onePixelChangeFails: true, slowedControlFailsBudget: null }, problems: [] });
  assert.equal(moved()[0].pixels, 628);
  assert.equal(judge({ views: 4, normal: good(), shifted: moved(), budget: measured() }).criteria.slowedControlFailsBudget, true);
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
    'the control failed by its size': { shifted: moved({ a: ['a', 'failed', 'toHaveScreenshot: Expected an image 300px by 200px, received 301px by 200px.'] }) },
    'the budget did not run': { budget: [] },
    'the budget was not set': { budget: measured({ budget: null }) },
    'the slowed control met the budget': { budget: measured({ slowedControlMs: 60 }) },
    'the slowed control was held to another limit': { budget: measured({ controlCeilingMs: 40 }) },
  };
  for (const [name, over] of Object.entries(cases)) assert.equal(verdict(over), 'not-verified', name);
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
