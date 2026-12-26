#!/usr/bin/env node
// Sealed local model evaluation (SCENO-INT-29, #609).
//
// Five documents, each closed and versioned:
//   suite   the public tasks: prompts and an immutable starting commit. A runner
//           sees only this.
//   oracle  the hidden answers and a canary string, sealed to one suite digest.
//           Only the scorer reads it.
//   plan    what a fair comparison pins: suite, starting SHA, model and runtime
//           identity, seed, budgets and the arms (baseline, retrieval, tools).
//   run     one arm's outputs and usage, produced by a runner under the plan.
//   score   the scorer's receipt for one run.
//
// The scorer is independent: it refuses to score a run produced by the same
// identity, and it judges a run only against the plan's pins. Contamination is
// checked three ways: an answer appearing in the public suite, an answer in the
// retrieval corpus, and the oracle's canary appearing in a model's output.
//
// Digests are SHA-256 over canonical JSON (keys sorted, no whitespace).
// The schema is provisional: SCENO-INT-03 (#583) owns the closed schemas.
// The starting SHA (SCENO-INT-23 repository graph) and the model generation
// (SCENO-INT-24 approved local sync) are inputs here, checked for shape only;
// binding them to those records waits until those issues land.
//
// Usage:
//   node scripts/intelligence/sealed-eval.mjs seal-check --suite s.json --oracle o.json [--corpus c.json]
//   node scripts/intelligence/sealed-eval.mjs score --suite s.json --plan p.json --run r.json --oracle o.json --scorer <id> [--corpus c.json]
//   node scripts/intelligence/sealed-eval.mjs compare --plan p.json score1.json score2.json ...
// Exit: 0 done and clean; 1 refused, contaminated or failed checks; 2 unusable input.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const SCHEMA = 'sceno.intelligence.sealed-eval/v1';
export const ARMS = ['baseline', 'retrieval', 'tools'];
export const ORACLE_KINDS = ['exact', 'set'];
export const LIMITS = { tasks: 1000, prompt: 65_536, answer: 65_536, output: 262_144, corpusDocs: 10_000, corpusDoc: 1_048_576 };
/** Answers shorter than this (after normalising) cannot be searched for reliably; they are reported as unchecked. */
export const MIN_LEAK_CHARS = 12;
const SHA = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CANARY = /^SCENO-CANARY-[0-9a-f]{32}$/;

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('non-finite number');
  return JSON.stringify(value);
}
export const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');

function closed(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const k = Object.keys(obj);
  return k.length === keys.length && keys.every((key) => k.includes(key));
}
const uint = (n, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const str = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max;
/** Lower case, whitespace collapsed, trimmed: how answers and outputs are compared. */
/** Two names that differ only in capitals are the same person or agent. */
export const samePerson = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
export const normalise = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

// ---- Validation (each returns a list of problems; empty means valid) ----------

export function validateSuite(s) {
  if (!closed(s, ['schema', 'kind', 'id', 'startSha', 'tasks'])) return ['suite: fields are not exactly the suite/v1 fields'];
  const e = [];
  if (s.schema !== SCHEMA || s.kind !== 'suite') e.push('suite: schema or kind');
  if (!ID.test(s.id ?? '')) e.push('suite: id');
  if (!SHA.test(s.startSha ?? '')) e.push('suite: startSha must be a full 40-hex commit');
  if (!Array.isArray(s.tasks) || s.tasks.length === 0 || s.tasks.length > LIMITS.tasks) return [...e, 'suite: tasks'];
  const seen = new Set();
  s.tasks.forEach((t, i) => {
    if (!closed(t, ['id', 'prompt', 'oracle']) || !ID.test(t.id ?? '') || !str(t.prompt, LIMITS.prompt) || !ORACLE_KINDS.includes(t.oracle)) e.push(`suite: task ${i + 1}`);
    else if (seen.has(t.id)) e.push(`suite: task ${t.id} repeated`);
    seen.add(t?.id);
  });
  return e;
}

export function validateOracle(o, suite) {
  if (!closed(o, ['schema', 'kind', 'suiteDigest', 'canary', 'answers'])) return ['oracle: fields are not exactly the oracle/v1 fields'];
  const e = [];
  if (o.schema !== SCHEMA || o.kind !== 'oracle') e.push('oracle: schema or kind');
  if (!CANARY.test(o.canary ?? '')) e.push('oracle: canary must be SCENO-CANARY- and 32 hex');
  if (o.suiteDigest !== digest(suite)) e.push('oracle: sealed to a different suite');
  if (!o.answers || typeof o.answers !== 'object' || Array.isArray(o.answers)) return [...e, 'oracle: answers'];
  const tasks = new Map(suite.tasks.map((t) => [t.id, t]));
  for (const id of Object.keys(o.answers)) if (!tasks.has(id)) e.push(`oracle: answer for unknown task ${id}`);
  for (const [id, t] of tasks) {
    const a = o.answers[id];
    if (a === undefined) e.push(`oracle: no answer for ${id}`);
    else if (t.oracle === 'exact' && !(str(a, LIMITS.answer) && normalise(a))) e.push(`oracle: ${id} needs one answer string`);
    else if (t.oracle === 'set' && !(Array.isArray(a) && a.length > 0 && a.every((x) => str(x, LIMITS.answer) && normalise(x)) && new Set(a.map(normalise)).size === a.length))
      e.push(`oracle: ${id} needs a list of distinct answer strings`);
  }
  return e;
}

export function validatePlan(p) {
  if (!closed(p, ['schema', 'kind', 'suiteDigest', 'startSha', 'model', 'runtime', 'seed', 'budgets', 'arms'])) return ['plan: fields are not exactly the plan/v1 fields'];
  const e = [];
  if (p.schema !== SCHEMA || p.kind !== 'plan') e.push('plan: schema or kind');
  if (!HEX64.test(p.suiteDigest ?? '')) e.push('plan: suiteDigest');
  if (!SHA.test(p.startSha ?? '')) e.push('plan: startSha must be a full 40-hex commit');
  // model.generation is the SCENO-INT-24 admitted generation; null until that lands, and then required.
  if (!closed(p.model, ['id', 'digest', 'generation']) || !ID.test(p.model.id ?? '') || !HEX64.test(p.model.digest ?? '') || !(p.model.generation === null || ID.test(p.model.generation)))
    e.push('plan: model needs id, a SHA-256 weights digest and a generation (or null)');
  if (!closed(p.runtime, ['name', 'version']) || !ID.test(p.runtime.name ?? '') || !ID.test(p.runtime.version ?? '')) e.push('plan: runtime needs name and version');
  if (!uint(p.seed, 0xffffffff)) e.push('plan: seed must be a 32-bit unsigned integer');
  const b = p.budgets;
  if (!closed(b, ['maxOutputTokens', 'maxWallMs', 'maxToolCalls']) || !uint(b.maxOutputTokens) || b.maxOutputTokens < 1 || !uint(b.maxWallMs) || b.maxWallMs < 1 || !uint(b.maxToolCalls))
    e.push('plan: budgets');
  if (!Array.isArray(p.arms) || p.arms.length === 0 || !p.arms.every((a) => ARMS.includes(a)) || new Set(p.arms).size !== p.arms.length) e.push('plan: arms');
  return e;
}

const PINNED = ['startSha', 'model', 'runtime', 'seed', 'budgets'];
export function validateRun(r, plan) {
  const keys = ['schema', 'kind', 'planDigest', 'arm', 'producedBy', ...PINNED, 'corpusDigest', 'results'];
  if (!closed(r, keys)) return ['run: fields are not exactly the run/v1 fields'];
  const e = [];
  if (r.schema !== SCHEMA || r.kind !== 'run') e.push('run: schema or kind');
  if (r.planDigest !== digest(plan)) e.push('run: produced under a different plan');
  if (!plan.arms.includes(r.arm)) e.push(`run: arm ${r.arm} is not in the plan`);
  if (!ID.test(r.producedBy ?? '')) e.push('run: producedBy');
  // A fair comparison differs only in the arm.
  for (const k of PINNED) if (canonical(r[k]) !== canonical(plan[k])) e.push(`run: ${k} differs from the plan`);
  if (r.arm === 'retrieval' ? !HEX64.test(r.corpusDigest ?? '') : r.corpusDigest !== null) e.push('run: corpusDigest is required for retrieval and null otherwise');
  if (!Array.isArray(r.results) || r.results.length > LIMITS.tasks) return [...e, 'run: results'];
  const seen = new Set();
  r.results.forEach((x, i) => {
    const u = x?.usage;
    if (!closed(x, ['taskId', 'output', 'usage']) || !ID.test(x.taskId ?? '') || typeof x.output !== 'string' || x.output.length > LIMITS.output
      || !closed(u, ['outputTokens', 'wallMs', 'toolCalls']) || !uint(u.outputTokens) || !uint(u.wallMs) || !uint(u.toolCalls)) e.push(`run: result ${i + 1}`);
    else if (seen.has(x.taskId)) e.push(`run: result for ${x.taskId} repeated`);
    else if (r.arm !== 'tools' && u.toolCalls > 0) e.push(`run: ${x.taskId} used tools in the ${r.arm} arm`);
    seen.add(x?.taskId);
  });
  return e;
}

export function validateCorpus(c) {
  if (!closed(c, ['schema', 'kind', 'docs'])) return ['corpus: fields are not exactly the corpus/v1 fields'];
  if (c.schema !== SCHEMA || c.kind !== 'corpus') return ['corpus: schema or kind'];
  if (!Array.isArray(c.docs) || c.docs.length > LIMITS.corpusDocs) return ['corpus: docs'];
  const bad = c.docs.findIndex((d) => !closed(d, ['id', 'text']) || !ID.test(d.id ?? '') || typeof d.text !== 'string' || d.text.length > LIMITS.corpusDoc);
  if (bad >= 0) return [`corpus: doc ${bad + 1}`];
  return new Set(c.docs.map((doc) => doc.id)).size === c.docs.length ? [] : ['corpus: duplicate doc id'];
}

// ---- Contamination ---------------------------------------------------------

const answersOf = (oracle) => Object.entries(oracle.answers).flatMap(([taskId, a]) => (Array.isArray(a) ? a : [a]).map((text) => ({ taskId, text: normalise(text) })));

/**
 * Where hidden answers or the canary appear in text a runner can see.
 * Returns { leaks: [{taskId, where}], canary: [where], unchecked: [taskId] }.
 */
export function contamination(suite, oracle, corpus = null) {
  const places = [
    { where: 'suite id', text: suite.id },
    ...suite.tasks.flatMap((t) => [{ where: `suite task ${t.id}`, text: t.prompt }, { where: `task id ${t.id}`, text: t.id }]),
    // Retrieval hands over a document's id as well as its text.
    ...(corpus ? corpus.docs.flatMap((d) => [{ where: `corpus doc ${d.id}`, text: d.text }, { where: `corpus id ${d.id}`, text: d.id }]) : []),
  ].map((p) => ({ ...p, norm: normalise(p.text) }));
  const leaks = [], unchecked = new Set();
  for (const a of answersOf(oracle)) {
    if (a.text.length < MIN_LEAK_CHARS) { unchecked.add(a.taskId); continue; }
    for (const p of places) if (p.norm.includes(a.text)) leaks.push({ taskId: a.taskId, where: p.where });
  }
  const canary = places.filter((p) => p.norm.includes(oracle.canary.toLowerCase())).map((p) => p.where);
  return { leaks, canary, unchecked: [...unchecked].sort() };
}

// ---- Scoring ---------------------------------------------------------------

function judge(task, answer, output) {
  if (task.oracle === 'exact') return normalise(output) === normalise(answer);
  const got = new Set(output.split('\n').map(normalise).filter(Boolean));
  const want = new Set(answer.map(normalise));
  return got.size === want.size && [...want].every((x) => got.has(x));
}

/**
 * Score one run. Throws ScoreRefused when the scorer is not independent or a
 * document does not match the plan; otherwise returns the score receipt.
 */
export class ScoreRefused extends Error {
  constructor(problems) { super(`Refused: ${problems.join('; ')}`); this.problems = problems; }
}

export function score({ suite, oracle, plan, run, scorer, corpus = null }) {
  const problems = [...validateSuite(suite), ...validatePlan(plan)];
  if (problems.length) throw new ScoreRefused(problems);
  problems.push(...validateOracle(oracle, suite), ...validateRun(run, plan));
  if (plan.suiteDigest !== digest(suite)) problems.push('plan: made for a different suite');
  if (plan.startSha !== suite.startSha) problems.push('plan: startSha differs from the suite');
  if (!ID.test(scorer ?? '')) problems.push('scorer identity');
  else if (samePerson(scorer, run.producedBy)) problems.push(`scorer ${scorer} produced this run; scoring must be independent`);
  if (run.arm === 'retrieval') {
    if (!corpus) problems.push('retrieval run: the corpus it read is required to check contamination');
    else {
      problems.push(...validateCorpus(corpus));
      if (digest(corpus) !== run.corpusDigest) problems.push('retrieval run: corpus digest does not match');
    }
  }
  if (problems.length) throw new ScoreRefused(problems);

  const seal = contamination(suite, oracle, run.arm === 'retrieval' ? corpus : null);
  const leaked = new Set(seal.leaks.map((l) => l.taskId));
  const byTask = new Map(run.results.map((r) => [r.taskId, r]));
  const b = plan.budgets;
  const tasks = suite.tasks.map((t) => {
    const r = byTask.get(t.id);
    if (!r) return { taskId: t.id, verdict: 'missing' };
    if (r.output.toLowerCase().includes(oracle.canary.toLowerCase())) return { taskId: t.id, verdict: 'contaminated', reason: 'canary in output' };
    if (seal.canary.length) return { taskId: t.id, verdict: 'contaminated', reason: 'canary visible to the runner' };
    if (leaked.has(t.id)) return { taskId: t.id, verdict: 'contaminated', reason: 'answer visible to the runner' };
    if (r.usage.outputTokens > b.maxOutputTokens || r.usage.wallMs > b.maxWallMs || r.usage.toolCalls > b.maxToolCalls) return { taskId: t.id, verdict: 'budget-exceeded' };
    return { taskId: t.id, verdict: judge(t, oracle.answers[t.id], r.output) ? 'pass' : 'fail' };
  });
  const extra = run.results.filter((r) => !suite.tasks.some((t) => t.id === r.taskId)).map((r) => r.taskId);
  return {
    schema: SCHEMA, kind: 'score', planDigest: digest(plan), runDigest: digest(run), oracleDigest: digest(oracle),
    arm: run.arm, producedBy: run.producedBy, scoredBy: scorer,
    tasks, passed: tasks.filter((t) => t.verdict === 'pass').length, total: tasks.length,
    contamination: { leaks: seal.leaks, canary: seal.canary, unchecked: seal.unchecked }, ignoredResults: extra,
  };
}

/** Compare arms scored under one plan and oracle. Pass counts only; no task is shared across verdict kinds. */
export function compare(plan, scores) {
  const pd = digest(plan);
  const problems = [];
  for (const s of scores) {
    if (s.planDigest !== pd) problems.push(`score for ${s.arm} is under a different plan`);
    if (samePerson(s.scoredBy, s.producedBy)) problems.push(`score for ${s.arm} was made by its own runner`);
    if (!Array.isArray(s.tasks) || s.total !== s.tasks.length || s.passed !== s.tasks.filter((t) => t?.verdict === 'pass').length) problems.push(`score for ${s.arm} does not add up`);
  }
  if (new Set(scores.map((s) => s.oracleDigest)).size > 1) problems.push('scores use different oracles');
  if (new Set(scores.map((s) => s.arm)).size !== scores.length) problems.push('an arm is scored twice');
  if (problems.length) throw new ScoreRefused(problems);
  const base = scores.find((s) => s.arm === 'baseline') ?? null;
  return plan.arms.filter((a) => scores.some((s) => s.arm === a)).map((arm) => {
    const s = scores.find((x) => x.arm === arm);
    const count = (v) => s.tasks.filter((t) => t.verdict === v).length;
    return {
      arm, passed: s.passed, total: s.total, rate: `${s.passed}/${s.total}`,
      deltaVsBaseline: base && arm !== 'baseline' ? s.passed - base.passed : null,
      contaminated: count('contaminated'), budgetExceeded: count('budget-exceeded'), missing: count('missing'),
    };
  });
}

// ---- CLI -------------------------------------------------------------------

async function json(path) { return JSON.parse(await readFile(path, 'utf8')); }
function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[++i];
    else out._.push(argv[i]);
  }
  return out;
}

export async function main(argv) {
  const [cmd, ...rest] = argv;
  const a = args(rest);
  try {
    if (cmd === 'seal-check') {
      const suite = await json(a.suite), oracle = await json(a.oracle), corpus = a.corpus ? await json(a.corpus) : null;
      const bad = [...validateSuite(suite), ...validateOracle(oracle, suite), ...(corpus ? validateCorpus(corpus) : [])];
      if (bad.length) { console.error(bad.join('\n')); return 2; }
      const c = contamination(suite, oracle, corpus);
      console.log(JSON.stringify(c, null, 2));
      return c.leaks.length || c.canary.length ? 1 : 0;
    }
    if (cmd === 'score') {
      const plan = await json(a.plan), run = await json(a.run), oracle = await json(a.oracle);
      const suite = await json(a.suite);
      const receipt = score({ suite, oracle, plan, run, scorer: a.scorer, corpus: a.corpus ? await json(a.corpus) : null });
      console.log(JSON.stringify(receipt, null, 2));
      return receipt.tasks.some((t) => t.verdict === 'contaminated') ? 1 : 0;
    }
    if (cmd === 'compare') {
      const plan = await json(a.plan);
      console.log(JSON.stringify(compare(plan, await Promise.all(a._.map(json))), null, 2));
      return 0;
    }
    console.error('usage: sealed-eval.mjs seal-check|score|compare ...');
    return 2;
  } catch (err) {
    console.error(err instanceof ScoreRefused ? err.message : `unusable input: ${err.message}`);
    return err instanceof ScoreRefused ? 1 : 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
