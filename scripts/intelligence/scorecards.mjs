#!/usr/bin/env node
// SCENO-INT-30 (#610): the link from #609's sealed evaluation to routing, and
// the specialist scorecard. Offline: it runs no model and calls no network.
//
//   evaluationsFromSealed  re-scores one sealed run with the hidden oracle and
//                          returns role-evaluation records, one per task class.
//   scorecard              every role against every L3 bar, with reasons.
//
// Two extra documents describe what a sealed run does not:
//   binding        which role version the run measured and each task's class;
//   interventions  how often a person had to step in, per task, written by
//                  someone other than the runner.
//
// A scorecard says whether the measured L3 thresholds are met. It never says a
// role or model is qualified: `notAssessed` lists what it cannot see.
//
// Usage:
//   node scripts/intelligence/scorecards.mjs record --suite s.json --oracle o.json --plan p.json --run r.json --scorer <id> --binding b.json --interventions i.json [--corpus c.json]
//   node scripts/intelligence/scorecards.mjs card --roles roles.json --evaluations e.json
// Exit: 0 recorded, or every role meets the thresholds; 1 refused, or some role does not; 2 unusable input.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ScoreRefused, digest, score } from './sealed-eval.mjs';
import { DEFAULT_POLICY, EVALUATIONS_SCHEMA, TASK_CLASSES, canonical, cite, digest as recordDigest, measure, validateEvaluations, validatePolicy, validateRoles } from './specialists.mjs';

export const BINDING_SCHEMA = 'sceno.intelligence.role-suite/v1';
export const INTERVENTIONS_SCHEMA = 'sceno.intelligence.interventions/v1';
export const SCORECARD_SCHEMA = 'sceno.intelligence.specialist-scorecard/v1';

/** What L3 also needs and these records cannot show. */
export const NOT_ASSESSED = Object.freeze(['l2-qualification', 'commercial-baseline', 'bounded-authority-in-operation', 'independent-approval']);

const ROLE_ID = /^[a-z][a-z0-9-]{0,63}$/;
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const hasExactly = (v, keys) => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

function perTask(map, suite, valid, what) {
  if (!isObject(map)) return [`${what}: not an object`];
  const ids = suite.tasks.map((t) => t.id);
  return [
    ...ids.filter((id) => !Object.hasOwn(map, id)).map((id) => `${what}: nothing for ${id}`),
    ...Object.keys(map).filter((id) => !ids.includes(id)).map((id) => `${what}: unknown task ${id}`),
    ...Object.entries(map).filter(([, v]) => !valid(v)).map(([id]) => `${what}: bad value for ${id}`),
  ];
}

/**
 * Role-evaluation records for one sealed run. Scoring happens here, from the
 * run and the oracle, so a hand-written score is never an input. Throws
 * ScoreRefused, listing every problem, rather than returning a partial result.
 */
export function evaluationsFromSealed({ suite, oracle, plan, run, corpus = null, scorer, binding, interventions }) {
  const receipt = score({ suite, oracle, plan, run, scorer, corpus }); // refuses invalid or self-scored input
  const problems = [];
  if (!hasExactly(binding, ['schema', 'suiteDigest', 'roleId', 'roleVersion', 'classes']) || binding.schema !== BINDING_SCHEMA) problems.push('binding: fields or schema');
  else {
    if (binding.suiteDigest !== digest(suite)) problems.push('binding: made for a different suite');
    if (!ROLE_ID.test(binding.roleId ?? '') || !Number.isSafeInteger(binding.roleVersion) || binding.roleVersion < 1) problems.push('binding: role');
    if (scorer === binding.roleId) problems.push('binding: the role scored itself');
    problems.push(...perTask(binding.classes, suite, (c) => TASK_CLASSES.includes(c), 'binding'));
  }
  if (!hasExactly(interventions, ['schema', 'runDigest', 'recordedBy', 'counts']) || interventions.schema !== INTERVENTIONS_SCHEMA) problems.push('interventions: fields or schema');
  else {
    if (interventions.runDigest !== digest(run)) problems.push('interventions: recorded for a different run');
    if (typeof interventions.recordedBy !== 'string' || !interventions.recordedBy) problems.push('interventions: recordedBy');
    else if (interventions.recordedBy === run.producedBy) problems.push('interventions: the runner recorded its own');
    problems.push(...perTask(interventions.counts, suite, (n) => Number.isSafeInteger(n) && n >= 0, 'interventions'));
  }
  if (problems.length) throw new ScoreRefused(problems);

  // An answer too short to search for leaks is not evidence of a clean run.
  const c = receipt.contamination;
  const clean = !c.leaks.length && !c.canary.length && !c.unchecked.length && !receipt.ignoredResults.length && receipt.tasks.every((t) => t.verdict !== 'contaminated');
  return TASK_CLASSES.flatMap((taskClass) => {
    const tasks = receipt.tasks.filter((t) => binding.classes[t.taskId] === taskClass);
    if (!tasks.length) return [];
    return [{
      roleId: binding.roleId, roleVersion: binding.roleVersion, taskClass,
      suiteId: suite.id, suiteDigest: plan.suiteDigest, planDigest: receipt.planDigest, runDigest: receipt.runDigest, oracleDigest: receipt.oracleDigest,
      startingSha: plan.startSha, model: { ...plan.model }, runtime: { ...plan.runtime }, seed: plan.seed, budget: { ...plan.budgets },
      // Missing and over-budget tasks stay in the total and are not passes.
      trials: tasks.length, passes: tasks.filter((t) => t.verdict === 'pass').length,
      interventions: tasks.filter((t) => interventions.counts[t.taskId] > 0).length,
      producedBy: receipt.producedBy, scorerId: receipt.scoredBy, contamination: clean ? 'clean' : 'suspected',
    }];
  });
}

/** Every role against every class bar. Throws ScoreRefused on invalid input. */
export function scorecard(rolesDoc, evaluations, policy = DEFAULT_POLICY) {
  const bad = [...validateRoles(rolesDoc), ...validateEvaluations(evaluations), ...validatePolicy(policy)];
  if (bad.length) throw new ScoreRefused(bad.map((p) => `${p.code}: ${p.detail}`));
  const cells = rolesDoc.roles.map((role) => ({ role, classes: TASK_CLASSES.map((taskClass) => ({ taskClass, m: measure(role, taskClass, evaluations, policy) })) }));
  // One class, one budget, across every role measured in it.
  const mixed = new Set(TASK_CLASSES.filter((_, i) => new Set(cells.flatMap(({ classes }) => (classes[i].m.worst ? [canonical(classes[i].m.worst.e.budget)] : []))).size > 1));
  const roles = cells.map(({ role, classes }) => {
    const rows = classes.map(({ taskClass, m }) => {
      const reasons = m.ok ? [] : [{ code: m.code, detail: m.detail }];
      if (m.worst && mixed.has(taskClass) && m.code !== 'budget-mismatch') reasons.push({ code: 'budget-mismatch', detail: `${role.id} (${taskClass}): other roles were measured under a different budget` });
      if (m.worst && policy.maxInterventionRate === null) reasons.push({ code: 'intervention-limit-unset', detail: `${role.id} (${taskClass}): the owner has not set maxInterventionRate` });
      if (m.worst && m.worst.e.model.generation === null) reasons.push({ code: 'model-not-admitted', detail: `${role.id} (${taskClass}): the plan names no approved model generation` });
      return { taskClass, bar: policy.classBars[taskClass], met: reasons.length === 0, evidence: m.worst ? cite(m.worst) : null, reasons };
    });
    return { roleId: role.id, roleVersion: role.version, l3ThresholdsMet: rows.every((r) => r.met), classes: rows };
  });
  return {
    schema: SCORECARD_SCHEMA, rolesDigest: recordDigest(rolesDoc), evaluationsDigest: recordDigest(evaluations), policy: { ...policy },
    l3ThresholdsMet: roles.every((r) => r.l3ThresholdsMet), notAssessed: [...NOT_ASSESSED], roles,
  };
}

function main(argv) {
  const args = {};
  for (let i = 1; i < argv.length; i += 2) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1];
  const read = (name) => JSON.parse(readFileSync(args[name], 'utf8'));
  try {
    if (argv[0] === 'record') {
      const [suite, oracle, plan, run, binding, interventions] = ['suite', 'oracle', 'plan', 'run', 'binding', 'interventions'].map(read);
      const results = evaluationsFromSealed({ suite, oracle, plan, run, binding, interventions, scorer: args.scorer, corpus: args.corpus ? read('corpus') : null });
      console.log(JSON.stringify({ schema: EVALUATIONS_SCHEMA, results }, null, 2));
      return 0;
    }
    if (argv[0] === 'card') {
      const card = scorecard(read('roles'), read('evaluations'));
      console.log(JSON.stringify(card, null, 2));
      return card.l3ThresholdsMet ? 0 : 1;
    }
  } catch (e) {
    console.error(String(e?.message ?? e));
    return e instanceof ScoreRefused ? 1 : 2;
  }
  console.error('usage: scorecards.mjs record --suite --oracle --plan --run --scorer --binding --interventions [--corpus] | card --roles --evaluations');
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
