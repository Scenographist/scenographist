// SCENO-INT-35 (#615). Synthetic records and test-only keys derived from fixed
// seeds; no key here belongs to any real identity or registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADMISSION_CODES, AdmissionAuthority, AdmissionError, FileStore, MemoryStore, admissionBatchRequest, checkRegistry, decide,
  effectiveRights, killSwitchRequest, requestReview, revoke, signingBytes, verifyAdmission,
} from './admission.mjs';
import { encodePublicKey, verifyIngestionRequest } from './authority.mjs';
import { recordDigest, unsignedDigest, validate } from './schemas.mjs';

const keyFromSeed = (byte) =>
  createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, byte)]), format: 'der', type: 'pkcs8' });
const KEYS = {
  'reviewer-alpha': keyFromSeed(1),
  'reviewer-beta': keyFromSeed(2),
  'collector-main': keyFromSeed(3),
  'producer-ci': keyFromSeed(4),
  'reviewer-old': keyFromSeed(5),
};
const entry = (keyId, identity, status = 'active') => ({ keyId, identity, algorithm: 'Ed25519', publicKey: encodePublicKey(createPublicKey(KEYS[keyId])), status });
const REGISTRY = [
  entry('reviewer-alpha', 'reviewer'),
  entry('reviewer-beta', 'reviewer'),
  entry('collector-main', 'collector'),
  entry('producer-ci', 'producer'),
  entry('reviewer-old', 'reviewer', 'revoked'),
];
const SHA = 'a'.repeat(40);
const DIGEST = 'b'.repeat(64);
const PRODUCER = { role: 'producer', principal: 'producer-ci' };
const ALPHA = { role: 'reviewer', principal: 'reviewer-alpha' };
const BETA = { role: 'reviewer', principal: 'reviewer-beta' };
const OWNER = { role: 'owner', principal: 'owner-desk' };
const RIGHTS = { retrieval: 'granted', evaluation: 'granted', 'repair-guidance': 'denied', training: 'denied' };

const pending = (over = {}) => requestReview({ repository: 'Scenographist/scenographist', testedSha: SHA, subject: { kind: 'test-events', digest: DIGEST }, producer: PRODUCER, at: '2026-12-20T10:00:00Z', ...over });
const approveArgs = (over = {}) => ({ decision: 'approved', reviewer: ALPHA, rights: RIGHTS, at: '2026-12-20T11:00:00Z', keyId: 'reviewer-alpha', privateKey: KEYS['reviewer-alpha'], publicKeys: REGISTRY, killSwitchEngaged: false, ...over });
const approved = () => decide(pending(), approveArgs());
const revokeArgs = (over = {}) => ({ by: ALPHA, reason: 'incorrect', at: '2026-12-20T12:00:00Z', epoch: 1, keyId: 'reviewer-alpha', privateKey: KEYS['reviewer-alpha'], publicKeys: REGISTRY, ...over });
const code = (fn) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    if (!(e instanceof AdmissionError)) throw e;
    assert.ok(e.code in ADMISSION_CODES, `undocumented code ${e.code}`);
    return e.code;
  }
};

test('request, approve and verify: a signed record that validates, grants only what was approved, and posts as a signed batch', async () => {
  const p = pending();
  assert.deepEqual(validate('admission', p), []);
  assert.equal(p.state, 'pending-review');
  assert.deepEqual(effectiveRights(p), { retrieval: 'denied', evaluation: 'denied', 'repair-guidance': 'denied', training: 'denied' });
  assert.deepEqual(verifyAdmission(p, REGISTRY), { ok: true });

  const a = approved();
  assert.deepEqual(validate('admission', a), []);
  assert.equal(a.state, 'approved');
  assert.deepEqual(a.reviewer, ALPHA);
  assert.equal(a.signature.keyId, 'reviewer-alpha');
  assert.deepEqual(a.history.map((h) => `${h.from}->${h.to}:${h.by.principal}`), ['null->pending-review:producer-ci', 'pending-review->approved:reviewer-alpha']);
  assert.deepEqual(verifyAdmission(a, REGISTRY), { ok: true });
  assert.deepEqual(effectiveRights(a), RIGHTS);
  assert.equal(signingBytes(a).toString(), unsignedDigest(a));
  assert.match(signingBytes(a).toString(), /^[0-9a-f]{64}$/);

  // Deterministic: Ed25519 over the same digest with the same key gives the same bytes.
  assert.equal(JSON.stringify(approved()), JSON.stringify(a));

  // The batch passes #582's ingestion verifier as the reviewer's admission post.
  const now = 1_797_000_000;
  const req = admissionBatchRequest([a], { keyId: 'reviewer-alpha', privateKey: KEYS['reviewer-alpha'], timestamp: now, nonce: 'n'.repeat(32) });
  const seen = new Set();
  const verdict = await verifyIngestionRequest({ request: req, now, publicKeys: REGISTRY, claimNonce: (k, n) => (seen.has(k + n) ? 'seen' : (seen.add(k + n), 'claimed')) });
  assert.equal(verdict.allow, true, JSON.stringify(verdict));
  assert.equal(verdict.kind, 'admission');
});

test('reject: grants nothing, and a rejection that grants a right is refused', () => {
  const r = decide(pending(), approveArgs({ decision: 'rejected', rights: undefined }));
  assert.equal(r.state, 'rejected');
  assert.deepEqual(effectiveRights(r), effectiveRights(pending()));
  assert.deepEqual(verifyAdmission(r, REGISTRY), { ok: true });
  assert.equal(code(() => decide(pending(), approveArgs({ decision: 'rejected' }))), 'rights-conflict');
});

test('self-approval and role abuse are refused in every form', () => {
  // The producer names itself reviewer, under the reviewer role.
  assert.equal(code(() => decide(pending(), approveArgs({ reviewer: { role: 'reviewer', principal: 'producer-ci' }, keyId: 'producer-ci', privateKey: KEYS['producer-ci'] }))), 'self-approval');
  // A real reviewer identity signs with the producer's key.
  assert.equal(code(() => decide(pending(), approveArgs({ keyId: 'producer-ci', privateKey: KEYS['producer-ci'] }))), 'self-approval');
  // A reviewer key used as the producer of the evidence: it may not then judge it through a second reviewer principal either.
  const disguised = pending({ producer: { role: 'producer', principal: 'reviewer-beta' } });
  assert.equal(code(() => decide(disguised, approveArgs())), 'principal-role-mismatch');
  assert.equal(code(() => decide(disguised, approveArgs({ reviewer: BETA, keyId: 'reviewer-beta', privateKey: KEYS['reviewer-beta'] }))), 'self-approval');
  // Wrong roles deciding.
  for (const role of ['producer', 'collector', 'local-agent', 'owner'])
    assert.equal(code(() => decide(pending(), approveArgs({ reviewer: { role, principal: 'reviewer-alpha' } }))), 'role-not-permitted', role);
  // A reviewer principal registered under another identity.
  assert.equal(code(() => decide(pending(), approveArgs({ reviewer: { role: 'reviewer', principal: 'collector-main' }, keyId: 'collector-main', privateKey: KEYS['collector-main'] }))), 'principal-role-mismatch');
  // Only a producer or collector requests a review.
  for (const role of ['reviewer', 'owner', 'local-agent']) assert.equal(code(() => pending({ producer: { role, principal: 'someone-x' } })), 'role-not-permitted', role);
});

test('keys: unknown, revoked, foreign, another reviewer\'s, and a private key that is not the registered one', () => {
  assert.equal(code(() => decide(pending(), approveArgs({ keyId: 'reviewer-zeta', reviewer: { role: 'reviewer', principal: 'reviewer-zeta' } }))), 'unknown-key');
  assert.equal(code(() => decide(pending(), approveArgs({ keyId: 'reviewer-old', reviewer: { role: 'reviewer', principal: 'reviewer-old' }, privateKey: KEYS['reviewer-old'] }))), 'revoked-key');
  assert.equal(code(() => decide(pending(), approveArgs({ keyId: 'reviewer-beta', privateKey: KEYS['reviewer-beta'] }))), 'key-not-reviewer');
  assert.equal(code(() => decide(pending(), approveArgs({ privateKey: KEYS['reviewer-beta'] }))), 'key-mismatch');
  assert.equal(code(() => decide(pending(), approveArgs({ privateKey: 'not a key' }))), 'invalid-argument');
});

test('the kill switch: a decision is never signed while it is engaged or its state is unknown', () => {
  for (const engaged of [true, undefined, null, 'false', 0]) {
    const c = code(() => decide(pending(), approveArgs({ killSwitchEngaged: engaged })));
    assert.equal(c, 'not-authorized', String(engaged));
  }
  try {
    decide(pending(), approveArgs({ killSwitchEngaged: true }));
  } catch (e) {
    assert.equal(e.detail.prohibition, 'P-05');
  }
  assert.equal(code(() => decide(pending(), approveArgs({ killSwitchEngaged: false }))), 'ok');
});

test('the state machine: no skipped, repeated or backward transition, and no step dated before the last', () => {
  const a = approved();
  const r = decide(pending(), approveArgs({ decision: 'rejected', rights: undefined }));
  assert.equal(code(() => decide(a, approveArgs())), 'invalid-transition');
  assert.equal(code(() => decide(r, approveArgs())), 'invalid-transition');
  assert.equal(code(() => revoke(pending(), revokeArgs())), 'invalid-transition');
  assert.equal(code(() => revoke(r, revokeArgs())), 'invalid-transition');
  const v = revoke(a, revokeArgs());
  assert.equal(code(() => revoke(v, revokeArgs({ at: '2026-12-20T13:00:00Z' }))), 'invalid-transition');
  assert.equal(code(() => decide(pending(), approveArgs({ at: '2026-12-20T09:59:59Z' }))), 'time-order');
  assert.equal(code(() => revoke(a, revokeArgs({ at: '2026-12-20T10:30:00Z' }))), 'time-order');
  assert.equal(code(() => decide(pending(), approveArgs({ decision: 'revoked' }))), 'invalid-argument');
});

test('rights per purpose: exactly four purposes, granted or denied, training always denied', () => {
  assert.equal(code(() => decide(pending(), approveArgs({ rights: { ...RIGHTS, training: 'granted' } }))), 'rights-invalid');
  assert.equal(code(() => decide(pending(), approveArgs({ rights: { retrieval: 'granted', evaluation: 'granted', training: 'denied' } }))), 'rights-invalid');
  assert.equal(code(() => decide(pending(), approveArgs({ rights: { ...RIGHTS, commercial: 'granted' } }))), 'rights-invalid');
  assert.equal(code(() => decide(pending(), approveArgs({ rights: { ...RIGHTS, retrieval: 'yes' } }))), 'rights-invalid');
  const none = decide(pending(), approveArgs({ rights: { retrieval: 'denied', evaluation: 'denied', 'repair-guidance': 'denied', training: 'denied' } }));
  assert.equal(none.state, 'approved', 'an approval that grants nothing is allowed and explicit');
});

test('revocation: own decision by the reviewer, any decision by the owner in person, never by anyone else', () => {
  const a = approved();
  const v = revoke(a, revokeArgs());
  assert.equal(v.state, 'revoked');
  assert.deepEqual(v.revocation, { epoch: 1, reason: 'incorrect', at: '2026-12-20T12:00:00Z', by: ALPHA });
  assert.deepEqual(v.rights, RIGHTS, 'rights record what is withdrawn');
  assert.deepEqual(effectiveRights(v), effectiveRights(pending()), 'a revoked record grants nothing');
  assert.deepEqual(verifyAdmission(v, REGISTRY), { ok: true });

  assert.equal(code(() => revoke(a, revokeArgs({ by: BETA }))), 'not-own-decision');
  assert.equal(code(() => revoke(a, revokeArgs({ by: OWNER }))), 'not-authorized', 'the owner must be interactive (R-17)');
  const o = revoke(a, revokeArgs({ by: OWNER, interactive: true, reason: 'rights-withdrawn' }));
  assert.deepEqual(o.revocation.by, OWNER);
  assert.equal(o.signature.keyId, 'reviewer-alpha', 'admission/v1 binds the signature to the record\'s reviewer');
  for (const role of ['producer', 'collector', 'local-agent']) assert.equal(code(() => revoke(a, revokeArgs({ by: { role, principal: 'someone-x' } }))), 'role-not-permitted', role);
  assert.equal(code(() => revoke(a, revokeArgs({ reason: 'because' }))), 'invalid-argument');
  assert.equal(code(() => revoke(a, revokeArgs({ epoch: 0 }))), 'invalid-argument');
});

test('tampering is caught by the signature, the schema or the registry', () => {
  const a = approved();
  const widened = structuredClone(a);
  widened.rights['repair-guidance'] = 'granted';
  assert.equal(verifyAdmission(widened, REGISTRY).code, 'bad-signature');

  const other = decide(pending({ subject: { kind: 'repair', digest: 'c'.repeat(64) } }), approveArgs());
  assert.equal(verifyAdmission({ ...a, signature: other.signature }, REGISTRY).code, 'bad-signature', 'a signature cannot be moved to another record');

  const forged = { ...a, signature: { ...a.signature, value: 'A'.repeat(86) } };
  assert.equal(verifyAdmission(forged, REGISTRY).code, 'bad-signature');

  const selfSigned = { ...a, signature: { ...a.signature, keyId: 'producer-ci' } };
  assert.equal(verifyAdmission(selfSigned, REGISTRY).code, 'invalid-record', 'SELF_APPROVAL in the schema rules');

  // The reviewer's key is revoked after the fact: its decisions stop verifying.
  const later = REGISTRY.map((k) => (k.keyId === 'reviewer-alpha' ? { ...k, status: 'revoked' } : k));
  assert.equal(verifyAdmission(a, later).code, 'revoked-key');

  assert.equal(verifyAdmission({ ...a, extra: true }, REGISTRY).code, 'invalid-record');
  assert.equal(verifyAdmission(null, REGISTRY).code, 'invalid-record');
});

test('the registry is checked like the ingestion verifier checks it', () => {
  assert.equal(code(() => checkRegistry([...REGISTRY, REGISTRY[0]])), 'invalid-registry');
  assert.equal(code(() => checkRegistry([...REGISTRY, { ...REGISTRY[0], keyId: 'reviewer-copy' }])), 'invalid-registry');
  assert.equal(code(() => checkRegistry([...REGISTRY, { ...entry('reviewer-old', 'reviewer'), keyId: 'reviewer-third', publicKey: encodePublicKey(createPublicKey(keyFromSeed(9))) }])), 'invalid-registry');
  assert.equal(code(() => checkRegistry([{ ...REGISTRY[0], privateKey: 'x' }])), 'invalid-registry');
  assert.equal(code(() => decide(pending(), approveArgs({ publicKeys: [] }))), 'unknown-key');
});

test('the authority: stale decisions, replays, conflicts and a tampered store are refused; the epoch only rises', () => {
  const store = new MemoryStore();
  const auth = new AdmissionAuthority({ store, publicKeys: REGISTRY });
  const p = pending();
  assert.equal(auth.submit(p).duplicate, false);
  assert.equal(auth.submit(p).duplicate, true, 'the same request again is a no-op');
  assert.equal(code(() => auth.submit(pending({ at: '2026-12-20T10:00:01Z' }))), 'conflict');
  assert.equal(code(() => auth.decide(p.id, 'f'.repeat(64), approveArgs())), 'stale-record');
  assert.equal(code(() => auth.decide('adm_' + '0'.repeat(32), recordDigest(p), approveArgs())), 'not-found');

  const a = auth.decide(p.id, recordDigest(p), approveArgs());
  assert.equal(code(() => auth.decide(p.id, recordDigest(p), approveArgs())), 'stale-record', 'deciding twice on the pending version');
  assert.equal(auth.epoch(), 0);

  const p2 = pending({ subject: { kind: 'repair', digest: 'd'.repeat(64) } });
  auth.submit(p2);
  const a2 = auth.decide(p2.id, recordDigest(p2), approveArgs());
  auth.revoke(p.id, recordDigest(a), revokeArgs({ epoch: 99 }));
  assert.equal(auth.epoch(), 1, 'the store assigns the epoch; a caller value is ignored');
  const v2 = auth.revoke(p2.id, recordDigest(a2), revokeArgs({ by: OWNER, interactive: true }));
  assert.equal(v2.revocation.epoch, 2);
  assert.equal(auth.epoch(), 2);

  // A store edited behind the authority's back.
  const state = store.read();
  state.records[p.id].rights.training = 'granted';
  store.write(state, state.version);
  assert.equal(code(() => auth.get(p.id)), 'invalid-record');
});

test('the file store is atomic and compare-and-swap; a foreign file is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'admission-'));
  try {
    const path = join(dir, 'admissions.json');
    const auth = new AdmissionAuthority({ store: new FileStore(path), publicKeys: REGISTRY });
    const p = pending();
    auth.submit(p);
    const a = auth.decide(p.id, recordDigest(p), approveArgs());
    const reread = new AdmissionAuthority({ store: new FileStore(path), publicKeys: REGISTRY });
    assert.deepEqual(reread.get(p.id), a);
    const s = new FileStore(path);
    const st = s.read();
    s.write(st, st.version);
    assert.equal(code(() => s.write(st, st.version)), 'store-conflict', 'a write against an old version changes nothing');
    const tampered = JSON.parse(readFileSync(path, 'utf8'));
    tampered.records[p.id].rights['repair-guidance'] = 'granted';
    writeFileSync(path, JSON.stringify(tampered));
    assert.equal(code(() => reread.get(p.id)), 'bad-signature');
    writeFileSync(path, '{"records":{}}');
    assert.equal(code(() => reread.get(p.id)), 'invalid-record');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the kill-switch request: only the reviewer, signed with its own key, engage only, accepted by the ingestion verifier', async () => {
  const now = 1_797_000_000;
  const req = killSwitchRequest({ reasonCode: 'suspected-key-compromise', requestedAt: '2026-12-20T12:00:00Z', requester: ALPHA, keyId: 'reviewer-alpha', privateKey: KEYS['reviewer-alpha'], timestamp: now, nonce: 'k'.repeat(32) });
  assert.equal(JSON.parse(req.body).action, 'engage');
  const verdict = await verifyIngestionRequest({ request: req, now, publicKeys: REGISTRY, claimNonce: () => 'claimed' });
  assert.equal(verdict.allow, true, JSON.stringify(verdict));
  assert.equal(verdict.kind, 'kill-switch');
  assert.equal(code(() => killSwitchRequest({ reasonCode: 'operator-request', requestedAt: '2026-12-20T12:00:00Z', requester: { role: 'owner', principal: 'owner-desk' }, keyId: 'owner-desk', privateKey: KEYS['reviewer-alpha'], timestamp: now, nonce: 'k'.repeat(32) })), 'role-not-permitted');
  assert.equal(code(() => killSwitchRequest({ reasonCode: 'operator-request', requestedAt: '2026-12-20T12:00:00Z', requester: ALPHA, keyId: 'reviewer-beta', privateKey: KEYS['reviewer-beta'], timestamp: now, nonce: 'k'.repeat(32) })), 'key-not-reviewer');
  assert.equal(code(() => killSwitchRequest({ reasonCode: 'release', requestedAt: '2026-12-20T12:00:00Z', requester: ALPHA, keyId: 'reviewer-alpha', privateKey: KEYS['reviewer-alpha'], timestamp: now, nonce: 'k'.repeat(32) })), 'invalid-record');
});
