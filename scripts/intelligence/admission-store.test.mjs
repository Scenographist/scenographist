// An admission ledger put back to before a revocation must not bring the approval back (#604, #615).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  for (const [bytes, epoch, other] of [[before, 0, after], [after, 1, before]]) {
    writeFileSync(f.path, bytes);
    writeFileSync(f.mark, JSON.stringify(cut));
    assert.equal(f.ledger().read().epoch, epoch);
    writeFileSync(f.path, other);
    rejects(() => f.ledger().read(), 'store-restored'); // what was read once is settled
  }
  writeFileSync(f.path, before);
  writeFileSync(f.mark, JSON.stringify(cut));
  f.withdraw(); // the next write settles it
  assert.equal(f.ledger().read().epoch, 1);
  writeFileSync(f.path, before);
  rejects(() => f.ledger().read(), 'store-restored');
});

/** A checkpoint that kills its own process at one of its writes, before or after doing it. */
const KILLED = `
  const [modules, dir, at, input] = process.argv.slice(1);
  const { AdmissionAuthority, FileStore } = await import(modules + 'admission.mjs');
  const { FileCheckpoint, GenerationStore } = await import(modules + 'generation-sync.mjs');
  const die = () => process.kill(process.pid, 'SIGKILL');
  class Dying extends FileCheckpoint {
    #n = 0;
    write(value) { const n = this.#n++; if (at === 'before-' + n) die(); super.write(value); if (at === 'after-' + n) die(); }
  }
  const { publicKeys, revoke, seed, options } = JSON.parse(input);
  if (revoke) {
    const { createPrivateKey } = await import('node:crypto');
    const authority = new AdmissionAuthority({ store: new FileStore(dir + '/ledger/admissions.json', { checkpoint: new Dying(dir + '/marks/admissions.json') }), publicKeys });
    authority.revoke(revoke.id, revoke.digest, { ...revoke.by, privateKey: createPrivateKey({ key: Buffer.from(seed, 'hex'), format: 'der', type: 'pkcs8' }) });
  } else new GenerationStore(dir + '/generations', { ...options, checkpoint: new Dying(dir + '/marks/generations.json') }).rollback(null);`;
const killAt = (f, at, input) => {
  const { signal, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', KILLED, new URL('.', import.meta.url).href, f.dir, at, JSON.stringify(input)], { encoding: 'utf8' });
  assert.equal(signal, 'SIGKILL', stderr);
};

test('a revocation that is killed at any step can not be undone once it has been read', (t) => {
  for (const [at, epoch] of [['before-0', 0], ['after-0', 0], ['before-1', 1], ['after-1', 1]]) {
    const f = fixture(t);
    const old = readFileSync(f.path);
    killAt(f, at, { publicKeys, seed: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex'),
      revoke: { id: f.approved.id, digest: recordDigest(f.approved), by: { by: reviewer, reason: 'rights-withdrawn', at: '2026-12-20T11:30:00Z', keyId: reviewer.principal } } });
    rejects(() => f.ledger().write({ epoch: 9, records: {} }, JSON.parse(readFileSync(f.path)).version), 'store-busy');
    if (['after-0', 'before-1'].includes(at)) rejects(() => f.ledger().read(), 'store-busy'); // nothing is read from an open write
    rmSync(`${f.path}.lock`, { recursive: true });
    assert.equal(f.ledger().read().epoch, epoch, at);
    if (epoch) {
      writeFileSync(f.path, old);
      rejects(() => f.ledger().read(), 'store-restored');
    } else {
      f.withdraw();
      assert.equal(f.ledger().read().epoch, 1);
    }
  }
});

test('the same holds for the generation that agents read', (t) => {
  const f = fixture(t);
  const file = join(f.dir, 'generations/generations.json');
  const checkpoint = new FileCheckpoint(join(f.dir, 'marks/generations.json'));
  const store = () => new GenerationStore(join(f.dir, 'generations'), { repository, maxApprovalAgeMs: 7_200_000, readAuthority: () => f.ledger().read(), clock: () => now, controls: () => ({ publicKeys, killSwitchEngaged: false }), checkpoint });
  store().adoptCheckpoint(recordDigest(JSON.parse(readFileSync(file))));
  const old = readFileSync(file);
  assert.equal(store().read('retrieval', testedSha).evidence.length, 1);
  killAt(f, 'before-1', { options: {} });
  rejects(() => store().read('retrieval', testedSha), 'store-busy');
  rmSync(join(f.dir, 'generations/generation.lock'), { recursive: true });
  assert.equal(store().read('retrieval', testedSha), null);
  writeFileSync(file, old);
  rejects(() => store().read('retrieval', testedSha), 'store-restored');
});

test('a second writer is refused while one is at work, and a failed checkpoint leaves no lock', (t) => {
  const f = fixture(t);
  const real = new FileCheckpoint(f.mark);
  let inside;
  const during = { read: () => real.read(), write: (value) => { try { f.withdraw(); inside = 'written'; } catch (error) { inside = error.code; } real.write(value); } };
  const { version, ...rest } = f.ledger().read();
  f.ledger({ checkpoint: during }).write(rest, version);
  assert.equal(inside, 'store-busy');
  const failing = { read: () => real.read(), write: () => { throw new Error('disk full'); } };
  assert.throws(() => f.ledger({ checkpoint: failing }).write(rest, version + 1), /disk full/);
  f.withdraw();
  assert.equal(f.ledger().read().epoch, 1);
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
