// SCENO-INT-30 (#610): sealed scores to role evaluations to scorecards.
// The runs are synthetic: no model produced them and nothing here measures one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA, ScoreRefused, digest } from './sealed-eval.mjs';
import { DEFAULT_POLICY, EVALUATIONS_SCHEMA, TASK_CLASSES, TASK_SCHEMA, route, validateEvaluations } from './specialists.mjs';
import { BINDING_SCHEMA, INTERVENTIONS_SCHEMA, NOT_ASSESSED, evaluationsFromSealed, scorecard } from './scorecards.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const load = (p) => JSON.parse(readFileSync(here(`./fixtures/${p}`), 'utf8'));
const roles = () => load('specialists/roles.json');
const BASE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const refused = (fn, pattern) => assert.throws(fn, (e) => e instanceof ScoreRefused && e.problems.some((p) => pattern.test(p)), String(pattern));

/** A sealed run with `n` tasks per class; the first `wrong[class]` of each are answered wrongly. */
function sealed({ roleId = 'audio', n = 50, classes = ['routine'], wrong = {}, helped = 0, generation = null } = {}) {
  const ids = classes.flatMap((c) => Array.from({ length: n }, (_, i) => ({ id: `${c}-${i}`, c, i })));
  const suite = { schema: SCHEMA, kind: 'suite', id: 'synthetic', startSha: BASE, tasks: ids.map(({ id }) => ({ id, prompt: `Question ${id}`, oracle: 'exact' })) };
  const answer = (id) => `hidden answer for ${id}.`;
  const oracle = { schema: SCHEMA, kind: 'oracle', suiteDigest: digest(suite), canary: `SCENO-CANARY-${'a'.repeat(32)}`, answers: Object.fromEntries(ids.map(({ id }) => [id, answer(id)])) };
  const pins = { startSha: BASE, model: { id: 'synthetic', digest: 'b'.repeat(64), generation }, runtime: { name: 'synthetic', version: '1' }, seed: 1, budgets: { maxOutputTokens: 100, maxWallMs: 1000, maxToolCalls: 0 } };
  const plan = { schema: SCHEMA, kind: 'plan', suiteDigest: digest(suite), ...pins, arms: ['baseline'] };
  const run = {
    schema: SCHEMA, kind: 'run', planDigest: digest(plan), arm: 'baseline', producedBy: 'runner-1', ...pins, corpusDigest: null,
    results: ids.map(({ id, c, i }) => ({ taskId: id, output: i < (wrong[c] ?? 0) ? 'wrong' : answer(id), usage: { outputTokens: 5, wallMs: 5, toolCalls: 0 } })),
  };
  const x = {
    suite, oracle, plan, run, scorer: 'scorer-1',
    binding: { schema: BINDING_SCHEMA, suiteDigest: digest(suite), roleId, roleVersion: 1, classes: Object.fromEntries(ids.map(({ id, c }) => [id, c])) },
  };
  return rebind(x, Object.fromEntries(ids.map(({ id, i }) => [id, i < helped ? 2 : 0])));
}
/** Interventions name the run by digest, so a changed run needs them rewritten. */
const rebind = (x, counts = x.interventions.counts) => ({ ...x, interventions: { schema: INTERVENTIONS_SCHEMA, runDigest: digest(x.run), recordedBy: 'owner-1', counts } });
const doc = (...results) => ({ schema: EVALUATIONS_SCHEMA, results });
const task = { schema: TASK_SCHEMA, id: 't', baseSha: BASE, taskClass: 'routine', paths: ['shared/sound/portal.ts'], domains: [], actions: ['propose_patch'] };

test('a sealed run becomes one record per class, with its pins, and routing accepts it', () => {
  const x = sealed({ classes: ['routine', 'numerical'], wrong: { routine: 5, numerical: 8 }, helped: 3 });
  const [routine, numerical, ...rest] = evaluationsFromSealed(x);
  assert.equal(rest.length, 0);
  assert.deepEqual(routine, {
    roleId: 'audio', roleVersion: 1, taskClass: 'routine', suiteId: 'synthetic', suiteDigest: digest(x.suite), planDigest: digest(x.plan), runDigest: digest(x.run), oracleDigest: digest(x.oracle),
    startingSha: BASE, model: x.plan.model, runtime: x.plan.runtime, seed: 1, budget: x.plan.budgets,
    trials: 50, passes: 45, interventions: 3, producedBy: 'runner-1', scorerId: 'scorer-1', contamination: 'clean',
  });
  assert.deepEqual([numerical.taskClass, numerical.passes, numerical.trials], ['numerical', 42, 50]);
  assert.deepEqual(validateEvaluations(doc(routine, numerical)), []);
  assert.equal(route(task, roles(), doc(routine, numerical)).roleId, 'audio');
  assert.equal(route({ ...task, taskClass: 'numerical' }, roles(), doc(routine, numerical)).reasons[0].code, 'below-class-bar');
});

test('missing and over-budget tasks count against the role', () => {
  const x = sealed();
  x.run.results.pop();
  x.run.results[0].usage.outputTokens = 101;
  const [e] = evaluationsFromSealed(rebind(x));
  assert.deepEqual([e.passes, e.trials], [48, 50]);
});

test('leaks, the canary, stray results and unsearchable answers are never recorded as clean', () => {
  const edits = {
    leak: (x) => { x.suite.tasks[0].prompt = x.oracle.answers['routine-1']; },
    // A leaked task with no answer scores as missing, so only the leak itself shows it.
    leakUnanswered: (x) => { x.suite.tasks[0].prompt = x.oracle.answers['routine-1']; x.run.results.splice(1, 1); },
    canary: (x) => { x.run.results[0].output = x.oracle.canary; },
    stray: (x) => { x.run.results.push({ ...x.run.results[0], taskId: 'elsewhere' }); },
    short: (x) => { x.oracle.answers['routine-0'] = 'short'; },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const x = sealed();
    edit(x);
    // Reseal everything downstream of the edit, so only contamination can object.
    x.plan.suiteDigest = x.oracle.suiteDigest = x.binding.suiteDigest = digest(x.suite);
    x.run.planDigest = digest(x.plan);
    const [e] = evaluationsFromSealed(rebind(x));
    assert.equal(e.contamination, 'suspected', name);
    assert.equal(route(task, roles(), doc(e)).reasons[0].code, 'contaminated', name);
  }
});

test('refused: self-scoring, self-recorded interventions, and documents for another run or suite', () => {
  const x = sealed();
  const go = (over) => () => evaluationsFromSealed({ ...x, ...over });
  refused(go({ scorer: 'runner-1' }), /scoring must be independent/);
  refused(go({ scorer: 'audio' }), /role scored itself/);
  refused(go({ interventions: { ...x.interventions, recordedBy: 'runner-1' } }), /runner recorded its own/);
  refused(go({ interventions: { ...x.interventions, runDigest: 'c'.repeat(64) } }), /different run/);
  refused(go({ interventions: undefined }), /interventions: fields/);
  refused(go({ interventions: { ...x.interventions, counts: { ...x.interventions.counts, 'routine-0': -1 } } }), /bad value for routine-0/);
  refused(go({ binding: { ...x.binding, suiteDigest: 'c'.repeat(64) } }), /different suite/);
  refused(go({ binding: { ...x.binding, extra: 1 } }), /binding: fields/);
  refused(go({ binding: { ...x.binding, classes: { ...x.binding.classes, 'routine-0': 'easy' } } }), /bad value for routine-0/);
  // Leaving out a failed task, or an intervention, is refused rather than ignored.
  const { 'routine-0': gone, ...classes } = x.binding.classes;
  refused(go({ binding: { ...x.binding, classes } }), /binding: nothing for routine-0/);
  const { 'routine-0': unsaid, ...counts } = x.interventions.counts;
  refused(go({ interventions: { ...x.interventions, counts } }), /interventions: nothing for routine-0/);
  refused(go({ run: { ...x.run, budgets: { ...x.run.budgets, maxToolCalls: 9 } } }), /budgets differs from the plan/);
});

const full = (over = {}) => doc(...roles().roles.flatMap((r) => evaluationsFromSealed(sealed({ roleId: r.id, n: 20, classes: TASK_CLASSES, generation: 'gen-1', helped: 1, ...over }))));
const limited = { ...DEFAULT_POLICY, maxInterventionRate: 0.1 };
const reasonsOf = (card, roleId, taskClass) => card.roles.find((r) => r.roleId === roleId).classes.find((c) => c.taskClass === taskClass).reasons.map((r) => r.code);

test('scorecard: thresholds are met only by complete evidence, and it never claims qualification', () => {
  const card = scorecard(roles(), full(), limited);
  assert.equal(card.l3ThresholdsMet, true);
  assert.deepEqual(card.notAssessed, [...NOT_ASSESSED]);
  assert.equal(JSON.stringify(card).includes('"qualified"'), false);
  assert.deepEqual(scorecard(roles(), full(), limited), card, 'deterministic');
  // One role missing one class is enough to fail that role and the card.
  const e = full();
  e.results = e.results.filter((r) => !(r.roleId === 'cad' && r.taskClass === 'provenance'));
  const partial = scorecard(roles(), e, limited);
  assert.equal(partial.l3ThresholdsMet, false);
  assert.deepEqual(partial.roles.filter((r) => !r.l3ThresholdsMet).map((r) => r.roleId), ['cad']);
  assert.deepEqual(reasonsOf(partial, 'cad', 'provenance'), ['unmeasured-class']);
});

test('scorecard: an unset limit, an unadmitted model, a mixed budget and too much help each block L3', () => {
  const unset = scorecard(roles(), full());
  assert.equal(unset.l3ThresholdsMet, false);
  assert.deepEqual(reasonsOf(unset, 'audio', 'routine'), ['intervention-limit-unset']);
  assert.deepEqual(reasonsOf(scorecard(roles(), full({ generation: null }), limited), 'audio', 'routine'), ['model-not-admitted']);
  assert.deepEqual(reasonsOf(scorecard(roles(), full({ helped: 3 }), limited), 'audio', 'routine'), ['too-many-interventions']);
  const e = full();
  e.results.find((r) => r.roleId === 'audio' && r.taskClass === 'ci').budget.maxWallMs = 9;
  const mixed = scorecard(roles(), e, limited);
  assert.deepEqual(reasonsOf(mixed, 'gpu', 'ci'), ['budget-mismatch']);
  assert.deepEqual(reasonsOf(mixed, 'gpu', 'routine'), []);
  refused(() => scorecard(roles(), doc(null), limited), /not-object/);
});

test('scorecard: the repository fixtures meet nothing at L3', () => {
  const card = scorecard(roles(), load('specialists/evaluations.json'));
  assert.equal(card.roles.some((r) => r.l3ThresholdsMet), false);
});

test('CLI: records #609\'s own three-task fixture as suspected, and exits 1 for an unmet card and 2 for bad input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scorecards-'));
  try {
    const write = (name, v) => { writeFileSync(join(dir, name), JSON.stringify(v)); return join(dir, name); };
    const f = (n) => here(`./fixtures/sealed-eval/${n}.json`);
    const suite = load('sealed-eval/suite.json');
    const each = (v) => Object.fromEntries(suite.tasks.map((t) => [t.id, v]));
    const cli = (...a) => spawnSync(process.execPath, [here('./scorecards.mjs'), ...a], { encoding: 'utf8' });
    const out = cli('record', '--suite', f('suite'), '--oracle', f('oracle'), '--plan', f('plan'), '--run', f('run-baseline'), '--scorer', 'scorer-1',
      '--binding', write('b.json', { schema: BINDING_SCHEMA, suiteDigest: digest(suite), roleId: 'audio', roleVersion: 1, classes: each('routine') }),
      '--interventions', write('i.json', { schema: INTERVENTIONS_SCHEMA, runDigest: digest(load('sealed-eval/run-baseline.json')), recordedBy: 'owner-1', counts: each(0) }));
    assert.equal(out.status, 0, out.stderr);
    // 2 of 3, and t3's nine-character answer cannot be searched for leaks.
    const [e] = JSON.parse(out.stdout).results;
    assert.deepEqual([e.passes, e.trials, e.contamination], [2, 3, 'suspected']);
    const card = cli('card', '--roles', here('./fixtures/specialists/roles.json'), '--evaluations', write('e.json', JSON.parse(out.stdout)));
    assert.equal(card.status, 1);
    assert.equal(JSON.parse(card.stdout).l3ThresholdsMet, false);
    assert.equal(cli('card', '--roles', join(dir, 'missing.json')).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
