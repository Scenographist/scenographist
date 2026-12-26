// SCENO-INT-29 (#609) sealed local model evaluation: deterministic fixtures.
// Expected verdicts below are written by hand from the fixture texts, not computed by the module.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ScoreRefused, canonical, compare, contamination, digest, score, validateOracle, validatePlan, validateRun, validateSuite } from './sealed-eval.mjs';

const dir = fileURLToPath(new URL('./fixtures/sealed-eval/', import.meta.url));
const load = (name) => JSON.parse(readFileSync(dir + name, 'utf8'));
const f = () => ({
  suite: load('suite.json'), oracle: load('oracle.json'), plan: load('plan.json'), clean: load('corpus-clean.json'), leaky: load('corpus-leaky.json'),
  baseline: load('run-baseline.json'), retrieval: load('run-retrieval.json'), tools: load('run-tools.json'),
});
const verdicts = (receipt) => receipt.tasks.map((t) => `${t.taskId}:${t.verdict}`);
const refused = (fn, pattern) => assert.throws(fn, (e) => e instanceof ScoreRefused && e.problems.some((p) => pattern.test(p)), `expected refusal matching ${pattern}`);

test('fixture documents are valid and their digests are pinned', () => {
  const x = f();
  assert.deepEqual([...validateSuite(x.suite), ...validateOracle(x.oracle, x.suite), ...validatePlan(x.plan), ...validateRun(x.baseline, x.plan)], []);
  assert.equal(digest(x.suite), '355e48ce58a25b945781ef9d01364803d7fce0a3c227a7ac4f60b782a763fa86');
  assert.equal(digest(x.plan), 'a876d9cd20398d142a951a5afa69bee9b63b8e96bbf0ace7ae4fd42d0aa5c2dc');
  assert.equal(x.plan.startSha, '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce');
});

test('the public suite carries no hidden answers; an answers field is refused', () => {
  const x = f();
  assert.equal(canonical(x.suite).includes('answers'), false);
  assert.match(validateSuite({ ...x.suite, answers: x.oracle.answers }).join(), /not exactly the suite\/v1 fields/);
  assert.match(validateSuite({ ...x.suite, tasks: [{ ...x.suite.tasks[0], answer: 'shared/playback/ticks.ts' }] }).join(), /task 1/);
});

test('baseline, retrieval and tools are scored independently with the expected verdicts', () => {
  const x = f();
  const b = score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.baseline, scorer: 'scorer-independent-1' });
  const r = score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.retrieval, scorer: 'scorer-independent-1', corpus: x.clean });
  const t = score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.tools, scorer: 'scorer-independent-1' });
  // Baseline names one of two paths for t2; retrieval differs only in case, whitespace and order; tools uses 5 calls on t3 against a budget of 4.
  assert.deepEqual(verdicts(b), ['t1:pass', 't2:fail', 't3:pass']);
  assert.deepEqual(verdicts(r), ['t1:pass', 't2:pass', 't3:pass']);
  assert.deepEqual(verdicts(t), ['t1:pass', 't2:pass', 't3:budget-exceeded']);
  assert.deepEqual([b.producedBy, b.scoredBy], ['runner-local-1', 'scorer-independent-1']);
  assert.deepEqual(compare(x.plan, [b, r, t]), [
    { arm: 'baseline', passed: 2, total: 3, rate: '2/3', deltaVsBaseline: null, contaminated: 0, budgetExceeded: 0, missing: 0 },
    { arm: 'retrieval', passed: 3, total: 3, rate: '3/3', deltaVsBaseline: 1, contaminated: 0, budgetExceeded: 0, missing: 0 },
    { arm: 'tools', passed: 2, total: 3, rate: '2/3', deltaVsBaseline: 0, contaminated: 0, budgetExceeded: 1, missing: 0 },
  ]);
  // A 9-character answer cannot be searched for leaks reliably; it is reported, not silently passed.
  assert.deepEqual(b.contamination, { leaks: [], canary: [], unchecked: ['t3'] });
});

test('scoring is deterministic: the same inputs give the same receipt bytes', () => {
  const x = f();
  const once = () => canonical(score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.retrieval, scorer: 'scorer-independent-1', corpus: x.clean }));
  assert.equal(once(), once());
});

test('a runner cannot score its own run', () => {
  const x = f();
  refused(() => score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.baseline, scorer: 'runner-local-1' }), /produced this run; scoring must be independent/);
});

test('a run that changes any pinned value is refused, not compared', () => {
  const x = f();
  const s = (run) => () => score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run, scorer: 'scorer-independent-1' });
  refused(s({ ...x.baseline, seed: 43 }), /seed differs from the plan/);
  refused(s({ ...x.baseline, startSha: 'a'.repeat(40) }), /startSha differs from the plan/);
  refused(s({ ...x.baseline, budgets: { ...x.plan.budgets, maxToolCalls: 99 } }), /budgets differs from the plan/);
  refused(s({ ...x.baseline, model: { ...x.plan.model, digest: 'b'.repeat(64) } }), /model differs from the plan/);
  refused(s({ ...x.baseline, runtime: { name: 'fixture-runtime', version: '2' } }), /runtime differs from the plan/);
  refused(s({ ...x.baseline, planDigest: 'c'.repeat(64) }), /different plan/);
  // The baseline arm has no tools.
  refused(s({ ...x.baseline, results: [{ ...x.baseline.results[0], usage: { outputTokens: 9, wallMs: 1200, toolCalls: 1 } }] }), /used tools in the baseline arm/);
});

test('a retrieval run must present the exact corpus it read', () => {
  const x = f();
  const s = (corpus) => () => score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.retrieval, scorer: 'scorer-independent-1', corpus });
  refused(s(null), /corpus it read is required/);
  refused(s(x.leaky), /corpus digest does not match/);
});

test('an answer in the retrieval corpus contaminates that task', () => {
  const x = f();
  const run = { ...x.retrieval, corpusDigest: digest(x.leaky) };
  const receipt = score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run, scorer: 'scorer-independent-1', corpus: x.leaky });
  assert.deepEqual(verdicts(receipt), ['t1:contaminated', 't2:pass', 't3:pass']);
  assert.deepEqual(receipt.contamination.leaks, [{ taskId: 't1', where: 'corpus doc pasted-answer' }]);
});

test('the canary in a model output marks that task contaminated', () => {
  const x = f();
  const results = x.baseline.results.map((r) => (r.taskId === 't2' ? { ...r, output: `${r.output}\n${x.oracle.canary}` } : r));
  const receipt = score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: { ...x.baseline, results }, scorer: 'scorer-independent-1' });
  assert.deepEqual(verdicts(receipt), ['t1:pass', 't2:contaminated', 't3:pass']);
});

test('seal-check finds an answer or the canary in the public suite', () => {
  const x = f();
  const leaked = { ...x.suite, tasks: [{ ...x.suite.tasks[0], prompt: 'Hint: SHARED/playback/ticks.ts. Which module defines the tick rate?' }, ...x.suite.tasks.slice(1)] };
  assert.deepEqual(contamination(leaked, x.oracle).leaks, [{ taskId: 't1', where: 'suite task t1' }]);
  const canaried = { ...x.suite, tasks: [{ ...x.suite.tasks[1], prompt: `${x.suite.tasks[1].prompt} ${x.oracle.canary}` }] };
  assert.deepEqual(contamination(canaried, { ...x.oracle, answers: { t2: x.oracle.answers.t2 } }).canary, ['suite task t2']);
});

test('an oracle sealed to an earlier suite, or incomplete, is refused', () => {
  const x = f();
  const edited = { ...x.suite, tasks: x.suite.tasks.map((t) => (t.id === 't1' ? { ...t, prompt: `${t.prompt} ` } : t)) };
  assert.match(validateOracle(x.oracle, edited).join(), /sealed to a different suite/);
  assert.match(validateOracle({ ...x.oracle, answers: { t1: 'x', t2: ['a'] } }, x.suite).join(), /no answer for t3/);
  assert.match(validateOracle({ ...x.oracle, answers: { ...x.oracle.answers, t2: ['a', 'A'] } }, x.suite).join(), /distinct answer strings/);
  assert.match(validateOracle({ ...x.oracle, canary: 'canary' }, x.suite).join(), /canary/);
});

test('plan negatives: short SHA, weights without a digest, bad seed, unknown arm', () => {
  const x = f();
  assert.match(validatePlan({ ...x.plan, startSha: '9f0cde6' }).join(), /full 40-hex commit/);
  assert.match(validatePlan({ ...x.plan, model: { id: 'm', digest: 'none', generation: null } }).join(), /SHA-256 weights digest/);
  assert.match(validatePlan({ ...x.plan, seed: -1 }).join(), /32-bit unsigned/);
  assert.match(validatePlan({ ...x.plan, arms: ['baseline', 'web'] }).join(), /arms/);
  assert.match(validatePlan({ ...x.plan, budgets: { maxOutputTokens: 0, maxWallMs: 1, maxToolCalls: 0 } }).join(), /budgets/);
});

test('compare refuses mixed plans or a repeated arm', () => {
  const x = f();
  const b = score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.baseline, scorer: 'scorer-independent-1' });
  refused(() => compare(x.plan, [b, b]), /scored twice/);
  refused(() => compare({ ...x.plan, seed: 7 }, [b]), /different plan/);
  refused(() => compare(x.plan, [{ ...b, passed: b.passed + 1 }]), /does not add up/);
  refused(() => compare(x.plan, [{ ...b, total: b.total + 1 }]), /does not add up/);
  refused(() => compare(x.plan, [{ ...b, scoredBy: b.producedBy.toUpperCase() }]), /its own runner/);
});

test('an answer in a document id is a leak, a blank answer is none, and capitals do not make another scorer', () => {
  const x = f();
  const [task] = x.suite.tasks;
  const oracle = { ...x.oracle, answers: { ...x.oracle.answers, [task.id]: 'birch-plywood-18mm' } };
  const corpus = { schema: x.suite.schema, kind: 'corpus', docs: [{ id: 'Birch-plywood-18mm', text: 'Stock.' }] };
  assert.deepEqual(contamination(x.suite, oracle, corpus).leaks, [{ taskId: task.id, where: 'corpus id Birch-plywood-18mm' }]);
  assert.deepEqual(contamination({ ...x.suite, id: 'Birch-plywood-18mm', tasks: [{ ...task, id: 'birch-plywood-18mm' }] }, { ...oracle, answers: { t: 'birch-plywood-18mm' } }).leaks.map((leak) => leak.where), ['suite id', 'task id birch-plywood-18mm']);
  for (const t of x.suite.tasks) assert.equal(validateOracle({ ...x.oracle, answers: { ...x.oracle.answers, [t.id]: t.oracle === 'set' ? ['a', '  '] : '  ' } }, x.suite).length, 1, t.oracle);
  refused(() => score({ suite: x.suite, oracle: x.oracle, plan: x.plan, run: x.baseline, scorer: x.baseline.producedBy.toUpperCase() }), /independent/);
});

test('CLI exit codes: clean 0, contaminated or refused 1, unusable 2', () => {
  const cli = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('./sealed-eval.mjs', import.meta.url)), ...a], { encoding: 'utf8' }).status;
  assert.equal(cli('seal-check', '--suite', dir + 'suite.json', '--oracle', dir + 'oracle.json', '--corpus', dir + 'corpus-clean.json'), 0);
  assert.equal(cli('seal-check', '--suite', dir + 'suite.json', '--oracle', dir + 'oracle.json', '--corpus', dir + 'corpus-leaky.json'), 1);
  assert.equal(cli('score', '--suite', dir + 'suite.json', '--plan', dir + 'plan.json', '--run', dir + 'run-baseline.json', '--oracle', dir + 'oracle.json', '--scorer', 'scorer-independent-1'), 0);
  assert.equal(cli('score', '--suite', dir + 'suite.json', '--plan', dir + 'plan.json', '--run', dir + 'run-baseline.json', '--oracle', dir + 'oracle.json', '--scorer', 'runner-local-1'), 1);
  assert.equal(cli('seal-check', '--suite', dir + 'missing.json', '--oracle', dir + 'oracle.json'), 2);
  assert.equal(cli('nonsense'), 2);
});
