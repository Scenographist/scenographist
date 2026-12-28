// The level check (#613) with made-up receipts. They show what it accepts and refuses; they qualify nothing.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { acceptanceManifest, assess, main, RECEIPT_SCHEMA, register, validateLevels } from './qualification-levels.mjs';

const doc = JSON.parse(readFileSync(new URL('../../docs/intelligence/qualification-levels.json', import.meta.url), 'utf8'));
const rows = doc.levels.flatMap((level) => level.requirements);
const commit = 'a'.repeat(40);
const now = Date.parse('2026-12-26T00:00:00Z');
const receipt = (row, over = {}) => ({
  schema: RECEIPT_SCHEMA, requirement: row.id, commit, evidence: 'real', measured: row.measure.kind === 'done' ? { done: true } : { passed: 1000, of: 1000 },
  artifact: 'b'.repeat(64), producer: 'producer', reviewer: 'reviewer', reviewedAt: '2026-12-25T00:00:00Z', expiresAt: '2027-01-25T00:00:00Z', ...over });
const run = (levels, receipts, over = {}) => assess(levels, { commit, receipts, isAccepted: () => true, now, ...over });
/** The document as if the owner had answered every question. */
const answered = () => { const copy = structuredClone(doc); for (const row of copy.levels.flatMap((l) => l.requirements)) { row.openQuestions = []; row.proposal = null; if (row.measure.min === null) row.measure.min = 0.8; if (row.measure.minTrials === null) row.measure.minTrials = 20; } return copy; };
const reasonsFor = (id, over, options) => { const levels = answered(); const row = levels.levels.flatMap((l) => l.requirements).find((r) => r.id === id); return run(levels, [receipt(row, over)], options).flatMap((l) => l.requirements).find((r) => r.id === id).reasons; };

test('the committed levels are valid, name modules that exist, and none is met', () => {
  assert.deepEqual(validateLevels(doc), []);
  for (const path of rows.flatMap((row) => row.software)) assert.ok(existsSync(fileURLToPath(new URL(`../../${path}`, import.meta.url))), path);
  assert.ok(rows.every((row) => row.blockedBy.length));
  assert.ok(assess(doc).every((level) => !level.met && level.requirements.every((row) => !row.met)));
});

test('the numbers are the recorded thresholds', () => {
  const at = Object.fromEntries(rows.map((row) => [row.id, row.measure.min]));
  assert.deepEqual([at['L1-symbols'], at['L2-tasks'], at['L2-routine'], at['L3-routine'], at['L3-feature'], at['L3-ci'], at['L3-numerical'], at['L3-cross-file']], [0.9, 50, 0.85, 0.9, 0.85, 0.85, 0.85, 0.8]);
  assert.deepEqual(['L2-review', 'L2-provenance', 'L3-security', 'L3-provenance'].map((id) => at[id]), [1, 1, 1, 1]);
});

test('an open question blocks its row however good the receipt', () => {
  const levels = run(doc, rows.map((row) => receipt(row)));
  const open = new Set(rows.filter((row) => row.openQuestions.length).map((row) => row.id));
  for (const row of levels.flatMap((level) => level.requirements)) assert.equal(row.met, !open.has(row.id), row.id);
  assert.deepEqual(levels.map((level) => level.met), [true, false, false, false, false, false], 'only L0 has no open question left');
});

test('with every question answered, real, accepted receipts meet all levels in order', () => {
  const levels = answered();
  const all = levels.levels.flatMap((l) => l.requirements);
  assert.ok(run(levels, all.map((row) => receipt(row))).every((level) => level.met));
  const gap = run(levels, all.filter((row) => row.id !== 'L1-stale').map((row) => receipt(row)));
  assert.deepEqual(gap.map((level) => level.met), [true, false, false, false, false, false]);
  assert.deepEqual(gap[2].waitsFor, ['L1']);
});

test('a receipt is refused for each thing that is wrong with it', () => {
  for (const [over, reason] of [[{ evidence: 'synthetic' }, /made-up/], [{ evidence: 'fixture' }, /made-up/], [{ commit: 'c'.repeat(40) }, /another commit/], [{ reviewer: 'producer' }, /producer reviewed/], [{ producer: ['reviewer'] }, /fields/],
    [{ expiresAt: '2026-12-25T12:00:00Z' }, /expired/], [{ reviewedAt: '2026-12-27T00:00:00Z' }, /not reviewed/], [{ reviewedAt: 'soon' }, /not reviewed/], [{ measured: { passed: 3, of: 2 } }, /value/], [{ measured: { done: true } }, /value/], [{ note: 'x' }, /fields/],
    [{ measured: { passed: 49, of: 49 } }, /needs 50 trials/], [{ measured: { passed: 84, of: 100 } }, /needs 85%/]]) assert.match(reasonsFor('L2-routine', over).join(), reason);
  assert.deepEqual(reasonsFor('L2-routine', { measured: { passed: 51, of: 60 } }), [], 'exactly 85%');
  assert.match(reasonsFor('L2-routine', {}, { isAccepted: () => false }).join(), /not accepted/);
  assert.match(reasonsFor('L2-routine', {}, { isAccepted: () => { throw new Error('x'); } }).join(), /not accepted/);
  assert.match(reasonsFor('L2-checks', { measured: { passed: 99, of: 100 } }).join(), /1 found/);
  assert.match(reasonsFor('L2-tasks', { measured: { passed: 49, of: 80 } }).join(), /needs 50, has 49/);
  assert.match(reasonsFor('L2-routine', { reviewer: 'Producer' }).join(), /producer reviewed/, 'capitals make no other person');
  // L0 is about every recorded row, so a receipt for a few of them is not enough.
  assert.match(reasonsFor('L0-provenance', { measured: { passed: 428, of: 428 } }).join(), /needs 429 trials/);
  assert.match(reasonsFor('L0-provenance', { measured: { passed: 364, of: 429 } }).join(), /needs 100%/);
  assert.match(reasonsFor('L0-rights', { measured: { passed: 161, of: 161 } }).join(), /needs 162 trials/);
});

test('every requirement of section 10 has a row, and what it leaves open is asked and proposed, never decided', () => {
  // The owner quoted section 10 on 25 December 2026. These are the parts that a row could quietly leave out.
  for (const id of ['L1-dependencies', 'L2-gates', 'L3-baselines', 'L3-authority', 'L3-approval', 'L4-owner', 'L5-recovery']) assert.ok(rows.some((row) => row.id === id), id);
  assert.match(rows.find((row) => row.id === 'L1-stale').measure.metric, /sealed/);
  for (const row of rows) assert.equal(row.proposal !== null, row.openQuestions.length > 0, row.id);
  const change = (edit) => { const copy = structuredClone(doc); edit(copy.levels[1].requirements[0]); return validateLevels(copy); };
  assert.match(change((row) => { row.proposal = null; }).join(), /proposal/);
  assert.match(change((row) => { row.proposal.test = ''; }).join(), /proposal/);
  assert.match(change((row) => { row.openQuestions = []; }).join(), /proposal/);
  assert.match(change((row) => { row.softwareState = 'qualified'; }).join(), /state/);
});

test('the register is the one this file gives', () => {
  assert.equal(readFileSync(new URL('../../docs/intelligence/programme-register.md', import.meta.url), 'utf8'), register(doc));
});

test('the acceptance manifest is the one this file gives, and says of each level what it needs and that it is not met', () => {
  const manifest = acceptanceManifest(doc);
  assert.equal(readFileSync(new URL('../../docs/intelligence/acceptance-manifest.json', import.meta.url), 'utf8'), `${JSON.stringify(manifest, null, 1)}\n`);
  assert.deepEqual(manifest.levels.map((level) => level.dependsOn), [[], ['L0'], ['L1'], ['L2'], ['L3'], ['L4']]);
  assert.equal(manifest.levels.flatMap((level) => level.requirements).length, rows.length);
  for (const level of manifest.levels) {
    assert.deepEqual([level.result.met, level.result.requirementsMet], [false, 0]);
    assert.ok(level.requirements.every((row) => row.blockers.length && !row.result.met));
    // A number that nobody has set is null and has its question. It is never filled in.
    for (const row of level.requirements) if (['ratio', 'none'].includes(row.kind) && [row.requiredRate, row.minimumTrials].includes(null)) assert.ok(row.ownerQuestions.length, row.id);
  }
  const at = Object.fromEntries(manifest.levels.map((level) => [level.id, level]));
  assert.deepEqual([at.L2.requirements[0].requiredCount, at.L2.requirements[1].requiredRate, at.L2.requirements[1].minimumTrials], [50, 0.85, 50]);
  assert.deepEqual([at.L3.performanceBaseline, at.L2.performanceBaseline], ['L3-baselines', null]);
  const renamed = structuredClone(doc);
  renamed.levels[3].requirements.find((row) => row.id === 'L3-security').id = 'L3-safety';
  assert.throws(() => acceptanceManifest(renamed), /no such requirement: L3-security/);
});

test('a failed receipt is not hidden by one that passed', () => {
  const levels = answered();
  const row = levels.levels[2].requirements.find((r) => r.id === 'L2-routine');
  const result = run(levels, [receipt(row), receipt(row, { measured: { passed: 10, of: 100 } })]);
  assert.equal(result[2].requirements.find((r) => r.id === row.id).met, false);
});

test('a broken document or stray receipt is refused', () => {
  const problems = (edit) => { const copy = structuredClone(doc); edit(copy); return validateLevels(copy).join(); };
  const change = (edit) => problems(edit).length;
  assert.ok(change((d) => d.levels.pop()));
  assert.ok(change((d) => { d.levels[3].after = []; }));
  assert.ok(change((d) => { d.levels[3].requirements[0].openQuestions = []; }));
  assert.match(problems((d) => { Object.assign(d.levels[3].requirements[0], { openQuestions: [], proposal: null }); }), /open threshold needs its question/);
  assert.match(problems((d) => { d.levels[3].requirements[1].id = d.levels[3].requirements[0].id; }), /fields/);
  assert.match(problems((d) => { d.levels[3].requirements[0].external = 5; }), /state/);
  assert.match(problems((d) => { d.levels[3].requirements[0].answer = { text: 'x', source: 'y' }; }), /settles the question/, 'not while it is open');
  assert.match(problems((d) => { d.levels[0].requirements[1].answer.source = ''; }), /names its source/);
  assert.ok(change((d) => { d.levels[3].requirements[0].measure.min = 90; }));
  for (const min of [1e-11, 0.00001, 0.85001]) assert.match(problems((d) => { d.levels[2].requirements.find((row) => row.id === 'L2-routine').measure.min = min; }), /L2-routine: (measure|a proposal)/, 'finer than the comparison');
  assert.ok(change((d) => { d.levels[1].requirements[0].id = 'L2-x'; }));
  assert.throws(() => run(doc, [{ requirement: 'L9' }]), /names no requirement/);
  assert.throws(() => assess(doc, { receipts: [receipt(rows[0])] }), /exact commit/);
});

test('the command reports what is missing', (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  assert.equal(main([]), 1);
  assert.equal(lines.filter((line) => /^L\d NOT met/.test(line)).length, 6);
  t.mock.method(console, 'error', () => {});
  assert.equal(main(['--receipts', '/nonexistent']), 2);
});
