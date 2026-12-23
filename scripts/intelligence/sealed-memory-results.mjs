// The link from sealed evaluation (#609) to the memory and curriculum loop
// (#612, #617). Offline: it runs no model, reads no file, calls no network.
//
//   memoryCorpus       the retrieval corpus one knowledge generation gives a
//                      runner: shared documents plus exactly its entries.
//   sealedMemoryReceipt  re-scores one sealed run per generation with the hidden
//                      oracle and returns the evaluation receipt that
//                      VerifiedMemory looks up, with where it came from.
//
// A run already pins its corpus by digest, so the corpus is what proves which
// generation a run measured. No separate statement about that is accepted, and
// a hand-written score is never an input.
//
// A receipt is refused, never returned in part, when a run is contaminated, an
// answer is too short to check for leaks, or a task has no result. Leaving out
// a failed task would raise a pass rate, and counting a reference's missing
// task as a failure would favour the candidate.
import { canonical, validateEntry, validateGeneration } from './memory.mjs';
import { recordDigest } from './schemas.mjs';
import { SCHEMA as SEALED, ScoreRefused, digest, score } from './sealed-eval.mjs';

export const PROVENANCE_SCHEMA = 'sceno.intelligence.sealed-memory-provenance/v0';
export const PURPOSES = Object.freeze({ promotion: [2, 3], curriculum: [1, 1], comparison: [2, 2] });

const HEX64 = /^[0-9a-f]{64}$/;
const refuse = (...problems) => { throw new ScoreRefused(problems); };
const short = (id) => String(id).slice(0, 12);

/** Corpus documents whose id is a SHA-256 are knowledge entries; the rest are shared by every generation. */
const isEntryDoc = (doc) => HEX64.test(doc?.id ?? '');

/** The corpus a runner reads for `generation`: `shared` documents, then its entries by id. */
export function memoryCorpus(generation, entries, shared = []) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const docs = generation.entries.map((id) => {
    if (!byId.has(id)) refuse(`generation ${short(generation.digest)}: entry ${short(id)} was not given`);
    return { id, text: canonical(byId.get(id)) };
  });
  const corpus = { schema: SEALED, kind: 'corpus', docs: [...shared, ...docs] };
  const problems = corpusProblems(generation, corpus);
  if (shared.some(isEntryDoc)) problems.push('shared documents may not use an entry id');
  if (problems.length) refuse(...problems);
  return corpus;
}

/** Why `corpus` is not exactly the knowledge of `generation`. */
function corpusProblems(generation, corpus) {
  const name = `generation ${short(generation.digest)}`;
  const held = (corpus?.docs ?? []).filter(isEntryDoc);
  const problems = [];
  if (canonical(held.map((doc) => doc.id).sort()) !== canonical(generation.entries)) problems.push(`${name}: the corpus does not hold exactly its entries`);
  for (const doc of held) {
    let entry = null;
    try { entry = JSON.parse(doc.text); } catch { /* reported below */ }
    if (!entry || validateEntry(entry).length || entry.id !== doc.id || canonical(entry) !== doc.text) problems.push(`${name}: corpus document ${short(doc.id)} is not that entry`);
  }
  return problems;
}

/**
 * The evaluation receipt for `purpose`, from one retrieval run per generation
 * under one suite, oracle and plan.
 *   tasks  the full task catalogue the VerifiedMemory was built with.
 *   runs   [{ generation, run, corpus }]
 * Returns { digest, receipt, provenance }. Throws ScoreRefused with every reason.
 */
export function sealedMemoryReceipt({ repository, admissionEpoch, purpose, tasks, suite, oracle, plan, scorer, runs }) {
  const size = Object.hasOwn(PURPOSES, purpose ?? '') ? PURPOSES[purpose] : null;
  if (!size) refuse('purpose must be promotion, curriculum or comparison');
  if (typeof repository !== 'string' || !repository) refuse('repository');
  if (!Number.isSafeInteger(admissionEpoch) || admissionEpoch < 0) refuse('admissionEpoch');
  if (!Array.isArray(tasks) || !Array.isArray(runs)) refuse('tasks and runs must be lists');
  if (runs.length < size[0] || runs.length > size[1]) refuse(`${purpose} needs ${size[0] === size[1] ? size[0] : size.join(' to ')} generations, got ${runs.length}`);

  const invalid = runs.flatMap(({ generation }, i) => validateGeneration(generation).map((p) => `run ${i + 1}: ${p.message}`));
  if (invalid.length) refuse(...invalid);
  if (new Set(runs.map(({ generation }) => generation.digest)).size !== runs.length) refuse('a generation is measured twice');

  const known = new Set(tasks.map((task) => task.id));
  const problems = [];
  const scored = runs.map(({ generation, run, corpus }) => {
    const name = `generation ${short(generation.digest)}`;
    if (run?.arm !== 'retrieval') problems.push(`${name}: only a retrieval run reads the generation's knowledge`);
    let receipt;
    try {
      receipt = score({ suite, oracle, plan, run, scorer, corpus });
    } catch (error) {
      if (!(error instanceof ScoreRefused)) throw error;
      problems.push(...error.problems.map((p) => `${name}: ${p}`));
      return null;
    }
    problems.push(...corpusProblems(generation, corpus));
    const c = receipt.contamination;
    const list = (verdict) => receipt.tasks.filter((t) => t.verdict === verdict).map((t) => t.taskId);
    // canary and leaks also mark tasks contaminated, unless their result is missing.
    if (list('contaminated').length || c.leaks.length || c.canary.length) problems.push(`${name}: contaminated (${[...new Set([...list('contaminated'), ...c.leaks.map((l) => l.taskId), ...c.canary])].join(', ')})`);
    if (c.unchecked.length) problems.push(`${name}: answers too short to check for leaks (${c.unchecked.join(', ')})`);
    if (list('missing').length) problems.push(`${name}: no result for ${list('missing').join(', ')}`);
    if (receipt.ignoredResults.length) problems.push(`${name}: results outside the suite (${receipt.ignoredResults.join(', ')})`);
    return { generation: generation.digest, receipt, corpus, corpusDigest: run.corpusDigest };
  });
  if (problems.length) refuse(...problems);

  const outside = suite.tasks.filter((t) => !known.has(t.id)).map((t) => t.id);
  if (outside.length) refuse(`suite tasks outside the catalogue: ${outside.join(', ')}`);
  // The generations must differ only in knowledge, not in what else they read.
  const shared = scored.map(({ corpus }) => digest(corpus.docs.filter((doc) => !isEntryDoc(doc))));
  if (new Set(shared).size > 1) refuse('the generations read different shared documents');

  scored.sort((a, b) => (a.generation < b.generation ? -1 : 1));
  const receipt = {
    repository, admissionEpoch, purpose,
    generations: scored.map((s) => s.generation),
    // An over-budget answer is a result: the budget is the same for every run.
    results: scored.flatMap((s) => s.receipt.tasks.map((t) => ({ generation: s.generation, task: t.taskId, passed: t.verdict === 'pass', score: t.verdict === 'pass' ? 1 : 0 }))),
    tasksDigest: recordDigest(tasks),
  };
  const receiptDigest = recordDigest(receipt);
  return {
    digest: receiptDigest, receipt,
    provenance: {
      schema: PROVENANCE_SCHEMA, receiptDigest, suiteDigest: plan.suiteDigest, planDigest: digest(plan), oracleDigest: digest(oracle),
      startSha: plan.startSha, model: { ...plan.model }, runtime: { ...plan.runtime }, scoredBy: scorer,
      runs: scored.map((s) => ({ generation: s.generation, runDigest: s.receipt.runDigest, corpusDigest: s.corpusDigest, producedBy: s.receipt.producedBy })),
    },
  };
}
