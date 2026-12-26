// Research gap discovery and curriculum progression (SCENO-INT-37, #617).
//
//   validateCurriculum  a closed curriculum: capabilities with levels and
//                       prerequisites, no unknown prerequisite, no cycle.
//   discoverGaps        measures each capability level on fresh tasks for an
//                       approved generation. Too few fresh tasks means
//                       "unmeasured", never "gap". A pass rate that so few tasks
//                       could give by luck is "unconfirmed". A gap whose prerequisite is
//                       not mastered is blocked by it.
//   routeResearch       turns each finding into one targeted request: research
//                       from approved sources for an open gap, new fresh tasks
//                       for an unmeasured level, or wait for a prerequisite.
//   progress            moves a learner state one level at a time: up only
//                       when the next level is mastered and its prerequisites
//                       are held; down when the held level regresses. Lists the
//                       capabilities suspended because a prerequisite was lost.
//   compareGenerations  compares two approved knowledge generations on the
//                       same fresh tasks, refusing an unapproved generation or
//                       a task set either side has seen.
//
// "Learner" here is a knowledge generation (SCENO-INT-32, #612), not a model:
// nothing trains, downloads or calls a model, and nothing touches the network.
// Requests are plans for people and approved agents to act on. Deterministic:
// no clock, no randomness, no I/O; inputs are never mutated.
import { freshTasks } from './memory.mjs';
import { wilsonLower } from './specialists.mjs';

export const SCHEMAS = {
  curriculum: 'sceno.intelligence.curriculum/v1',
  gaps: 'sceno.intelligence.gap-report/v1',
  request: 'sceno.intelligence.research-request/v0',
  comparison: 'sceno.intelligence.generation-comparison/v0',
};

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_LEVEL = 5;
const MAX_NEEDED = 10_000;
const problem = (code, message) => ({ code, message });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round6 = (x) => Math.round(x * 1e6) / 1e6;

function closed(obj, keys, where, out) {
  if (!isObject(obj)) return out.push(problem('not-object', `${where} is not an object`)) && false;
  for (const k of Object.keys(obj)) if (!keys.includes(k)) out.push(problem('unknown-field', `${where}.${k} is not part of the contract`));
  for (const k of keys) if (!(k in obj)) out.push(problem('missing-field', `${where}.${k} is missing`));
  return true;
}

/** Reasons a curriculum is not a closed, acyclic curriculum/v1. Empty when valid. */
export function validateCurriculum(c) {
  const out = [];
  if (!closed(c, ['schema', 'capabilities', 'mastery', 'approvedSources'], 'curriculum', out)) return out;
  if (c.schema !== SCHEMAS.curriculum) out.push(problem('schema', `curriculum.schema must be ${SCHEMAS.curriculum}`));
  if (closed(c.mastery, ['threshold', 'minTasks', 'minLowerBound'], 'curriculum.mastery', out)) {
    if (!(c.mastery.threshold > 0 && c.mastery.threshold <= 1)) out.push(problem('threshold', 'mastery.threshold must be in (0, 1]'));
    if (!(Number.isInteger(c.mastery.minTasks) && c.mastery.minTasks >= 1)) out.push(problem('min-tasks', 'mastery.minTasks must be a positive integer'));
    // Never 0: a curriculum says how sure it must be, and a missing bar is not no bar.
    if (!(c.mastery.minLowerBound > 0 && c.mastery.minLowerBound < c.mastery.threshold)) out.push(problem('lower-bound', 'mastery.minLowerBound must be above 0 and below the threshold'));
  }
  if (!Array.isArray(c.approvedSources) || !c.approvedSources.every((s) => ID.test(s)))
    out.push(problem('sources', 'approvedSources must be plain ids'));
  if (!Array.isArray(c.capabilities)) return [...out, problem('capabilities', 'capabilities must be a list')];
  const ids = c.capabilities.map((x) => x?.id);
  if (new Set(ids).size !== ids.length) out.push(problem('duplicate', 'a capability id appears twice'));
  const levels = new Map(c.capabilities.map((x) => [x?.id, x?.levels]));
  c.capabilities.forEach((cap, i) => {
    if (!closed(cap, ['id', 'levels', 'requires'], `capabilities[${i}]`, out)) return;
    if (!ID.test(cap.id ?? '')) out.push(problem('id', `capabilities[${i}].id is not a plain id`));
    if (!(Number.isInteger(cap.levels) && cap.levels >= 1 && cap.levels <= MAX_LEVEL)) out.push(problem('levels', `${cap.id}: levels must be 1-${MAX_LEVEL}`));
    for (const r of Array.isArray(cap.requires) ? cap.requires : []) {
      if (!closed(r, ['capability', 'level'], `${cap.id}.requires`, out)) continue;
      if (!levels.has(r.capability)) out.push(problem('unknown-prerequisite', `${cap.id} requires unknown ${r.capability}`));
      else if (!(Number.isInteger(r.level) && r.level >= 1 && r.level <= levels.get(r.capability)))
        out.push(problem('prerequisite-level', `${cap.id} requires ${r.capability} at a level it does not have`));
    }
  });
  // Cycle check over capability prerequisites.
  const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') return out.push(problem('cycle', `prerequisite cycle: ${[...path, id].join(' -> ')}`));
    state.set(id, 'open');
    for (const r of c.capabilities.find((x) => x.id === id)?.requires ?? []) if (levels.has(r.capability)) visit(r.capability, [...path, id]);
    state.set(id, 'done');
  };
  for (const id of ids) if (levels.has(id)) visit(id, []);
  return out;
}

const capabilityOf = (curriculum, id) => curriculum.capabilities.find((c) => c.id === id);

/**
 * Measures every capability level on fresh tasks for one approved generation.
 * Each row: { capability, level, tasks, passed, passRate, lowerBound, status,
 * failing, missing, blockedBy }. status is mastered, unconfirmed, gap or unmeasured.
 * lowerBound is the Wilson 95% lower bound of the pass rate, as routing uses.
 */
export function discoverGaps({ curriculum, generation, approved, entries, tasks, results }) {
  const problems = validateCurriculum(curriculum);
  if (problems.length) return { schema: SCHEMAS.gaps, problems, rows: [] };
  if (!approved.includes(generation.digest)) return { schema: SCHEMAS.gaps, problems: [problem('not-approved', 'the generation is not approved')], rows: [] };
  const { fresh, excluded } = freshTasks([generation], entries, tasks);
  const byKey = new Map(results.filter((r) => r.generation === generation.digest).map((r) => [r.task, r]));
  const unknown = [];
  const cells = new Map();
  for (const t of fresh) {
    const cap = capabilityOf(curriculum, t.capability);
    if (!cap || !(Number.isInteger(t.level) && t.level >= 1 && t.level <= cap.levels)) {
      unknown.push(t.id);
      continue;
    }
    const r = byKey.get(t.id);
    const key = `${t.capability}@${t.level}`;
    const cell = cells.get(key) ?? { tasks: 0, passed: 0, failing: [], missing: [] };
    if (!r) cell.missing.push(t.id);
    else {
      cell.tasks++;
      if (r.passed) cell.passed++;
      else cell.failing.push(t.id);
    }
    cells.set(key, cell);
  }
  const { threshold, minTasks, minLowerBound } = curriculum.mastery;
  const rows = [];
  for (const cap of [...curriculum.capabilities].sort((a, b) => a.id.localeCompare(b.id)))
    for (let level = 1; level <= cap.levels; level++) {
      const cell = cells.get(`${cap.id}@${level}`) ?? { tasks: 0, passed: 0, failing: [], missing: [] };
      const passRate = cell.tasks ? round6(cell.passed / cell.tasks) : null;
      const lowerBound = wilsonLower(cell.passed, cell.tasks);
      // A result that is left out could be a failure, so it never helps. It hides no gap either: that stands if even
      // a pass on every missing task would leave the rate too low.
      const best = (cell.passed + cell.missing.length) / (cell.tasks + cell.missing.length);
      const status = cell.tasks < minTasks ? 'unmeasured' : best < threshold ? 'gap' : cell.missing.length ? 'unmeasured' : lowerBound < minLowerBound ? 'unconfirmed' : 'mastered';
      rows.push({ capability: cap.id, level, tasks: cell.tasks, passed: cell.passed, passRate, lowerBound: cell.tasks ? round6(lowerBound) : null, status, failing: cell.failing.sort(), missing: cell.missing.sort(), blockedBy: [] });
    }
  const statusOf = (id, level) => rows.find((r) => r.capability === id && r.level === level)?.status;
  for (const row of rows) {
    const cap = capabilityOf(curriculum, row.capability);
    // A level needs the level below it and the capability's prerequisites.
    const needs = [...(row.level > 1 ? [{ capability: row.capability, level: row.level - 1 }] : []), ...cap.requires];
    row.blockedBy = needs.filter((n) => statusOf(n.capability, n.level) !== 'mastered').map((n) => `${n.capability}@${n.level}`);
  }
  const missing = rows.flatMap((row) => row.missing);
  if (unknown.length) problems.push(problem('unknown-capability', `tasks outside the curriculum: ${unknown.join(', ')}`));
  if (missing.length) problems.push(problem('missing-results', `no result for ${missing.join(', ')}`));
  return { schema: SCHEMAS.gaps, generation: generation.digest, problems, rows, excluded };
}

/**
 * One request per finding that needs action, foundations first:
 *   research    an open gap (no blocker): find why fresh tasks fail, from
 *               approved sources only, citing the failing tasks.
 *   fresh-tasks an unmeasured or unconfirmed, unblocked level: author fresh
 *               tasks. `needed` is the least that could settle it, if every
 *               one of them passes, or null when no number would. 0 when
 *               results are missing: get those first.
 *   wait        any level not mastered and blocked by a prerequisite.
 * Mastered levels produce nothing.
 */
export function routeResearch(report, curriculum) {
  const { threshold } = curriculum.mastery;
  const requests = [];
  for (const row of report.rows) {
    if (row.status === 'mastered') continue;
    const target = { capability: row.capability, level: row.level };
    if (row.blockedBy.length) requests.push({ schema: SCHEMAS.request, kind: 'wait', ...target, blockedBy: row.blockedBy });
    else if (row.status === 'gap')
      requests.push({
        schema: SCHEMAS.request,
        kind: 'research',
        ...target,
        deficit: round6(threshold - row.passRate),
        question: `Why do fresh ${row.capability} level ${row.level} tasks fail (${row.passed}/${row.tasks} passed)?`,
        evidence: row.failing,
        allowedSources: [...curriculum.approvedSources].sort(),
      });
    else requests.push({ schema: SCHEMAS.request, kind: 'fresh-tasks', ...target, needed: row.missing?.length ? 0 : tasksNeeded(row, curriculum.mastery) });
  }
  const order = { research: 0, 'fresh-tasks': 1, wait: 2 };
  return requests.sort(
    (a, b) => order[a.kind] - order[b.kind] || a.level - b.level || (b.deficit ?? 0) - (a.deficit ?? 0) || a.capability.localeCompare(b.capability),
  );
}

/** The fewest further tasks after which a level could be mastered, if all of them pass. Null when no reasonable number would do: with a threshold of 1, one failure is final. */
function tasksNeeded({ tasks, passed }, { threshold, minTasks, minLowerBound }) {
  for (let more = Math.max(1, minTasks - tasks); more <= MAX_NEEDED; more++)
    if ((passed + more) / (tasks + more) >= threshold && wilsonLower(passed + more, tasks + more) >= minLowerBound) return more;
  return null;
}

/**
 * Capabilities whose held level does not count now, because a prerequisite is
 * no longer held or is itself suspended: { capability, held, needs }. The level
 * is kept, since its own tasks still pass, and counts again once the
 * prerequisite is regained.
 */
export function suspended(state, curriculum) {
  const memo = new Map();
  const needsOf = (id) => {
    if (!memo.has(id)) memo.set(id, capabilityOf(curriculum, id).requires.filter((r) => (state[r.capability] ?? 0) < r.level || needsOf(r.capability).length));
    return memo.get(id);
  };
  return curriculum.capabilities.filter((cap) => (state[cap.id] ?? 0) > 0 && needsOf(cap.id).length)
    .map((cap) => ({ capability: cap.id, held: state[cap.id], needs: needsOf(cap.id).map((r) => `${r.capability}@${r.level}`) }))
    .sort((a, b) => a.capability.localeCompare(b.capability));
}

/**
 * Next learner state from a gap report. `state` maps capability to the level
 * held (0 = none). One level per call: up when the next level is mastered and
 * unblocked; down one when the held level is now a gap. Unmeasured and
 * unconfirmed change nothing. `suspended` lists what the new state may not
 * rely on.
 */
export function progress(state, report, curriculum) {
  const next = {};
  const changes = [];
  const without = new Set(suspended(state, curriculum).map(({ capability }) => capability));
  for (const cap of [...curriculum.capabilities].sort((a, b) => a.id.localeCompare(b.id))) {
    const held = state[cap.id] ?? 0;
    const row = (level) => report.rows.find((r) => r.capability === cap.id && r.level === level);
    let level = held;
    if (held > 0 && row(held)?.status === 'gap') {
      level = held - 1;
      changes.push({ capability: cap.id, from: held, to: level, reason: 'regressed' });
    } else if (held < cap.levels) {
      const up = row(held + 1);
      const prereqsHeld = cap.requires.every((r) => (state[r.capability] ?? 0) >= r.level && !without.has(r.capability));
      if (up?.status === 'mastered' && !up.blockedBy.length && prereqsHeld) {
        level = held + 1;
        changes.push({ capability: cap.id, from: held, to: level, reason: 'mastered' });
      }
    }
    next[cap.id] = level;
  }
  return { state: next, changes, suspended: suspended(next, curriculum) };
}

/**
 * Compares two approved generations on the tasks fresh for both, with a
 * result for both on every one. Reports pass-rate change per capability
 * level and the tasks that moved. Makes no promotion decision: that is the
 * longitudinal evaluation of SCENO-INT-32.
 */
export function compareGenerations({ curriculum, a, b, approved, entries, tasks, results }) {
  const problems = validateCurriculum(curriculum);
  for (const g of [a, b]) if (!HEX64.test(g?.digest ?? '') || !approved.includes(g.digest)) problems.push(problem('not-approved', `generation ${String(g?.digest).slice(0, 12)} is not approved`));
  if (a?.digest === b?.digest) problems.push(problem('same-generation', 'compare two different generations'));
  if (problems.length) return { schema: SCHEMAS.comparison, problems };
  const all = freshTasks([a, b], entries, tasks);
  const inCurriculum = (t) => {
    const cap = capabilityOf(curriculum, t.capability);
    return cap && Number.isInteger(t.level) && t.level >= 1 && t.level <= cap.levels;
  };
  const fresh = all.fresh.filter(inCurriculum);
  const excluded = [...all.excluded, ...all.fresh.filter((t) => !inCurriculum(t)).map((t) => ({ task: t.id, reason: 'outside-curriculum' }))];
  const res = new Map(results.map((r) => [`${r.generation}:${r.task}`, r]));
  const incomplete = fresh.filter((t) => !res.has(`${a.digest}:${t.id}`) || !res.has(`${b.digest}:${t.id}`)).map((t) => t.id);
  if (incomplete.length) return { schema: SCHEMAS.comparison, problems: [problem('missing-results', `both generations need a result for ${incomplete.join(', ')}`)] };
  const cells = new Map();
  const improved = [];
  const regressed = [];
  for (const t of fresh) {
    const ra = res.get(`${a.digest}:${t.id}`);
    const rb = res.get(`${b.digest}:${t.id}`);
    const key = `${t.capability}@${t.level}`;
    const cell = cells.get(key) ?? { capability: t.capability, level: t.level, tasks: 0, a: 0, b: 0 };
    cell.tasks++;
    cell.a += ra.passed ? 1 : 0;
    cell.b += rb.passed ? 1 : 0;
    cells.set(key, cell);
    if (!ra.passed && rb.passed) improved.push(t.id);
    if (ra.passed && !rb.passed) regressed.push(t.id);
  }
  const levels = [...cells.values()]
    .sort((x, y) => x.capability.localeCompare(y.capability) || x.level - y.level)
    .map((c) => ({ ...c, a: round6(c.a / c.tasks), b: round6(c.b / c.tasks), delta: round6((c.b - c.a) / c.tasks) }));
  return { schema: SCHEMAS.comparison, problems, a: a.digest, b: b.digest, tasks: fresh.length, excluded, levels, improved, regressed };
}
