// SCENO-INT-37 (#617). Run with `node --test scripts/intelligence/*.test.mjs`.
// Fixtures: fixtures/curriculum/curriculum.json (three capabilities, routes
// requires openings level 1), measurements.json (fresh, contaminated, stale
// and out-of-curriculum tasks with results for generations g2 and g3), and
// invalid.json (malformed curricula). Generations g1..g3 are built from the
// SCENO-INT-32 admission fixtures exactly as memory.test.mjs builds them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { admitRepair, buildGeneration, canonical } from './memory.mjs';
import { compareGenerations, discoverGaps, progress, routeResearch, suspended, validateCurriculum } from './curriculum.mjs';

const load = (path) => JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8'));
const curriculum = load('curriculum/curriculum.json');
const measurements = load('curriculum/measurements.json');
const invalid = load('curriculum/invalid.json').cases;
const admission = load('memory/admission.json').cases;

function world() {
  const entry = (id) => {
    const c = admission.find((x) => x.repair.id === id);
    return admitRepair(c.repair, c.review).entry;
  };
  const [door, route, negRound] = ['rep-door-width', 'rep-route-loop', 'rep-door-width-round'].map(entry);
  const base = 'a'.repeat(40);
  const g1 = buildGeneration({ parent: null, round: 1, baseSha: base, entries: [door] }).generation;
  const g2 = buildGeneration({ parent: g1.digest, round: 2, baseSha: base, entries: [door, route] }).generation;
  const g3 = buildGeneration({ parent: g2.digest, round: 3, baseSha: base, entries: [door, route, negRound] }).generation;
  const g = { g1, g2, g3 };
  const results = Object.entries(measurements.results).flatMap(([label, rows]) =>
    Object.entries(rows).map(([task, passed]) => ({ generation: g[label].digest, task, passed, score: passed ? 1 : 0 })),
  );
  return { g, entries: [door, route, negRound], results, approved: [g1.digest, g2.digest, g3.digest] };
}

const gaps = (label, extra = {}) => {
  const w = world();
  return discoverGaps({ curriculum, generation: w.g[label], approved: w.approved, entries: w.entries, tasks: measurements.tasks, results: w.results, ...extra });
};
const row = (report, capability, level) => report.rows.find((r) => r.capability === capability && r.level === level);

test('curriculum: the fixture is valid', () => {
  assert.deepEqual(validateCurriculum(curriculum), []);
});

for (const c of invalid) {
  test(`curriculum refused: ${c.name}`, () => {
    const codes = validateCurriculum({ ...curriculum, ...c.patch }).map((p) => p.code);
    for (const code of c.codes) assert.ok(codes.includes(code), `expected ${code}, got ${codes}`);
  });
}

test('gaps: measured on fresh tasks only; contaminated, stale and unknown tasks never count', () => {
  const r = gaps('g2');
  assert.deepEqual(r.problems.map((p) => p.code), ['unknown-capability']);
  assert.ok(r.excluded.some((x) => x.task === 'task-route-01' && x.reason === 'contaminated'));
  assert.ok(r.excluded.some((x) => x.task === 'task-old-02' && x.reason === 'not-fresh'));
  assert.deepEqual(
    r.rows.map((x) => [x.capability, x.level, x.status, x.tasks, x.passRate]),
    [
      ['audio-timing', 1, 'unmeasured', 2, 1],
      ['audio-timing', 2, 'unmeasured', 0, null],
      ['openings', 1, 'mastered', 4, 1],
      ['openings', 2, 'gap', 5, 0.6],
      ['openings', 3, 'unmeasured', 1, 1],
      ['routes', 1, 'mastered', 3, 1],
      ['routes', 2, 'gap', 3, 0.333333],
      ['routes', 3, 'unmeasured', 0, null],
    ],
  );
});

test('gaps: too few fresh tasks is unmeasured, never a gap or mastery, even at a perfect pass rate', () => {
  const r = gaps('g2');
  assert.equal(row(r, 'audio-timing', 1).passRate, 1);
  assert.equal(row(r, 'audio-timing', 1).status, 'unmeasured');
  assert.equal(row(r, 'openings', 3).status, 'unmeasured');
});

test('gaps: a level is blocked by the level below and by its prerequisites until they are mastered', () => {
  const r = gaps('g2');
  assert.deepEqual(row(r, 'openings', 3).blockedBy, ['openings@2']);
  assert.deepEqual(row(r, 'routes', 1).blockedBy, []);
  assert.deepEqual(row(r, 'audio-timing', 2).blockedBy, ['audio-timing@1']);
});

test('gaps: an unapproved generation is refused', () => {
  const r = gaps('g2', { approved: [] });
  assert.deepEqual(r.problems.map((p) => p.code), ['not-approved']);
  assert.deepEqual(r.rows, []);
});

test('gaps: a missing result leaves the level unmeasured and is reported', () => {
  const w = world();
  const results = w.results.filter((x) => !(x.generation === w.g.g2.digest && x.task.startsWith('task-path2')));
  const r = discoverGaps({ curriculum, generation: w.g.g2, approved: w.approved, entries: w.entries, tasks: measurements.tasks, results });
  assert.equal(row(r, 'routes', 2).status, 'unmeasured');
  assert.ok(r.problems.some((p) => p.code === 'missing-results'));
});

test('gaps: leaving out the failures never gives mastery, however many passes remain', () => {
  const w = world();
  const failing = row(gaps('g2'), 'openings', 2).failing;
  assert.ok(failing.length);
  const results = w.results.filter((x) => !(x.generation === w.g.g2.digest && failing.includes(x.task)));
  const r = discoverGaps({ curriculum, generation: w.g.g2, approved: w.approved, entries: w.entries, tasks: measurements.tasks, results });
  const cell = row(r, 'openings', 2);
  assert.ok(cell.tasks >= curriculum.mastery.minTasks && cell.passRate === 1, 'the rest looks perfect');
  assert.deepEqual([cell.status, cell.missing], ['unmeasured', failing]);
  assert.equal(progress({ openings: 1, routes: 1 }, r, curriculum).state.openings, 1);
  assert.equal(routeResearch(r, curriculum).find((x) => x.capability === 'openings' && x.level === 2).needed, 0, 'the missing results come first');

  // The other way round: a missing result does not hide a gap that it could not close.
  const all = measurements.tasks.filter((t) => t.id.startsWith('task-path2')).map((t) => t.id);
  const lost = (failed, missing) => row(discoverGaps({ curriculum, generation: w.g.g2, approved: w.approved, entries: w.entries, tasks: [...measurements.tasks, ...Array.from({ length: 3 }, (_, i) => ({ ...measurements.tasks.find((t) => t.id === all[0]), id: `extra-${i}` }))],
    results: [...all, 'extra-0', 'extra-1', 'extra-2'].slice(missing).map((task, i) => ({ generation: w.g.g2.digest, task, passed: i >= failed })) }), 'routes', 2);
  assert.deepEqual([lost(5, 1).status, lost(5, 1).missing.length], ['gap', 1]);
  assert.equal(lost(1, 1).status, 'unmeasured', '5 of 6 would do');
  assert.equal(lost(2, 1).status, 'gap', '4 of 6 would not');
  assert.equal(lost(1, 3).status, 'unmeasured', '2 of 3 is too low, and 5 of 6 would do');
  assert.equal(lost(1, 5).status, 'unmeasured', 'one result is too few for a gap');
});

test('routing: research for open gaps (largest deficit first), fresh tasks for unmeasured, wait for blocked', () => {
  const req = routeResearch(gaps('g2'), curriculum);
  assert.deepEqual(
    req.map((x) => [x.kind, x.capability, x.level]),
    [
      ['research', 'routes', 2],
      ['research', 'openings', 2],
      ['fresh-tasks', 'audio-timing', 1],
      ['wait', 'audio-timing', 2],
      ['wait', 'openings', 3],
      ['wait', 'routes', 3],
    ],
  );
  const routes = req[0];
  assert.equal(routes.deficit, 0.416667);
  assert.deepEqual(routes.evidence, ['task-path2-2', 'task-path2-3']);
  assert.deepEqual(routes.allowedSources, ['opening-schedule-guide', 'route-review-notes'], 'approved sources only');
  assert.equal(req[2].needed, 1);
  assert.deepEqual(req[5].blockedBy, ['routes@2']);
  for (const r of req) assert.doesNotMatch(canonical(r), /https?:|train|weight/i, 'requests are plans, not fetches or training');
});

test('progress: one level at a time, prerequisites judged on the held state', () => {
  const g2 = gaps('g2');
  const first = progress({}, g2, curriculum);
  assert.deepEqual(first.state, { 'audio-timing': 0, openings: 1, routes: 0 }, 'routes waits until openings 1 is held');
  const second = progress(first.state, g2, curriculum);
  assert.deepEqual(second.state, { 'audio-timing': 0, openings: 1, routes: 1 }, 'openings 2 is a gap, so it does not advance');
  assert.deepEqual(progress(second.state, g2, curriculum).changes, [], 'stable once nothing new is mastered');
});

test('progress: a held level that regresses is demoted; a newly mastered level is gained', () => {
  const g3 = gaps('g3');
  assert.equal(row(g3, 'routes', 1).status, 'gap');
  // task-door-03 is contaminated for g3 and does not count. Three of four is over the threshold, but its lower bound is 0.30.
  const second = row(g3, 'openings', 2);
  assert.deepEqual([second.passed, second.tasks, second.lowerBound, second.status], [3, 4, 0.300636, 'unconfirmed']);
  assert.equal(progress({ openings: 1 }, g3, curriculum).state.openings, 1, 'a level is not gained on luck');
  assert.equal(progress({ openings: 2 }, g3, curriculum).state.openings, 2, 'and not lost for being unconfirmed');
  const relaxed = { ...curriculum, mastery: { ...curriculum.mastery, minLowerBound: 0.3 } };
  const r = progress({ 'audio-timing': 0, openings: 1, routes: 1 }, gaps('g3', { curriculum: relaxed }), relaxed);
  assert.deepEqual(r.state, { 'audio-timing': 0, openings: 2, routes: 0 });
  assert.deepEqual(r.changes.map((c) => [c.capability, c.reason]), [['openings', 'mastered'], ['routes', 'regressed']]);
});

test('routing: `needed` is the least that could settle a level', () => {
  const one = (tasks, passed, mastery) => {
    const c = { ...curriculum, mastery };
    const status = tasks < mastery.minTasks ? 'unmeasured' : 'unconfirmed';
    return routeResearch({ rows: [{ capability: 'openings', level: 1, tasks, passed, passRate: passed / tasks, status, failing: [], blockedBy: [] }] }, c)[0];
  };
  const bars = { threshold: 0.75, minTasks: 3, minLowerBound: 0.4 };
  assert.deepEqual([one(4, 3, bars).kind, one(4, 3, bars).needed], ['fresh-tasks', 2], '5 of 6 has a lower bound of 0.44; 4 of 5 has 0.38');
  assert.equal(one(1, 0, bars).needed, 5, 'a failure already seen counts: 4 of 5 is still under the bound');
  assert.equal(one(1, 1, { ...bars, minLowerBound: 0.1 }).needed, 2, 'never fewer than minTasks in all');
  assert.equal(one(1, 0, { threshold: 1, minTasks: 3, minLowerBound: 0.4 }).needed, null, 'one failure is final when every task must pass');
});

test('progress: losing a prerequisite suspends what depends on it, all the way down, and regaining it restores it', () => {
  const cap = (id, requires = []) => ({ id, levels: 2, requires: requires.map((capability) => ({ capability, level: 1 })) });
  const c = { ...curriculum, capabilities: [cap('a'), cap('b', ['a']), cap('c', ['b']), cap('d')] };
  assert.deepEqual(validateCurriculum(c), []);
  const report = (statuses) => ({ rows: c.capabilities.flatMap(({ id }) => [1, 2].map((level) => ({ capability: id, level, status: statuses[`${id}${level}`] ?? 'unmeasured', blockedBy: [] }))) });
  const held = { a: 1, b: 1, c: 1, d: 1 };
  const lost = progress(held, report({ a1: 'gap', b1: 'mastered', c1: 'mastered' }), c);
  assert.deepEqual(lost.state, { a: 0, b: 1, c: 1, d: 1 }, 'the levels of b and c are kept');
  assert.deepEqual(lost.suspended, [{ capability: 'b', held: 1, needs: ['a@1'] }, { capability: 'c', held: 1, needs: ['b@1'] }]);
  const waiting = progress(lost.state, report({ b2: 'mastered', c2: 'mastered', d2: 'mastered' }), c);
  assert.deepEqual(waiting.state, { a: 0, b: 1, c: 1, d: 2 }, 'nothing suspended moves up, and unrelated work does');
  const regained = progress(lost.state, report({ a1: 'mastered' }), c);
  assert.deepEqual([regained.state.a, regained.suspended], [1, []]);
  assert.deepEqual(suspended({}, c), [], 'a level that was never held is not suspended');
});

test('progress: never skips a level even when a higher one is mastered', () => {
  const report = { rows: [1, 2, 3].map((level) => ({ capability: 'openings', level, status: 'mastered', blockedBy: [] })) };
  assert.equal(progress({}, report, curriculum).state.openings, 1);
});

test('comparison: approved generations on the tasks fresh for both, with movers listed', () => {
  const w = world();
  const c = compareGenerations({ curriculum, a: w.g.g2, b: w.g.g3, approved: w.approved, entries: w.entries, tasks: measurements.tasks, results: w.results });
  assert.deepEqual(c.problems, []);
  assert.ok(c.excluded.some((x) => x.task === 'task-door-03' && x.reason === 'contaminated'), 'g3 learned from it');
  assert.ok(c.excluded.some((x) => x.task === 'task-light-01' && x.reason === 'outside-curriculum'));
  assert.equal(c.tasks, 17);
  assert.deepEqual(c.improved, ['task-open2-3', 'task-path2-2', 'task-path2-3']);
  assert.deepEqual(c.regressed, ['task-path1-3']);
  const routes2 = c.levels.find((l) => l.capability === 'routes' && l.level === 2);
  assert.deepEqual([routes2.a, routes2.b, routes2.delta], [0.333333, 1, 0.666667]);
});

test('comparison: refuses unapproved, identical or incompletely measured generations', () => {
  const w = world();
  const args = { curriculum, a: w.g.g2, b: w.g.g3, approved: w.approved, entries: w.entries, tasks: measurements.tasks, results: w.results };
  assert.deepEqual(compareGenerations({ ...args, approved: [w.g.g2.digest] }).problems.map((p) => p.code), ['not-approved']);
  assert.deepEqual(compareGenerations({ ...args, b: w.g.g2 }).problems.map((p) => p.code), ['same-generation']);
  const partial = w.results.filter((r) => !(r.generation === w.g.g3.digest && r.task === 'task-open1-1'));
  assert.deepEqual(compareGenerations({ ...args, results: partial }).problems.map((p) => p.code), ['missing-results']);
});

test('determinism: same inputs give byte-identical reports, inputs unchanged', () => {
  const before = canonical(measurements);
  assert.equal(canonical(gaps('g2')), canonical(gaps('g2')));
  const shuffled = gaps('g2', { tasks: [...measurements.tasks].reverse() });
  assert.equal(canonical(shuffled), canonical(gaps('g2')));
  assert.equal(canonical(measurements), before);
});
