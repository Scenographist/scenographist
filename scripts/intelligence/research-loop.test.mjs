// Made-up gaps, findings and people. Real signatures, the real curriculum and the real leak check.
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AdmissionAuthority, MemoryStore, requestReview } from './admission.mjs';
import { encodePublicKey } from './authority.mjs';
import { discoverGaps } from './curriculum.mjs';
import { admitRepair, buildGeneration } from './memory.mjs';
import { diagnose, outcome, plan, SCHEMAS, screenFinding, standing } from './research-loop.mjs';
import { canonicalJson, recordDigest } from './schemas.mjs';
import { digest as sealedDigest } from './sealed-eval.mjs';

const load = (path) => JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8'));
const code = (fn) => { try { fn(); } catch (error) { return error.code; } return 'accepted'; };
const hash = (n) => String(n).padStart(64, '0');
const policy = { minRuns: 3, maxFindings: 2, maxDays: 10, ratings: { openings: { userImpact: 3, correctnessRisk: 5 }, routes: { userImpact: 5, correctnessRisk: 2 }, 'audio-timing': { userImpact: 4, correctnessRisk: 4 } } };
const curriculum = { ...load('curriculum/curriculum.json'), capabilities: ['audio-timing', 'openings', 'routes'].map((id) => ({ id, levels: 1, requires: [] })) };
const at = '2027-01-04T09:00:00.000Z';
const trial = (task, without, supplied) => ({ task, without, supplied, reference: hash(1) });
const [no, yes] = [[false, false, false], [true, true, true]];

const entry = (() => { const c = load('memory/admission.json').cases.find((x) => x.repair.id === 'rep-door-width'); return admitRepair(c.repair, c.review).entry; })();
const g1 = buildGeneration({ parent: null, round: 1, baseSha: 'a'.repeat(40), entries: [] }).generation;
const g2 = buildGeneration({ parent: g1.digest, round: 2, baseSha: 'a'.repeat(40), entries: [entry] }).generation;
const tasks = curriculum.capabilities.flatMap(({ id }) => [1, 2, 3, 4].map((n) => ({ id: `${id}-${n}`, capability: id, level: 1, introducedRound: 4 })));
const results = (generation, passing) => tasks.map(({ id }) => ({ generation: generation.digest, task: id, passed: passing.includes(id), score: passing.includes(id) ? 1 : 0 }));
const report = discoverGaps({ curriculum, generation: g1, approved: [g1.digest], entries: [entry], tasks, results: results(g1, ['routes-1']) });
const planned = (trials, over = {}) => plan({ report, curriculum, diagnosis: diagnose(trials, policy), policy: { ...policy, ...over }, at });

test('missing knowledge and failed reasoning are told apart by supplying the fact', () => {
  const { causes, exposed } = diagnose([trial('a', no, yes), trial('b', no, no), trial('c', no, [true, false, true]), trial('d', [false, true, false], yes), trial('e', [false], [true])], policy);
  assert.deepEqual(causes, { a: 'missing-knowledge', b: 'failed-reasoning', c: 'unstable', d: 'unstable', e: 'undetermined' });
  assert.deepEqual(exposed, ['a', 'b', 'c', 'd', 'e'], 'a task with a reference is spent, whatever it showed');
  assert.equal(code(() => diagnose([trial('a', no, yes), trial('a', no, no)], policy)), 'trials');
});

test('the owner sets every limit; a missing one is refused', () => {
  for (const key of ['minRuns', 'maxFindings', 'maxDays', 'ratings']) {
    assert.equal(code(() => diagnose([], { ...policy, [key]: null })), 'policy', key);
    const { [key]: _, ...rest } = policy;
    assert.equal(code(() => diagnose([], rest)), 'policy', key);
  }
});

test('assignments go by impact and risk, and never name a task', () => {
  const out = planned([trial('routes-2', no, yes), trial('openings-1', no, yes), trial('openings-2', no, no), trial('audio-timing-1', no, yes)]);
  // audio 4*4 = 16, openings 3*5 = 15, routes 5*2 = 10
  assert.deepEqual(out.assignments.map((a) => a.capability), ['audio-timing', 'openings', 'routes']);
  assert.deepEqual(out.assignments[1].causes, { 'missing-knowledge': 1, 'failed-reasoning': 1, unstable: 0, undetermined: 2 });
  assert.equal(out.assignments[0].dueBy, '2027-01-14T09:00:00.000Z');
  const shown = JSON.stringify(out);
  for (const { id } of tasks) assert.ok(!shown.includes(id), id);
});

test('a gap that research cannot close goes to a person, and an unrated one waits', () => {
  const out = planned([trial('openings-1', no, no), trial('routes-2', no, yes)], { ratings: {} });
  assert.deepEqual(out.assignments, []);
  assert.deepEqual(out.unrated, [{ capability: 'routes', level: 1 }]);
  assert.deepEqual(out.forPerson.map((item) => item.capability).sort(), ['audio-timing', 'openings']);
});

// ---- findings
const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 5)]), format: 'der', type: 'pkcs8' });
const manifest = load('int-03/manifest/golden-artifact.json');
const suite = load('sealed-eval/suite.json');
const oracle = load('sealed-eval/oracle.json');
const assignment = planned([trial('routes-2', no, yes)]).assignments[0];
const rights = { retrieval: 'granted', evaluation: 'unverified', 'repair-guidance': 'denied', training: 'denied', basis: 'Licence text read', verifiedBy: 'rights-clerk' };
const make = (over = {}) => ({ schema: SCHEMAS.finding, assignment: recordDigest(assignment), topic: 'corridor-width', value: '1200 mm', statement: 'The guide gives 1200 mm.',
  source: { id: 'route-review-notes', locator: 'section 2', digest: hash(2) }, rights, author: 'collector-a', at: '2027-01-05T09:00:00.000Z', expiresAt: '2027-06-01T00:00:00.000Z', ...over });
const verified = (finding, over = {}) => ({ schema: SCHEMAS.verification, finding: recordDigest(finding), verifier: 'verifier-a', outcome: 'confirmed', receipt: hash(3), at: '2027-01-06T09:00:00.000Z', ...over });
const screened = (finding, by = 'evaluator-a') => screenFinding(finding, { suite, oracle, by, at: '2027-01-06T09:00:00.000Z' });
const NOW = Date.parse('2027-01-10T00:00:00Z');

function desk(reviewer = 'reviewer-a') {
  const publicKeys = [{ keyId: reviewer, identity: 'reviewer', algorithm: 'Ed25519', publicKey: encodePublicKey(createPublicKey(key)), status: 'active' }];
  const authority = new AdmissionAuthority({ store: new MemoryStore(), publicKeys });
  const by = { role: 'reviewer', principal: reviewer };
  const approve = (finding, { bytes = canonicalJson(finding), decision = 'approved' } = {}) => {
    const holds = { ...manifest, members: [{ path: 'finding.json', size: Buffer.byteLength(bytes), sha256: recordDigest(finding) }] };
    const pending = requestReview({ repository: holds.repository, testedSha: holds.testedSha, subject: { kind: 'manifest', digest: recordDigest(holds) }, producer: { role: 'collector', principal: 'collector-a' }, at: '2027-01-07T09:00:00Z' });
    authority.submit(pending);
    const record = authority.decide(pending.id, recordDigest(pending), { decision, reviewer: by, rights: decision === 'approved' ? { retrieval: 'granted', evaluation: 'granted', 'repair-guidance': 'granted', training: 'denied' } : undefined, at: '2027-01-07T10:00:00Z', keyId: reviewer, privateKey: key, killSwitchEngaged: false });
    return { finding: recordDigest(finding), admissionId: record.id, manifest: holds };
  };
  const revoke = (item) => { const record = authority.get(item.admissionId); authority.revoke(record.id, recordDigest(record), { by, reason: 'incorrect', at: '2027-01-08T09:00:00Z', keyId: reviewer, privateKey: key }); };
  return { authority, approve, revoke };
}
const judge = (finding, { d = desk(), now = NOW, verifications = [verified(finding)], screens, admissions, ...over } = {}) => standing({
  assignments: [assignment], findings: [finding], verifications, screens: screens ?? [screened(finding)], admissions: admissions ?? [d.approve(finding)], suite: sealedDigest(suite), ...over }, { authority: d.authority, now })[0];

test('a finding is admitted only when nothing is missing, with no more rights than both sides give', () => {
  const finding = make();
  const got = judge(finding);
  assert.equal(got.status, 'admitted');
  assert.deepEqual(got.rights, { retrieval: 'granted', evaluation: 'denied', 'repair-guidance': 'denied', training: 'denied' });
  for (const [over, missing] of [[{ screens: [] }, 'screen'], [{ verifications: [] }, 'verification'], [{ admissions: [] }, 'admission'], [{ verifications: [verified(finding, { outcome: 'not-run', receipt: null })] }, 'verification']]) {
    const row = judge(finding, over);
    assert.equal(row.status, 'proposed');
    assert.deepEqual(row.needs, [missing]);
    assert.equal(row.rights, null);
  }
  assert.deepEqual(judge(make({ rights: { ...rights, retrieval: 'unverified' } })).needs, ['rights', 'admission']);
});

test('the author, verifier, screener and reviewer are different', () => {
  const finding = make();
  assert.deepEqual(judge(finding, { verifications: [verified(finding, { verifier: 'collector-a' })] }).needs, ['verification']);
  assert.equal(code(() => screened(finding, 'collector-a')), 'not-independent');
  assert.deepEqual(judge(finding, { screens: [{ ...screened(finding), by: 'collector-a' }] }).needs, ['screen']);
  assert.deepEqual(judge(finding, { d: desk('verifier-a') }).needs, ['admission']);
  assert.deepEqual(judge(finding, { d: desk('evaluator-a') }).needs, ['admission']);
  assert.deepEqual(judge(make({ rights: { ...rights, verifiedBy: 'collector-a' } }), { verifications: [], screens: [] }).reasons, ['rights-basis']);
});

test('bounds, dates, sources and form are enforced', () => {
  const reason = (over) => judge(make(over), { verifications: [], screens: [], now: Date.parse('2027-02-01T00:00:00Z') }).reasons[0];
  assert.equal(reason({ assignment: hash(9) }), 'no-assignment');
  assert.equal(reason({ source: { id: 'some-blog', locator: 'x', digest: hash(2) } }), 'source-not-allowed');
  assert.equal(reason({ at: '2027-01-15T09:00:00.000Z' }), 'outside-the-assignment-dates');
  assert.equal(reason({ at: '2027-01-01T09:00:00.000Z' }), 'outside-the-assignment-dates');
  assert.equal(judge(make({ at: '2027-01-11T09:00:00.000Z' }), { verifications: [], screens: [] }).reasons[0], 'outside-the-assignment-dates', 'dated in the future');
  assert.equal(reason({ rights: { ...rights, training: 'granted' } }), 'rights');
  assert.equal(reason({ extra: 1 }), 'fields');
  const three = [1, 2, 3].map((n) => make({ topic: `topic-${n}`, at: `2027-01-05T09:00:0${n}.000Z` }));
  const rows = standing({ assignments: [assignment], findings: three.toReversed(), suite: sealedDigest(suite) }, { authority: desk().authority, now: NOW });
  assert.deepEqual(rows.map((row) => [row.finding, row.reasons[0]]), three.map((f, i) => [recordDigest(f), i === 2 ? 'over-the-limit' : undefined]));
});

test('a hidden answer or the canary is refused, without saying which', () => {
  for (const statement of ['See shared/playback/ticks.ts', `x ${oracle.canary}`]) {
    const finding = make({ statement });
    const screen = screened(finding);
    assert.equal(screen.clean, false);
    assert.deepEqual(Object.keys(screen).sort(), ['at', 'by', 'clean', 'finding', 'schema', 'suite', 'unchecked']);
    assert.deepEqual(judge(finding, { screens: [screen, { ...screen, clean: true, by: 'evaluator-b' }] }).reasons, ['holds-a-hidden-answer']);
  }
  const finding = make();
  assert.deepEqual(judge(finding, { suite: hash(8) }).needs, ['screen'], 'a new suite needs a new check');
});

test('withdrawal, expiry, refutation and revocation count at once', () => {
  const finding = make();
  assert.equal(judge(finding, { withdrawn: [recordDigest(finding)] }).status, 'withdrawn');
  assert.equal(judge(finding, { now: Date.parse(finding.expiresAt) }).status, 'expired');
  assert.equal(judge(finding, { now: Date.parse(finding.expiresAt) - 1 }).status, 'admitted');
  assert.equal(judge(finding, { verifications: [verified(finding), verified(finding, { verifier: 'verifier-b', outcome: 'refuted' })] }).status, 'refuted');
  const d = desk();
  const item = d.approve(finding);
  assert.equal(judge(finding, { d, admissions: [item] }).status, 'admitted');
  d.revoke(item);
  assert.deepEqual(judge(finding, { d, admissions: [item] }).needs, ['admission']);
});

test('an approval of other bytes, or a rejection, admits nothing', () => {
  const finding = make();
  const d = desk();
  const other = d.approve(make({ value: '900 mm' }));
  assert.deepEqual(judge(finding, { d, admissions: [{ ...other, finding: recordDigest(finding) }] }).needs, ['admission']);
  const swapped = { ...other.manifest, members: [{ path: 'finding.json', size: 1, sha256: recordDigest(finding) }] };
  assert.deepEqual(judge(finding, { d, admissions: [{ ...other, finding: recordDigest(finding), manifest: swapped }] }).needs, ['admission'], 'a manifest nobody approved');
  const e = desk();
  assert.deepEqual(judge(finding, { d: e, admissions: [e.approve(finding, { decision: 'rejected' })] }).needs, ['admission']);
});

test('findings that disagree both wait, and agreement is no conflict', () => {
  const run = (value) => {
    const d = desk();
    const pair = [make(), make({ value, author: 'collector-b', source: { id: 'opening-schedule-guide', locator: 'p. 4', digest: hash(4) } })];
    return standing({ assignments: [assignment], findings: pair, verifications: pair.map((f) => verified(f)), screens: pair.map((f) => screened(f)), admissions: pair.map((f) => d.approve(f)), suite: sealedDigest(suite) }, { authority: d.authority, now: NOW }).map((row) => row.status);
  };
  assert.deepEqual(run('900 mm'), ['contradicted', 'contradicted']);
  assert.deepEqual(run('1200 mm'), ['admitted', 'admitted']);
});

test('progress is measured without the exposed tasks, and shared without naming any', () => {
  const both = [...results(g1, ['routes-1']), ...results(g2, ['routes-2', 'routes-3', 'openings-1'])];
  const args = { curriculum, before: g1, after: g2, approved: [g1.digest, g2.digest], entries: [entry], tasks, results: both };
  const { summary, detail } = outcome({ ...args, exposed: ['routes-2', 'openings-1'] });
  assert.deepEqual([summary.tasks, summary.removedAsExposed, summary.improved, summary.regressed], [10, 2, 1, 1]);
  assert.deepEqual([detail.improved, detail.regressed], [['routes-3'], ['routes-1']]);
  const shown = JSON.stringify(summary);
  for (const { id } of tasks) assert.ok(!shown.includes(id), id);
  assert.equal(code(() => outcome({ ...args, exposed: tasks.map((task) => task.id) })), 'no-fresh-tasks');
  assert.equal(code(() => outcome({ ...args })), 'exposed');
});
