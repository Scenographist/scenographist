#!/usr/bin/env node
// Failure fingerprints and verified repair linkage (SCENO-INT-25, #605).
//
// Input: test-events/v1 documents (SCENO-INT-04, #641): one at the commit
// where a failure was seen, one at the commit that claims to repair it.
// Output: repair-assessment/v1 records (advisory). A record binds
//
//   - a normalized failure fingerprint (suite, test file, assertion ID,
//     failure class: no message, stack, duration, commit or run in it, so the
//     same failing test has the same fingerprint at every commit);
//   - the before and after commits and the digest of the patch between them
//     (SHA-256 of `git diff --binary --full-index <before> <after>`);
//   - the reproduction receipt: the digest of the events at the before commit
//     that show the failure;
//   - the regression receipt: the digest of the events at the after commit,
//     from a different CI run, that show the same assertion passing.
//
// Status is one of:
//   verified    reproduced before, passing after, independent run, no new failures
//   rejected    the attempt is known not to work: still failing, new failures
//               introduced, an empty patch, or rejected by a reviewer
//   unverified  not enough evidence either way: not reproduced, the test is
//               missing or skipped after, or the after run is not independent
//
// Rejected attempts are negative knowledge: checkLedger() refuses a verified
// record for a (fingerprint, patch digest) pair that the ledger already
// rejected, so an approach that failed cannot later be blessed by re-running.
//
// Deleting, renaming or skipping the failing test is never a repair: the
// assertion must be present and passed at the after commit.
//
// This is not the shared repair/v1 record of #583 (schemas.mjs), which only
// repair-qualification.mjs writes, from trusted CI artifacts. An assessment
// reads loose files, so it has its own schema name and validateRepair() is its
// closed check. The test-events input is checked only for the fields read
// here; its full validation is validateTestEvents() in test-events.mjs.
//
// Usage:
//   node scripts/intelligence/repair.mjs fingerprints <events.json> [out.json]
//   node scripts/intelligence/repair.mjs verify <before-events.json> <after-events.json> <fingerprint> [out.json] [--root <repo>]
// Exit: 0 written (verify: verified); 1 written, not verified; 2 nothing written.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exactCommit, gitEvidence } from './evidence-git.mjs';

export const SCHEMA = 'sceno.intelligence.repair-assessment/v1';
export const EVENTS_SCHEMA = 'sceno.intelligence.test-events/v1';
export const FAILURE_CLASSES = ['assertion-failure', 'setup-failure'];
export const STATUSES = ['verified', 'rejected', 'unverified'];
export const REASONS = {
  verified: [],
  rejected: ['still-failing', 'introduced-failures', 'empty-patch', 'reviewer-rejected'],
  unverified: ['not-reproduced', 'assertion-missing', 'skipped-after', 'regression-not-independent'],
};
export const LEDGER_PROBLEMS = ['invalid-record', 'duplicate-record', 'verified-after-rejection'];

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^f_[0-9a-f]{32}$/;
export const ASSERTION = /^a_[0-9a-f]{32}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
export const FILE = /^(?!.*\/\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}\.test\.(?:ts|tsx|mjs|cjs|js)$/;
const SUITES = ['worker', 'client'];
const MAX_FINGERPRINTS = 10_000;

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keysAre = (v, keys) => plain(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** Canonical JSON: sorted keys, no whitespace. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plain(value))
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const digestOf = (record) => {
  const { digest: _digest, ...rest } = record;
  return sha256(canonical(rest));
};
const seal = (body) => ({ ...body, digest: digestOf(body) });

/**
 * The fields of a test-events document this module reads, checked closed
 * enough to trust them. Throws with a fixed message; the input is not echoed.
 */
export function readEvents(doc) {
  if (!plain(doc) || doc.schema !== EVENTS_SCHEMA) throw new Error('not a test-events/v1 document');
  if (!REPOSITORY.test(doc.repository ?? '') || !SHA1.test(doc.testedSha ?? '') || !SUITES.includes(doc.suite))
    throw new Error('test-events identity is invalid');
  if (!(doc.run === null || (keysAre(doc.run, ['id', 'attempt', 'job']) && /^\d{1,20}$/.test(doc.run.id) && Number.isSafeInteger(doc.run.attempt) && doc.run.attempt >= 1)))
    throw new Error('test-events run is invalid');
  if (!plain(doc.check) || doc.check.ok !== true) throw new Error('test-events document is not complete (check.ok is not true)');
  if (!Array.isArray(doc.files) || !Array.isArray(doc.events)) throw new Error('test-events files and events are required');
  for (const f of doc.files) if (!plain(f) || !FILE.test(f.file ?? '') || typeof f.outcome !== 'string') throw new Error('test-events file entry is invalid');
  const ids = new Set();
  for (const e of doc.events) {
    if (!plain(e) || !ASSERTION.test(e.id ?? '') || !FILE.test(e.file ?? '') || typeof e.outcome !== 'string') throw new Error('test-events event is invalid');
    if (ids.has(e.id)) throw new Error('test-events has a duplicate assertion ID');
    ids.add(e.id);
  }
  return doc;
}
/** The digest a repair record cites for an events document. */
export const eventsDigest = (doc) => sha256(canonical(doc));

/** "f_" + 32 hex of SHA-256 over repository, suite, class, file and assertion ID (or "" for a file). */
export function fingerprintId({ repository, suite, failureClass, file, assertionId }) {
  return `f_${sha256([repository, suite, failureClass, file, assertionId ?? ''].join('\0')).slice(0, 32)}`;
}

/**
 * Normalized failure fingerprints of one document, sorted by ID. An
 * assertion failure is fingerprinted by its assertion; a setup failure by its
 * file (its tests are setup-blocked, not separately failed).
 */
export function fingerprints(doc) {
  readEvents(doc);
  const out = new Map();
  const add = (failureClass, file, assertionId) => {
    const f = { repository: doc.repository, suite: doc.suite, failureClass, file, assertionId };
    out.set(fingerprintId(f), f);
  };
  for (const e of doc.events) if (e.outcome === 'assertion-failure') add('assertion-failure', e.file, e.id);
  for (const f of doc.files) if (f.outcome === 'setup-failure') add('setup-failure', f.file, null);
  if (out.size > MAX_FINGERPRINTS) throw new Error('too many failures to fingerprint');
  return [...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, f]) => ({ id, ...f }));
}

/** SHA-256 of the binary diff between two commits; throws when either is not a commit. */
export function patchDigest(root, before, after) {
  if (!SHA1.test(before) || !SHA1.test(after)) throw new Error('commits must be 40 lowercase hex characters');
  for (const rev of [before, after]) exactCommit(root, rev);
  const diff = gitEvidence(root, ['-c', 'core.quotePath=true', 'diff', '--binary', '--full-index', '--no-color',
    '--no-ext-diff', '--no-textconv', '--no-renames', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/',
    '--diff-algorithm=myers', '--unified=3', '--indent-heuristic', before, after, '--']);
  return { digest: sha256(diff), empty: diff.length === 0 };
}

const runOf = (doc) => (doc.run === null ? null : { id: doc.run.id, attempt: doc.run.attempt, job: doc.run.job });

/**
 * Judges one repair attempt for one fingerprint. `patch` is patchDigest()'s
 * result for (before.testedSha, after.testedSha).
 */
export function judgeRepair(fingerprint, before, after, patch) {
  readEvents(before);
  readEvents(after);
  if (!FINGERPRINT.test(fingerprint ?? '')) throw new Error('fingerprint must be f_ and 32 hex characters');
  if (before.repository !== after.repository || before.suite !== after.suite) throw new Error('before and after must be the same repository and suite');
  if (!plain(patch) || !SHA256.test(patch.digest ?? '') || typeof patch.empty !== 'boolean') throw new Error('patch digest is invalid');
  const seen = fingerprints(before).find((f) => f.id === fingerprint);
  const afterFailures = fingerprints(after);
  const beforeIds = new Set(fingerprints(before).map((f) => f.id));
  const introduced = afterFailures.filter((f) => !beforeIds.has(f.id)).map((f) => f.id);

  let status = 'verified';
  let reason = null;
  const fail = (s, r) => {
    if (status === 'verified' || (status === 'unverified' && s === 'rejected')) [status, reason] = [s, r];
  };
  if (!seen) fail('unverified', 'not-reproduced');
  else {
    if (patch.empty || before.testedSha === after.testedSha) fail('rejected', 'empty-patch');
    if (afterFailures.some((f) => f.id === fingerprint)) fail('rejected', 'still-failing');
    else if (seen.failureClass === 'assertion-failure') {
      const now = after.events.find((e) => e.id === seen.assertionId);
      if (!now) fail('unverified', 'assertion-missing');
      else if (now.outcome !== 'passed') fail('unverified', 'skipped-after');
    } else {
      const file = after.files.find((f) => f.file === seen.file);
      if (!file) fail('unverified', 'assertion-missing');
      else if (file.outcome !== 'passed') fail('unverified', 'skipped-after');
    }
    if (introduced.length) fail('rejected', 'introduced-failures');
    // Independence: both runs are CI runs, and the after run is another run.
    if (before.run === null || after.run === null || before.run.id === after.run.id) fail('unverified', 'regression-not-independent');
  }
  const failure = seen ?? { repository: before.repository, suite: before.suite, failureClass: null, file: null, assertionId: null };
  return seal({
    schema: SCHEMA,
    fingerprint: { id: fingerprint, failureClass: failure.failureClass, file: failure.file, assertionId: failure.assertionId },
    repository: before.repository,
    suite: before.suite,
    beforeSha: before.testedSha,
    afterSha: after.testedSha,
    patchDigest: patch.digest,
    status,
    reason,
    reproduction: { eventsDigest: eventsDigest(before), run: runOf(before) },
    regression: { eventsDigest: eventsDigest(after), run: runOf(after) },
    introduced: introduced.sort(),
  });
}

/** A reviewer's rejection of an approach: negative knowledge with no new test run. */
export function rejectAttempt(record) {
  if (validateRepair(record).length) throw new Error('invalid repair record');
  const { digest: _d, ...rest } = record;
  return seal({ ...rest, status: 'rejected', reason: 'reviewer-rejected' });
}

const validRun = (r) => r === null || (keysAre(r, ['id', 'attempt', 'job']) && /^\d{1,20}$/.test(r.id) && Number.isSafeInteger(r.attempt) && r.attempt >= 1 && /^[A-Za-z0-9_-]{1,100}$/.test(r.job));

/** Problem codes for a repair record; an empty list means it is valid. */
export function validateRepair(r) {
  if (!plain(r)) return ['not-an-object'];
  const p = [];
  if (!keysAre(r, ['schema', 'fingerprint', 'repository', 'suite', 'beforeSha', 'afterSha', 'patchDigest', 'status', 'reason', 'reproduction', 'regression', 'introduced', 'digest'])) p.push('fields');
  if (r.schema !== SCHEMA) p.push('schema');
  if (!REPOSITORY.test(r.repository ?? '')) p.push('repository');
  if (!SUITES.includes(r.suite)) p.push('suite');
  for (const k of ['beforeSha', 'afterSha']) if (!SHA1.test(r[k] ?? '')) p.push(k);
  if (!SHA256.test(r.patchDigest ?? '')) p.push('patch-digest');
  const f = r.fingerprint;
  if (!keysAre(f, ['id', 'failureClass', 'file', 'assertionId']) || !FINGERPRINT.test(f.id ?? '')) p.push('fingerprint');
  else if (f.failureClass === null) {
    if (f.file !== null || f.assertionId !== null || r.reason !== 'not-reproduced') p.push('fingerprint');
  } else {
    const assertionOk = f.failureClass === 'assertion-failure' ? ASSERTION.test(f.assertionId ?? '') : f.failureClass === 'setup-failure' && f.assertionId === null;
    if (!FAILURE_CLASSES.includes(f.failureClass) || !FILE.test(f.file ?? '') || !assertionOk) p.push('fingerprint');
    else if (fingerprintId({ repository: r.repository, suite: r.suite, failureClass: f.failureClass, file: f.file, assertionId: f.assertionId }) !== f.id) p.push('fingerprint-mismatch');
  }
  for (const k of ['reproduction', 'regression'])
    if (!keysAre(r[k], ['eventsDigest', 'run']) || !SHA256.test(r[k].eventsDigest ?? '') || !validRun(r[k].run)) p.push(k);
  if (!Array.isArray(r.introduced) || !r.introduced.every((i) => FINGERPRINT.test(i)) || canonical(r.introduced) !== canonical([...new Set(r.introduced)].sort())) p.push('introduced');
  if (!STATUSES.includes(r.status)) p.push('status');
  else if (r.status === 'verified' ? r.reason !== null : !REASONS[r.status].includes(r.reason)) p.push('reason');
  if (r.status === 'verified') {
    // A verified repair carries its own evidence: two different CI runs, two commits, nothing introduced.
    const a = r.reproduction?.run;
    const b = r.regression?.run;
    if (!a || !b || a.id === b.id || r.beforeSha === r.afterSha || (Array.isArray(r.introduced) && r.introduced.length) || r.fingerprint?.failureClass === null)
      p.push('verified-without-evidence');
  }
  if (r.reason === 'introduced-failures' && Array.isArray(r.introduced) && r.introduced.length === 0) p.push('reason');
  if (!SHA256.test(r.digest ?? '')) p.push('digest');
  else if (digestOf(r) !== r.digest) p.push('digest-mismatch');
  return [...new Set(p)];
}

/**
 * Checks an ordered ledger of repair records. A rejected (fingerprint, patch)
 * pair stays rejected: a later verified record for the same pair is refused.
 */
export function checkLedger(records) {
  const problems = [];
  const rejected = new Set();
  const seen = new Set();
  records.forEach((r, index) => {
    if (validateRepair(r).length) return problems.push({ code: 'invalid-record', index });
    if (seen.has(r.digest)) problems.push({ code: 'duplicate-record', index });
    seen.add(r.digest);
    const pair = `${r.fingerprint.id}:${r.patchDigest}`;
    if (r.status === 'rejected') rejected.add(pair);
    else if (r.status === 'verified' && rejected.has(pair)) problems.push({ code: 'verified-after-rejection', index });
  });
  return { ok: problems.length === 0, problems };
}

/** Patch digests already rejected for a fingerprint: approaches not to try again. */
export function rejectedApproaches(records, fingerprint) {
  return [...new Set(records.filter((r) => r.status === 'rejected' && r.fingerprint?.id === fingerprint).map((r) => r.patchDigest))].sort();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--root');
  const root = resolve(at >= 0 ? (argv.splice(at, 2)[1] ?? '') : '.');
  const read = (p) => JSON.parse(readFileSync(resolve(p), 'utf8'));
  const write = (out, value) => {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    if (out) writeFileSync(resolve(out), text);
    else process.stdout.write(text);
  };
  try {
    const [command, a, b, c, d] = argv;
    if (command === 'fingerprints' && a) {
      write(b, fingerprints(read(a)));
    } else if (command === 'verify' && a && b && c) {
      const before = readEvents(read(a));
      const after = readEvents(read(b));
      const candidate = judgeRepair(c, before, after, patchDigest(root, before.testedSha, after.testedSha));
      const record = candidate.status === 'verified'
        ? seal({ ...candidate, status: 'unverified', reason: 'regression-not-independent' })
        : candidate;
      write(d, record);
      process.exitCode = 1;
    } else {
      console.error('Usage: repair.mjs fingerprints <events.json> [out] | verify <before.json> <after.json> <fingerprint> [out] [--root <repo>]');
      process.exitCode = 2;
    }
  } catch (error) {
    // Fixed messages only: no paths, refs or document content.
    const known = /^(not a test-events|test-events|fingerprint must|before and after|patch digest|commits must|too many)/.test(error?.message ?? '');
    console.error(`repair: nothing written (${known ? error.message : 'unreadable input or not a commit in this repository'}).`);
    process.exitCode = 2;
  }
}
