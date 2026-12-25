#!/usr/bin/env node
// The `studio-e2e` aggregation step (#483). Each shard runner computes its own
// split, so two green shards do not prove that every case ran: this reconciles
// the records the shards uploaded (public-summary.json, written by
// scripts/e2e-diagnostics.mjs --plan) and passes only when
//   - there is exactly one record per matrix slot (the slot count is read from
//     the studio-e2e-shard matrix in ci.yml, scripts/ci/shards.mjs);
//   - every record is for this commit and this workflow run, verified by its
//     own shard, and from this attempt or an earlier one (a partial re-run
//     reuses the earlier shard's verified record; anything else needs a fresh
//     pair);
//   - every record carries the same digest of the complete assignment, and the
//     slots' planned ids reproduce that digest;
//   - every intended case was completed exactly once.
// The deliberate documentation-only skip (docs/ci.md) still passes without
// records. Output: slot numbers, counts and Playwright test ids only.
//
// Usage (in studio-e2e):
//   SHARDS=... CHANGES=... FULL=... node scripts/ci/e2e-reconcile.mjs <downloaded artifacts dir>
import { readFileSync, readdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_ID, assignmentDigest, shardMatrix } from './shards.mjs';

/** What the aggregation step must do for these job results, or why it fails. */
export function aggregateRoute({ shards, changes, full }) {
  if (shards === 'success') return { action: 'reconcile' };
  if (shards === 'skipped' && changes === 'success' && full === 'false') return { action: 'documentation-only' };
  return { action: 'fail', reason: `shards=${shards || '(none)'} changes=${changes || '(none)'} full=${full || '(none)'}` };
}

const ids = (value) => Array.isArray(value) && value.every((id) => typeof id === 'string' && TEST_ID.test(id));

/**
 * Reconciles the shard summaries. `expected` is { total, commit, run, attempt }
 * for the aggregating job. Returns { ok, problems, cases }.
 */
export function reconcile(summaries, expected) {
  const problems = [];
  const fail = (code, message) => problems.push({ code, message });
  const { total, commit, run, attempt } = expected ?? {};
  if (!Number.isSafeInteger(total) || total < 1) fail('no-expected-total', 'the shard matrix could not be read from ci.yml');
  if (!commit || !run || !Number.isSafeInteger(attempt)) fail('no-identity', 'the aggregating job has no commit, run or attempt');
  if (problems.length) return { ok: false, problems, cases: 0 };

  const bySlot = new Map();
  let unusable = 0;
  for (const summary of summaries) {
    const r = summary?.record;
    if (!summary?.available || !r || !Number.isSafeInteger(r.slot) || !ids(r.planned) || !ids(r.completed) || typeof r.digest !== 'string') {
      unusable++;
      continue;
    }
    if (bySlot.has(r.slot)) fail('duplicate-slot', `slot ${r.slot} has more than one result`);
    else bySlot.set(r.slot, r);
  }
  if (unusable) fail('unusable-record', `${unusable} shard summary(ies) carry no usable shard record`);
  for (let slot = 1; slot <= total; slot++) if (!bySlot.has(slot)) fail('missing-slot', `slot ${slot} of ${total} has no result`);
  for (const slot of bySlot.keys()) if (slot < 1 || slot > total) fail('unexpected-slot', `slot ${slot} is not one of the ${total} matrix slot(s)`);

  const records = [...bySlot.values()].sort((a, b) => a.slot - b.slot);
  for (const r of records) {
    if (r.total !== total) fail('total-mismatch', `slot ${r.slot} ran as one of ${r.total} shard(s), the matrix has ${total}`);
    if (r.commit !== commit) fail('commit-mismatch', `slot ${r.slot} tested a different commit`);
    if (r.run !== run) fail('run-mismatch', `slot ${r.slot} is from a different workflow run`);
    if (!Number.isSafeInteger(r.attempt) || r.attempt < 1 || r.attempt > attempt) fail('attempt-mismatch', `slot ${r.slot} is from attempt ${r.attempt}, this is attempt ${attempt}`);
    if (r.verified !== true)
      fail(r.attempt === attempt ? 'unverified' : 'unverified-prior-result', `slot ${r.slot} (attempt ${r.attempt}) was not verified by its own shard; re-run every shard`);
    // Do not take the flag's word for it: the slot must have completed what it planned.
    const done = new Set(r.completed);
    if (r.completed.length !== r.planned.length || r.planned.some((id) => !done.has(id)))
      fail('slot-incomplete', `slot ${r.slot} did not complete exactly the cases it planned`);
  }

  const digests = new Set(records.map((r) => r.digest));
  if (digests.size > 1) fail('digest-mismatch', `the shards computed different assignments (${records.map((r) => `slot ${r.slot}: ${String(r.digest).slice(0, 12)}`).join(', ')})`);
  else if (records.length === total && !problems.some((p) => p.code === 'duplicate-slot') && assignmentDigest(total, records.map((r) => r.planned)) !== records[0].digest)
    fail('digest-mismatch', 'the planned cases of the slots do not reproduce the assignment digest');

  // Every intended case exactly once, by name.
  const intended = new Set(records.flatMap((r) => r.planned));
  const runs = new Map();
  for (const r of records) for (const id of r.completed) runs.set(id, [...(runs.get(id) ?? []), r.slot]);
  const named = (list) => `${list.slice(0, 20).join(', ')}${list.length > 20 ? ` (+${list.length - 20} more)` : ''}`;
  const duplicated = [...runs].filter(([, slots]) => slots.length > 1).map(([id, slots]) => `${id} (slots ${slots.join('+')})`);
  const missing = [...intended].filter((id) => !runs.has(id));
  const extra = [...runs.keys()].filter((id) => !intended.has(id));
  if (duplicated.length) fail('duplicated-case', `ran more than once: ${named(duplicated)}`);
  if (missing.length) fail('missing-case', `never ran: ${named(missing)}`);
  if (extra.length) fail('unplanned-case', `ran without being planned: ${named(extra)}`);
  if (!intended.size) fail('no-cases', 'the shards planned no cases');

  return { ok: problems.length === 0, problems, cases: intended.size, attempts: records.map((r) => r.attempt) };
}

/** Every public-summary.json under dir, at most two levels down. Unreadable files count as unusable. */
export function readSummaries(dir) {
  const out = [];
  const visit = (path, depth) => {
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory() && depth < 2) visit(join(path, e.name), depth + 1);
      else if (e.isFile() && e.name === 'public-summary.json') {
        try {
          out.push(JSON.parse(readFileSync(join(path, e.name), 'utf8')));
        } catch {
          out.push(null);
        }
      }
    }
  };
  visit(dir, 0);
  return out;
}

function main() {
  const env = process.env;
  const route = aggregateRoute({ shards: env.SHARDS, changes: env.CHANGES, full: env.FULL });
  const lines = [`shards=${env.SHARDS} changes=${env.CHANGES} full=${env.FULL}`];
  let ok;
  if (route.action === 'documentation-only') {
    ok = true;
    lines.push('studio-e2e: pass (documentation-only pull request; every shard skipped on purpose)');
  } else if (route.action === 'fail') {
    ok = false;
    lines.push(`studio-e2e: FAIL (${route.reason})`);
  } else {
    const dir = process.argv[2];
    let workflow = '';
    try {
      workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    } catch {}
    const result = reconcile(dir ? readSummaries(dir) : [], {
      total: shardMatrix(workflow)?.length,
      commit: /^[0-9a-f]{40,64}$/.test(env.GITHUB_SHA ?? '') ? env.GITHUB_SHA : null,
      run: /^\d{1,20}$/.test(env.GITHUB_RUN_ID ?? '') ? env.GITHUB_RUN_ID : null,
      attempt: /^\d{1,6}$/.test(env.GITHUB_RUN_ATTEMPT ?? '') ? Number(env.GITHUB_RUN_ATTEMPT) : NaN,
    });
    ok = result.ok;
    for (const p of result.problems) lines.push(`::error::studio-e2e reconcile: ${p.code}: ${p.message}`);
    lines.push(ok ? `studio-e2e: pass (${result.cases} cases, each completed exactly once; shard attempts ${result.attempts.join(', ')})` : 'studio-e2e: FAIL (the shards do not reconcile)');
  }
  console.log(lines.join('\n'));
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.at(-1)}\n`);
  process.exitCode = ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
