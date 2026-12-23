// The reviewer's own signature on admissions and generations (SCENO-INT-35,
// #615), through POST /v1/batches/<kind> on emulated bindings. Keys are
// generated at run time and every record is synthetic.

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { encodePublicKey } from '../../scripts/intelligence/authority.mjs';
import { body, count, golden, rig, signedDecision, type Rig } from './rig.ts';

const APPROVED = 'admission/golden-approved.json';
const REVOKED = 'admission/golden-revoked.json';
const GENERATION = 'generation/golden-gen-1.json';
const post = async (r: Rig, kind: string, ...docs: unknown[]) => {
  const res = await r.post({ key: 'reviewer-k1', kind, body: docs.map((d) => JSON.stringify(d)).join('\n') + '\n' });
  return { status: res.status, ...(await body(res)) } as Record<string, any>;
};
const addKey = (r: Rig, keyId: string, identity: string, status = 'active') => {
  r.pairs[keyId] = generateKeyPairSync('ed25519');
  r.env.INTEL_KEYS.sqlite.prepare('INSERT INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)').run(keyId, identity, 'Ed25519', encodePublicKey(r.pairs[keyId].publicKey), status);
};
/** Refused with this code, and nothing at all is stored. */
const refused = async (r: Rig, code: string, line: number, kind: string, ...docs: unknown[]) => {
  const answer = await post(r, kind, ...docs);
  assert.deepEqual([answer.status, answer.error, answer.problems], [422, 'untrusted-decision', [{ line, code, path: '' }]], JSON.stringify(answer));
  assert.equal(count(r.env.INTEL_DB, 'ingestion_batches'), 0);
  assert.equal(count(r.env.INTEL_DB, 'admission_rights_current'), 0);
  assert.equal(r.env.INTEL_QUARANTINE.objects.size, 0);
};

test('decisions signed by an active reviewer key are stored; a pending record needs no signature', async () => {
  for (const [kind, path] of [['admission', APPROVED], ['admission', 'admission/golden-rejected.json'], ['admission', REVOKED], ['generation', GENERATION]]) {
    const r = rig();
    assert.equal((await post(r, kind, signedDecision(r, path))).state, 'validated', path);
  }
  const r = rig();
  assert.equal((await post(r, 'admission', JSON.parse(golden('admission/golden-pending.json')))).state, 'validated');
});

test('a decision signed by a key the registry does not hold is refused, though an active reviewer posted it', async () => {
  await refused(rig(), 'unknown-key', 1, 'admission', JSON.parse(golden(APPROVED)));
  await refused(rig(), 'unknown-key', 1, 'generation', JSON.parse(golden(GENERATION)));
});

test('a decision changed after it was signed is refused, and the answer names its line', async () => {
  const r = rig();
  const denied = signedDecision(r, APPROVED, { edit: (d) => { d.rights.retrieval = 'denied'; } });
  const widened = { ...denied, rights: { ...denied.rights, retrieval: 'granted' } };
  await refused(r, 'bad-signature', 1, 'admission', widened);
  await refused(r, 'bad-signature', 2, 'admission', signedDecision(r, REVOKED), widened);
  const g = signedDecision(r, GENERATION);
  await refused(r, 'bad-signature', 1, 'generation', { ...g, revocationEpoch: g.revocationEpoch + 1 });
});

test('the collector cannot sign a decision, and one reviewer cannot sign as another', async () => {
  const r = rig();
  addKey(r, 'reviewer-k2', 'reviewer');
  await refused(r, 'key-not-reviewer', 1, 'generation', signedDecision(r, GENERATION, { keyId: 'collector-k1' }));
  const other = signedDecision(r, APPROVED, { keyId: 'reviewer-k2' });
  // reviewer-k1 signs a record that names reviewer-k2 as the one who decided.
  r.pairs['reviewer-k2'] = r.pairs['reviewer-k1'];
  const forged = signedDecision(r, APPROVED, { keyId: 'reviewer-k2' });
  assert.notEqual(forged.signature.value, other.signature.value);
  await refused(r, 'bad-signature', 1, 'admission', forged);
});

test('a producer or reviewer whose principal is registered under another role is refused, pending records included', async () => {
  const r = rig();
  addKey(r, 'reviewer-k2', 'reviewer');
  const edit = (d: Record<string, any>) => { d.producer.principal = 'reviewer-k2'; d.history[0].by.principal = 'reviewer-k2'; };
  await refused(r, 'principal-role-mismatch', 1, 'admission', signedDecision(r, APPROVED, { edit }));
  const pending = signedDecision(r, 'admission/golden-pending.json', { edit });
  await refused(r, 'principal-role-mismatch', 1, 'admission', { ...pending, signature: null });
  await refused(r, 'principal-role-mismatch', 1, 'admission', signedDecision(r, APPROVED, { keyId: 'collector-k1' }));
});

test('a revoked reviewer key can no longer approve, but a revocation it signed still takes rights away', async () => {
  const r = rig();
  addKey(r, 'reviewer-k0', 'reviewer', 'revoked');
  await refused(r, 'revoked-key', 1, 'admission', signedDecision(r, APPROVED, { keyId: 'reviewer-k0' }));
  await refused(r, 'revoked-key', 1, 'generation', signedDecision(r, GENERATION, { keyId: 'reviewer-k0' }));
  const revocation = signedDecision(r, REVOKED, { keyId: 'reviewer-k0' });
  await refused(r, 'bad-signature', 1, 'admission', { ...revocation, revocation: { ...revocation.revocation, reason: 'security' } });
  assert.equal((await post(r, 'admission', revocation)).state, 'validated');
  assert.equal(count(r.env.INTEL_DB, 'evidence_revocations'), 1);
});

test('a refused decision is not remembered: the same body is accepted once its key is registered', async () => {
  const r = rig();
  r.pairs['reviewer-k2'] = generateKeyPairSync('ed25519');
  const doc = signedDecision(r, APPROVED, { keyId: 'reviewer-k2' });
  await refused(r, 'unknown-key', 1, 'admission', doc);
  r.env.INTEL_KEYS.sqlite.prepare('INSERT INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)').run('reviewer-k2', 'reviewer', 'Ed25519', encodePublicKey(r.pairs['reviewer-k2'].publicKey), 'active');
  r.clock.now += 61;
  assert.equal((await post(r, 'admission', doc)).state, 'validated');
});
