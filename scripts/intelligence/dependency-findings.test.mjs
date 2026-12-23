// Dependency findings and deltas (SCENO-INT-27, #607).
// Synthetic advisories only: the packages and GHSA IDs below are made up
// (syntactically valid), and the outage case uses a closed loopback port.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonical,
  classify,
  delta,
  findingId,
  fromDependencyReview,
  fromNpmAudit,
  validateDelta,
  validateFindings,
  withRemediations,
} from './dependency-findings.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, 'fixtures/dependency-findings');
import { recordDigest, repairId } from './schemas.mjs';
const REPO = 'Scenographist/scenographist';
const BASE = '1'.repeat(40);
const HEAD = '2'.repeat(40);
const G1 = 'GHSA-2p57-rm9w-gvfp';
const G2 = 'GHSA-3q8x-vh5m-c7wj';
const G3 = 'GHSA-4v6r-xf9c-hwm2';
const zero = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
/** The shape `npm audit --json` (npm 10, report version 2) prints. */
const npmReport = (vulnerabilities) => {
  const counts = { ...zero };
  for (const v of Object.values(vulnerabilities)) counts[v.severity]++;
  counts.total = Object.keys(vulnerabilities).length;
  return JSON.stringify({ auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: counts } });
};
const adv = (ghsa, severity, range = '<1.2.3') => ({ source: 1, name: 'x', dependency: 'x', title: 'Synthetic advisory <script>', url: `https://github.com/advisories/${ghsa}`, severity, range });
const audit = (vulnerabilities, status = 1) => classify({ status, stdout: npmReport(vulnerabilities) });
const twoFindings = {
  'example-direct': { name: 'example-direct', severity: 'high', isDirect: true, via: [adv(G1, 'high')], range: '<1.2.3', nodes: ['node_modules/example-direct'], fixAvailable: true },
  'example-transitive': { name: 'example-transitive', severity: 'moderate', isDirect: false, via: ['example-direct'], range: '*', nodes: ['node_modules/example-transitive'], fixAvailable: false },
};
const opts = (sha) => ({ repository: REPO, sha, run: { id: '300', attempt: 1, job: 'npm-audit' } });

test('npm audit findings are normalized with stable IDs and no registry free text', () => {
  const doc = fromNpmAudit(audit(twoFindings), opts(HEAD));
  assert.deepEqual(validateFindings(doc), []);
  assert.equal(doc.evaluation, 'evaluated');
  assert.deepEqual(doc.counts, { critical: 0, high: 1, moderate: 1, low: 0, info: 0 });
  const direct = doc.findings.find((f) => f.package === 'example-direct');
  assert.equal(direct.id, findingId('example-direct', G1));
  assert.equal(direct.ghsa, G1);
  assert.equal(direct.direct, true);
  assert.equal(direct.fixAvailable, true);
  const transitive = doc.findings.find((f) => f.package === 'example-transitive');
  assert.equal(transitive.id, findingId('example-transitive', 'via:example-direct'));
  assert.equal(transitive.fixAvailable, false);
  assert.ok(!JSON.stringify(doc).includes('Synthetic advisory'), 'advisory titles are not stored');
  // Golden: byte-stable output.
  const golden = JSON.parse(readFileSync(join(FIXTURES, 'npm-audit.findings.json'), 'utf8'));
  assert.equal(canonical(doc), canonical(golden));
});

test('a clean audit is evaluated with zero counts', () => {
  const doc = fromNpmAudit(audit({}, 0), opts(BASE));
  assert.deepEqual(validateFindings(doc), []);
  assert.equal(doc.evaluation, 'evaluated');
  assert.deepEqual(doc.findings, []);
  assert.deepEqual(doc.counts, { critical: 0, high: 0, moderate: 0, low: 0, info: 0 });
});

test('an outage is not-evaluated with null counts, never an empty clean report', () => {
  const outage = classify({ status: 1, stdout: JSON.stringify({ message: 'request failed, reason: connect ECONNREFUSED 127.0.0.1:9', error: { summary: '', detail: '' } }) });
  const doc = fromNpmAudit(outage, opts(HEAD));
  assert.deepEqual(validateFindings(doc), []);
  assert.equal(doc.evaluation, 'not-evaluated');
  assert.equal(doc.reason, 'registry-unavailable');
  assert.equal(doc.counts, null);
  assert.deepEqual(doc.findings, []);
  const garbage = fromNpmAudit(classify({ status: 0, stdout: 'not json' }), opts(HEAD));
  assert.equal(garbage.evaluation, 'not-evaluated');
  assert.equal(garbage.reason, 'no-report');
});

test('a report whose packages cannot all be kept is incomplete, not clean', () => {
  const odd = { 'Bad Name': { name: 'Bad Name', severity: 'high', via: [adv(G1, 'high')] } };
  const doc = fromNpmAudit(audit(odd), opts(HEAD));
  assert.equal(doc.evaluation, 'not-evaluated');
  assert.equal(doc.reason, 'report-incomplete');
  // npm failed but counted nothing: also incomplete.
  const failedEmpty = fromNpmAudit(classify({ status: 1, stdout: npmReport({}) }), opts(HEAD));
  assert.equal(failedEmpty.reason, 'report-incomplete');
});

test('dependency review: added vulnerable packages are findings; removed ones are not', () => {
  const all = JSON.parse(readFileSync(join(FIXTURES, 'vulnerable-changes.json'), 'utf8'));
  const changes = all.filter((c) => c.ecosystem === 'npm');
  // The fixture also adds a vulnerable Python package: that review is not clean and not fully readable here.
  assert.equal(changes.length, all.length - 1);
  assert.deepEqual([fromDependencyReview(all, opts(HEAD))].map((d) => [d.evaluation, d.reason, d.counts, d.findings.length]), [['not-evaluated', 'unsupported-ecosystem', null, 0]]);
  const doc = fromDependencyReview(changes, opts(HEAD));
  assert.deepEqual(validateFindings(doc), []);
  assert.deepEqual(doc.findings.map((f) => [f.package, f.ghsa, f.version]), [
    ...[['example-direct', G1, '1.2.0'], ['example-new', G3, '0.4.0']].sort((a, b) => (findingId(a[0], a[1]) < findingId(b[0], b[1]) ? -1 : 1)),
  ]);
  // The same advisory on the same package has the same ID from either source.
  const fromAudit = fromNpmAudit(audit(twoFindings), opts(HEAD));
  assert.ok(fromAudit.findings.some((f) => f.id === findingId('example-direct', G1)));
  assert.ok(doc.findings.some((f) => f.id === findingId('example-direct', G1)));
  // No output, or output that is not an array: not evaluated.
  assert.equal(fromDependencyReview(null, { ...opts(HEAD), unavailable: 'review-unavailable' }).reason, 'review-unavailable');
  assert.equal(fromDependencyReview({ error: 'x' }, opts(HEAD)).reason, 'review-output-invalid');
  assert.throws(() => fromDependencyReview(null, { ...opts(HEAD), unavailable: 'whatever' }));
});

test('delta: new, persisting and resolved between two evaluated documents', () => {
  const base = fromNpmAudit(audit(twoFindings), opts(BASE));
  const fixedDirect = { 'example-other': { name: 'example-other', severity: 'low', isDirect: true, via: [adv(G2, 'low')], range: '<2.0.0', fixAvailable: true }, 'example-transitive': twoFindings['example-transitive'] };
  const head = fromNpmAudit(audit(fixedDirect), opts(HEAD));
  const d = delta(base, head);
  assert.deepEqual(validateDelta(d), []);
  assert.equal(d.comparable, true);
  assert.deepEqual(d.new, [findingId('example-other', G2)]);
  assert.deepEqual(d.persisting, [findingId('example-transitive', 'via:example-direct')]);
  assert.deepEqual(d.resolved, [findingId('example-direct', G1)]);
  const original = JSON.parse(readFileSync(join(here, 'fixtures/int-03/repair/golden-verified.json'), 'utf8'));
  const repair = {
    ...original, testedSha: HEAD,
    id: repairId({ fingerprint: original.failure.fingerprint, beforeSha: BASE, testedSha: HEAD, patchSha256: original.fix.patchSha256 }),
    failure: { ...original.failure, beforeSha: BASE },
    fix: { ...original.fix, commits: [HEAD] },
  };
  const r = withRemediations(d, { [findingId('example-direct', G1)]: repair });
  assert.deepEqual(validateDelta(r), []);
  assert.deepEqual(r.remediations, [{ findingId: findingId('example-direct', G1), resolvedAt: HEAD, repair: recordDigest(repair) }]);
  assert.throws(() => withRemediations(d, { [findingId('example-other', G2)]: repair }), /resolved finding/);
  assert.throws(() => withRemediations(d, { [findingId('example-direct', G1)]: recordDigest(repair) }), /verified for the same/);
  assert.throws(() => withRemediations(d, { [findingId('example-direct', G1)]: original }), /same repository and revision/);
});

test('an outage at head resolves nothing: the delta is not comparable', () => {
  const base = fromNpmAudit(audit(twoFindings), opts(BASE));
  const outage = fromNpmAudit(classify({ status: 1, stdout: '', stderr: 'npm error code ENOTFOUND\n' }), opts(HEAD));
  const d = delta(base, outage);
  assert.deepEqual(validateDelta(d), []);
  assert.equal(d.comparable, false);
  assert.equal(d.reason, 'head-not-evaluated');
  assert.deepEqual([d.new, d.persisting, d.resolved], [[], [], []]);
  assert.throws(() => withRemediations(d), /not comparable/);
  assert.equal(delta(outage, base).reason, 'base-not-evaluated');
  const review = fromDependencyReview([], opts(HEAD));
  assert.equal(delta(base, review).reason, 'source-mismatch');
});

test('validators refuse outage-with-zero counts, tampering, unknown fields and fake resolutions', () => {
  const ok = fromNpmAudit(audit(twoFindings), opts(HEAD));
  const outage = fromNpmAudit(classify({ status: 1, stdout: '', stderr: 'npm error code ECONNRESET\n' }), opts(HEAD));
  const reseal = (v) => {
    const { digest: _d, ...rest } = v;
    return { ...rest, digest: createHash('sha256').update(canonical(rest)).digest('hex') };
  };
  const bad = [
    ['outage reported as zero', reseal({ ...outage, counts: { critical: 0, high: 0, moderate: 0, low: 0, info: 0 } }), 'outage-with-counts'],
    ['outage with findings', reseal({ ...outage, findings: ok.findings }), 'outage-with-findings'],
    ['tampered', { ...ok, sha: BASE }, 'digest-mismatch'],
    ['unknown field', reseal({ ...ok, title: 'x' }), 'fields'],
    ['counts that disagree', reseal({ ...ok, counts: { ...ok.counts, high: 0 } }), 'counts-mismatch'],
    ['finding with free text', reseal({ ...ok, findings: [{ ...ok.findings[0], title: 'x' }, ok.findings[1]] }), 'finding'],
    ['finding id for another advisory', reseal({ ...ok, findings: [{ ...ok.findings[0], ghsa: G3, url: `https://github.com/advisories/${G3}` }, ok.findings[1]].sort((a, b) => (a.id < b.id ? -1 : 1)) }), 'finding-id'],
    ['link to another site', reseal({ ...ok, findings: ok.findings.map((f) => ({ ...f, url: 'https://example.invalid/advisory' })) }), 'finding'],
    ['link without an advisory', reseal({ ...ok, findings: ok.findings.map((f) => ({ ...f, ghsa: null })) }), 'finding'],
    ['list in place of a version', reseal({ ...ok, findings: ok.findings.map((f) => ({ ...f, version: ['1.0.0'] })) }), 'finding'],
    ['free text as the job name', reseal({ ...ok, run: { id: '1', attempt: 1, job: 'a <b>job</b> name' } }), 'run'],
    ['list in place of a run id', reseal({ ...ok, run: { id: ['1'], attempt: 1, job: 'audit' } }), 'run'],
    ['unsorted findings', reseal({ ...ok, findings: [...ok.findings].reverse() }), 'finding-order'],
  ];
  for (const [name, value, code] of bad) assert.ok(validateFindings(value).includes(code), `${name}: ${validateFindings(value)}`);
  const d = delta(ok, outage);
  const dBad = [
    ['not comparable with results', reseal({ ...d, resolved: [ok.findings[0].id] }), 'not-comparable-with-results'],
    ['overlap', reseal({ ...delta(fromNpmAudit(audit(twoFindings), opts(BASE)), ok), new: [ok.findings[0].id] }), 'overlap'],
    ['remediation not resolved', reseal({ ...delta(fromNpmAudit(audit(twoFindings), opts(BASE)), ok), remediations: [{ findingId: ok.findings[0].id, resolvedAt: HEAD, repair: null }] }), 'remediation'],
  ];
  for (const [name, value, code] of dBad) assert.ok(validateDelta(value).includes(code), `${name}: ${validateDelta(value)}`);
});

test('the CLI writes review and delta documents with the documented exit codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dependency-findings-'));
  try {
    const script = join(here, 'dependency-findings.mjs');
    const cli = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_RUN_ID: '', GITHUB_RUN_ATTEMPT: '', GITHUB_JOB: '' } });
    const changes = JSON.parse(readFileSync(join(FIXTURES, 'vulnerable-changes.json'), 'utf8'));
    writeFileSync(join(dir, 'npm.json'), JSON.stringify(changes.filter((c) => c.ecosystem === 'npm')));
    const r1 = cli('review', join(dir, 'npm.json'), join(dir, 'head.json'), '--sha', HEAD);
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(cli('review', join(FIXTURES, 'vulnerable-changes.json'), join(dir, 'mixed.json'), '--sha', HEAD).status, 1);
    const r2 = cli('review', '-', join(dir, 'base.json'), '--sha', BASE, '--unavailable', 'review-unavailable');
    assert.equal(r2.status, 1);
    const d = cli('delta', join(dir, 'base.json'), join(dir, 'head.json'), join(dir, 'delta.json'));
    assert.equal(d.status, 1);
    assert.equal(JSON.parse(readFileSync(join(dir, 'delta.json'), 'utf8')).reason, 'base-not-evaluated');
    const bad = cli('review', join(FIXTURES, 'vulnerable-changes.json'), join(dir, 'x.json'), '--sha', 'HEAD');
    assert.equal(bad.status, 2);
    assert.doesNotMatch(bad.stderr, /vulnerable-changes|dependency-findings-/);
    // The outage path runs the real npm audit against a closed loopback port: no registry is reached.
    const outage = cli('audit', join(dir, 'outage.json'), '--sha', HEAD, '--', '--registry', 'http://127.0.0.1:9/');
    assert.equal(outage.status, 1, outage.stderr);
    const doc = JSON.parse(readFileSync(join(dir, 'outage.json'), 'utf8'));
    assert.equal(doc.evaluation, 'not-evaluated');
    assert.equal(doc.counts, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('uncertain dependency evidence cannot appear clean or resolve a change-only finding', () => {
  const row = { change_type: 'added', ecosystem: 'npm', name: 'example-direct', version: '1.0.0',
    vulnerabilities: [{ advisory_ghsa_id: G1, severity: 'high', advisory_url: `https://github.com/advisories/${G1}?untrusted=private-fixture` }] };
  const review = fromDependencyReview([row], opts(BASE));
  assert.equal(review.findings[0].url, `https://github.com/advisories/${G1}`);
  assert.equal(delta(review, fromDependencyReview([], opts(HEAD))).reason, 'change-report-only');
  assert.equal(fromDependencyReview([{ ...row, vulnerabilities: [{}] }], opts(HEAD)).reason, 'review-output-invalid');
  for (const ecosystem of ['pip', 'actions', 'unknown'])
    assert.equal(fromDependencyReview([{ ...row, ecosystem }], opts(HEAD)).reason, 'unsupported-ecosystem');
  assert.equal(fromDependencyReview([{ ...row, ecosystem: 'pip', change_type: 'removed' }], opts(HEAD)).evaluation, 'evaluated');
  assert.equal(fromDependencyReview([{ ...row, ecosystem: 'pip', vulnerabilities: [] }], opts(HEAD)).evaluation, 'evaluated');
  const full = fromNpmAudit(audit(twoFindings), opts(BASE));
  assert.equal(delta(full, full).reason, 'same-revision');
  const source = audit(twoFindings);
  const invalidCounts = { ...source, counts: { ...source.counts, critical: -1, high: 2 } };
  assert.equal(fromNpmAudit(invalidCounts, opts(HEAD)).reason, 'report-incomplete');
  const partial = structuredClone(source);
  partial.packages[0].advisories.push({ url: 'https://example.invalid/unidentified' });
  assert.equal(fromNpmAudit(partial, opts(HEAD)).reason, 'report-incomplete');
  const duplicate = [row, { ...row, version: '2.0.0' }];
  assert.equal(fromDependencyReview(duplicate, opts(HEAD)).reason, 'review-output-invalid');
  assert.equal(fromDependencyReview([...duplicate].reverse(), opts(HEAD)).reason, 'review-output-invalid');
});

test('one npm advisory with several affected ranges is one finding, not an incomplete report', () => {
  const url = 'https://github.com/advisories/GHSA-2p57-rm9w-gvfp';
  const report = (advisories) => ({
    kind: 'findings', reason: null, counts: { critical: 0, high: 0, moderate: 1, low: 0, info: 0, total: 1 },
    packages: [{ name: 'example-ranges', severity: 'moderate', range: '<7.8.6', direct: false, fix: 'none', via: [], advisories }],
  });
  const entries = [{ url, severity: 'moderate', range: '>=7.0.0 <7.8.6' }, { url, severity: 'high', range: '>=6.0.0 <6.3.2' }];
  const doc = fromNpmAudit(report(entries), opts(HEAD));
  assert.deepEqual(validateFindings(doc), []);
  assert.equal(doc.evaluation, 'evaluated');
  assert.equal(doc.findings.length, 1);
  assert.equal(doc.findings[0].version, '>=6.0.0 <6.3.2 || >=7.0.0 <7.8.6');
  assert.equal(doc.findings[0].severity, 'high');
  // The order npm lists them in does not change the document.
  assert.equal(fromNpmAudit(report([...entries].reverse()), opts(HEAD)).digest, doc.digest);
  // Too long to join, or an unusable range: the package's range, never a dropped finding.
  const many = Array.from({ length: 12 }, (_, i) => ({ url, severity: 'moderate', range: `>=${i}.0.0 <${i}.9.9` }));
  for (const list of [many, [...entries, { url, severity: 'low', range: '' }]]) assert.equal(fromNpmAudit(report(list), opts(HEAD)).findings[0].version, '<7.8.6');
});
