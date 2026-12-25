// Synthetic repairs, test-only keys and made-up scores. This shows that the
// memory keeps and refuses the right things across restarts, not that anything
// was learned.
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AdmissionAuthority, FileStore, requestReview } from './admission.mjs';
import { encodePublicKey } from './authority.mjs';
import { GenerationStore } from './generation-sync.mjs';
import { LearningLoop, signLearned } from './learning-loop.mjs';
import { buildGeneration } from './memory.mjs';
import { CHECKPOINT_SCHEMA, MemoryFile } from './memory-store.mjs';
import { recordDigest, repairId } from './schemas.mjs';

const repository = 'Scenographist/scenographist';
const before = 'b'.repeat(40);
const after = 'a'.repeat(40);
const reviewer = { role: 'reviewer', principal: 'reviewer-local' };
const producer = { role: 'producer', principal: 'producer-local' };
const key = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seed)]), format: 'der', type: 'pkcs8' });
const signer = { keyId: reviewer.principal, privateKey: key(7) };
const registry = (status = 'active') => [[reviewer, key(7), status], [producer, key(8), 'active']].map(([who, k, state]) => ({
  keyId: who.principal, identity: who.role, algorithm: 'Ed25519', status: state, publicKey: encodePublicKey(createPublicKey(k)) }));
const rights = { 'repair-guidance': 'granted', evaluation: 'granted', retrieval: 'denied', training: 'denied' };
const curriculum = JSON.parse(readFileSync(new URL('./fixtures/curriculum/curriculum.json', import.meta.url), 'utf8'));
const tasks = Array.from({ length: 6 }, (_, i) => ({ id: `task-${i}`, capability: 'openings', level: 1, introducedRound: 10 }));
const rejects = (fn, code) => assert.throws(fn, { code });

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'memory-store-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, 'store');
  mkdirSync(dir);
  const file = join(dir, 'memory.json');
  const checkpoint = join(base, 'checkpoint.json');
  const qualified = new Map();
  const evaluations = new Map();
  let keys = registry();
  const authority = () => new AdmissionAuthority({ store: new FileStore(join(base, 'admissions.json')), publicKeys: keys });
  /** Every call is a new process as far as the memory is concerned. */
  const open = (over = {}) => new MemoryFile(dir, { checkpoint, authority: authority(), qualificationOf: (d) => qualified.get(d), evaluationOf: (d) => evaluations.get(d),
    repository, baselineSha: before, tasks, curriculum, ...over });
  open().create();

  function repaired(payload) {
    const fingerprint = 'f_' + payload.repeat(32);
    const patchSha256 = payload.repeat(64);
    const assertion = 'a_' + '1'.repeat(32);
    const repair = {
      schema: 'sceno.intelligence.repair/v1', repository, testedSha: after, run: null, status: 'verified',
      id: repairId({ fingerprint, beforeSha: before, testedSha: after, patchSha256 }),
      failure: { fingerprint, beforeSha: before, assertions: [assertion], evidence: ['2'.repeat(64)] }, fix: { commits: [after], patchSha256 },
      verification: { passed: [assertion], failed: [], evidence: ['3'.repeat(64)] }, recordedAt: '2026-12-20T09:00:00Z',
    };
    const body = { schema: 'sceno.intelligence.repair-qualification/v1', status: 'verified', reason: 'synthetic', record: repair, fingerprint, beforeSha: before, afterSha: after, patchSha256,
      reproduction: { workflow: { runId: 1001 } }, regression: { workflow: { runId: 1002 } } };
    const digest = recordDigest(body);
    qualified.set(digest, { verifier: 'regression-local', sourceTasks: [], author: 'agent-local' });
    const pending = requestReview({ repository, testedSha: after, subject: { kind: 'repair', digest: recordDigest(repair) }, producer, at: '2026-12-20T10:00:00Z' });
    authority().submit(pending);
    const admission = authority().decide(pending.id, recordDigest(pending), { decision: 'approved', reviewer, rights, killSwitchEngaged: false, at: '2026-12-20T10:30:00Z', ...signer });
    return { receipt: { ...body, digest }, admission };
  }
  function evidence(purpose, generations, over = {}) {
    const newest = Math.max(...generations.map((g) => g.round));
    const subjects = [...new Set(generations.map((g) => g.digest))].sort();
    const older = new Set(purpose === 'promotion' ? generations.filter((g) => g.round < newest).map((g) => g.digest) : []);
    const list = over.tasks ?? tasks;
    const results = subjects.flatMap((generation) => list.map(({ id }) => { const passed = !(older.has(generation) && id === 'task-5'); return { generation, task: id, passed, score: passed ? 1 : 0 }; }));
    const receipt = { repository, admissionEpoch: authority().epoch(), purpose, generations: subjects, results, tasksDigest: recordDigest(list) };
    evaluations.set(recordDigest(receipt), receipt);
    return recordDigest(receipt);
  }
  /** Admit one repair and promote the generation that adds it. */
  function learn(payload) {
    const { receipt, admission } = repaired(payload);
    const { entry } = open().admit(receipt, admission.id);
    const parent = open().active();
    const generation = buildGeneration({ parent: parent.digest, round: parent.round + 1, baseSha: after, entries: [...parent.entries.map((id) => ({ id })), entry] }).generation;
    const root = roots[0] ?? parent;
    roots.push(root);
    const used = evidence('promotion', [generation, parent, root]);
    assert.equal(open().promote(generation, used).ok, true);
    return { generation, parent, admission, receipt: used, entry };
  }
  const roots = [];
  const withdraw = (admission) => authority().revoke(admission.id, recordDigest(admission), { by: reviewer, reason: 'incorrect', at: '2026-12-20T12:00:00Z', ...signer });
  const publicKeys = () => keys;
  const anonymous = (digest) => qualified.set(digest, { verifier: 'regression-local', sourceTasks: [] });
  return { anonymous, publicKeys, authority, base, dir, file, checkpoint, open, learn, evidence, withdraw, repaired, revokeKey: () => { keys = registry('revoked'); } };
}

test('a restart keeps the promoted knowledge, the learner level and the receipts already used', (t) => {
  const f = fixture(t);
  const { generation, receipt } = f.learn('c');
  const score = f.evidence('curriculum', [generation]);
  assert.equal(f.open().assess(score).progression.state.openings, 1);
  assert.deepEqual(f.open().active(), generation);
  assert.equal(f.open().approved().entries.length, 1);
  assert.equal(f.open().approved().entries[0].author, 'agent-local', 'the author check needs this after a restart too');
  assert.equal(f.open().assess(score).code, 'evaluation-used');
  assert.equal(f.open().promote(generation, receipt).code, 'stale-or-invalid-generation');
  const again = f.open().assess(f.evidence('curriculum', [generation], {}));
  assert.equal(again.code, 'evaluation-used', 'the same results have the same receipt');
});

test('an operator rollback survives a restart and its promotion cannot be replayed', (t) => {
  const f = fixture(t);
  const { generation, parent, receipt } = f.learn('c');
  assert.equal(f.open().rollback(parent.digest).ok, true);
  assert.equal(f.open().active().digest, parent.digest);
  assert.equal(f.open().promote(generation, receipt).code, 'evaluation-used');
});

test('an admission withdrawn while nothing was running takes effect at the next start', (t) => {
  const f = fixture(t);
  const one = f.learn('c');
  const two = f.learn('d');
  assert.equal(f.open().active().digest, two.generation.digest);
  f.withdraw(two.admission);
  assert.equal(f.open().active().digest, one.generation.digest, 'back to the generation that does not hold the claim');
  assert.equal(JSON.parse(readFileSync(f.file)).state.store.active, one.generation.digest, 'and that is saved');
  assert.equal(f.open().rollback(two.generation.digest).code, 'invalid-rollback');
});

test('an admission ledger put back to before a withdrawal is refused', (t) => {
  const f = fixture(t);
  const { admission, generation } = f.learn('c');
  const ledger = join(f.base, 'admissions.json');
  const old = readFileSync(ledger);
  f.withdraw(admission);
  f.open().active();
  writeFileSync(ledger, old);
  assert.equal(f.open().active(), null);
  assert.equal(f.open().assess(f.evidence('curriculum', [generation])).code, 'stale-authority');
});

test('revoking the reviewer key withdraws everything it approved', (t) => {
  const f = fixture(t);
  const { parent } = f.learn('c');
  f.revokeKey();
  assert.equal(f.open().approved(), null);
  assert.equal(f.open().active().digest, parent.digest);
});

test('an older copy, a missing file and an edited file are refused, never read as current', (t) => {
  const f = fixture(t);
  const old = join(f.base, 'old.json');
  const { parent } = f.learn('c');
  copyFileSync(f.file, old);
  f.open().rollback(parent.digest);
  const current = readFileSync(f.file);
  copyFileSync(old, f.file);
  for (const call of [(m) => m.active(), (m) => m.approved(), (m) => m.backup(), (m) => m.rollback(parent.digest)]) rejects(() => call(f.open()), 'store-restored');
  assert.deepEqual(readFileSync(f.file), readFileSync(old), 'a refusal changes nothing');

  const edited = JSON.parse(current);
  edited.state.promotions = [];
  writeFileSync(f.file, JSON.stringify(edited));
  rejects(() => f.open().active(), 'invalid-state');
  // As the file is read: the growing parts are lists of pairs there, and plain objects under the digest.
  const { store } = edited.state;
  edited.digest = recordDigest({ ...edited.state, store: { ...store, ...Object.fromEntries(['generations', 'claims', 'revoked'].map((name) => [name, Object.fromEntries(store[name])])) } });
  writeFileSync(f.file, JSON.stringify(edited));
  rejects(() => f.open().active(), 'store-restored');
  rmSync(f.file);
  rejects(() => f.open().active(), 'no-state');
  rejects(() => f.open().create(), 'state-exists');
  symlinkSync(old, f.file);
  rejects(() => f.open().active(), 'invalid-state');
});

test('backup and restore: the latest comes back whole, an older one is refused', (t) => {
  const f = fixture(t);
  const { generation, parent } = f.learn('c');
  const older = f.open().backup();
  const bytes = f.open().backup();
  assert.deepEqual(bytes, older, 'the same state gives the same bytes');
  rmSync(f.file);
  assert.equal(f.open().restore(bytes).active, generation.digest);
  assert.deepEqual(f.open().active(), generation);

  f.open().rollback(parent.digest);
  rejects(() => f.open().restore(older), 'older-backup');
  rejects(() => f.open().restore(Buffer.from('{}')), 'invalid-state');
  rejects(() => f.open().restore(Buffer.from('not json')), 'invalid-state');
  assert.equal(f.open().active().digest, parent.digest);
});

test('a revocation made after the backup still applies to the restored memory', (t) => {
  const f = fixture(t);
  const { admission, parent } = f.learn('c');
  const bytes = f.open().backup();
  f.withdraw(admission);
  writeFileSync(f.file, 'damaged');
  f.open().restore(bytes);
  assert.equal(f.open().approved(), null);
  assert.equal(f.open().active().digest, parent.digest);
});

test('a crash on either side of the file change is recovered, and only that', (t) => {
  const f = fixture(t);
  const start = readFileSync(f.file);
  const { digest } = JSON.parse(start);
  f.learn('c');
  const end = readFileSync(f.file);
  const next = JSON.parse(end).digest;
  const pending = JSON.stringify({ schema: CHECKPOINT_SCHEMA, digest, next });
  for (const [bytes, held] of [[start, digest], [end, next]]) {
    writeFileSync(f.checkpoint, pending);
    writeFileSync(f.file, bytes);
    writeFileSync(`${f.file}.next`, 'half written');
    f.open().active();
    assert.deepEqual(JSON.parse(readFileSync(f.checkpoint)), { digest: held, next: null, schema: CHECKPOINT_SCHEMA });
  }
  // Settled on the newer side: the older one is now only an old copy.
  writeFileSync(f.file, start);
  rejects(() => f.open().active(), 'store-restored');
  writeFileSync(f.checkpoint, '{}');
  rejects(() => f.open().active(), 'invalid-checkpoint');
  rmSync(f.checkpoint);
  rejects(() => f.open().active(), 'no-checkpoint');
  rejects(() => f.open().restore(end), 'no-checkpoint');
});

test('a memory is reopened only for the same repository, baseline and tasks', (t) => {
  const f = fixture(t);
  const { generation } = f.learn('c');
  const refuse = (over, message) => assert.throws(() => f.open(over).active(), message);
  refuse({ repository: 'Scenographist/other' }, /another repository or baseline/);
  refuse({ baselineSha: 'd'.repeat(40) }, /another repository or baseline/);
  refuse({ tasks: tasks.slice(1) }, /changed or removed/);
  refuse({ tasks: tasks.map((task) => ({ ...task, introducedRound: 11 })) }, /changed or removed/);
  const more = [...tasks, { id: 'task-new', capability: 'openings', level: 1, introducedRound: 12 }];
  assert.deepEqual(f.open({ tasks: more }).active(), generation, 'new tasks can be added');
  assert.equal(f.open({ tasks: more }).assess(f.evidence('curriculum', [generation], { tasks: more })).ok, true);
  assert.deepEqual(readFileSync(f.file).includes('task-new'), true);
  refuse({}, /changed or removed/);
});

test('a changed curriculum starts the learner again and keeps the knowledge', (t) => {
  const f = fixture(t);
  const { generation } = f.learn('c');
  f.open().assess(f.evidence('curriculum', [generation]));
  const level = () => JSON.parse(readFileSync(f.file)).state.learner;
  assert.equal(level().openings, 1);
  const changed = structuredClone(curriculum);
  changed.capabilities.find((c) => c.id === 'openings').levels += 1;
  let opened;
  try { opened = f.open({ curriculum: changed }).active(); } catch (error) { assert.fail(`the changed curriculum must be valid: ${error.message}`); }
  assert.deepEqual(opened, generation);
  assert.deepEqual(level(), {});
});

test('the lock, the separate checkpoint and a failed save', (t) => {
  const f = fixture(t);
  mkdirSync(join(f.dir, 'memory.lock'));
  rejects(() => f.open().active(), 'store-busy');
  rmdirSync(join(f.dir, 'memory.lock'));
  rejects(() => f.open({ checkpoint: join(f.dir, 'checkpoint.json') }), 'checkpoint-inside-store');
  const saved = readFileSync(f.file);
  const { receipt, admission } = f.repaired('c');
  mkdirSync(`${f.file}.next`); // the temporary file cannot be written
  assert.throws(() => f.open().admit(receipt, admission.id));
  assert.ok(!existsSync(join(f.dir, 'memory.lock')));
  rmdirSync(`${f.file}.next`);
  assert.deepEqual(readFileSync(f.file), saved);
  assert.equal(f.open().admit(receipt, admission.id).ok, true, 'and the next attempt works');
});

test('with the learning loop: installed knowledge stays readable after a restart, until the memory moves', (t) => {
  const f = fixture(t);
  const { parent } = f.learn('c');
  const installed = join(f.base, 'installed');
  mkdirSync(installed);
  const now = Date.parse('2026-12-20T12:00:00Z');
  const readAuthority = () => new FileStore(join(f.base, 'admissions.json')).read();
  const options = { readAuthority, publicKeys: f.publicKeys(), now, maxApprovalAgeMs: 7_200_000, killSwitchEngaged: false };
  const start = () => new LearningLoop({ memory: f.open(), store: new GenerationStore(installed, { repository, maxApprovalAgeMs: 7_200_000, clock: () => now, readAuthority, controls: () => ({ publicKeys: f.publicKeys(), killSwitchEngaged: false }) }) });
  start().install(signLearned({ memory: f.open(), repository, rights, expiresAt: '2026-12-20T13:00:00.000Z', ...signer }, options));
  assert.equal(start().read('evaluation', after).evidence.length, 1);
  rejects(() => start().read('retrieval', after), 'purpose-denied');
  const held = start().follow();
  assert.ok(held, 'a new loop keeps the package that is still right');
  assert.equal(start().read('evaluation', after).evidence.length, 1);
  start().rollback(parent.digest);
  assert.equal(f.open().active().digest, parent.digest, 'the rollback went through the file');
  assert.equal(start().read('evaluation', after), null, 'and nothing is installed any more');
});

test('expired knowledge does not come back with a restart or a restored backup', (t) => {
  const f = fixture(t);
  const at = (time) => f.open({ limits: { maxAgeDays: 30 }, clock: () => Date.parse(time) });
  const { generation, parent, entry } = f.learn('c');
  assert.equal(at('2027-01-10T00:00:00Z').active().digest, generation.digest);
  const backup = at('2027-01-10T00:00:00Z').backup();
  rmSync(f.file);
  at('2027-02-10T00:00:00Z').restore(backup);
  assert.equal(at('2027-02-10T00:00:00Z').approved(), null);
  assert.deepEqual(at('2027-02-10T00:00:00Z').standing().map((row) => [row.id, row.state]), [[entry.id, 'expired']]);
  assert.equal(at('2027-02-10T00:00:00Z').active().digest, parent.digest);
  assert.equal(at('2027-01-10T00:00:00Z').active().digest, parent.digest, 'and a clock put back does not return it');
  rejects(() => at('2027-02-10T00:00:00Z').restore(backup), 'older-backup');
});

test('a limit once set cannot be forgotten at the next start, and a proof without an author can be kept', (t) => {
  const f = fixture(t);
  const at = (limits) => f.open({ limits, clock: () => Date.parse('2027-01-10T00:00:00Z') });
  const { receipt, admission } = f.repaired('c');
  f.anonymous(receipt.digest);
  assert.equal(at({ maxAgeDays: 30 }).admit(receipt, admission.id).ok, true);
  assert.throws(() => at({}).active(), /give it again/);
  assert.equal(at({ maxAgeDays: 60 }).standing()[0].state, 'proposed');
  assert.equal(at({ maxAgeDays: 1 }).standing()[0].state, 'expired');
  assert.equal(at({ maxAgeDays: 60 }).standing()[0].state, 'expired', 'a longer limit renews nothing');
});

test('a memory with more than a thousand generations and claims still opens', (t) => {
  const f = fixture(t);
  const { generation, parent } = f.learn('c');
  const doc = JSON.parse(f.open().backup());
  // Reading allows an object 1,000 keys, which daily use would pass.
  for (let i = 0; i < 1_200; i++) doc.state.store.claims.push([String(i).padStart(64, '0'), String(i).padStart(64, 'a')]);
  const plain = { ...doc.state, store: { ...doc.state.store, ...Object.fromEntries(['generations', 'claims', 'revoked'].map((name) => [name, Object.fromEntries(doc.state.store[name])])) } };
  doc.digest = recordDigest(plain);
  writeFileSync(f.file, JSON.stringify(doc));
  writeFileSync(f.checkpoint, JSON.stringify({ ...JSON.parse(readFileSync(f.checkpoint, 'utf8')), digest: doc.digest }));
  assert.equal(f.open().active().digest, generation.digest);
  assert.equal(f.open().rollback(parent.digest).ok, true);
  assert.equal(f.open().restore(f.open().backup()).active, parent.digest);
});

test('a file written before the growing parts were lists still opens, and a damaged list is refused by name', (t) => {
  const f = fixture(t);
  const { generation } = f.learn('c');
  const doc = JSON.parse(f.open().backup());
  const names = ['generations', 'claims', 'revoked'];
  const old = { ...doc, state: { ...doc.state, store: { ...doc.state.store, ...Object.fromEntries(names.map((name) => [name, Object.fromEntries(doc.state.store[name])])) } } };
  const bytes = Buffer.from(JSON.stringify(old));
  writeFileSync(f.file, bytes);
  assert.equal(f.open().active().digest, generation.digest);
  assert.equal(f.open().restore(bytes).active, generation.digest, 'an old backup too');
  for (const claims of [[1], [['a']], null, 'x']) {
    writeFileSync(f.file, JSON.stringify({ ...doc, state: { ...doc.state, store: { ...doc.state.store, claims } } }));
    rejects(() => f.open().active(), 'invalid-state');
  }
});

test('a short wait for another process is not an error', async (t) => {
  const f = fixture(t);
  const lock = join(f.file, '..', 'memory.lock');
  mkdirSync(lock);
  const freed = once(spawn('sh', ['-c', 'sleep 0.3; rmdir "$1"', 'sh', lock]), 'exit');
  assert.equal(f.open().active().round, 0);
  await freed;
});
