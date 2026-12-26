// Truth table and workflow-shape checks for scripts/ci/gate.mjs.
// Run with `node --test scripts/ci/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ALWAYS, ROUTED, verdict, decide } from './gate.mjs';

const RESULTS = ['success', 'failure', 'cancelled', 'skipped', undefined];

/** needs object: every job success, changes says `full`, then overrides. */
function needs(full, overrides = {}) {
  const n = {};
  for (const j of [...ALWAYS, ...ROUTED]) n[j] = { result: 'success', outputs: {} };
  n.changes.outputs = { full };
  for (const [j, v] of Object.entries(overrides)) {
    if (v === undefined) delete n[j];
    else n[j] = { ...n[j], ...v };
  }
  return n;
}

test('truth table, cell by cell', () => {
  const expected = {
    always: { full: { success: true }, prose: { success: true } },
    routed: { full: { success: true }, prose: { success: true, skipped: true } },
  };
  for (const kind of ['always', 'routed']) {
    for (const route of ['full', 'prose']) {
      for (const result of RESULTS) {
        const want = expected[kind][route][result] === true;
        assert.equal(verdict(kind, result, route) === 'pass', want, `${kind}/${route}/${result}`);
      }
    }
  }
  // With no known route nothing may be skipped.
  assert.notEqual(verdict('routed', 'skipped', undefined), 'pass');
});

test('pass: everything succeeded on a full run (push or PR)', () => {
  assert.equal(decide(needs('true'), { event: 'push' }).ok, true);
  assert.equal(decide(needs('true'), { event: 'pull_request' }).ok, true);
});

test('pass: prose PR with every routed job skipped (intentional skips only)', () => {
  const skipped = Object.fromEntries(ROUTED.map((j) => [j, { result: 'skipped' }]));
  assert.equal(decide(needs('false', skipped), { event: 'pull_request' }).ok, true);
});

test('failure in any job fails the gate, whatever the route', () => {
  for (const job of [...ALWAYS, ...ROUTED]) {
    for (const full of ['true', 'false']) {
      assert.equal(decide(needs(full, { [job]: { result: 'failure' } }), { event: 'pull_request' }).ok, false, `${job} ${full}`);
    }
  }
});

test('cancellation in any job fails the gate', () => {
  for (const job of [...ALWAYS, ...ROUTED]) {
    assert.equal(decide(needs('true', { [job]: { result: 'cancelled' } }), { event: 'push' }).ok, false, job);
    assert.equal(decide(needs('false', { [job]: { result: 'cancelled' } }), { event: 'pull_request' }).ok, false, job);
  }
});

test('unintended skips fail the gate', () => {
  // A routed job skipped on a full run (e.g. an `if:` typo).
  for (const job of ROUTED) assert.equal(decide(needs('true', { [job]: { result: 'skipped' } }), { event: 'push' }).ok, false, job);
  // An always job skipped on any run (e.g. studio-e2e when its condition broke).
  for (const job of ALWAYS) assert.equal(decide(needs('false', { [job]: { result: 'skipped' } }), { event: 'pull_request' }).ok, false, job);
});

test('unknown route fails closed', () => {
  assert.equal(decide(needs('false'), { event: 'push' }).ok, false, 'prose on a push');
  assert.equal(decide(needs(undefined), { event: 'pull_request' }).ok, false, 'no output');
  assert.equal(decide(needs(''), { event: 'pull_request' }).ok, false, 'empty output');
  assert.equal(decide(needs('yes'), { event: 'pull_request' }).ok, false, 'odd output');
  // changes failed: its dependants are skipped, which must not read as a prose pass.
  const skipped = Object.fromEntries(ROUTED.map((j) => [j, { result: 'skipped' }]));
  assert.equal(decide(needs('false', { changes: { result: 'failure' }, ...skipped }), { event: 'pull_request' }).ok, false);
});

test('missing and unknown jobs fail the gate', () => {
  assert.equal(decide(needs('true', { validate: undefined }), { event: 'push' }).ok, false);
  assert.equal(decide({ ...needs('true'), 'new-job': { result: 'success' } }, { event: 'push' }).ok, false);
  assert.equal(decide({}, { event: 'push' }).ok, false);
});

test('CLI exit codes: 0 on pass, 1 on fail or unreadable input', () => {
  const cli = fileURLToPath(new URL('./gate.mjs', import.meta.url));
  const run = (env) => {
    try {
      execFileSync(process.execPath, [cli], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  assert.equal(run({ NEEDS_JSON: JSON.stringify(needs('true')), EVENT_NAME: 'push' }), 0);
  assert.equal(run({ NEEDS_JSON: JSON.stringify(needs('true', { validate: { result: 'cancelled' } })), EVENT_NAME: 'push' }), 1);
  assert.equal(run({ NEEDS_JSON: 'not json', EVENT_NAME: 'push' }), 1);
  assert.equal(run({ EVENT_NAME: 'push' }), 1);
});

// ---- ci.yml must match the table ------------------------------------------

/** Minimal reader for ci.yml's top-level job blocks (two-space job ids). */
function jobs() {
  const text = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const body = text.slice(text.indexOf('\njobs:\n') + 7);
  const out = {};
  let cur;
  for (const line of body.split('\n')) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) out[(cur = m[1])] = [];
    else if (cur && /^ {4}\S/.test(line)) out[cur].push(line.trim());
  }
  const field = (lines, key) => lines.find((l) => l.startsWith(`${key}:`))?.slice(key.length + 1).trim();
  return Object.fromEntries(Object.entries(out).map(([id, lines]) => [id, { if: field(lines, 'if'), needs: field(lines, 'needs'), timeout: field(lines, 'timeout-minutes') }]));
}

test('ci.yml: the gate needs every other job, and the table names exactly those jobs', () => {
  const j = jobs();
  const others = Object.keys(j).filter((id) => id !== 'ci-gate').sort();
  assert.deepEqual([...ALWAYS, ...ROUTED].sort(), others);
  const needed = j['ci-gate'].needs.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).sort();
  assert.deepEqual(needed, others);
  assert.equal(j['ci-gate'].if, 'always()');
});

test('ci.yml: routed jobs run only on the full route; always jobs are not routed', () => {
  const j = jobs();
  // Jobs that follow a routed job instead of reading the route themselves.
  const follows = { 'receiving-blender-artifact': 'receiving-blender' };
  for (const id of ROUTED) {
    if (follows[id]) {
      assert.equal(j[id].needs, follows[id], id);
      assert.equal(j[id].if, `\${{ !cancelled() && needs.${follows[id]}.result != 'skipped' }}`, id);
      assert.ok(ROUTED.includes(follows[id]), id);
      continue;
    }
    assert.equal(j[id].if, "needs.changes.outputs.full == 'true'", id);
    assert.match(j[id].needs, /\bchanges\b/, id);
  }
  assert.equal(j['studio-e2e-shard'].if, "needs.changes.outputs.full == 'true'");
  for (const id of ['changes', 'npm-audit', 'workflow-lint']) assert.equal(j[id].if, undefined, id);
  assert.equal(j['studio-e2e'].if, '${{ !cancelled() }}');
});

test('ci.yml: in a replaced run only the gate still queues, and it fails', () => {
  assert.deepEqual(Object.entries(jobs()).filter(([, j]) => /always\(\)/.test(j.if ?? '')).map(([id]) => id), ['ci-gate']);
  for (const result of ['skipped', 'cancelled']) for (const id of ['studio-e2e', 'receiving-blender-artifact']) {
    assert.equal(decide(needs('true', { [id]: { result } }), { event: 'pull_request' }).ok, false, `${id} ${result}`);
  }
});

test('design-coverage and experience-geometry: a newer push never cancels a running main run', () => {
  for (const name of ['design-acceptance', 'experience-geometry']) {
    const text = readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
    assert.deepEqual(text.match(/^ *cancel-in-progress:.*$/gm), ["  cancel-in-progress: ${{ github.event_name == 'pull_request' }}"], name);
  }
});

test('ci.yml: every job is bounded', () => {
  for (const [id, job] of Object.entries(jobs())) {
    assert.match(job.timeout ?? '', /^\d+$/, `${id} has no timeout-minutes`);
    // #478's original40-minute packet cases require a separate bounded lane.
    // Every existing job keeps its35-minute ceiling; only this named lane50.
    const ceiling=id==='device-software'?50:35;
    assert.ok(Number(job.timeout) <= ceiling, `${id} timeout ${job.timeout}`);
    if(id==='device-software')assert.equal(Number(job.timeout),50);
  }
});
