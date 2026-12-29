/** Admit repair evidence against pinned Git history and trusted CI receipts (#605). */
import { fingerprints, judgeRepair, patchDigest } from './repair.mjs';
import { fixCommits, gitEvidence, isAncestor, testMerge } from './evidence-git.mjs';
import { recordDigest, repairId, validate } from './schemas.mjs';
import { validateTestEvents } from './test-events.mjs';
import { verifiedJsonMember } from './verified-member.mjs';

function readWitness(package_, trusted) {
  const { document, provenance } = verifiedJsonMember(package_, trusted);
  if (validateTestEvents(document).length || !document.check.ok) throw new Error('incomplete test evidence');
  const { workflow } = provenance;
  if (document.testedSha !== provenance.testedSha || document.repository !== provenance.repository ||
    document.run?.id !== workflow.runId || document.run.attempt !== workflow.runAttempt || document.run.job !== workflow.job)
    throw new Error('test evidence origin mismatch');
  return { doc: document, provenance };
}

function unchangedTest(root, before, after, file) {
  try {
    const object = (sha) => gitEvidence(root, ['rev-parse', '--verify', `${sha}:${file}`]).toString().trim();
    const base = object(before);
    return base === object(after) && gitEvidence(root, ['cat-file', '-t', base]).toString().trim() === 'blob';
  } catch {
    return false;
  }
}

/** v1: both runs tested commits of `main`. v2: both tested merges of one pull request, named in `pull`. */
const V1 = 'sceno.intelligence.repair-qualification/v1';
const V2 = 'sceno.intelligence.repair-qualification/v2';
const KEYS = ['afterSha', 'beforeSha', 'digest', 'fingerprint', 'patchSha256', 'reason', 'record', 'regression', 'reproduction', 'schema', 'status'];
const PULL_KEYS = ['afterHeadSha', 'baseSha', 'beforeHeadSha', 'mainSha', 'number'];
const same = (value, keys) => !!value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();

/** Whether the outer shape is one this module writes. The contents and the digest are the reader's to check. */
export function knownQualification(value) {
  if (value?.schema === V1) return same(value, KEYS);
  return value?.schema === V2 && same(value, [...KEYS, 'pull']) && same(value.pull, PULL_KEYS) &&
    Number.isSafeInteger(value.pull.number) && value.pull.number > 0 &&
    PULL_KEYS.every((key) => key === 'number' || /^[0-9a-f]{40}$/.test(value.pull[key]));
}

/**
 * The pull request both runs belong to, or null for two runs on `main`.
 * `trusted.*.pull` comes from the run's API record; the merge's own parents
 * have to agree with it. A fork's run is refused: nobody reviewed the code
 * that wrote its report.
 */
function pullOf(root, before, after, trusted, repository) {
  const [a, b] = [trusted.reproduction.pull, trusted.regression.pull];
  if (a === undefined && b === undefined) return null;
  if (!same(a, ['headRepository', 'headSha', 'number']) || !same(b, ['headRepository', 'headSha', 'number']) ||
    !Number.isSafeInteger(a.number) || a.number < 1 || a.number !== b.number) throw new Error('both runs must belong to one pull request');
  if (a.headRepository !== repository || b.headRepository !== repository) throw new Error('pull request runs from a fork are not evidence');
  const [from, to] = [testMerge(root, before), testMerge(root, after)];
  if (from.headSha !== a.headSha || to.headSha !== b.headSha) throw new Error('test merge does not match the pull request head');
  return { number: a.number, baseSha: to.baseSha, beforeBaseSha: from.baseSha, beforeHeadSha: from.headSha, afterHeadSha: to.headSha, mainSha: trusted.mainSha };
}

// What decides how the suite runs, or feeds it. On `main` a change here was reviewed before the run; in a pull request it was not.
const TEST_SETUP = /^(?:\.github\/|scripts\/|vitest[^/]*$|vite\.config[^/]*$|wrangler\.toml$)|(?:^|\/)(?:test|tests|fixtures|__mocks__|__snapshots__)\/|test-utils?\.[a-z]+$/;
const TEST_FILE = /\.(?:test|spec)\.[a-z]+$/;
const DOCUMENT = /^docs\/|\.md$/;
const isSetup = (file) => TEST_SETUP.test(file) && !TEST_FILE.test(file);

function pullChanges(root, before, after) {
  const files = gitEvidence(root, ['diff', '--name-only', '--no-renames', '--no-relative', '-z', before, after, '--']).toString().split('\0').filter(Boolean);
  const commands = (sha) => {
    try {
      return recordDigest(JSON.parse(gitEvidence(root, ['cat-file', 'blob', `${sha}:package.json`]).toString()).scripts ?? {});
    } catch {
      return null;
    }
  };
  return {
    setup: files.some(isSetup) || (files.includes('package.json') && commands(before) !== commands(after)),
    product: files.some((file) => !isSetup(file) && !TEST_FILE.test(file) && !DOCUMENT.test(file)),
  };
}

const sorted = (values) => [...new Set(values)].sort();

/**
 * The raw member packages and independently obtained metadata are separate.
 * `history` is the caller's previously accepted qualification ledger.
 *
 * Both runs are runs on `main`, or both are runs of one pull request. For a
 * pull request the caller also gives `trusted.mainSha`, the current `main`, and
 * for each run `trusted.*.pull` `{ number, headSha, headRepository }`.
 */
export function qualifyRepair({ root, fingerprint, reproduction, regression, trusted, recordedAt, history = [] }) {
  if (typeof recordedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(recordedAt) ||
    !Number.isFinite(Date.parse(recordedAt))) throw new Error('invalid recordedAt');
  const before = readWitness(reproduction, trusted.reproduction);
  const after = readWitness(regression, trusted.regression);
  const { doc: a } = before;
  const { doc: b } = after;
  const pull = pullOf(root, a.testedSha, b.testedSha, trusted, a.repository);
  // A test merge has no history of its own: the fix is the branch's commits, and the merge that tested them ends the list.
  const commits = pull ? [...fixCommits(root, pull.beforeHeadSha, pull.afterHeadSha), b.testedSha] : fixCommits(root, a.testedSha, b.testedSha);
  const patch = patchDigest(root, a.testedSha, b.testedSha);
  const assessment = judgeRepair(fingerprint, a, b, patch);
  const target = fingerprints(a).find((f) => f.id === fingerprint);
  const observed = new Map(b.events.map((event) => [event.id, event.outcome]));
  const afterFiles = new Set(b.files.map((file) => file.file));
  const sameCoverage = a.files.every((file) => afterFiles.has(file.file)) &&
    a.events.every((event) => !['passed', 'assertion-failure'].includes(event.outcome) ||
      ['passed', 'assertion-failure'].includes(observed.get(event.id)));
  const runner = before.provenance.workflow;
  const check = after.provenance.workflow;
  let reason = assessment.reason;
  let status = assessment.status;
  let record = null;

  if (runner.runId === check.runId || runner.path !== check.path || runner.job !== check.job)
    [status, reason] = ['unverified', 'regression-not-independent'];
  else if (patch.empty) [status, reason] = ['unverified', 'empty-patch'];
  else if (target?.failureClass === 'setup-failure') [status, reason] = ['unverified', 'setup-failure-only'];
  else if (status === 'verified' && !sameCoverage) [status, reason] = ['unverified', 'regression-scope-reduced'];
  else if (status === 'verified' && !unchangedTest(root, a.testedSha, b.testedSha, target.file))
    [status, reason] = ['unverified', 'test-source-changed'];
  else if (pull && status === 'verified') {
    const changes = pullChanges(root, a.testedSha, b.testedSha);
    if (changes.setup) [status, reason] = ['unverified', 'test-setup-changed'];
    else if (!changes.product) [status, reason] = ['unverified', 'no-product-change'];
    else if (![pull.baseSha, pull.afterHeadSha].every((sha) => isAncestor(root, sha, pull.mainSha)))
      [status, reason] = ['unverified', 'not-on-main'];
  }
  // With another base the patch holds other people's changes too, so the result says nothing about this fix.
  if (pull && pull.beforeBaseSha !== pull.baseSha) [status, reason] = ['unverified', 'base-moved'];

  const failed = sorted(b.events.filter((event) => event.outcome === 'assertion-failure').map((event) => event.id));
  if (status === 'verified' && (failed.length || b.files.some((file) => file.outcome === 'setup-failure')))
    [status, reason] = ['unverified', 'regression-suite-failing'];
  if (status === 'rejected' && !failed.length) [status, reason] = ['unverified', 'setup-failure-only'];

  for (const prior of history) {
    if (validate('repair', prior).length) throw new Error('invalid prior repair');
    if (status === 'verified' && prior.status === 'rejected' && prior.repository === a.repository &&
      prior.failure.fingerprint === fingerprint && prior.fix.patchSha256 === patch.digest)
      [status, reason] = ['unverified', 'previously-rejected'];
  }

  if (status !== 'unverified') {
    const id = repairId({ fingerprint, beforeSha: a.testedSha, testedSha: b.testedSha, patchSha256: patch.digest });
    record = {
      schema: 'sceno.intelligence.repair/v1', repository: a.repository, testedSha: b.testedSha, run: b.run, id, status,
      failure: { fingerprint, beforeSha: a.testedSha, assertions: [target.assertionId], evidence: [recordDigest(a)] },
      fix: { commits, patchSha256: patch.digest },
      verification: {
        passed: observed.get(target.assertionId) === 'passed' ? [target.assertionId] : [],
        failed: failed.slice(0, 256),
        evidence: [recordDigest(b)],
      },
      recordedAt,
    };
    if (failed.length > 256 || validate('repair', record).length) throw new Error('repair evidence exceeds the shared contract');
  }
  const { beforeBaseSha: _checked, ...named } = pull ?? {};
  const body = {
    schema: pull ? V2 : V1,
    status, reason, record,
    fingerprint,
    beforeSha: a.testedSha,
    afterSha: b.testedSha,
    patchSha256: patch.digest,
    reproduction: before.provenance,
    regression: after.provenance,
    ...(pull ? { pull: named } : {}),
  };
  return { ...body, digest: recordDigest(body) };
}
