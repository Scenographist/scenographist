/**
 * Consistent and intermittent failures (SCENO-INT-25, #605).
 *
 * repair.mjs accepts one independent pass as a repair. A test that fails only
 * sometimes can give that pass without any fix. This module reads several
 * trusted runs of ONE commit and says, per failure fingerprint, whether the
 * failure repeats. It is advisory: it changes no repair record and no gate.
 */
import { ASSERTION, FILE, fingerprintId, fingerprints } from './repair.mjs';
import { recordDigest, validate } from './schemas.mjs';
import { validateTestEvents } from './test-events.mjs';
import { verifiedJsonMember } from './verified-member.mjs';

export const SCHEMA = 'sceno.intelligence.intermittence/v1';
export const VERDICTS = ['consistent', 'intermittent', 'not-established'];
/** Failing runs needed, with no pass, before a failure is called consistent. */
export const MIN_CONSISTENT = 3;
const MAX_RUNS = 64;

function readRun({ package: evidence, trusted }) {
  const { document, provenance } = verifiedJsonMember(evidence, trusted);
  if (validateTestEvents(document).length || !document.check.ok) throw new Error('incomplete test evidence');
  const { workflow } = provenance;
  if (document.testedSha !== provenance.testedSha || document.repository !== provenance.repository ||
    document.run?.id !== workflow.runId || document.run.attempt !== workflow.runAttempt || document.run.job !== workflow.job)
    throw new Error('test evidence origin mismatch');
  return { document, workflow };
}

/** What one run says about one failure: it happened, it did not, or the test did not really run. */
function observe(document, failure) {
  if (fingerprints(document).some((f) => f.id === failure.id)) return 'failed';
  if (failure.assertionId === null) return document.files.some((f) => f.file === failure.file && ['passed', 'failed'].includes(f.outcome)) ? 'passed' : 'not-run';
  return document.events.find((e) => e.id === failure.assertionId)?.outcome === 'passed' ? 'passed' : 'not-run';
}

/**
 * `runs` is a list of `{ package: { manifest, bytes }, trusted }`, as in
 * qualifyRepair(). All must be the same commit, suite, workflow and job. A
 * re-run (a new attempt) counts as a separate run.
 */
export function classifyRuns(runs) {
  if (!Array.isArray(runs) || runs.length < 2 || runs.length > MAX_RUNS) throw new Error('between 2 and 64 runs are needed');
  const read = runs.map(readRun);
  const [{ document: first, workflow }] = read;
  const seen = new Set();
  for (const { document: d, workflow: w } of read) {
    if (d.repository !== first.repository || d.testedSha !== first.testedSha || d.suite !== first.suite || w.path !== workflow.path || w.job !== workflow.job)
      throw new Error('runs are not of the same commit, suite and job');
    const key = `${w.runId}/${w.runAttempt}`;
    if (seen.has(key)) throw new Error('the same run was given twice');
    seen.add(key);
  }
  const failures = new Map();
  for (const { document } of read) for (const f of fingerprints(document)) failures.set(f.id, f);
  const order = read.map(({ document, workflow: w }) => ({ id: w.runId, attempt: w.runAttempt, eventsDigest: recordDigest(document) }))
    .sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)) || a.attempt - b.attempt);
  const body = {
    schema: SCHEMA, repository: first.repository, testedSha: first.testedSha, suite: first.suite,
    workflow: { path: workflow.path, job: workflow.job }, runs: order,
    failures: [...failures.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((f) => {
      const seenAs = read.map(({ document }) => observe(document, f));
      const count = (outcome) => seenAs.filter((o) => o === outcome).length;
      const failed = count('failed'), passed = count('passed');
      return { fingerprint: f.id, failureClass: f.failureClass, file: f.file, assertionId: f.assertionId,
        failed, passed, notRun: count('not-run'),
        verdict: passed > 0 ? 'intermittent' : failed >= MIN_CONSISTENT ? 'consistent' : 'not-established' };
    }),
  };
  return { ...body, digest: recordDigest(body) };
}

const HEX64 = /^[0-9a-f]{64}$/;
const keysAre = (v, keys) => Object.keys(v).sort().join() === keys;
const text = (v, pattern) => typeof v === 'string' && pattern.test(v);
const ascending = (list, before) => list.every((v, i) => i === 0 || before(list[i - 1], v));

function originOk(r) {
  return text(r.repository, /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/) && text(r.testedSha, /^[0-9a-f]{40}$/) && ['worker', 'client'].includes(r.suite) &&
    keysAre(r.workflow, 'job,path') && text(r.workflow.path, /^\.github\/workflows\/[A-Za-z0-9_.-]{1,100}\.ya?ml$/) && text(r.workflow.job, /^[A-Za-z0-9_-]{1,100}$/);
}

/** 2 to 64 different runs, in order, each with its own events. */
function runsOk(runs) {
  return Array.isArray(runs) && runs.length >= 2 && runs.length <= MAX_RUNS &&
    runs.every((x) => keysAre(x, 'attempt,eventsDigest,id') && text(x.id, /^\d{1,20}$/) && Number.isSafeInteger(x.attempt) && x.attempt >= 1 && text(x.eventsDigest, HEX64)) &&
    ascending(runs, (a, b) => BigInt(a.id) < BigInt(b.id) || (a.id === b.id && a.attempt < b.attempt)) &&
    new Set(runs.map((x) => x.eventsDigest)).size === runs.length;
}

const sourceOk = (f) => text(f.file, FILE) &&
  (f.failureClass === 'assertion-failure' ? text(f.assertionId, ASSERTION) : f.failureClass === 'setup-failure' && f.assertionId === null);

/**
 * Problems with a report, including verdicts that do not follow from their
 * counts. The report is not signed: this checks that it is well formed, not
 * that its runs took place. Only classifyRuns() checks the runs themselves.
 */
export function validateIntermittence(r) {
  try {
    const { digest, ...body } = r;
    if (r.schema !== SCHEMA || Object.keys(body).sort().join() !== 'failures,repository,runs,schema,suite,testedSha,workflow') return ['fields'];
    if (!HEX64.test(digest) || recordDigest(body) !== digest) return ['digest'];
    if (!originOk(r)) return ['origin'];
    if (!runsOk(r.runs)) return ['runs'];
    const n = r.runs.length;
    const bad = r.failures.filter((f) => {
      const counts = [f.failed, f.passed, f.notRun];
      return !keysAre(f, 'assertionId,failed,failureClass,file,fingerprint,notRun,passed,verdict') || !sourceOk(f) || !counts.every((c) => Number.isSafeInteger(c) && c >= 0) || f.failed < 1 || counts.reduce((a, b) => a + b) !== n ||
        f.fingerprint !== fingerprintId({ repository: r.repository, suite: r.suite, failureClass: f.failureClass, file: f.file, assertionId: f.assertionId }) ||
        f.verdict !== (f.passed > 0 ? 'intermittent' : f.failed >= MIN_CONSISTENT ? 'consistent' : 'not-established');
    });
    return bad.length || !ascending(r.failures, (a, b) => a.fingerprint < b.fingerprint) ? ['failures'] : [];
  } catch {
    return ['malformed'];
  }
}

/**
 * Whether a verified repair rests on a failure known to repeat. `repair` is a
 * #583 repair/v1 record; `report` covers its before commit. A malformed record
 * of either kind is refused.
 */
export function repairSupport(repair, report) {
  if (validateIntermittence(report).length) throw new Error('invalid intermittence report');
  if (validate('repair', repair).length) throw new Error('invalid repair record');
  if (repair.status !== 'verified') return { support: 'none', reason: 'repair-not-verified' };
  if (repair.repository !== report.repository || repair.failure.beforeSha !== report.testedSha) return { support: 'none', reason: 'different-commit' };
  const failure = report.failures.find((f) => f.fingerprint === repair.failure.fingerprint);
  if (!failure) return { support: 'none', reason: 'failure-not-observed' };
  return failure.verdict === 'consistent' ? { support: 'supported', reason: null }
    : { support: 'weak', reason: failure.verdict === 'intermittent' ? 'intermittent-before-repair' : 'too-few-runs' };
}
