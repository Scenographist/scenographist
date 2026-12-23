/** Admit repair evidence against pinned Git history and trusted CI receipts (#605). */
import { fingerprints, judgeRepair, patchDigest } from './repair.mjs';
import { fixCommits, gitEvidence } from './evidence-git.mjs';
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

const sorted = (values) => [...new Set(values)].sort();

/**
 * The raw member packages and independently obtained metadata are separate.
 * `history` is the caller's previously accepted qualification ledger.
 */
export function qualifyRepair({ root, fingerprint, reproduction, regression, trusted, recordedAt, history = [] }) {
  if (typeof recordedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(recordedAt) ||
    !Number.isFinite(Date.parse(recordedAt))) throw new Error('invalid recordedAt');
  const before = readWitness(reproduction, trusted.reproduction);
  const after = readWitness(regression, trusted.regression);
  const { doc: a } = before;
  const { doc: b } = after;
  const commits = fixCommits(root, a.testedSha, b.testedSha);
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
  const body = {
    schema: 'sceno.intelligence.repair-qualification/v1',
    status, reason, record,
    fingerprint,
    beforeSha: a.testedSha,
    afterSha: b.testedSha,
    patchSha256: patch.digest,
    reproduction: before.provenance,
    regression: after.provenance,
  };
  return { ...body, digest: recordDigest(body) };
}
