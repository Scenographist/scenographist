// Offline tests for the first-time designer study scorer (#362). Run: node --test scripts/study/score.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { SCHEMA, TASKS, SLOTS, validate, score, compare, journey } from './score.mjs';

const CODES = ['K7QM', 'R4TX', 'W9HB', 'N3PZ', 'F6LD'];
function task(id, over = {}) {
  const i = TASKS.findIndex((t) => t.id === id);
  // Zero-balance continuation cannot run until #360 ships a balance, so it is recorded as blocked.
  const base = id === 'T10-zero-balance'
    ? { id, status: 'blocked', blocker: '#360', help: 'none' }
    : { id, status: 'success', help: 'none', startMs: 1000 + i * 60000, endMs: 41000 + i * 60000, waitMs: 2000 };
  if (id === 'T8-price') Object.assign(base, { priceIdentified: true, balanceShown: false, balanceIdentified: null });
  return { ...base, ...over };
}
function session(slot, i, over = {}) {
  return {
    slot, attempt: 1, pairingCode: CODES[i], eligibility: { firstTime: true, screenerVersion: 'S1' },
    device: { class: 'desktop', label: `D${i + 1}` }, sampleFixture: 'empty-scene',
    spend: { checked: true, unintendedCredits: 0 },
    tasks: TASKS.map((t) => task(t.id)),
    ...over,
  };
}
function record(kind = 'human', sessions = SLOTS.map((s, i) => session(s, i))) {
  return { schema: SCHEMA, kind, build: { commit: '036904c', ref: 'main' }, cohort: 'round-1', sessions };
}
const setTask = (s, id, over) => ({ ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...over } : t)) });

test('a complete human cohort of five successes is valid and passes', () => {
  const r = record();
  assert.deepEqual(validate(r).errors, []);
  const out = score(r);
  assert.equal(out.status, 'pass');
  assert.equal(out.criteria.journeys.yes, 5);
});

test('first sessions on different samples are never one cohort', () => {
  const r = record();
  for (const s of r.sessions.slice(2)) s.sampleFixture = 'harbour-light/1';
  assert.match(validate(r).errors.join(), /different samples \(empty-scene, harbour-light\/1\)/);
  assert.notEqual(score(r).status, 'pass');
  for (const s of r.sessions) s.sampleFixture = 'harbour-light/1';
  assert.deepEqual(validate(r).errors, []);
});

test('four complete journeys out of five meet the #362 threshold', () => {
  const r = record();
  r.sessions[2] = setTask(r.sessions[2], 'T7-handoff', { status: 'failed' });
  const out = score(r);
  assert.equal(out.criteria.journeys.yes, 4);
  assert.equal(out.criteria.journeys.result, 'met');
  assert.equal(out.status, 'pass');
});

test('three of five fails the threshold', () => {
  const r = record();
  r.sessions[1] = setTask(r.sessions[1], 'T5-find-tool', { status: 'abandoned' });
  r.sessions[3] = setTask(r.sessions[3], 'T2-place', { status: 'success-with-help', help: 'instructor' });
  const out = score(r);
  assert.equal(out.criteria.journeys.yes, 3);
  assert.equal(out.criteria.journeys.result, 'not-met');
  assert.equal(out.status, 'fail');
});

test('successes from different participants never add up to one journey', () => {
  const r = record();
  // Each of P1–P5 misses a different part: every part is done by four people, yet nobody finished the journey.
  const misses = ['T2-place', 'T4-save-reopen', 'T5-find-tool', 'T6-format', 'T7-handoff'];
  r.sessions = r.sessions.map((s, i) => setTask(s, misses[i], { status: 'failed' }));
  const out = score(r);
  for (const def of TASKS.filter((t) => misses.includes(t.id))) assert.equal(out.tasks.find((t) => t.id === def.id).success, 4);
  assert.equal(out.criteria.journeys.yes, 0);
  assert.equal(out.status, 'fail');
  // And a session can hold only its own participant's task rows.
  const borrowed = record();
  borrowed.sessions[0] = setTask(borrowed.sessions[0], 'T7-handoff', { slot: 'P2' });
  assert.match(validate(borrowed).errors.join('\n'), /belongs to P2, not P1/);
});

test('one participant missing the price fails the all-five price target', () => {
  const r = record();
  r.sessions[4] = setTask(r.sessions[4], 'T8-price', { priceIdentified: false });
  const out = score(r);
  assert.equal(out.criteria.price.yes, 4);
  assert.equal(out.criteria.price.result, 'not-met');
  assert.equal(out.status, 'fail');
  assert.deepEqual(out.priceRecognition, { identified: 4, of: 5 });
});

test('price and balance recognition are separate, and balance is null while the product shows none', () => {
  const r = record();
  r.sessions[0] = setTask(r.sessions[0], 'T8-price', { balanceIdentified: false });
  assert.match(validate(r).errors.join('\n'), /balanceIdentified must be null when no balance was shown/);
  const shown = record();
  shown.sessions[0] = setTask(shown.sessions[0], 'T8-price', { balanceShown: true, balanceIdentified: false });
  const out = score(shown);
  assert.equal(out.criteria.price.yes, 5, 'missing the balance does not undo naming the price');
  assert.deepEqual(out.balanceRecognition, { shown: 1, identified: 0, notShownByProduct: 4 });
});

test('one accidental spend overrides an otherwise complete journey', () => {
  const r = record();
  r.sessions[0].spend = { checked: true, unintendedCredits: 3 };
  const p1 = journey(r.sessions[0]);
  assert.equal(p1.firstScene && p1.namedTool && p1.handoff, true);
  assert.equal(p1.complete, false);
  const out = score(r);
  assert.equal(out.criteria.noSpend.result, 'not-met');
  assert.equal(out.criteria.journeys.yes, 4);
  assert.equal(out.status, 'fail', 'spend is a hard failure even with 4 of 5 journeys');
  assert.equal(out.spend.unintended, 1);
});

test('an incomplete cohort cannot claim a pass', () => {
  const four = record('human', SLOTS.slice(0, 4).map((s, i) => session(s, i)));
  assert.match(validate(four).warnings.join('\n'), /4 of 5 first sessions/);
  const out = score(four);
  assert.equal(out.criteria.journeys.result, 'met', 'four journeys are in');
  assert.equal(out.criteria.price.result, 'unknown');
  assert.equal(out.status, 'incomplete');
  // Skipped tasks and an unchecked balance are unknown, never success.
  const skipped = record();
  skipped.sessions[0] = setTask(skipped.sessions[0], 'T5-find-tool', { status: 'skipped' });
  skipped.sessions[1].spend = { checked: false };
  const s = score(skipped);
  assert.equal(s.participants[0].namedTool, null);
  assert.equal(s.participants[1].noSpend, null);
  assert.equal(s.criteria.noSpend.result, 'unknown');
  assert.equal(s.status, 'incomplete');
  assert.equal(s.tasks.find((t) => t.id === 'T5-find-tool').unknown, 1);
});

test('duplicate participant rows are refused', () => {
  const r = record();
  r.sessions.push(session('P3', 2));
  assert.match(validate(r).errors.join('\n'), /duplicate session row/);
  const samePerson = record();
  samePerson.sessions[4].pairingCode = samePerson.sessions[0].pairingCode;
  assert.match(validate(samePerson).errors.join('\n'), /already slot P1's first session/);
  const twice = record();
  twice.sessions[0].tasks.push(task('T2-place'));
  assert.match(validate(twice).errors.join('\n'), /recorded twice/);
});

test('retests are kept beside the first attempt and never raise the sample size', () => {
  const four = SLOTS.slice(0, 4).map((s, i) => session(s, i));
  const retests = four.map((s) => ({ ...s, attempt: 2, previousAttempt: 1 }));
  const r = record('human', [...four, ...retests]);
  assert.deepEqual(validate(r).errors, []);
  const out = score(r);
  assert.equal(out.sampleSize, 4);
  assert.equal(out.retestsExcluded, 4);
  assert.equal(out.status, 'incomplete');
  const overwrite = record('human', [...four, { ...four[0], attempt: 2 }]);
  assert.match(validate(overwrite).errors.join('\n'), /retest names previousAttempt/);
});

test('synthetic dry runs are labelled and can never pass', () => {
  const out = score(record('synthetic'));
  assert.equal(out.status, 'dry-run');
  assert.equal(out.wouldBe, 'pass');
  assert.match(out.evidence, /SYNTHETIC DRY RUN/);
  const human = score(record());
  assert.equal(human.evidence, 'human sessions');
  assert.equal(human.wouldBe, undefined);
  assert.match(compare(record('synthetic'), record()).errors.join('\n'), /never compared/);
});

test('product blockers are separate from abandonment and need an issue', () => {
  const r = record();
  r.sessions[0] = setTask(r.sessions[0], 'T6-format', { status: 'blocked', blocker: undefined });
  assert.match(validate(r).errors.join('\n'), /needs its issue link/);
  r.sessions[0] = setTask(r.sessions[0], 'T6-format', { status: 'blocked', blocker: '#999' });
  r.sessions[1] = setTask(r.sessions[1], 'T6-format', { status: 'abandoned' });
  const t6 = score(r).tasks.find((t) => t.id === 'T6-format');
  assert.equal(t6.blocked, 1);
  assert.equal(t6.abandoned, 1);
  assert.deepEqual(t6.blockers, ['#999']);
});

test('timing: decide time excludes observed wait; missing wait and perf samples are counted, not imputed', () => {
  const r = record();
  r.sessions[0] = setTask(r.sessions[0], 'T1-first-scene', { startMs: 0, endMs: 30000, waitMs: 10000, perf: { load: 'cold', sampleId: 'R1-dashboard-cold' } });
  r.sessions[1] = setTask(r.sessions[1], 'T1-first-scene', { startMs: 0, endMs: 50000, waitMs: undefined, perf: { load: 'cold', sampleId: 'R2-dashboard-cold' } });
  const t1 = score(r).tasks.find((t) => t.id === 'T1-first-scene');
  assert.equal(t1.waitMissing, 1);
  assert.equal(t1.timedN, 5);
  // Four rows with a wait: P1 is 20 s of deciding; P3–P5 are 38 s each.
  assert.equal(t1.medianDecideMs, 38000);
  assert.deepEqual(t1.perf, { cold: 2, repeat: 0, missing: 3 });
  assert.equal(t1.route, '/dashboard');
  const bad = record();
  bad.sessions[0] = setTask(bad.sessions[0], 'T2-place', { waitMs: 999999 });
  bad.sessions[1] = setTask(bad.sessions[1], 'T2-place', { perf: { load: 'warm', sampleId: 'x' } });
  const e = validate(bad).errors.join('\n');
  assert.match(e, /waitMs must be within/);
  assert.match(e, /perf.load must be cold/);
});

test('wrong turns, recovery, help search and confusion are counted by category', () => {
  const r = record();
  r.sessions[0] = setTask(r.sessions[0], 'T5-find-tool', { wrongTurns: [{ route: '/studio/:id#draw', recovered: 'self' }, { route: '/studio/:id#files', recovered: 'self' }], helpSearch: 'not-found', confusion: ['icon-unnamed'] });
  r.sessions[1] = setTask(r.sessions[1], 'T5-find-tool', { status: 'success-with-help', help: 'instructor', wrongTurns: [{ route: '/studio/:id#draw', recovered: 'instructor' }], confusion: ['icon-unnamed', 'label-unclear'] });
  const t5 = score(r).tasks.find((t) => t.id === 'T5-find-tool');
  assert.deepEqual(t5.firstWrongTurnByRoute, { '/studio/:id#draw': 2 });
  assert.deepEqual(t5.recovery, { self: 2, instructor: 1, none: 0 });
  assert.equal(t5.helpNotFound, 1);
  assert.deepEqual(t5.confusion, { 'icon-unnamed': 2, 'label-unclear': 1 });
  const odd = record();
  odd.sessions[0] = setTask(odd.sessions[0], 'T5-find-tool', { confusion: ['they said it was weird'] });
  assert.match(validate(odd).errors.join('\n'), /is not a category/);
});

test('instructor help can never be scored as an unaided success', () => {
  const r = record();
  r.sessions[0] = setTask(r.sessions[0], 'T3-undo', { help: 'instructor' });
  assert.match(validate(r).errors.join('\n'), /instructor help makes it success-with-help/);
  const prompt = record();
  prompt.sessions[0] = setTask(prompt.sessions[0], 'T3-undo', { help: 'neutral-prompt' });
  const out = score(prompt);
  assert.equal(out.participants[0].firstScene, true, 'a scripted neutral prompt is not instructor help');
  assert.equal(out.tasks.find((t) => t.id === 'T3-undo').neutralPrompts, 1);
});

test('privacy: names, emails, quotes and long notes are refused', () => {
  const r = record();
  r.sessions[0].email = 'someone@example.com';
  r.sessions[1].name = 'P2';
  r.sessions[2] = setTask(r.sessions[2], 'T5-find-tool', { observerNote: '"I have no idea where that is"' });
  r.sessions[3] = setTask(r.sessions[3], 'T5-find-tool', { observerNote: 'x'.repeat(141) });
  r.sessions[4].device.label = 'Sams-MacBook';
  const e = validate(r).errors.join('\n');
  assert.match(e, /email/);
  assert.match(e, /sessions\[1\]\.name identifies a person/);
  assert.equal((e.match(/observerNote is a short paraphrase/g) ?? []).length, 2);
  assert.match(e, /device.label/);
  const short = record();
  short.sessions[0] = setTask(short.sessions[0], 'T5-find-tool', { observerNote: 'looked in Draw first, then Commands' });
  assert.deepEqual(validate(short).errors, []);
});

test('every record names its build and each session its device class', () => {
  const r = record();
  r.build = { commit: 'HEAD', ref: 'my-branch' };
  delete r.sessions[0].device.class;
  const e = validate(r).errors.join('\n');
  assert.match(e, /build.commit/);
  assert.match(e, /build.ref/);
  assert.match(e, /device.class/);
  assert.equal(score(record()).participants[0].device, 'desktop');
});

test('compare pairs only the same code on the same device and fixture', () => {
  const before = record();
  const after = record();
  after.build = { commit: 'abc1234', ref: 'pull/400' };
  after.sessions[1].device = { class: 'phone', label: 'D9' };
  // A retest on other content: allowed in the record, never paired.
  after.sessions.push({ ...after.sessions[2], attempt: 2, previousAttempt: 1, sampleFixture: 'harbour-light/1' });
  after.sessions[3].pairingCode = 'ZZ22';
  after.sessions[0] = setTask(after.sessions[0], 'T2-place', { perf: { load: 'repeat', sampleId: 'R3' } });
  before.sessions[0] = setTask(before.sessions[0], 'T2-place', { perf: { load: 'cold', sampleId: 'R3' } });
  const out = compare(before, after);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.pairs.map((p) => p.code), ['K7QM', 'F6LD']);
  const reasons = Object.fromEntries(out.excluded.map((x) => [x.code, x.reason]));
  assert.match(reasons.R4TX, /device differs/);
  assert.match(reasons.W9HB, /sample fixture changed/);
  assert.match(reasons.N3PZ, /no session in the later round/);
  assert.match(reasons.ZZ22, /no session in the earlier round/);
  assert.match(out.pairs[0].tasks.find((t) => t.id === 'T2-place').perfNotComparable, /cold \/ repeat/);
  assert.match(compare(record(), record()).warnings.join(''), /a repeat, not a before\/after/);
});

test('compare uses each person\'s latest attempt in a round', () => {
  const before = record();
  const after = record();
  after.build.commit = 'abc1234';
  after.sessions.push({ ...setTask(after.sessions[0], 'T7-handoff', { status: 'failed' }), attempt: 2, previousAttempt: 1 });
  const p = compare(before, after).pairs.find((x) => x.code === 'K7QM');
  assert.equal(p.tasks.find((t) => t.id === 'T7-handoff').after, 'failed');
});

const DIR = new URL('../../docs/studies/first-time-designer/', import.meta.url);
test('the committed template and dry-run records validate and score as documented', () => {
  const tpl = JSON.parse(readFileSync(new URL('record-template.json', DIR), 'utf8'));
  assert.deepEqual(validate(tpl).errors, []);
  assert.equal(tpl.kind, 'synthetic', 'the template is a dry run so it can never be mistaken for evidence');
  const dry = JSON.parse(readFileSync(new URL('dry-run-synthetic.json', DIR), 'utf8'));
  const out = score(dry);
  assert.equal(out.status, 'dry-run');
  const hand = JSON.parse(readFileSync(new URL('dry-run-hand-scored.json', DIR), 'utf8'));
  // The hand-scored sheet was filled in from the protocol's rules before the scorer ran.
  assert.equal(out.wouldBe, hand.verdict);
  for (const p of hand.participants) {
    const got = out.participants.find((x) => x.slot === p.slot);
    assert.deepEqual({ slot: got.slot, complete: got.complete, price: got.price, noSpend: got.noSpend }, p, `hand score for ${p.slot}`);
  }
  for (const [k, v] of Object.entries(hand.criteria)) assert.equal(out.criteria[k].result, v, `criterion ${k}`);
});

test('CLI validates and scores a file', () => {
  const file = new URL('dry-run-synthetic.json', DIR).pathname;
  const script = new URL('score.mjs', import.meta.url).pathname;
  assert.match(execFileSync('node', [script, 'validate', file], { encoding: 'utf8' }), /VALID/);
  const out = JSON.parse(execFileSync('node', [script, 'score', file], { encoding: 'utf8' }));
  assert.equal(out.status, 'dry-run');
});
