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
import { compareGenerations, discoverGaps, progress, routeResearch, validateCurriculum } from './curriculum.mjs';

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
  assert.equal(row(g3, 'openings', 2).status, 'mastered', 'task-door-03 is contaminated for g3 and does not count');
  const r = progress({ 'audio-timing': 0, openings: 1, routes: 1 }, g3, curriculum);
  assert.deepEqual(r.state, { 'audio-timing': 0, openings: 2, routes: 0 });
  assert.deepEqual(r.changes.map((c) => [c.capability, c.reason]), [['openings', 'mastered'], ['routes', 'regressed']]);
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
