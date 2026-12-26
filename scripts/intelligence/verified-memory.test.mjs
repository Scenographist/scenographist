import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AdmissionAuthority, MemoryStore, requestReview } from './admission.mjs';
import { encodePublicKey } from './authority.mjs';
import { buildGeneration } from './memory.mjs';
import { recordDigest, repairId } from './schemas.mjs';
import { VerifiedMemory } from './verified-memory.mjs';

const repository = 'Scenographist/scenographist';
const before = 'b'.repeat(40);
const after = 'a'.repeat(40);
const fingerprint = 'f_' + 'e'.repeat(32);
const reviewer = { role: 'reviewer', principal: 'reviewer-local' };
const producer = { role: 'producer', principal: 'producer-local' };
const key = (seed) => createPrivateKey({
  key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seed)]),
  format: 'der', type: 'pkcs8',
});
const reviewerKey = key(7);
const publicKeys = [[reviewer, reviewerKey], [producer, key(8)]].map(([actor, privateKey]) => ({
  keyId: actor.principal, identity: actor.role, algorithm: 'Ed25519', status: 'active',
  publicKey: encodePublicKey(createPublicKey(privateKey)),
}));
const rights = { 'repair-guidance': 'granted', evaluation: 'granted', retrieval: 'denied', training: 'denied' };
const curriculum = JSON.parse(readFileSync(new URL('./fixtures/curriculum/curriculum.json', import.meta.url), 'utf8'));
const tasks = Array.from({ length: 6 }, (_, i) => ({
  id: 'task-' + i, capability: 'openings', level: 1, introducedRound: 10,
}));

function fixture({ limits, clock } = {}) {
  const authority = new AdmissionAuthority({ store: new MemoryStore(), publicKeys });
  const qualified = new Map();
  const evaluations = new Map();
  const memory = new VerifiedMemory({
    authority, qualificationOf: (digest) => qualified.get(digest), evaluationOf: (digest) => evaluations.get(digest),
    repository, baselineSha: before, tasks, curriculum, limits, clock,
  });
  function qualification({ status = 'verified', payload = 'c', verifier = 'regression-local', sourceTasks = [], grant = rights, reason = 'synthetic fixture', at = '2026-12-20T10:00:00Z', recordedAt = '2026-12-20T09:00:00Z' } = {}) {
    const patchSha256 = payload.repeat(64);
    const assertion = 'a_' + '1'.repeat(32);
    const repair = {
      schema: 'sceno.intelligence.repair/v1', repository, testedSha: after, run: null, status,
      id: repairId({ fingerprint, beforeSha: before, testedSha: after, patchSha256 }),
      failure: { fingerprint, beforeSha: before, assertions: [assertion], evidence: ['2'.repeat(64)] },
      fix: { commits: [after], patchSha256 },
      verification: { passed: status === 'verified' ? [assertion] : [], failed: status === 'rejected' ? [assertion] : [], evidence: ['3'.repeat(64)] },
      recordedAt,
    };
    const body = {
      schema: 'sceno.intelligence.repair-qualification/v1', status, reason, record: repair,
      fingerprint, beforeSha: before, afterSha: after, patchSha256,
      reproduction: { workflow: { runId: 1001 } }, regression: { workflow: { runId: 1002 } },
    };
    const digest = recordDigest(body);
    qualified.set(digest, { verifier, sourceTasks });
    const pending = requestReview({
      repository, testedSha: after, subject: { kind: 'repair', digest: recordDigest(repair) }, producer, at,
    });
    authority.submit(pending);
    const admission = authority.decide(pending.id, recordDigest(pending), {
      decision: 'approved', reviewer, rights: grant, killSwitchEngaged: false, at: at.replace(/:00:00Z$/, ':30:00Z'),
      keyId: reviewer.principal, privateKey: reviewerKey,
    });
    return { receipt: { ...body, digest }, admission };
  }
  const candidate = (parent, entries) => buildGeneration({ parent: parent.digest, round: parent.round + 1, baseSha: after, entries }).generation;
  function evidence(purpose, generations, adjust = (rows) => rows) {
    const subjects = [...new Set(generations.map((g) => g.digest))].sort();
    // In promotion receipts every older generation fails task-5, which the newest passes.
    const newest = Math.max(...generations.map((g) => g.round));
    const older = new Set(purpose === 'promotion' ? generations.filter((g) => g.round < newest).map((g) => g.digest) : []);
    const results = adjust(subjects.flatMap((generation) => tasks.map(({ id }) => {
      const passed = !(older.has(generation) && id === 'task-5');
      return { generation, task: id, passed, score: passed ? 1 : 0 };
    })));
    const receipt = { repository, admissionEpoch: authority.epoch(), purpose, generations: subjects, results, tasksDigest: recordDigest(tasks) };
    const digest = recordDigest(receipt);
    evaluations.set(digest, receipt);
    return digest;
  }
  return { memory, authority, qualified, qualification, candidate, evidence };
}

test('memory admission binds a qualified patch to signed independent purpose rights', () => {
  const { memory, qualification, qualified } = fixture();
  const good = qualification();
  const tampered = { ...good.receipt, reason: 'changed' };
  assert.equal(memory.admit(tampered, good.admission.id).code, 'invalid-qualification');
  assert.equal(memory.admit(good.receipt, 'unknown').code, 'admission-or-rights');
  const proof = qualified.get(good.receipt.digest);
  qualified.delete(good.receipt.digest);
  assert.equal(memory.admit(good.receipt, good.admission.id).code, 'untrusted-qualification');
  qualified.set(good.receipt.digest, proof);
  assert.equal(memory.admit(good.receipt, good.admission.id).entry.kind, 'repair');
  const failed = qualification({ payload: 'd', status: 'rejected' });
  assert.equal(memory.admit(failed.receipt, failed.admission.id).entry.kind, 'negative');
  const same = qualification({ payload: '1', verifier: reviewer.principal });
  assert.equal(memory.admit(same.receipt, same.admission.id).code, 'not-independent');
  const forbidden = qualification({ payload: '2', grant: { ...rights, 'repair-guidance': 'denied' } });
  assert.equal(memory.admit(forbidden.receipt, forbidden.admission.id).code, 'admission-or-rights');
});

test('promotion rejects forged generations, out-of-range and duplicate scores and reference contamination', () => {
  const { memory, qualification, candidate, evidence } = fixture();
  const good = qualification({ sourceTasks: ['task-0', 'task-1'] });
  const repaired = memory.admit(good.receipt, good.admission.id).entry;
  const root = memory.active();
  const invented = candidate(root, [{ id: 'f'.repeat(64) }]);
  assert.equal(memory.promote(invented, null).code, 'unadmitted-or-rights');
  const trained = candidate(root, [repaired]);
  assert.equal(memory.promote(trained, root.digest).code, 'untrusted-evaluation');
  const duplicate = evidence('promotion', [trained, root], (rows) => [...rows.slice(1), rows[1]]);
  assert.equal(memory.promote(trained, duplicate).code, 'untrusted-evaluation');
  const invalidScore = evidence('promotion', [trained, root], ([first, ...rest]) => [{ ...first, score: 1.5 }, ...rest]);
  assert.equal(memory.promote(trained, invalidScore).code, 'untrusted-evaluation');
  const result = memory.promote(trained, evidence('promotion', [trained, root]));
  assert.equal(result.code, 'not-promoted');
  assert.deepEqual(result.decision.excluded.map(({ task }) => task), ['task-0', 'task-1']);

  const fixture2 = fixture();
  const other = fixture2.qualification({ sourceTasks: ['task-0'] });
  const entry = fixture2.memory.admit(other.receipt, other.admission.id).entry;
  const anchor = fixture2.memory.active();
  const first = fixture2.candidate(anchor, [entry]);
  assert.equal(fixture2.memory.promote(first, fixture2.evidence('promotion', [first, anchor])).ok, true);
  const second = fixture2.candidate(first, []);
  const next = fixture2.memory.promote(second, fixture2.evidence('promotion', [second, first, anchor]));
  assert.deepEqual(next.decision.excluded, [{ task: 'task-0', reason: 'contaminated' }]);
  assert.equal(next.ok, true);
});

test('curriculum, comparison and revocation share the installed generation and authority epoch', () => {
  const { memory, authority, qualification, candidate, evidence } = fixture();
  const good = qualification();
  const entry = memory.admit(good.receipt, good.admission.id).entry;
  const root = memory.active();
  const child = candidate(root, [entry]);
  const promotion = evidence('promotion', [root, child]);
  assert.equal(memory.promote(child, promotion).ok, true);
  const score = evidence('curriculum', [child]);
  const staleRootScore = evidence('curriculum', [root]);
  const report = memory.assess(score);
  assert.equal(report.ok, true);
  assert.equal(report.progression.state.openings, 1);
  assert.equal(memory.assess(score).code, 'evaluation-used');
  const failing = evidence('curriculum', [child], (rows) => rows.map((r) => ({ ...r, passed: false, score: 0 })));
  const gaps = memory.assess(failing);
  assert.equal(gaps.progression.state.openings, 0);
  assert.deepEqual(gaps.requests.find((r) => r.kind === 'research').allowedSources, [...curriculum.approvedSources].sort());
  const comparison = evidence('comparison', [root, child]);
  assert.equal(memory.compare(root.digest, comparison).report.tasks, tasks.length);
  assert.equal(memory.rollback(root.digest).ok, true);
  assert.equal(memory.assess(score).code, 'untrusted-evaluation');
  assert.equal(memory.promote(child, promotion).code, 'evaluation-used');
  const requalified = evidence('promotion', [root, child], (rows) => rows.map((row) => ({ ...row, score: 0.9 })));
  assert.equal(memory.promote(child, requalified).ok, true);
  authority.revoke(good.admission.id, recordDigest(good.admission), {
    by: reviewer, reason: 'rights-withdrawn', at: '2026-12-20T12:00:00Z', keyId: reviewer.principal, privateKey: reviewerKey,
  });
  assert.equal(memory.active().digest, root.digest);
  assert.equal(memory.assess(staleRootScore).code, 'untrusted-evaluation');
  assert.equal(memory.promote(child, promotion).code, 'unadmitted-or-rights');
  assert.equal(memory.compare(child.digest, comparison).code, 'not-approved');
});


test('a later positive claim cannot hide a recorded unsuccessful version of the same patch', () => {
  const { memory, qualification, candidate, evidence } = fixture();
  const bad = qualification({ status: 'rejected' });
  const good = qualification();
  assert.equal(memory.admit(bad.receipt, bad.admission.id).entry.kind, 'negative');
  const entry = memory.admit(good.receipt, good.admission.id).entry;
  const root = memory.active();
  const child = candidate(root, [entry]);
  assert.equal(memory.promote(child, evidence('promotion', [root, child])).code, 'conflicting-knowledge');
  assert.equal(memory.active().digest, root.digest);
});

test('promotion needs a fresh task that newly passes: ties are held, including when every task fails', () => {
  const { memory, qualification, candidate, evidence } = fixture();
  const good = qualification();
  const root = memory.active();
  const child = candidate(root, [memory.admit(good.receipt, good.admission.id).entry]);
  for (const passed of [true, false]) {
    const tie = evidence('promotion', [root, child], (rows) => rows.map((row) => ({ ...row, passed, score: passed ? 1 : 0 })));
    const held = memory.promote(child, tie);
    assert.equal(held.code, 'not-promoted');
    assert.deepEqual(held.decision.reasons.map((r) => r.code), ['no-improvement']);
  }
  assert.equal(memory.active().digest, root.digest);
});

test('a withdrawn claim is refused even when the same patch is recorded, qualified and signed again', () => {
  const { memory, authority, qualification } = fixture();
  const good = qualification();
  const entry = memory.admit(good.receipt, good.admission.id).entry;
  authority.revoke(good.admission.id, recordDigest(good.admission), {
    by: reviewer, reason: 'incorrect', at: '2026-12-20T12:00:00Z', keyId: reviewer.principal, privateKey: reviewerKey,
  });
  const again = qualification({ reason: 'second look', at: '2026-12-20T13:00:00Z', recordedAt: '2026-12-20T12:30:00Z' });
  assert.notEqual(again.receipt.digest, good.receipt.digest);
  assert.notEqual(again.admission.id, good.admission.id);
  assert.equal(memory.admit(again.receipt, again.admission.id).code, 'revoked-claim');
  const other = qualification({ payload: 'd' });
  assert.notEqual(memory.admit(other.receipt, other.admission.id).entry.id, entry.id, 'other patches are unaffected');
});

test('knowledge expires when the owner says so, is never lost to a wrong clock, and can be approved again', () => {
  let now = Date.parse('2026-12-21T00:00:00Z');
  const { memory, qualification, candidate, evidence } = fixture({ limits: { maxAgeDays: 30 }, clock: () => now });
  const states = () => Object.fromEntries(memory.standing().map(({ id, state }) => [id, state]));
  const first = qualification();                                                             // approved 2026-12-20 10:30
  const second = qualification({ payload: 'd', at: '2026-12-25T10:00:00Z' });                // approved 2026-12-25 10:30
  const a = memory.admit(first.receipt, first.admission.id).entry;
  assert.equal(memory.admit(second.receipt, second.admission.id).code, 'clock', 'approved in the future');
  now = Date.parse('2026-12-26T00:00:00Z');
  const b = memory.admit(second.receipt, second.admission.id).entry;
  const root = memory.active();
  const withB = candidate(root, [b]);
  assert.deepEqual(states(), { [a.id]: 'proposed', [b.id]: 'proposed' });
  assert.equal(memory.approved(), null, 'admitted is not yet in use');
  assert.equal(memory.promote(withB, evidence('promotion', [withB, root])).ok, true);
  assert.deepEqual(states(), { [a.id]: 'proposed', [b.id]: 'verified' });

  now = Date.parse('2026-12-22T00:00:00Z');
  assert.deepEqual([memory.standing(), memory.active(), memory.approved()], [null, null, null], 'the clock went back');
  assert.equal(memory.assess(root.digest).code, 'clock');
  now = NaN;
  assert.equal(memory.active(), null);
  now = Date.parse('2027-01-19T10:29:59Z');
  assert.equal(memory.active().digest, withB.digest, 'nothing was forgotten');
  assert.equal(states()[a.id], 'proposed');
  now = Date.parse('2027-01-19T10:30:00Z');
  assert.deepEqual(states(), { [a.id]: 'expired', [b.id]: 'verified' });
  assert.equal(memory.active().digest, withB.digest, 'an unused entry does not take the others with it');
  const withA = candidate(withB, [a, b]);
  assert.equal(memory.promote(withA, evidence('promotion', [withA, withB, root])).code, 'unadmitted-or-rights');

  now = Date.parse('2027-01-24T10:30:00Z');
  assert.equal(memory.approved(), null);
  assert.equal(memory.active().digest, root.digest);
  assert.equal(states()[b.id], 'expired');
  assert.equal(memory.admit(second.receipt, second.admission.id).code, 'expired');
  const again = qualification({ payload: 'd', at: '2027-01-24T09:00:00Z', recordedAt: '2027-01-24T08:00:00Z' });
  const renewed = memory.admit(again.receipt, again.admission.id).entry;
  const next = candidate(memory.active(), [renewed]);
  assert.equal(memory.promote(next, evidence('promotion', [next, root])).ok, true);
  assert.equal(states()[renewed.id], 'verified');

  now = Date.parse('2027-01-24T11:00:00Z');
  assert.equal(states()[b.id], 'expired');
  now = Date.parse('2027-01-24T10:00:00Z');
  assert.equal(states()[b.id], 'expired', 'a clock put back renews nothing');
  assert.equal(memory.admit(second.receipt, second.admission.id).code, 'expired');
});

test('a withdrawal stays a withdrawal after the approval would have expired', () => {
  let now = Date.parse('2026-12-21T00:00:00Z');
  const { memory, authority, qualification } = fixture({ limits: { maxAgeDays: 1 }, clock: () => now });
  const good = qualification();
  const { id } = memory.admit(good.receipt, good.admission.id).entry;
  authority.revoke(good.admission.id, recordDigest(good.admission), {
    by: reviewer, reason: 'incorrect', at: '2026-12-20T12:00:00Z', keyId: reviewer.principal, privateKey: reviewerKey,
  });
  now = Date.parse('2027-06-01T00:00:00Z');
  assert.deepEqual(memory.standing().map((row) => [row.id, row.state]), [[id, 'withdrawn']]);
});

test('without a limit nothing expires, and a limit must be whole days', () => {
  const { memory, qualification } = fixture({ clock: () => Date.parse('2099-01-01T00:00:00Z') });
  const good = qualification();
  assert.equal(memory.admit(good.receipt, good.admission.id).ok, true);
  assert.equal(memory.standing()[0].state, 'proposed');
  for (const maxAgeDays of [0, 1.5, '30', null, NaN, 3651]) assert.throws(() => fixture({ limits: { maxAgeDays } }), /invalid memory policy/, String(maxAgeDays));
  for (const limits of [{ maxAgeDay: 1 }, { maxagedays: 1 }, { maxAgeDays: undefined }]) assert.throws(() => fixture({ limits }), /invalid memory policy/);
});

test('an operator cannot go back to a generation that holds expired knowledge', () => {
  let now = Date.parse('2026-12-26T00:00:00Z');
  const { memory, qualification, candidate, evidence } = fixture({ limits: { maxAgeDays: 30 }, clock: () => now });
  const [old, recent] = [qualification(), qualification({ payload: 'd', at: '2026-12-25T10:00:00Z' })].map((q) => memory.admit(q.receipt, q.admission.id).entry);
  const root = memory.active();
  const first = candidate(root, [old]);
  assert.equal(memory.promote(first, evidence('promotion', [first, root])).ok, true);
  const second = candidate(first, [recent]);
  assert.equal(memory.promote(second, evidence('promotion', [second, first, root])).ok, true);
  now = Date.parse('2027-01-20T00:00:00Z');
  assert.equal(memory.active().digest, second.digest);
  assert.equal(memory.rollback(first.digest).code, 'invalid-rollback');
  assert.equal(memory.active().digest, second.digest);
  assert.equal(memory.rollback(root.digest).ok, true);
});

test('expired knowledge leaves use even when the generation before it holds a withdrawn claim', () => {
  let now = Date.parse('2026-12-26T00:00:00Z');
  const { memory, authority, qualification, candidate, evidence } = fixture({ limits: { maxAgeDays: 30 }, clock: () => now });
  const [gone, old, recent] = [['c', '2026-12-20'], ['d', '2026-12-20'], ['e', '2026-12-25']].map(([payload, day]) => qualification({ payload, at: `${day}T10:00:00Z` }));
  const [g, o, r] = [gone, old, recent].map((q) => memory.admit(q.receipt, q.admission.id).entry);
  const root = memory.active();
  const first = candidate(root, [g]);
  assert.equal(memory.promote(first, evidence('promotion', [first, root])).ok, true);
  const second = candidate(first, [o, r]);
  assert.equal(memory.promote(second, evidence('promotion', [second, first, root])).ok, true);
  authority.revoke(gone.admission.id, recordDigest(gone.admission), { by: reviewer, reason: 'incorrect', at: '2026-12-26T00:00:00Z', keyId: reviewer.principal, privateKey: reviewerKey });
  assert.equal(memory.active().digest, second.digest);
  now = Date.parse('2027-01-20T00:00:00Z');
  assert.equal(memory.active().digest, root.digest);
  assert.deepEqual(memory.standing().map((row) => row.state), ['withdrawn', 'expired', 'proposed']);
  const next = candidate(root, [r]);
  assert.equal(memory.promote(next, evidence('promotion', [next, root])).ok, true, 'and the memory can go on');
});

test('an expired failure still blocks the same patch from being promoted as a success', () => {
  let now = Date.parse('2026-12-21T00:00:00Z');
  const { memory, qualification, candidate, evidence } = fixture({ limits: { maxAgeDays: 30 }, clock: () => now });
  const failed = qualification({ status: 'rejected' });
  assert.equal(memory.admit(failed.receipt, failed.admission.id).ok, true);
  now = Date.parse('2027-02-01T12:00:00Z');
  const later = qualification({ at: '2027-02-01T10:00:00Z', recordedAt: '2027-02-01T09:00:00Z' });
  const entry = memory.admit(later.receipt, later.admission.id).entry;
  const root = memory.active();
  const next = candidate(root, [entry]);
  assert.equal(memory.promote(next, evidence('promotion', [next, root])).code, 'conflicting-knowledge');
});

for (const together of [true, false]) test(`two mistaken failures of one patch, withdrawn ${together ? 'together' : 'one by one'}, no longer block its repair`, () => {
  const { memory, authority, qualification, candidate, evidence } = fixture();
  const failures = [qualification({ status: 'rejected' }), qualification({ status: 'rejected', reason: 'second run', at: '2026-12-20T11:00:00Z', recordedAt: '2026-12-20T10:30:00Z' })];
  const later = qualification();
  for (const { receipt, admission } of failures) assert.equal(memory.admit(receipt, admission.id).ok, true);
  const { entry } = memory.admit(later.receipt, later.admission.id);
  const root = memory.active();
  const next = candidate(root, [entry]);
  const withdraw = ({ admission }) => authority.revoke(admission.id, recordDigest(admission), { by: reviewer, reason: 'incorrect', at: '2026-12-26T00:00:00Z', keyId: reviewer.principal, privateKey: reviewerKey });
  withdraw(failures[0]);
  if (!together) assert.equal(memory.promote(next, evidence('promotion', [next, root])).code, 'conflicting-knowledge', 'the other one still stands');
  withdraw(failures[1]);
  memory.active();
  assert.equal(memory.promote(next, evidence('promotion', [next, root])).ok, true);
});

for (const [reason, code] of [['incorrect', undefined], ['rights-withdrawn', 'conflicting-knowledge'], ['superseded', 'conflicting-knowledge']]) test(`a failure withdrawn as ${reason} ${code ? 'still blocks' : 'no longer blocks'} the repair of the same patch`, () => {
  const { memory, authority, qualification, candidate, evidence } = fixture();
  const [failed, later] = [qualification({ status: 'rejected' }), qualification()];
  assert.equal(memory.admit(failed.receipt, failed.admission.id).ok, true);
  const { entry } = memory.admit(later.receipt, later.admission.id);
  const root = memory.active();
  const next = candidate(root, [entry]);
  assert.equal(memory.promote(next, evidence('promotion', [next, root])).code, 'conflicting-knowledge');
  authority.revoke(failed.admission.id, recordDigest(failed.admission), { by: reviewer, reason, at: '2026-12-26T00:00:00Z', keyId: reviewer.principal, privateKey: reviewerKey });
  assert.equal(memory.active().digest, root.digest);
  assert.equal(memory.promote(next, evidence('promotion', [next, root])).code, code);
});
