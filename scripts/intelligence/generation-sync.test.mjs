import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AdmissionAuthority, MemoryStore, requestReview, signingBytes, verifyAdmission } from './admission.mjs';
import { encodePublicKey } from './authority.mjs';
import { GenerationStore, signGeneration } from './generation-sync.mjs';
import { recordDigest } from './schemas.mjs';

const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 7)]), format: 'der', type: 'pkcs8' });
const keyId = 'reviewer-fixture';
const REVIEWER = { role: 'reviewer', principal: keyId };
const REPO = 'Scenographist/scenographist';
const RIGHT = { retrieval: 'granted', evaluation: 'denied', 'repair-guidance': 'denied', training: 'denied' };
const EXPIRES = '2026-12-20T13:00:00.000Z';
const RECORD = JSON.parse(readFileSync(new URL('./fixtures/int-03/manifest/golden-artifact.json', import.meta.url), 'utf8'));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'generation-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const publicKeys = [{ keyId, identity: 'reviewer', algorithm: 'Ed25519', publicKey: encodePublicKey(createPublicKey(privateKey)), status: 'active' }];
  const store = new MemoryStore();
  const authority = new AdmissionAuthority({ store, publicKeys });
  let now = Date.parse('2026-12-20T12:00:00Z');
  let killSwitchEngaged = false;
  let readAuthority = () => store.read();
  const open = () => new GenerationStore(dir, { repository: REPO, maxApprovalAgeMs: 7_200_000, clock: () => now,
    readAuthority: () => readAuthority(), controls: () => ({ publicKeys, killSwitchEngaged }) });
  const generations = open();
  function approved(name) {
    const evidence = { ...RECORD, artifact: { name } };
    const pending = requestReview({ repository: REPO, testedSha: evidence.testedSha, subject: { kind: 'manifest', digest: recordDigest(evidence) },
      producer: { role: 'collector', principal: 'collector-fixture' }, at: '2026-12-20T10:00:00Z' });
    authority.submit(pending);
    const decision = authority.decide(pending.id, recordDigest(pending), { decision: 'approved', reviewer: REVIEWER, rights: RIGHT,
      at: '2026-12-20T11:00:00Z', privateKey, keyId, killSwitchEngaged: false });
    return { decision, entry: { admissionId: decision.id, expiresAt: EXPIRES, evidence } };
  }
  const build = (entries, options = {}) => signGeneration({ repository: REPO, testedSha: RECORD.testedSha, rights: RIGHT, entries,
    keyId, privateKey, ...options }, { readAuthority, publicKeys, now, maxApprovalAgeMs: 7_200_000, killSwitchEngaged });
  return { dir, publicKeys, open, generations, authority, approved, build, snapshot: () => store.read(), clock: (at) => { now = Date.parse(at); },
    kill: () => { killSwitchEngaged = true; }, readWith: (fn) => { readAuthority = fn; } };
}

const reseal = (g) => ({ ...g, signature: { keyId, algorithm: 'Ed25519', value: sign(null, signingBytes(g), privateKey).toString('base64url') } });
const rejects = (fn, code) => assert.throws(fn, { code });

test('installation is deterministic, readback is purpose-scoped, and rollback keeps the lineage head', (t) => {
  const f = fixture(t);
  const a = f.approved('fixture-one').entry;
  const b = f.approved('fixture-two').entry;
  const first = f.build([a]);
  assert.deepEqual(f.build([a]), first);
  const one = f.generations.install(first);
  assert.equal(one.duplicate, false);
  assert.equal(f.generations.install(first).duplicate, true);
  assert.deepEqual(f.generations.read('retrieval', RECORD.testedSha).evidence, [a.evidence]);
  rejects(() => f.generations.read('repair-guidance', RECORD.testedSha), 'purpose-denied');
  rejects(() => f.generations.read('retrieval', 'f'.repeat(40)), 'wrong-revision');
  rejects(() => f.generations.read('training', RECORD.testedSha), 'purpose-denied');

  const next = f.build([a, b], { predecessor: first.generation });
  assert.deepEqual(f.build([b, a], { predecessor: first.generation }), next);
  f.generations.install(next);
  assert.equal(f.generations.rollback(one.digest), one.digest);
  assert.equal(f.open().read('retrieval', RECORD.testedSha).generation.number, 1);
  rejects(() => f.generations.install(next), 'stale-generation');
  f.generations.install(f.build([b], { predecessor: next.generation }));
  assert.equal(f.generations.read('retrieval', RECORD.testedSha).generation.number, 3);
});

test('rejects manifest and payload tampering, signature substitution, wrong scope and stale forks without changing the store', (t) => {
  const f = fixture(t);
  const a = f.approved('fixture-one').entry;
  const first = f.build([a]);
  f.generations.install(first);
  const original = readFileSync(join(f.dir, 'generations.json'));
  const next = f.build([a], { predecessor: first.generation });
  const manifest = structuredClone(next.manifest);
  manifest.entries[0].expiresAt = '2026-12-20T14:00:00.000Z';
  rejects(() => f.generations.install({ ...next, manifest }), 'tampered-manifest');
  const evidence = [{ ...a.evidence, artifact: { name: 'edited' } }];
  rejects(() => f.generations.install({ ...next, evidence }), 'evidence-mismatch');
  rejects(() => f.generations.install({ ...next, generation: { ...next.generation, testedSha: '0'.repeat(40) } }), 'bad-generation-signature');
  rejects(() => f.generations.install({ ...next, generation: reseal({ ...next.generation, repository: 'Example/other' }) }), 'wrong-repository');
  rejects(() => f.generations.install({ ...next, generation: reseal({ ...next.generation, predecessor: { ...next.generation.predecessor, digest: '0'.repeat(64) } }) }), 'stale-generation');
  rejects(() => f.build([a], { rights: { ...RIGHT, evaluation: 'granted' } }), 'rights-exceeded');
  mkdirSync(join(f.dir, 'generation.lock'));
  rejects(() => f.generations.install(next), 'store-busy');
  assert.deepEqual(readFileSync(join(f.dir, 'generations.json')), original);
});

test('expiry and advancing revocation epoch deny reads, rollback, and replay, with explicit disable', (t) => {
  const f = fixture(t);
  const a = f.approved('fixture-one');
  const first = f.build([a.entry]);
  const one = f.generations.install(first);
  const second = f.build([a.entry], { predecessor: first.generation });
  f.generations.install(second);
  f.clock(EXPIRES);
  rejects(() => f.generations.read('retrieval', RECORD.testedSha), 'approval-expired');
  rejects(() => f.generations.rollback(one.digest), 'approval-expired');
  f.clock('2026-12-20T13:20:00.000Z');
  f.authority.revoke(a.decision.id, recordDigest(a.decision), { by: REVIEWER, reason: 'rights-withdrawn', at: '2026-12-20T12:10:00.000Z', keyId, privateKey });
  rejects(() => f.generations.read('retrieval', RECORD.testedSha), 'stale-epoch');
  rejects(() => f.generations.install(second), 'stale-epoch');
  rejects(() => f.generations.rollback(one.digest), 'stale-epoch');
  assert.equal(f.generations.rollback(null), null);
  assert.equal(f.generations.read('retrieval', RECORD.testedSha), null);
});

test('authority, key status and the kill switch fail closed; activation rechecks the snapshot after staging', (t) => {
  const f = fixture(t);
  const a = f.approved('fixture-one');
  const first = f.build([a.entry]);
  const initial = f.snapshot();
  let reads = 0;
  f.readWith(() => ++reads === 1 ? initial : { ...initial, epoch: 1 });
  rejects(() => f.generations.install(first), 'stale-epoch');
  assert.equal(f.generations.read('retrieval', RECORD.testedSha), null);
  f.readWith(() => ({ ...initial, epoch: 1 }));
  const reissued = f.build([a.entry]);
  f.publicKeys[0].status = 'revoked';
  rejects(() => f.generations.install(reissued), 'untrusted-reviewer');
  f.publicKeys[0].status = 'active';
  f.kill();
  rejects(() => f.generations.install(reissued), 'access-denied');
  rejects(() => f.build([a.entry]), 'signing-denied');
});

test('canonical Ed25519 encoding prevents a signature alias changing an admission digest', (t) => {
  const f = fixture(t);
  const { decision } = f.approved('fixture-one');
  const signature = decision.signature.value;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = alphabet.indexOf(signature.at(-1));
  const alias = signature.slice(0, -1) + alphabet[last + 1];
  assert.deepEqual(Buffer.from(alias, 'base64url'), Buffer.from(signature, 'base64url'));
  assert.notEqual(recordDigest({ ...decision, signature: { ...decision.signature, value: alias } }), recordDigest(decision));
  assert.deepEqual(verifyAdmission(decision, f.publicKeys), { ok: true });
  assert.equal(verifyAdmission({ ...decision, signature: { ...decision.signature, value: alias } }, f.publicKeys).code, 'bad-signature');
});

test('an installed epoch and a witnessed expiry cannot be undone by stale local inputs', (t) => {
  const f = fixture(t);
  const a = f.approved('fixture-one');
  const b = f.approved('fixture-two');
  const first = f.build([a.entry]);
  const one = f.generations.install(first);
  const stale = f.snapshot();
  f.authority.revoke(a.decision.id, recordDigest(a.decision), { by: REVIEWER, reason: 'rights-withdrawn', at: '2026-12-20T12:10:00.000Z', keyId, privateKey });
  f.clock('2026-12-20T12:11:00.000Z');
  f.generations.install(f.build([b.entry], { predecessor: first.generation }));
  const current = f.snapshot();
  f.readWith(() => stale);
  rejects(() => f.open().rollback(one.digest), 'stale-epoch');
  f.readWith(() => current);
  f.clock(EXPIRES);
  rejects(() => f.generations.read('retrieval', RECORD.testedSha), 'approval-expired');
  f.clock('2026-12-20T12:59:59.999Z');
  rejects(() => f.generations.read('retrieval', RECORD.testedSha), 'clock-regressed');
});
