#!/usr/bin/env node
// A set of real tasks, fixed before anyone runs it (SCENO-INT-EPIC-11, #631).
//
// verifySealedPatch() grades one patch. This keeps the whole set honest: which tasks there are, who may do what, and
// that every task that was in the set is in the result. It holds digests, never the text of a task or an answer, so
// the set can be public. It runs nothing and accepts nothing: tally() gives the numbers for a qualification receipt,
// which someone else reviews. See docs/intelligence/real-task-sets.md.
//
//   node scripts/intelligence/task-set.mjs check set.json                         its digest, for the owner to approve
//   node scripts/intelligence/task-set.mjs tally set.json approval.json results.json --approved <digest>
// Exit 0 done, 1 refused, 2 unusable input.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { recordDigest } from './schemas.mjs';

export const SCHEMAS = { set: 'sceno.intelligence.task-set/v1', approval: 'sceno.intelligence.task-set-approval/v1', results: 'sceno.intelligence.task-set-results/v1' };
/** The rows of qualification-levels.json that a class of task counts for. That all L2 tasks are routine is a proposal, not the specification: see the open question on L2-routine. */
export const CLASSES = { L2: ['routine'], L3: ['routine', 'feature', 'ci', 'numerical', 'cross-file'] };
const HEX64 = /^[0-9a-f]{64}$/;
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/;

export class TaskSetError extends Error {
  constructor(code, detail = code) { super(`${code}: ${detail}`); this.name = 'TaskSetError'; this.code = code; }
}
const need = (ok, code, detail) => { if (!ok) throw new TaskSetError(code, detail); };
const closed = (value, keys) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const match = (pattern, value) => typeof value === 'string' && pattern.test(value);
/** Date.parse() turns 30 February into 2 March. */
const time = (value) => match(TIME, value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
/** Names that differ only in case are one person. */
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const among = (list, name) => list.some((item) => same(item, name));
const distinct = (list) => new Set(list.map((item) => item.toLowerCase())).size === list.length;

/** Checks the set and returns its digest. */
export function checkSet(set) {
  need(closed(set, ['schema', 'level', 'sealedAt', 'runner', 'graders', 'tasks']) && set.schema === SCHEMAS.set, 'invalid-set', 'fields');
  need(Object.hasOwn(CLASSES, set.level) && time(set.sealedAt) && match(NAME, set.runner), 'invalid-set', 'level, time or runner');
  need(Array.isArray(set.graders) && set.graders.length && set.graders.every((name) => match(NAME, name)) && distinct(set.graders), 'invalid-set', 'graders');
  need(!among(set.graders, set.runner), 'not-independent', 'the runner is a grader');
  need(Array.isArray(set.tasks) && set.tasks.length > 0 && set.tasks.length <= 1000, 'invalid-set', 'tasks');
  for (const task of set.tasks) {
    need(closed(task, ['id', 'class', 'startSha', 'task', 'oracle', 'author']) && match(NAME, task.id), 'invalid-set', `task ${task?.id}`);
    need(CLASSES[set.level].includes(task.class), 'invalid-set', `${task.id}: class`);
    need(match(SHA, task.startSha) && match(HEX64, task.task) && match(HEX64, task.oracle) && match(NAME, task.author), 'invalid-set', `${task.id}: digests or author`);
    need(!same(task.author, set.runner), 'not-independent', `${task.id}: the runner wrote it`);
    need(set.graders.some((name) => !same(name, task.author)), 'not-independent', `${task.id}: nobody but its author can grade it`);
  }
  for (const key of ['id', 'task', 'oracle']) need(distinct(set.tasks.map((task) => task[key])), 'duplicate-task', key);
  return recordDigest(set);
}

/**
 * Per class, how many tasks passed and how many there were. Every task of the set counts, so one that was never
 * started, or turned out to be unusable, is a task that did not pass. `isApproved` says whether the owner accepted
 * this digest of an approval; the approval must be older than the first start.
 */
export function tally(set, approval, results, { isApproved = () => false } = {}) {
  const digest = checkSet(set);
  need(closed(approval, ['schema', 'set', 'approvedBy', 'approvedAt']) && approval.schema === SCHEMAS.approval && match(NAME, approval.approvedBy) && time(approval.approvedAt), 'invalid-approval');
  need(approval.set === digest, 'set-changed', 'the owner approved another set');
  need(!among([set.runner, ...set.graders, ...set.tasks.map((task) => task.author)], approval.approvedBy), 'not-independent', 'the approver takes part');
  need(Date.parse(set.sealedAt) <= Date.parse(approval.approvedAt), 'time-order', 'approved before it was sealed');
  need(isApproved(recordDigest(approval)) === true, 'not-approved');
  need(closed(results, ['schema', 'set', 'tasks']) && results.schema === SCHEMAS.results && results.set === digest && Array.isArray(results.tasks), 'invalid-results', 'fields, or another set');
  const given = new Map(results.tasks.map((result) => [result?.id, result]));
  need(given.size === results.tasks.length, 'duplicate-result');
  const missing = set.tasks.filter((task) => !given.has(task.id)).map((task) => task.id);
  need(!missing.length, 'missing-result', missing.join(', '));
  need(given.size === set.tasks.length, 'unknown-task');
  const receipts = new Set();
  const out = {};
  for (const task of set.tasks) {
    const r = given.get(task.id);
    need(closed(r, ['id', 'outcome', 'startedAt', 'grader', 'receipt', 'reviewer', 'edited']) && ['passed', 'failed', 'unusable', 'not-started'].includes(r.outcome) && typeof r.edited === 'boolean', 'invalid-results', task.id);
    const cell = out[task.class] ??= { passed: 0, of: 0 };
    cell.of++;
    if (r.outcome === 'not-started') { need([r.startedAt, r.grader, r.receipt, r.reviewer].every((v) => v === null), 'invalid-results', `${task.id}: not started`); continue; }
    need(time(r.startedAt), 'invalid-results', `${task.id}: start`);
    need(Date.parse(r.startedAt) >= Date.parse(approval.approvedAt), 'time-order', `${task.id} started before the set was approved`);
    need(set.graders.includes(r.grader) && !same(r.grader, task.author), 'not-independent', `${task.id}: grader`);
    need(match(HEX64, r.receipt) && !receipts.has(r.receipt), 'invalid-results', `${task.id}: its own verification receipt`);
    receipts.add(r.receipt);
    if (r.outcome !== 'passed') continue;
    // The patch is accepted by a person who neither ran nor wrote the task, nor approved the set. One that somebody edited is not the agent's.
    need(match(NAME, r.reviewer) && !among([set.runner, task.author, approval.approvedBy], r.reviewer), 'not-independent', `${task.id}: reviewer`);
    if (!r.edited) cell.passed++;
  }
  return { set: digest, level: set.level, classes: out };
}

export function main(argv) {
  const [command, ...files] = argv;
  const option = files.indexOf('--approved');
  const approved = option < 0 ? null : files.splice(option, 2)[1];
  if (!((command === 'check' && files.length === 1 && !approved) || (command === 'tally' && files.length === 3 && approved))) {
    console.error('usage: task-set.mjs check <set> | tally <set> <approval> <results> --approved <digest of the approval, from the owner>');
    return 2;
  }
  let docs;
  try { docs = files.map((file) => JSON.parse(readFileSync(file, 'utf8'))); } catch (error) { console.error(error.message); return 2; }
  try {
    const classes = {};
    const digest = command === 'check' ? checkSet(docs[0]) : null;
    if (digest) for (const task of docs[0].tasks) classes[task.class] = (classes[task.class] ?? 0) + 1;
    console.log(JSON.stringify(digest ? { set: digest, level: docs[0].level, classes } : tally(...docs, { isApproved: (d) => d === approved }), null, 2));
    return 0;
  } catch (error) {
    if (!(error instanceof TaskSetError)) throw error;
    console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
