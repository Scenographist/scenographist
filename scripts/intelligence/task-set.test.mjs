// Made-up people, tasks and results. They show the rules, never what an agent can do.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordDigest } from './schemas.mjs';
import { checkSet, CLASSES, SCHEMAS, tally } from './task-set.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex');
const set = { schema: SCHEMAS.set, level: 'L3', sealedAt: '2027-01-04T09:00:00Z', runner: 'runner-a', graders: ['grader-a', 'grader-b'],
  tasks: ['routine', 'routine', 'ci', 'numerical'].map((kind, i) => ({ id: `t${i}`, class: kind, startSha: 'a'.repeat(40), task: hash(`task ${i}`), oracle: hash(`oracle ${i}`), author: 'author-a' })) };
const approve = (over = set) => ({ schema: SCHEMAS.approval, set: recordDigest(over), approvedBy: 'owner', approvedAt: '2027-01-04T10:00:00Z' });
const passed = (i) => ({ id: `t${i}`, outcome: 'passed', startedAt: '2027-01-05T09:00:00Z', grader: 'grader-a', receipt: hash(`receipt ${i}`), reviewer: 'reviewer-a', edited: false });
const results = (over = set) => ({ schema: SCHEMAS.results, set: recordDigest(over), tasks: over.tasks.map((_, i) => passed(i)) });
const isApproved = () => true;
const run = (edit = () => {}, options = { isApproved }) => { const all = structuredClone({ set, approval: approve(), results: results() }); edit(all); return tally(all.set, all.approval, all.results, options); };
const code = (fn) => { try { fn(); } catch (error) { return error.code; } return 'accepted'; };

test('every task of the set counts, whatever happened to it', () => {
  assert.deepEqual(run().classes, { routine: { passed: 2, of: 2 }, ci: { passed: 1, of: 1 }, numerical: { passed: 1, of: 1 } });
  const mixed = run(({ results: r }) => {
    r.tasks[0].edited = true;
    r.tasks[1] = { id: 't1', outcome: 'not-started', startedAt: null, grader: null, receipt: null, reviewer: null, edited: false };
    r.tasks[2] = { ...r.tasks[2], outcome: 'unusable', reviewer: null };
  });
  assert.equal(code(() => run((d) => { d.results.tasks[0].outcome = 'not-started'; })), 'invalid-results');
  assert.equal(code(() => run((d) => { d.results.tasks[0].edited = 'no'; })), 'invalid-results');
  assert.deepEqual(mixed.classes, { routine: { passed: 0, of: 2 }, ci: { passed: 0, of: 1 }, numerical: { passed: 1, of: 1 } });
});

test('a task cannot be dropped, added, swapped or counted twice after the approval', () => {
  assert.equal(code(() => run((d) => d.results.tasks.pop())), 'missing-result');
  assert.equal(code(() => run((d) => d.results.tasks.push(passed(9)))), 'unknown-task');
  assert.equal(code(() => run((d) => d.results.tasks.push(passed(0)))), 'duplicate-result');
  assert.equal(code(() => run((d) => { d.results.tasks[1].receipt = d.results.tasks[0].receipt; })), 'invalid-results');
  for (const edit of [(s) => s.tasks.pop(), (s) => { s.tasks[0].oracle = hash('easier'); }, (s) => { s.tasks[0].class = 'ci'; }, (s) => s.graders.push('grader-c')])
    assert.equal(code(() => run((d) => edit(d.set))), 'set-changed');
  assert.equal(code(() => run((d) => { d.results.set = hash('other'); })), 'invalid-results');
});

test('nothing starts before the owner approved the set', () => {
  assert.equal(code(() => run(undefined, {})), 'not-approved');
  assert.equal(code(() => run((d) => { d.results.tasks[3].startedAt = '2027-01-04T09:59:59Z'; })), 'time-order');
  assert.equal(code(() => run((d) => { Object.assign(d.results.tasks[3], { outcome: 'failed', startedAt: '2027-01-04T09:59:59Z' }); })), 'time-order', 'also for one that failed');
  assert.equal(code(() => run((d) => { d.approval.approvedAt = '2027-01-04T08:00:00Z'; })), 'time-order');
});

test('author, runner, grader, reviewer and approver are kept apart', () => {
  const changed = (edit) => { const copy = structuredClone(set); edit(copy); return code(() => checkSet(copy)); };
  assert.equal(changed((s) => { s.tasks[0].author = 'runner-a'; }), 'not-independent');
  assert.equal(changed((s) => { s.graders = ['runner-a']; }), 'not-independent');
  assert.equal(changed((s) => { s.graders = ['Runner-A']; }), 'not-independent');
  assert.equal(changed((s) => { s.tasks[0].author = 'Runner-A'; }), 'not-independent');
  assert.equal(changed((s) => { s.graders = ['Author-A']; }), 'not-independent');
  assert.equal(changed((s) => { s.graders = ['grader-a', 'Grader-A']; }), 'invalid-set');
  assert.equal(changed((s) => { s.graders = ['author-a']; }), 'not-independent');
  for (const [field, name] of [['grader', 'author-a'], ['grader', 'stranger'], ['reviewer', 'runner-a'], ['reviewer', 'author-a'], ['reviewer', 'owner'], ['reviewer', 'Runner-A'], ['reviewer', null]])
    assert.equal(code(() => run((d) => { d.results.tasks[0][field] = name; })), 'not-independent', `${field} ${name}`);
  // A grader may write a task, as long as another one grades it.
  const shared = structuredClone(set);
  shared.tasks[0].author = 'grader-a';
  const graded = (name) => code(() => tally(shared, approve(shared), { ...results(shared), tasks: results(shared).tasks.map((r, i) => (i ? r : { ...r, grader: name })) }, { isApproved }));
  assert.deepEqual([graded('grader-b'), graded('grader-a')], ['accepted', 'not-independent']);
  shared.tasks[0].author = 'Grader-A';
  assert.equal(graded('grader-a'), 'not-independent');
  for (const name of ['author-a', 'runner-a', 'grader-b', 'Grader-B']) assert.equal(code(() => run((d) => { d.approval.approvedBy = name; })), 'not-independent', name);
});

test('the set cannot carry a task or an answer, and says what is wrong with it', () => {
  const changed = (edit) => { const copy = structuredClone(set); edit(copy); return code(() => checkSet(copy)); };
  assert.equal(changed(() => {}), 'accepted');
  for (const edit of [(s) => { s.tasks[0].prompt = 'fix it'; }, (s) => { s.tasks[0].oracle = 'the answer'; }, (s) => { s.answers = []; }, (s) => { s.level = 'L4'; }, (s) => { s.level = 'L2'; }, (s) => { s.tasks = []; }, (s) => { s.sealedAt = 'soon'; }])
    assert.equal(changed(edit), 'invalid-set');
  for (const key of ['id', 'task', 'oracle']) assert.equal(changed((s) => { s.tasks[1][key] = s.tasks[0][key]; }), 'duplicate-task', key);
  assert.equal(changed((s) => { s.tasks[1].id = 'T0'; }), 'duplicate-task');
  assert.equal(changed((s) => { s.sealedAt = '2027-02-30T00:00:00Z'; }), 'invalid-set');
});

test('each class is a row of the levels', () => {
  const doc = JSON.parse(readFileSync(new URL('../../docs/intelligence/qualification-levels.json', import.meta.url), 'utf8'));
  const ids = doc.levels.flatMap((level) => level.requirements.map((row) => row.id));
  for (const [level, kinds] of Object.entries(CLASSES)) for (const kind of kinds) assert.ok(ids.includes(`${level}-${kind}`), `${level}-${kind}`);
});

test('the command needs the digest the owner approved', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'task-set-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name, doc) => { writeFileSync(join(dir, name), JSON.stringify(doc)); return join(dir, name); };
  const files = [file('set', set), file('approval', approve()), file('results', results())];
  const call = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./task-set.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(call('check', files[0]).stdout), { set: recordDigest(set), level: 'L3', classes: { routine: 2, ci: 1, numerical: 1 } });
  assert.equal(call('tally', ...files, '--approved', recordDigest(approve())).status, 0);
  assert.equal(call('tally', ...files, '--approved', hash('other')).status, 1);
  assert.equal(call('tally', ...files).status, 2);
  assert.equal(call('check', join(dir, 'none')).status, 2);
});
