#!/usr/bin/env node
// Browser receipts (SCENO-INT-05, #585).
//
// One receipt per Playwright shard, bound to the repository, the tested commit
// and the run, attempt and job that produced it. Plus a check that a set of
// receipts is an exact partition of one shard plan. Nothing here is new
// verification logic: the receipt wraps what the studio-e2e-shard job already
// computes, and the set check is the aggregation step's own reconcile().
//   - per shard: publicDiagnostics() and checkReport() from
//     scripts/e2e-diagnostics.mjs (safe scalars, validated spec names, line
//     numbers and Playwright IDs only; approved skips from
//     scripts/e2e-approved-skips.json; planned IDs against executed IDs);
//   - the plan: scripts/e2e-shards.mjs --plan, its digest from
//     assignmentDigest() in scripts/ci/shards.mjs;
//   - the shard total: the one matrix value (#484), shardMatrix() on ci.yml;
//   - the set: reconcile() from scripts/ci/e2e-reconcile.mjs, plus the receipt
//     fields it does not see (schema, repository, job, closed fields).
// Production behaviour is unchanged: this module only imports those
// functions; e2e-diagnostics.mjs, e2e-reconcile.mjs and the workflow are not
// modified.
//
// The closed schema is schemas/intelligence/browser-receipt.v1.schema.json
// (#583); validateReceipt() runs its shared validator, then this module's
// consistency checks.
//
// Usage:
//   node scripts/intelligence/browser-receipt.mjs receipt <results.json> <out.json>
//     --plan <plan.json> --shard <slot> --sha <40-hex> [--repository owner/name]
//     [--approved <skips.json>]   (default scripts/e2e-approved-skips.json)
//   node scripts/intelligence/browser-receipt.mjs verify <receipt.json>...
//     --sha <40-hex> --run <id> --attempt <n> [--repository owner/name] [--workflow .github/workflows/ci.yml]
// receipt reads the run identity from GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and
// GITHUB_JOB (null when not all valid). Exit: 0 receipt written and verified,
// or set verified; 1 written but not verified, or set not verified; 2 nothing
// usable (arguments, identity, unreadable input).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { approvedSkipsFromJson, publicDiagnostics, checkReport } from '../e2e-diagnostics.mjs';
import { TEST_ID, SHARD_JOB, assignmentDigest, shardMatrix } from '../ci/shards.mjs';
import { reconcile } from '../ci/e2e-reconcile.mjs';
import { validate } from './schemas.mjs';
import { parseJson } from './bounded-input.mjs';
import { readEvidenceText } from './manifest.mjs';
import { assertNoSecrets } from './redact.mjs';

export const SCHEMA = 'sceno.intelligence.browser-receipt/v1';
const SHA = /^[0-9a-f]{40}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const RUN_ID = /^\d{1,20}$/;
const JOB = /^[A-Za-z0-9_-]{1,100}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const SPEC = /^(?:tests\/e2e\/)?[a-zA-Z0-9_-]+\.spec\.[jt]s$/;
const CODE = /^[a-z][a-z-]{0,40}$/;
const OUTCOMES = ['passed', 'failed', 'incomplete', 'empty', 'unavailable'];
const COUNT_KEYS = ['tests', 'results', 'retries', 'passed', 'failed', 'timedOut', 'skipped', 'interrupted', 'unknown', 'notRun', 'expectedFailed'];
const isInt = (v) => Number.isSafeInteger(v) && v >= 0;

function closedKeys(obj, keys, optional = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const k = Object.keys(obj);
  return keys.every((key) => k.includes(key)) && k.every((key) => keys.includes(key) || optional.includes(key));
}
const validRun = (run) =>
  closedKeys(run, ['id', 'attempt', 'job']) && RUN_ID.test(run.id ?? '') && Number.isSafeInteger(run.attempt) && run.attempt >= 1 && run.attempt <= 999_999 && JOB.test(run.job ?? '');

export function runFromEnv(env) {
  const attempt = /^\d{1,6}$/.test(env.GITHUB_RUN_ATTEMPT ?? '') ? Number(env.GITHUB_RUN_ATTEMPT) : 0;
  if (!RUN_ID.test(env.GITHUB_RUN_ID ?? '') || attempt < 1 || !JOB.test(env.GITHUB_JOB ?? '')) return null;
  return { id: env.GITHUB_RUN_ID, attempt, job: env.GITHUB_JOB };
}

const validPlan = (plan, slot) =>
  plan &&
  typeof plan === 'object' &&
  Number.isSafeInteger(plan.total) &&
  plan.total >= 1 &&
  plan.total <= 64 &&
  Array.isArray(plan.assignment) &&
  plan.assignment.length === plan.total &&
  plan.assignment.every((ids) => Array.isArray(ids) && ids.every((id) => TEST_ID.test(id))) &&
  plan.digest === assignmentDigest(plan.total, plan.assignment) &&
  Number.isSafeInteger(slot) &&
  slot >= 1 &&
  slot <= plan.total;

/**
 * The receipt for one shard. `report` is the parsed Playwright JSON report, or
 * null when it is missing or unusable (`reason` then says why, as
 * e2e-diagnostics does). `plan` is the parsed shard plan or null.
 */
export function browserReceipt(report, { plan, slot, approved, repository, testedSha, run = null, reason = 'missing-or-invalid-report' }) {
  if (!SHA.test(testedSha ?? '')) throw new Error('tested commit must be 40 lowercase hex characters');
  if (!REPOSITORY.test(repository ?? '')) throw new Error('repository must be owner/name');
  if (run !== null && !validRun(run)) throw new Error('run must be null or { id, attempt, job }');
  if (!Array.isArray(approved)) throw new Error('approved skips are required');
  const shard = validPlan(plan, slot) ? { slot, total: plan.total, planDigest: plan.digest } : null;

  if (!report) {
    return {
      schema: SCHEMA,
      repository,
      testedSha,
      run,
      shard,
      outcome: 'unavailable',
      counts: null,
      flaky: null,
      check: { ok: false, problems: [{ code: 'missing-report', reason: CODE.test(reason) ? reason : 'missing-or-invalid-report' }] },
      planned: shard ? [...plan.assignment[slot - 1]].sort() : [],
      completed: [],
    };
  }
  const summary = publicDiagnostics(report);
  const check = checkReport(report, { approved, plan: plan ?? null, shard: slot });
  // A case run twice, or run without being planned, is already a problem in
  // `check`; the lists keep the planned IDs only, once each.
  const planned = check.record ? [...new Set(check.record.planned)] : [];
  const wanted = new Set(planned);
  const completed = check.record ? [...new Set(check.record.completed)].filter((id) => wanted.has(id)).sort() : [];
  return {
    schema: SCHEMA,
    repository,
    testedSha,
    run,
    shard,
    outcome: summary.outcome,
    counts: Object.fromEntries(COUNT_KEYS.map((k) => [k, summary.counts[k]])),
    flaky: summary.stats.flaky,
    check: { ok: check.ok, problems: check.problems },
    planned,
    completed,
  };
}

const validProblem = (p) =>
  closedKeys(p, ['code'], ['id', 'file', 'line', 'reason']) &&
  CODE.test(p.code) &&
  (p.id === undefined || TEST_ID.test(p.id)) &&
  (p.file === undefined || p.file === 'unknown-test' || SPEC.test(p.file)) &&
  (p.line === undefined || isInt(p.line)) &&
  (p.reason === undefined || CODE.test(p.reason));
const sortedUniqueIds = (list) => Array.isArray(list) && list.every((id, i) => TEST_ID.test(id) && (i === 0 || list[i - 1] < id));

/**
 * Reasons a document is not a valid browser-receipt/v1. Empty when valid.
 * The shared closed schema and validator (scripts/intelligence/schemas.mjs,
 * #583) run first, as "CODE at /path"; this module's own consistency checks
 * (counts, check.ok, identities) run after them.
 */
export function validateReceipt(doc) {
  const shared = validate('browser-receipt', doc).map((e) => `${e.code} at ${e.path || '/'}`);
  return [...shared, ...validateReceiptLocal(doc)];
}

function validateReceiptLocal(r) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!closedKeys(r, ['schema', 'repository', 'testedSha', 'run', 'shard', 'outcome', 'counts', 'flaky', 'check', 'planned', 'completed']))
    return ['top-level fields are not exactly the browser-receipt/v1 fields'];
  if (r.schema !== SCHEMA) err('schema');
  if (!REPOSITORY.test(r.repository ?? '')) err('repository');
  if (!SHA.test(r.testedSha ?? '')) err('testedSha');
  if (r.run !== null && !validRun(r.run)) err('run');
  if (r.shard !== null && !(closedKeys(r.shard, ['slot', 'total', 'planDigest']) && Number.isSafeInteger(r.shard.total) && r.shard.total >= 1 && r.shard.total <= 64 && Number.isSafeInteger(r.shard.slot) && r.shard.slot >= 1 && r.shard.slot <= r.shard.total && DIGEST.test(r.shard.planDigest ?? '')))
    err('shard');
  if (!OUTCOMES.includes(r.outcome)) err('outcome');
  if (r.outcome === 'unavailable') {
    if (r.counts !== null || r.flaky !== null) err('an unavailable receipt has no counts');
  } else if (!closedKeys(r.counts, COUNT_KEYS) || !COUNT_KEYS.every((k) => isInt(r.counts[k])) || !isInt(r.flaky)) err('counts');
  if (!closedKeys(r.check, ['ok', 'problems']) || !Array.isArray(r.check.problems) || r.check.ok !== (r.check.problems.length === 0) || !r.check.problems.every(validProblem)) err('check');
  if (!sortedUniqueIds(r.planned) || !sortedUniqueIds(r.completed)) err('planned and completed must be sorted, unique test IDs');
  else {
    const planned = new Set(r.planned);
    if (r.completed.some((id) => !planned.has(id))) err('completed an ID that was not planned');
    if (r.check?.ok === true && (r.shard === null || r.completed.length !== r.planned.length)) err('verified receipt that did not complete its plan');
  }
  if (r.check?.ok === true && r.outcome !== 'passed') err(`verified receipt with outcome ${r.outcome}`);
  return errors;
}

/**
 * Checks a set of receipts against the trusted expectation of the job that
 * gathers them: { total, repository, testedSha, runId, attempt }. `total`
 * comes from the workflow's shard matrix, never from a receipt. Returns
 * { ok, problems: [{ code, message }], cases }.
 */
export function verifyReceipts(receipts, expected) {
  const problems = [];
  const fail = (code, message) => problems.push({ code, message });
  const { total, repository, testedSha, runId, attempt } = expected ?? {};
  if (!REPOSITORY.test(repository ?? '') || !SHA.test(testedSha ?? '') || !RUN_ID.test(runId ?? '') || !Number.isSafeInteger(attempt) || attempt < 1)
    return { ok: false, problems: [{ code: 'no-expected-identity', message: 'the gathering job has no valid repository, commit, run or attempt' }], cases: 0 };

  const usable = [];
  receipts.forEach((r, i) => {
    const invalid = r === null ? ['unreadable'] : validateReceipt(r);
    if (invalid.length) return fail('invalid-receipt', `receipt ${i + 1}: ${invalid.slice(0, 3).join('; ')}`);
    if (r.repository !== repository) fail('repository-mismatch', `receipt ${i + 1} is for another repository`);
    if (r.run === null) return fail('no-run-identity', `receipt ${i + 1} was not produced by a workflow run`);
    if (r.run.job !== SHARD_JOB) fail('job-mismatch', `receipt ${i + 1} is from job ${r.run.job}, not ${SHARD_JOB}`);
    if (r.shard === null) return fail('no-shard', `receipt ${i + 1} has no usable shard plan`);
    usable.push(r);
  });

  // The existing aggregation logic, unchanged: one record per slot, same
  // commit, run, attempt rule, verified, digest, every case exactly once.
  const summaries = usable.map((r) => ({
    available: r.outcome !== 'unavailable',
    record: {
      slot: r.shard.slot,
      total: r.shard.total,
      digest: r.shard.planDigest,
      planned: r.planned,
      completed: r.completed,
      commit: r.testedSha,
      run: r.run.id,
      attempt: r.run.attempt,
      verified: r.check.ok,
    },
  }));
  const set = reconcile(summaries, { total, commit: testedSha, run: runId, attempt });
  problems.push(...set.problems);
  // Skipped everywhere: every shard passed only by skipping.
  if (usable.length && usable.every((r) => r.counts && r.counts.skipped === r.counts.tests && r.counts.tests > 0))
    fail('all-skipped', 'every test in every shard was skipped');
  return { ok: problems.length === 0, problems, cases: set.cases ?? 0 };
}

/** The shard total from the one matrix value in the workflow (#484), or null. */
export function totalFromWorkflow(text) {
  const slots = shardMatrix(text);
  return slots && slots.length && slots.every((n, i) => n === i + 1) ? slots.length : null;
}

// ---- CLI ----

async function readClosedJson(path) {
  try {
    return parseJson(await readEvidenceText(path, 1024 ** 2));
  } catch {
    return null;
  }
}

async function main(argv, env) {
  const [command, ...rest] = argv;
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) {
      if (rest[i + 1] === undefined) throw new Error(`${rest[i]} needs a value`);
      flags[rest[i].slice(2)] = rest[++i];
    } else positional.push(rest[i]);
  }
  const repository = flags.repository ?? env.GITHUB_REPOSITORY;
  if (command === 'receipt') {
    const known = ['plan', 'shard', 'sha', 'repository', 'approved'];
    if (positional.length !== 2 || Object.keys(flags).some((k) => !known.includes(k)) || !flags.plan || !flags.shard || !flags.sha)
      throw new Error('Usage: browser-receipt.mjs receipt <results.json> <out.json> --plan <plan.json> --shard <slot> --sha <commit> [--repository owner/name] [--approved <skips.json>]');
    const [input, output] = positional;
    const approvedPath = flags.approved ?? fileURLToPath(new URL('../e2e-approved-skips.json', import.meta.url));
    const approved = approvedSkipsFromJson(await readClosedJson(approvedPath));
    let report = null;
    let unavailable = 'missing-or-invalid-report';
    try {
      report = JSON.parse(await readEvidenceText(input));
    } catch (error) {
      if (error?.code === 'too-large') unavailable = 'report-too-large';
    }
    const usable = report && Array.isArray(report.suites) && report.stats ? report : null;
    const receipt = browserReceipt(usable, {
      plan: await readClosedJson(flags.plan),
      slot: /^\d{1,2}$/.test(flags.shard) ? Number(flags.shard) : NaN,
      approved,
      repository,
      testedSha: flags.sha,
      run: runFromEnv(env),
      reason: report ? 'invalid-report' : unavailable,
    });
    const invalid = validateReceipt(receipt);
    if (invalid.length) throw new Error(`refusing to write an invalid receipt: ${invalid.join('; ')}`);
    try {
      assertNoSecrets(receipt);
    } catch {
      throw new Error('refusing to write a receipt containing sensitive text');
    }
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
    console.log(`browser-receipt: slot ${receipt.shard?.slot ?? '?'} of ${receipt.shard?.total ?? '?'}, outcome ${receipt.outcome}, ${receipt.check.ok ? 'verified' : `${receipt.check.problems.length} problem(s)`}`);
    return receipt.check.ok ? 0 : 1;
  }
  if (command === 'verify') {
    const known = ['sha', 'run', 'attempt', 'repository', 'workflow'];
    if (!positional.length || Object.keys(flags).some((k) => !known.includes(k)) || !flags.sha || !flags.run || !flags.attempt)
      throw new Error('Usage: browser-receipt.mjs verify <receipt.json>... --sha <commit> --run <id> --attempt <n> [--repository owner/name] [--workflow <ci.yml>]');
    const workflow = flags.workflow ?? fileURLToPath(new URL('../../.github/workflows/ci.yml', import.meta.url));
    const total = totalFromWorkflow(await readEvidenceText(workflow, 1024 ** 2).catch(() => ''));
    if (total === null) throw new Error('the shard matrix could not be read from the workflow');
    if (positional.length > 64) throw new Error('at most 64 receipts can be verified');
    const receipts = [];
    for (const path of positional) receipts.push(await readClosedJson(path));
    const result = verifyReceipts(receipts, { total, repository, testedSha: flags.sha, runId: flags.run, attempt: /^\d{1,6}$/.test(flags.attempt) ? Number(flags.attempt) : NaN });
    for (const p of result.problems) console.error(`browser-receipt: ${p.code}: ${p.message}`);
    console.log(`browser-receipt: ${result.ok ? 'verified' : 'not verified'}; ${receipts.length} receipt(s), ${total} slot(s), ${result.cases} case(s)`);
    return result.ok ? 0 : 1;
  }
  throw new Error('Usage: browser-receipt.mjs receipt|verify ...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`browser-receipt: ${e instanceof Error ? e.message : 'failed'}`);
      process.exit(2);
    },
  );
}
