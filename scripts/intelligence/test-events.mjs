#!/usr/bin/env node
// Structured test events from a Vitest JSON report (SCENO-INT-04, #584).
//
// Input: the report `vitest run --reporter=json --outputFile=<file>` writes for
// the worker suite (vitest.config.ts) or the client suite
// (vitest.client.config.ts); both use the same shape in Vitest 4.
// Output: one test-events/v1 document bound to the repository, the tested
// commit and, in CI, the run, attempt and job. Each assertion becomes one
// event with a stable ID and one of five outcomes:
//
//   passed             the test ran and passed
//   skipped            it.skip / describe.skip in a file whose setup succeeded
//   todo               it.todo
//   assertion-failure  the test body ran and failed
//   setup-blocked      the test never ran because its file's setup failed
//
// and each file gets one of: passed, failed (an assertion failed),
// setup-failure (import error, beforeAll/afterAll error, or a failed file with
// no failed assertion), skipped.
//
// Vitest reports the tests of a file whose beforeAll threw as "skipped", with
// the error only on the file. Read naively, a setup failure would look like an
// approved skip; here those tests are setup-blocked.
//
// Nothing free-form from the run leaves this module: failure messages, stack
// traces, stdout, file-level error messages and durations below 0 are dropped.
// What remains: repository-relative test file paths, test titles (from the
// source at the tested commit), outcomes, integer durations and counts.
//
// The closed schema is schemas/intelligence/test-events.v1.schema.json
// (#583); validateTestEvents() runs its shared validator, then this module's
// consistency checks.
//
// Usage:
//   node scripts/intelligence/test-events.mjs <vitest-report.json> <out.json>
//     --suite worker|client --sha <40-hex> [--repository owner/name] [--root <dir>]
// The run identity comes from GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_JOB
// when all three are valid, otherwise it is null (a local run).
// Exit: 0 written and consistent; 1 written with problems (check.ok false);
// 2 nothing written (unreadable report, bad arguments, no tested commit).
// Test failures are content, not problems: they do not change the exit code.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { escapeForbidden, parseJson } from './bounded-input.mjs';
import { assertionId, validate } from './schemas.mjs';
import { readEvidenceText } from './manifest.mjs';
import { MARKERS } from '../ci/artifact-check.mjs';
import { assertNoSecrets, MARK, redactString } from './redact.mjs';

export { assertionId };

export const SCHEMA = 'sceno.intelligence.test-events/v1';
export const SUITES = ['worker', 'client'];
export const EVENT_OUTCOMES = ['passed', 'skipped', 'todo', 'assertion-failure', 'setup-blocked'];
export const FILE_OUTCOMES = ['passed', 'failed', 'setup-failure', 'skipped'];
export const PROBLEM_CODES = [
  'empty-report',
  'unsafe-path',
  'unknown-file-status',
  'unknown-test-status',
  'invalid-title',
  'count-mismatch',
  'too-many',
];

const MAX_FILES = 20_000;
const MAX_ASSERTIONS = 200_000;
const MAX_PROBLEMS = 200;
const MAX_TITLE = 300;
const MAX_RAW_TITLE = 20_000;
const MAX_DEPTH = 20;

const SHA = /^[0-9a-f]{40}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const RUN_ID = /^\d{1,20}$/;
const JOB = /^[A-Za-z0-9_-]{1,100}$/;
const ID = /^a_[0-9a-f]{32}$/;
// Repository-relative test file: no leading slash or dot, no "..", no empty segment.
const FILE = /^(?!.*\/\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}\.test\.(?:ts|tsx|mjs|cjs|js)$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

const isInt = (v) => Number.isSafeInteger(v) && v >= 0;
const millis = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e10 ? Math.round(v) : null);
/**
 * A test title as it is published. The markers of the CI artifact check are masked too: a test may name
 * one in its title, and the check would then fail a job whose tests all passed.
 */
const redactTitle = (title) => MARKERS.reduce((text, { id, re }) => text.replace(new RegExp(re.source, 'g'), MARK(id)), redactString(title).text);


/** The repository-relative path of a reported file, or null when it is outside root or not a test file path. */
export function safeFile(name, root) {
  if (typeof name !== 'string' || !name || CONTROL.test(name)) return null;
  const rel = isAbsolute(name) ? relative(root, name) : name;
  if (!rel || isAbsolute(rel)) return null;
  const posix = rel.split(sep).join('/');
  return FILE.test(posix) ? posix : null;
}

// isWellFormed: a lone UTF-16 surrogate cannot be encoded as UTF-8 JSON (#583 refuses it).
const validTitle = (t) => typeof t === 'string' && t.length > 0 && t.length <= MAX_TITLE && t.isWellFormed() && !CONTROL.test(t);

/**
 * The text a title is published as, or null when it is not usable text. One
 * unusual title must not cost the evidence of a whole suite, so an empty one is
 * named, characters no reader accepts are spelled out, and a long one is cut
 * with a digest of the whole, which keeps two long titles apart. Sensitive text
 * is masked before the cut and the digest, so neither can carry a part of it.
 */
function publishedTitle(title) {
  if (typeof title !== 'string' || title.length > MAX_RAW_TITLE || !title.isWellFormed()) return null;
  if (title === '') return '(empty title)';
  const visible = escapeForbidden(title).replace(new RegExp(CONTROL.source, 'g'), (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const text = redactTitle(visible);
  if (text.length <= MAX_TITLE) return text;
  // Not in the middle of a character that takes two units.
  const cut = text.slice(0, 260).replace(/[\ud800-\udbff]$/, '');
  return `${cut}\u2026 (${text.length} characters, ${createHash('sha256').update(text).digest('hex').slice(0, 16)})`;
}

/** The run identity from GitHub's environment, or null when it is not complete and valid. */
export function runFromEnv(env) {
  const attempt = /^\d{1,6}$/.test(env.GITHUB_RUN_ATTEMPT ?? '') ? Number(env.GITHUB_RUN_ATTEMPT) : 0;
  if (!RUN_ID.test(env.GITHUB_RUN_ID ?? '') || attempt < 1 || !JOB.test(env.GITHUB_JOB ?? '')) return null;
  return { id: env.GITHUB_RUN_ID, attempt, job: env.GITHUB_JOB };
}

function checkIdentity({ suite, testedSha, repository, run }) {
  if (!SUITES.includes(suite)) throw new Error(`suite must be one of ${SUITES.join(', ')}`);
  if (!SHA.test(testedSha ?? '')) throw new Error('tested commit must be 40 lowercase hex characters');
  if (!REPOSITORY.test(repository ?? '')) throw new Error('repository must be owner/name');
  if (run !== null && !validRun(run)) throw new Error('run must be null or { id, attempt, job }');
}
const validRun = (run) =>
  run !== null &&
  typeof run === 'object' &&
  closedKeys(run, ['id', 'attempt', 'job']) &&
  RUN_ID.test(run.id ?? '') &&
  Number.isSafeInteger(run.attempt) &&
  run.attempt >= 1 &&
  run.attempt <= 999_999 &&
  JOB.test(run.job ?? '');

/**
 * The test-events document for a parsed Vitest JSON report. Throws when the
 * identity is invalid or the report is not a Vitest JSON report; content-level
 * problems are listed in `check` instead.
 */
export function testEvents(report, { suite, testedSha, repository, run = null, root = process.cwd() }) {
  checkIdentity({ suite, testedSha, repository, run });
  if (!report || typeof report !== 'object' || !Array.isArray(report.testResults) || !isInt(report.numTotalTests))
    throw new Error('not a Vitest JSON report (testResults and numTotalTests are required)');

  const problems = [];
  const add = (p) => problems.length < MAX_PROBLEMS && problems.push(p);
  const counts = { files: 0, assertions: 0, passed: 0, skipped: 0, todo: 0, assertionFailures: 0, setupFailures: 0, setupBlocked: 0 };
  const files = [];
  const events = [];
  const seen = new Map();
  let reported = 0;
  let unsafe = 0;

  if (report.testResults.length > MAX_FILES) add({ code: 'too-many' });
  for (const result of report.testResults.slice(0, MAX_FILES)) {
    const assertions = Array.isArray(result?.assertionResults) ? result.assertionResults : [];
    reported += assertions.length;
    const file = safeFile(result?.name, root);
    if (file === null) {
      // The path is not repeated: it may be outside the checkout.
      unsafe++;
      add({ code: 'unsafe-path' });
      continue;
    }
    const failedAssertion = assertions.some((a) => a?.status === 'failed');
    const message = typeof result.message === 'string' && result.message.length > 0;
    let outcome;
    if (result.status === 'failed') outcome = message || !failedAssertion ? 'setup-failure' : 'failed';
    // describe.skip leaves the file "passed" with nothing run.
    else if (result.status === 'passed') outcome = assertions.length && assertions.every((a) => ['skipped', 'pending', 'todo'].includes(a?.status)) ? 'skipped' : 'passed';
    else if (['skipped', 'pending', 'todo'].includes(result.status)) outcome = 'skipped';
    else {
      add({ code: 'unknown-file-status', file });
      outcome = 'setup-failure';
    }
    files.push({ file, outcome });
    counts.files++;
    if (outcome === 'setup-failure') counts.setupFailures++;

    for (const a of assertions) {
      if (counts.assertions >= MAX_ASSERTIONS) {
        add({ code: 'too-many' });
        break;
      }
      const ancestors = Array.isArray(a?.ancestorTitles) ? a.ancestorTitles : null;
      const titlePath = ancestors && ancestors.length < MAX_DEPTH ? [...ancestors, a?.title].map(publishedTitle) : null;
      if (!titlePath || !titlePath.every(validTitle)) {
        add({ code: 'invalid-title', file });
        continue;
      }
      let event;
      switch (a.status) {
        case 'passed':
          event = 'passed';
          break;
        case 'failed':
          event = 'assertion-failure';
          break;
        case 'skipped':
        case 'pending':
          event = outcome === 'setup-failure' ? 'setup-blocked' : 'skipped';
          break;
        case 'todo':
          event = 'todo';
          break;
        default:
          add({ code: 'unknown-test-status', file });
          continue;
      }
      const key = JSON.stringify([file, titlePath]);
      const occurrence = (seen.get(key) ?? 0) + 1;
      seen.set(key, occurrence);
      const id = assertionId(suite, file, titlePath, occurrence);
      counts.assertions++;
      counts[{ passed: 'passed', skipped: 'skipped', todo: 'todo', 'assertion-failure': 'assertionFailures', 'setup-blocked': 'setupBlocked' }[event]]++;
      events.push({ id, file, titlePath, occurrence, outcome: event, durationMs: event === 'passed' || event === 'assertion-failure' ? millis(a.duration) : null });
    }
  }

  if (!counts.files && !unsafe) add({ code: 'empty-report' });
  // The report's own totals must agree with what it lists: a truncated or
  // edited report does not.
  if (
    report.numTotalTests !== reported ||
    (isInt(report.numFailedTests) && report.numFailedTests !== assertionsWith(report, 'failed')) ||
    (isInt(report.numPassedTests) && report.numPassedTests !== assertionsWith(report, 'passed'))
  )
    add({ code: 'count-mismatch' });

  files.sort((a, b) => cmp(a.file, b.file));
  events.sort((a, b) => cmp(a.file, b.file) || cmp(a.id, b.id));
  return {
    schema: SCHEMA,
    repository,
    testedSha,
    suite,
    run,
    counts,
    files,
    events,
    check: { ok: problems.length === 0, problems },
  };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const assertionsWith = (report, status) =>
  report.testResults.reduce((n, r) => n + (Array.isArray(r?.assertionResults) ? r.assertionResults.filter((a) => a?.status === status).length : 0), 0);

// ---- Closed check (provisional until #583) ----

function closedKeys(obj, keys, optional = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const k = Object.keys(obj);
  return keys.every((key) => k.includes(key)) && k.every((key) => keys.includes(key) || optional.includes(key));
}

/**
 * Reasons a document is not a valid test-events/v1. Empty when valid.
 * The shared closed schema and validator (scripts/intelligence/schemas.mjs,
 * #583) run first, as "CODE at /path"; this module's own consistency checks
 * (counts, check.ok, identities) run after them.
 */
export function validateTestEvents(doc) {
  const shared = validate('test-events', doc).map((e) => `${e.code} at ${e.path || '/'}`);
  return [...shared, ...validateTestEventsLocal(doc)];
}

function validateTestEventsLocal(doc) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!closedKeys(doc, ['schema', 'repository', 'testedSha', 'suite', 'run', 'counts', 'files', 'events', 'check'])) return ['top-level fields are not exactly the test-events/v1 fields'];
  if (doc.schema !== SCHEMA) err('schema');
  if (!REPOSITORY.test(doc.repository ?? '')) err('repository');
  if (!SHA.test(doc.testedSha ?? '')) err('testedSha');
  if (!SUITES.includes(doc.suite)) err('suite');
  if (doc.run !== null && !validRun(doc.run)) err('run');
  const countKeys = ['files', 'assertions', 'passed', 'skipped', 'todo', 'assertionFailures', 'setupFailures', 'setupBlocked'];
  if (!closedKeys(doc.counts, countKeys) || !countKeys.every((k) => isInt(doc.counts[k]))) err('counts');
  if (!Array.isArray(doc.files) || !Array.isArray(doc.events)) return [...errors, 'files and events must be arrays'];

  const fileSet = new Set();
  for (const f of doc.files) {
    if (!closedKeys(f, ['file', 'outcome']) || !FILE.test(f.file ?? '') || !FILE_OUTCOMES.includes(f.outcome)) err('file entry');
    else if (fileSet.has(f.file)) err(`duplicate file ${f.file}`);
    else fileSet.add(f.file);
  }
  const ids = new Set();
  const tally = { passed: 0, skipped: 0, todo: 0, 'assertion-failure': 0, 'setup-blocked': 0 };
  const occurrences = new Map();
  const outcomeOf = new Map(doc.files.map((f) => [f.file, f.outcome]));
  for (const e of doc.events) {
    if (
      !closedKeys(e, ['id', 'file', 'titlePath', 'occurrence', 'outcome', 'durationMs']) ||
      !Number.isSafeInteger(e.occurrence) ||
      e.occurrence < 1 ||
      !ID.test(e.id ?? '') ||
      !fileSet.has(e.file) ||
      !Array.isArray(e.titlePath) ||
      e.titlePath.length < 1 ||
      e.titlePath.length > MAX_DEPTH ||
      !e.titlePath.every(validTitle) ||
      !EVENT_OUTCOMES.includes(e.outcome) ||
      !(e.durationMs === null || isInt(e.durationMs))
    ) {
      err('event entry');
      continue;
    }
    if (ids.has(e.id)) err(`duplicate id ${e.id}`);
    ids.add(e.id);
    if (e.id !== assertionId(doc.suite, e.file, e.titlePath, e.occurrence)) err(`id ${e.id} does not match its suite, file and titles`);
    tally[e.outcome]++;
    const key = JSON.stringify([e.file, e.titlePath]);
    occurrences.set(key, [...(occurrences.get(key) ?? []), e.occurrence]);
    if (e.durationMs !== null && e.outcome !== 'passed' && e.outcome !== 'assertion-failure') err(`duration on a ${e.outcome} event`);
    // Conflicting outcomes: a blocked test in a file whose setup succeeded, or a skip in one whose setup failed.
    const fo = outcomeOf.get(e.file);
    if (e.outcome === 'setup-blocked' && fo !== 'setup-failure') err(`setup-blocked event in ${fo} file`);
    if (e.outcome === 'skipped' && fo === 'setup-failure') err('skipped event in setup-failure file');
    if (e.outcome === 'assertion-failure' && fo !== 'failed' && fo !== 'setup-failure') err(`assertion-failure event in ${fo} file`);
  }
  // Occurrences of one title path are exactly 1..n.
  for (const list of occurrences.values()) if (list.sort((x, y) => x - y).some((n, i) => n !== i + 1)) err('occurrences of a title path are not 1..n');
  const c = doc.counts ?? {};
  if (
    c.files !== doc.files.length ||
    c.assertions !== doc.events.length ||
    c.passed !== tally.passed ||
    c.skipped !== tally.skipped ||
    c.todo !== tally.todo ||
    c.assertionFailures !== tally['assertion-failure'] ||
    c.setupBlocked !== tally['setup-blocked'] ||
    c.setupFailures !== doc.files.filter((f) => f.outcome === 'setup-failure').length
  )
    err('counts do not match files and events');
  const ch = doc.check;
  if (
    !closedKeys(ch, ['ok', 'problems']) ||
    !Array.isArray(ch.problems) ||
    ch.ok !== (ch.problems.length === 0) ||
    !ch.problems.every((p) => closedKeys(p, ['code'], ['file', 'id']) && PROBLEM_CODES.includes(p.code) && (p.file === undefined || FILE.test(p.file)) && (p.id === undefined || ID.test(p.id)))
  )
    err('check');
  return errors;
}

// ---- CLI ----

async function main(argv, env) {
  const [input, output, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--suite', '--sha', '--repository', '--root'].includes(rest[i]) || rest[i + 1] === undefined)
      throw new Error('Usage: test-events.mjs <vitest-report.json> <out.json> --suite worker|client --sha <commit> [--repository owner/name] [--root <dir>]');
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  if (!input || !output) throw new Error('Expected the Vitest report and the output path');
  let report;
  try {
    report = JSON.parse(await readEvidenceText(input));
  } catch (error) {
    if (error?.code === 'too-large') throw new Error('report is larger than 64 MiB');
    throw new Error('report is missing or not valid UTF-8 JSON');
  }
  const doc = testEvents(report, {
    suite: flags.suite,
    testedSha: flags.sha,
    repository: flags.repository ?? env.GITHUB_REPOSITORY,
    run: runFromEnv(env),
    root: resolve(flags.root ?? '.'),
  });
  const invalid = validateTestEvents(doc);
  if (invalid.length) throw new Error(`refusing to write an invalid document: ${invalid.slice(0, 5).join('; ')}`);
  try {
    assertNoSecrets(doc);
  } catch {
    throw new Error('refusing to write test events containing sensitive text');
  }
  const text = JSON.stringify(doc, null, 2) + '\n';
  try {
    parseJson(text);
  } catch (error) {
    throw new Error(`refusing to write a document that evidence readers refuse (${error?.code ?? 'unreadable'})`);
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, text);
  const c = doc.counts;
  console.log(
    `test-events ${doc.suite}: ${c.files} files, ${c.assertions} assertions (${c.passed} passed, ${c.skipped} skipped, ${c.todo} todo, ${c.assertionFailures} assertion failures, ${c.setupBlocked} setup-blocked; ${c.setupFailures} setup failures)`,
  );
  for (const p of doc.check.problems) console.error(`test-events: ${p.code}${p.file ? ` [${p.file}]` : ''}${p.id ? ` [${p.id}]` : ''}`);
  return doc.check.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      // The message is ours (argument and shape checks) or a JSON/file error naming the input path only.
      console.error(`test-events: ${e instanceof Error ? e.message : 'failed'}`);
      process.exit(2);
    },
  );
}
