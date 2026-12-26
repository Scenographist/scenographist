#!/usr/bin/env node
// Measures repo-search.mjs on this repository's own history (#611, #613).
//
// A task is a past commit: the question is its subject line, the tree searched
// is its parent, and the right answers are the files it then changed. Nothing
// here is made up and no model runs. What this does not show is in
// docs/intelligence/repo-search.md.
//
//   node scripts/intelligence/repo-search-eval.mjs --head <sha> [--split tuning|held-out] [--out <file>]
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { exactCommit, gitEvidence } from './evidence-git.mjs';
import { buildIndex, PARAMETERS, rank, terms } from './repo-search.mjs';
import { wilsonLower } from './specialists.mjs';

export const EVAL_SCHEMA = 'sceno.intelligence.repo-search-eval/v1';
/** Tasks per split. The newest commits are held out. */
export const SPLIT = 100;
const round = (value) => Math.round(value * 1e4) / 1e4;

/** Usable commits, newest first: one parent, a new subject, and 1 to 5 changed files that were searchable before the change. */
export function commitTasks(repo, head, wanted) {
  exactCommit(repo, head);
  const log = gitEvidence(repo, ['log', '--no-merges', '--no-renames', '--raw', '--no-abbrev', '-z', '--format=%x01%H%x02%P%x02%s%x02', head, '--']).toString('utf8');
  const subjects = new Set();
  const tasks = [];
  for (const block of log.split('\x01').slice(1)) {
    const [commit, parent, subject, raw = ''] = block.split('\x02');
    if (!/^[0-9a-f]{40}$/.test(parent) || subjects.has(subject) || new Set(terms(subject)).size < 3) continue;
    subjects.add(subject);
    const fields = raw.split('\0').map((field) => field.replace(/^\n+/, '')).filter(Boolean);
    const files = [];
    for (let i = 0; i + 1 < fields.length; i += 2) if (/ M$/.test(fields[i])) files.push(fields[i + 1]);
    if (!files.length || files.length > 5) continue;
    tasks.push({ commit, parent, question: subject, files });
    if (tasks.length === wanted) break;
  }
  return tasks;
}

/** What literal search allows today: files ordered by how many of the question's words they contain as text. */
function byWordCount(index, question) {
  const words = [...new Set(terms(question))];
  return index.documents.map(({ path, counts, inPath }) => ({ path, n: words.filter((word) => counts.has(word) || inPath.has(word)).length }))
    .filter(({ n }) => n).sort((a, b) => b.n - a.n || (a.path < b.path ? -1 : 1));
}

const place = (ranked, files) => { const at = ranked.findIndex(({ path }) => files.has(path)); return at < 0 ? null : at + 1; };

function summary(rows, key) {
  const within = (n) => rows.filter((row) => row[key] !== null && row[key] <= n).length;
  return {
    tasks: rows.length, foundIn1: within(1), foundIn10: within(10), foundIn50: within(50),
    foundIn10Rate: rows.length ? round(within(10) / rows.length) : null,
    foundIn10LowerBound: round(wilsonLower(within(10), rows.length)),
    meanReciprocalRank: rows.length ? round(rows.reduce((sum, row) => sum + (row[key] ? 1 / row[key] : 0), 0) / rows.length) : null,
  };
}

/** Scores tasks. A task whose changed files are all outside the searchable set is counted as skipped, not as a miss. */
export function evaluate(repo, tasks, parameters = PARAMETERS) {
  const cache = new Map();
  const rows = [];
  let skipped = 0;
  for (const task of tasks) {
    const index = buildIndex(repo, task.parent, cache);
    const searchable = new Set(index.documents.map(({ path }) => path));
    const files = new Set(task.files.filter((path) => searchable.has(path)));
    if (!files.size) { skipped++; continue; }
    // A subject that already names a changed file is an easier question, so it is reported apart.
    const said = task.question.toLowerCase();
    const named = [...files].some((path) => { const stem = path.split('/').at(-1).split('.')[0].toLowerCase(); return said.includes(stem) || said.includes(stem.replaceAll('-', ' ')); });
    rows.push({ commit: task.commit, named, ranked: place(rank(index, task.question, parameters).ranked, files), wordCount: place(byWordCount(index, task.question), files) });
  }
  const unnamed = rows.filter((row) => !row.named);
  return {
    skipped, ranked: summary(rows, 'ranked'), wordCount: summary(rows, 'wordCount'),
    withoutNamedFiles: { ranked: summary(unnamed, 'ranked'), wordCount: summary(unnamed, 'wordCount') }, rows,
  };
}

/** The older half settles the parameters; the newer half is scored with them. */
export function runSplit(repo, head, split) {
  const all = commitTasks(repo, head, SPLIT * 2);
  if (all.length < SPLIT * 2) throw new Error(`the history has only ${all.length} usable commits`);
  const tasks = split === 'held-out' ? all.slice(0, SPLIT) : all.slice(SPLIT);
  return {
    schema: EVAL_SCHEMA, head, split, parameters: PARAMETERS,
    tasksDigest: createHash('sha256').update(JSON.stringify(tasks)).digest('hex'), ...evaluate(repo, tasks),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1]; };
  const split = arg('split') ?? 'tuning';
  if (!['tuning', 'held-out'].includes(split) || !arg('head')) {
    console.error('usage: repo-search-eval.mjs --head <sha> [--split tuning|held-out] [--out <file>]');
    process.exit(2);
  }
  const report = runSplit(process.cwd(), arg('head'), split);
  if (arg('out')) writeFileSync(arg('out'), `${JSON.stringify(report, null, 1)}\n`);
  const { rows, ...shown } = report;
  console.log(JSON.stringify(shown, null, 2));
}
