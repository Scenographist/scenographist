// An admission ledger put back to before a revocation must not bring the approval back (#604, #615).
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AdmissionAuthority, FileStore, requestReview } from './admission.mjs';
import { encodePublicKey } from './authority.mjs';
import { FileCheckpoint, GenerationStore, signGeneration } from './generation-sync.mjs';
import { recordDigest } from './schemas.mjs';

const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 9)]), format: 'der', type: 'pkcs8' });
const reviewer = { role: 'reviewer', principal: 'reviewer-local' };
const publicKeys = [{ keyId: reviewer.principal, identity: 'reviewer', algorithm: 'Ed25519', publicKey: encodePublicKey(createPublicKey(privateKey)), status: 'active' }];
const signer = { keyId: reviewer.principal, privateKey };
const repository = 'Scenographist/scenographist';
const rights = { retrieval: 'granted', evaluation: 'denied', 'repair-guidance': 'denied', training: 'denied' };
const evidence = JSON.parse(readFileSync(new URL('./fixtures/int-03/manifest/golden-artifact.json', import.meta.url), 'utf8'));
const { testedSha } = evidence;
const now = Date.parse('2026-12-20T12:00:00Z');
const rejects = (fn, code) => assert.throws(fn, { code });

function fixture(t, { checked = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'admission-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['ledger', 'marks', 'generations']) mkdirSync(join(dir, name));
  const path = join(dir, 'ledger/admissions.json');
  const mark = join(dir, 'marks/admissions.json');
  const ledger = (over = {}) => new FileStore(path, checked ? { checkpoint: new FileCheckpoint(mark), ...over } : undefined);
  const authority = () => new AdmissionAuthority({ store: ledger(), publicKeys });
  const pending = requestReview({ repository, testedSha, subject: { kind: 'manifest', digest: recordDigest(evidence) }, producer: { role: 'collector', principal: 'collector-local' }, at: '2026-12-20T10:00:00Z' });
  authority().submit(pending);
  const approved = authority().decide(pending.id, recordDigest(pending), { decision: 'approved', reviewer, rights, killSwitchEngaged: false, at: '2026-12-20T11:00:00Z', ...signer });
  const policy = { maxApprovalAgeMs: 7_200_000, readAuthority: () => ledger().read() };
  const store = () => new GenerationStore(join(dir, 'generations'), { ...policy, repository, clock: () => now, controls: () => ({ publicKeys, killSwitchEngaged: false }) });
  store().install(signGeneration({ repository, testedSha, rights, entries: [{ admissionId: approved.id, expiresAt: '2026-12-20T13:00:00.000Z', evidence }], ...signer }, { ...policy, publicKeys, now, killSwitchEngaged: false }));
  const withdraw = () => authority().revoke(approved.id, recordDigest(approved), { by: reviewer, reason: 'rights-withdrawn', at: '2026-12-20T11:30:00Z', ...signer });
  return { dir, path, mark, ledger, authority, approved, store, withdraw, read: () => store().read('retrieval', testedSha) };
}

test('a restored ledger is refused, and knowledge withdrawn since stays unreadable', (t) => {
  const f = fixture(t);
  assert.equal(f.read().evidence.length, 1);
  copyFileSync(f.path, `${f.path}.old`);
  f.withdraw();
  rejects(f.read, 'stale-epoch');
  copyFileSync(`${f.path}.old`, f.path);
  rejects(f.read, 'store-restored');
  rejects(() => f.authority().get(f.approved.id), 'store-restored');
  rmSync(f.path);
  rejects(() => f.ledger().read(), 'store-restored');
});

test('without a checkpoint the restored approval counts again: this is the gap', (t) => {
  const f = fixture(t, { checked: false });
  copyFileSync(f.path, `${f.path}.old`);
  f.withdraw();
  rejects(f.read, 'stale-epoch');
  copyFileSync(`${f.path}.old`, f.path);
  assert.equal(f.read().evidence.length, 1);
});

test('a write that was cut short opens on the side the file holds, and only that', (t) => {
  const f = fixture(t);
  const [before, settled] = [f.path, f.mark].map((path) => readFileSync(path));
  f.withdraw();
  const after = readFileSync(f.path);
  const digest = (bytes) => recordDigest(JSON.parse(bytes));
  const cut = { ...JSON.parse(settled), current: digest(before), pending: digest(after) };
  for (const [bytes, epoch] of [[before, 0], [after, 1]]) {
    writeFileSync(f.path, bytes);
    writeFileSync(f.mark, JSON.stringify(cut));
    assert.equal(f.ledger().read().epoch, epoch);
  }
  writeFileSync(f.path, before);
  writeFileSync(f.mark, JSON.stringify(cut));
  f.withdraw(); // the next write settles it
  assert.equal(f.ledger().read().epoch, 1);
  writeFileSync(f.path, before);
  rejects(() => f.ledger().read(), 'store-restored');
});

test('an existing ledger gets a checkpoint only for the exact bytes the owner looked at', (t) => {
  const f = fixture(t, { checked: false });
  const checkpoint = new FileCheckpoint(f.mark);
  const store = new FileStore(f.path, { checkpoint });
  rejects(() => store.read(), 'checkpoint-missing');
  rejects(() => store.adoptCheckpoint('0'.repeat(64)), 'stale-record');
  store.adoptCheckpoint(recordDigest(JSON.parse(readFileSync(f.path))));
  assert.equal(store.read().epoch, 0);
  checkpoint.write({ schema: 'other' });
  rejects(() => store.read(), 'invalid-checkpoint');
  rejects(() => new FileStore(f.path, { checkpoint: new FileCheckpoint(join(f.dir, 'ledger/mark.json')) }), 'checkpoint-inside-store');
});
