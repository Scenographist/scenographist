import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { read } from './emulation.ts';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { recordDigest } from '../../scripts/intelligence/schemas.mjs';
import worker, { runQueue } from '../src/index.ts';
import { pendingOutbox, recordBatch, recordRow } from '../src/metadata.ts';
import { evidenceKey, readVerifiedRecord, reportRetention, RETENTION_CRON, writeEvidence } from '../src/objects.ts';
import { quarantineKey } from '../src/stores.ts';
import { sha256Hex } from '../src/verify.ts';
import { captureLocalBackup, readLocalBackup, restoreLocalBackup, writeLocalBackup } from '../local/recovery.ts';
import { emulatedD1, emulatedR2 } from './emulation.ts';
import { rig, signedDecision, TEST_EVENTS, OTHER_EVENTS } from './rig.ts';

const SHA = 'b'.repeat(40);
const AT = '2026-12-19T00:00:00.000Z';
const RESTORED_AT = '2026-12-20T00:00:00.000Z';
const events = JSON.parse(TEST_EVENTS);
const ref = { repository: events.repository, kind: 'test-events', digest: recordDigest(events) };
const collector = { key: 'collector-k1', kind: 'test-events' };

async function deliver(r: ReturnType<typeof rig>, body: unknown) {
  let disposition = 'unhandled';
  await runQueue({
    queue: 'synthetic',
    messages: [{ id: 'local-evidence-delivery', body, attempts: 1, ack: () => { disposition = 'ack'; }, retry: () => { disposition = 'retry'; } }],
  }, r.env, { log: (entry) => r.logs.push(entry), now: () => r.clock.now });
  return disposition;
}

async function seedEvidence(r: ReturnType<typeof rig>) {
  const response = await r.post({ ...collector, body: TEST_EVENTS });
  assert.equal(response.status, 202);
  const [message] = await pendingOutbox(r.env.INTEL_DB, 2);
  assert.equal(await deliver(r, message), 'ack');
  return message;
}

async function decideEvidence(r: ReturnType<typeof rig>, state: 'approved' | 'revoked') {
  const admission = signedDecision(r, `admission/golden-${state}.json`, { edit: (doc) => { doc.subject = { kind: ref.kind, digest: ref.digest }; } });
  const response = await r.post({ key: 'reviewer-k1', kind: 'admission', body: JSON.stringify(admission) + '\n' });
  assert.equal(response.status, 202);
  return admission.id;
}

test('concurrent local R2 creates share one content address and retain the first bytes', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default { fetch() { return new Response("synthetic"); } }',
    compatibilityDate: '2026-08-01', r2Buckets: ['TEST_EVIDENCE'],
  } as never));
  try {
    const bucket = await mf.getR2Bucket('TEST_EVIDENCE');
    const bytes = new TextEncoder().encode('synthetic immutable candidate');
    const digest = await sha256Hex(bytes);
    assert.deepEqual(await Promise.all([writeEvidence(bucket, digest, bytes), writeEvidence(bucket, digest, bytes)]), [true, true]);
    const key = evidenceKey(digest);
    const conditional = await bucket.put(key, 'would overwrite', { onlyIf: { etagDoesNotMatch: '*' } });
    assert.equal(conditional, null);
    assert.deepEqual(new Uint8Array(await (await bucket.get(key))!.arrayBuffer()), bytes);
    assert.equal((await bucket.list()).objects.length, 1);
  } finally {
    await mf.dispose();
  }
});

test('verified promotion survives a lost write acknowledgement, without a second stored object', async () => {
  const r = rig();
  assert.equal((await r.post({ ...collector, body: TEST_EVENTS })).status, 202);
  const [message] = await pendingOutbox(r.env.INTEL_DB, 2);
  const put = r.env.INTEL_OBJECTS.put.bind(r.env.INTEL_OBJECTS);
  r.env.INTEL_OBJECTS.put = async (...args) => {
    await put(...args);
    throw new Error('synthetic response loss');
  };
  assert.equal(await deliver(r, message), 'retry');
  assert.equal(r.env.INTEL_OBJECTS.objects.size, 1);
  r.env.INTEL_OBJECTS.put = put;
  assert.equal(await deliver(r, message), 'ack');
  assert.equal(await deliver(r, message), 'ack');
  assert.equal(r.env.INTEL_OBJECTS.objects.size, 1);
  assert.deepEqual(await readVerifiedRecord(r.env.INTEL_DB, r.env.INTEL_OBJECTS, ref), events);
});

test('an existing corrupted evidence object is reported without overwriting its bytes', async () => {
  const r = rig();
  assert.equal((await r.post({ ...collector, body: TEST_EVENTS })).status, 202);
  const [message] = await pendingOutbox(r.env.INTEL_DB, 2);
  const bad = new Uint8Array([1, 2, 3]);
  const key = evidenceKey(message.batchId);
  await r.env.INTEL_OBJECTS.put(key, bad);
  assert.equal(await deliver(r, message), 'ack');
  assert.deepEqual(new Uint8Array(await (await r.env.INTEL_OBJECTS.get(key))!.arrayBuffer()), bad);
  const stored = r.env.INTEL_DB.sqlite.prepare('SELECT reason_code FROM batch_dead_letters').get() as { reason_code: string };
  assert.equal(stored.reason_code, 'digest-mismatch');
  assert.equal(await readVerifiedRecord(r.env.INTEL_DB, r.env.INTEL_OBJECTS, ref), null);
});

test('promotion respects the switch if it engages while quarantine bytes are being read', async () => {
  const r = rig();
  assert.equal((await r.post({ ...collector, body: TEST_EVENTS })).status, 202);
  const [message] = await pendingOutbox(r.env.INTEL_DB, 2);
  const bucket = r.env.INTEL_QUARANTINE;
  const get = bucket.get.bind(bucket);
  bucket.get = async (key) => {
    const result = await get(key);
    r.env.INTEL_DB.sqlite.exec('UPDATE kill_switch SET engaged = 1 WHERE id = 1');
    return result;
  };
  assert.equal(await deliver(r, message), 'retry');
  assert.equal(r.env.INTEL_OBJECTS.objects.size, 0);
});

test('the weekly retention report checks the switch and never deletes eligible synthetic bytes', async () => {
  const r = rig({ released: false });
  const q = r.env.INTEL_QUARANTINE;
  const v = r.env.INTEL_OBJECTS;
  const bytes = new Uint8Array([1]);
  const digest = await sha256Hex(bytes);
  await q.put(quarantineKey('test-events', digest), bytes);
  await writeEvidence(v, digest, bytes);
  const events: string[] = [];
  const original = console.log;
  console.log = (entry: string) => { events.push(entry); };
  try {
    await worker.scheduled({ cron: RETENTION_CRON, scheduledTime: r.clock.now * 1000 }, r.env);
    r.release();
    await worker.scheduled({ cron: RETENTION_CRON, scheduledTime: r.clock.now * 1000 }, r.env);
  } finally {
    console.log = original;
  }
  assert.equal(JSON.parse(events[0]).event, 'retention-skipped');
  const weekly = JSON.parse(events[1]);
  assert.equal(weekly.policy, 'unset');
  assert.equal(weekly.quarantine.pastReviewAge, null);
  const report = await reportRetention(q, v, 100, {
    contract: 'sceno.intelligence.retention-report/v1', quarantineMaxAgeSeconds: 100, evidenceMaxAgeSeconds: 101,
  });
  assert.equal(report.quarantine.pastReviewAge, 1);
  assert.equal(report.evidence.pastReviewAge, 0);
  assert.equal(q.objects.size, 1);
  assert.equal(v.objects.size, 1);
});

test('an object that arrives after the planned time of the report is new, and a wrong clock is an error', async () => {
  const q = emulatedR2();
  let uploaded = new Date(103_000);
  q.list = async () => ({ objects: [{ key: 'batches/evidence/x', uploaded }], truncated: false });
  const report = await reportRetention(q, emulatedR2(), 100, null);
  assert.deepEqual([report.quarantine.objects, report.quarantine.oldestAgeSeconds], [1, 0]);
  for (uploaded of [new Date((100 + 86_401) * 1_000), new Date(NaN)]) await assert.rejects(reportRetention(q, emulatedR2(), 100, null), /timestamp/);
});

test('an existing object with the right size and other bytes is not taken for the evidence', async () => {
  const bucket = emulatedR2();
  const bytes = new TextEncoder().encode(TEST_EVENTS);
  const digest = await sha256Hex(bytes);
  const other = Uint8Array.from(bytes);
  other[0] ^= 1;
  await bucket.put(evidenceKey(digest), other);
  assert.equal(await writeEvidence(bucket, digest, bytes), false);
});

test('bounded retention reports partial listings honestly', async () => {
  const q = emulatedR2();
  let requests = 0;
  q.list = async () => {
    requests++;
    return {
      objects: Array.from({ length: 250 }, (_, index) => ({ key: `batches/evidence/${requests}-${index}`, uploaded: new Date(0) })),
      truncated: true,
      cursor: String(requests),
    };
  };
  const report = await reportRetention(q, emulatedR2(), 100, {
    contract: 'sceno.intelligence.retention-report/v1', quarantineMaxAgeSeconds: 100, evidenceMaxAgeSeconds: 100,
  });
  assert.equal(requests, 8);
  assert.equal(report.quarantine.pastReviewAge, 2_000);
  assert.equal(report.complete, false);
  assert.doesNotMatch(JSON.stringify(report), /batches\//);
});

test('the signed admission revocation blocks a matching record without changing audit bytes', async () => {
  const r = rig();
  const message = await seedEvidence(r);
  const bucket = r.env.INTEL_OBJECTS;
  assert.deepEqual(await readVerifiedRecord(r.env.INTEL_DB, bucket, ref), events);
  const get = bucket.get.bind(bucket);
  // Commit the revocation during object I/O to require a second metadata check.
  bucket.get = async (key) => {
    const value = await get(key);
    await decideEvidence(r, 'revoked');
    return value;
  };
  assert.equal(await readVerifiedRecord(r.env.INTEL_DB, bucket, ref), null);
  bucket.get = get;
  assert.equal(await readVerifiedRecord(r.env.INTEL_DB, bucket, { ...ref, repository: ref.repository.toUpperCase() }), null);
  assert.ok(await bucket.get(evidenceKey(message.batchId)));
  assert.throws(() => r.env.INTEL_DB.sqlite.exec('DELETE FROM evidence_revocations'), /append-only/);
});

test('a persisted backup verifies metadata, content addresses and pending quarantine on a fresh restore', async (t) => {
  const r = rig();
  const processed = await seedEvidence(r);
  const pending = await r.post({ ...collector, body: OTHER_EVENTS });
  assert.equal(pending.status, 202);
  const pendingBatch = await pending.json() as { batchId: string };
  const admission = await decideEvidence(r, 'approved');
  const bundle = await captureLocalBackup({
    database: r.env.INTEL_DB.sqlite, quarantine: r.env.INTEL_QUARANTINE, verified: r.env.INTEL_OBJECTS, testedSha: SHA, createdAt: AT,
  });
  assert.equal(bundle.manifest.objects.length, 4);
  const parent = mkdtempSync(join(tmpdir(), 'intel-test-backup-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const dir = writeLocalBackup(parent, bundle);
  const persisted = readLocalBackup(dir, bundle.manifestDigest);
  await decideEvidence(r, 'revoked');
  const restoreInput = {
    backup: persisted, trustedManifestDigest: bundle.manifestDigest, currentRevocations: r.env.INTEL_DB.sqlite, restoredAt: RESTORED_AT,
  };
  const copy = restoreLocalBackup(restoreInput);
  try {
    assert.equal((copy.database.prepare('SELECT engaged FROM kill_switch').get() as { engaged: number }).engaged, 1);
    assert.deepEqual(copy.readObject('verified', evidenceKey(processed.batchId)), new TextEncoder().encode(TEST_EVENTS));
    assert.deepEqual(copy.readObject('quarantine', quarantineKey(ref.kind, pendingBatch.batchId)), new TextEncoder().encode(OTHER_EVENTS));
    const rights = copy.database.prepare('SELECT state, retrieval FROM admission_rights_current WHERE admission_id = ?').get(admission) as { state: string; retrieval: string };
    assert.equal(rights.state, 'revoked');
    assert.equal(rights.retrieval, 'denied');
    const db = emulatedD1(copy.database);
    const bucket = emulatedR2();
    await bucket.put(evidenceKey(processed.batchId), new TextEncoder().encode(TEST_EVENTS));
    assert.equal(await readVerifiedRecord(db, bucket, ref), null, 'a newer revocation survives restoring an older backup');
  } finally {
    copy.close();
  }
  assert.throws(() => restoreLocalBackup({ ...restoreInput, trustedManifestDigest: '0'.repeat(64) }), /trusted digest/);
  const corruptDb = new Uint8Array(bundle.database);
  corruptDb[0] ^= 1;
  assert.throws(() => restoreLocalBackup({ ...restoreInput, backup: { ...bundle, database: corruptDb } }), /metadata digest/);
  const missing = new Map(bundle.objects);
  missing.delete(`verified:${evidenceKey(processed.batchId)}`);
  assert.throws(() => restoreLocalBackup({ ...restoreInput, backup: { ...bundle, objects: missing } }), /inventory/);
  const incompleteManifest = { ...bundle.manifest, objects: bundle.manifest.objects.filter((entry) => entry.bucket !== 'verified') };
  assert.throws(() => restoreLocalBackup({ ...restoreInput, trustedManifestDigest: recordDigest(incompleteManifest),
    backup: { ...bundle, manifest: incompleteManifest, objects: missing } }), /required backup object/);
  const corruptObject = new Map(bundle.objects);
  corruptObject.set(`verified:${evidenceKey(processed.batchId)}`, new Uint8Array([1]));
  assert.throws(() => restoreLocalBackup({ ...restoreInput, backup: { ...bundle, objects: corruptObject } }), /object digest/);
  assert.throws(() => readLocalBackup(dir, '0'.repeat(64)), /trusted digest/);
  writeFileSync(join(dir, 'verified', `${processed.batchId}.jsonl`), 'corrupted payload');
  assert.throws(() => readLocalBackup(dir, bundle.manifestDigest), /digest mismatch/);
});

for (const [name, deeper] of [
  ['so the ledger misses it', []],
  ['even if 0002 was then rolled back and its record deleted', ['0003_queue_dlq', '0002_metadata_outbox']],
] as const) test(`a restore is refused when a revocation was accepted while 0004 was rolled back, ${name}`, async () => {
  const r = rig();
  const { sqlite } = r.env.INTEL_DB;
  await decideEvidence(r, 'approved');
  const bundle = await captureLocalBackup({
    database: sqlite, quarantine: r.env.INTEL_QUARANTINE, verified: r.env.INTEL_OBJECTS, testedSha: SHA, createdAt: AT,
  });
  const input = { backup: bundle, trustedManifestDigest: bundle.manifestDigest, currentRevocations: sqlite, restoredAt: RESTORED_AT };
  restoreLocalBackup(input).close();

  const undone = ['0005_signed_replays', '0004_evidence_revocations'];
  const rollBack = (file: string) => sqlite.exec(read(`intelligence-worker/rollback/${file}.down.sql`));
  undone.forEach(rollBack);
  // What the Worker from before 0004 writes for a revocation: the record, and no ledger row.
  const revoked = JSON.parse(read('scripts/intelligence/fixtures/int-03/admission/golden-revoked.json'));
  const batchId = 'c'.repeat(64);
  assert.equal(await recordBatch(r.env.INTEL_DB, {
    batchId, kind: 'admission', state: 'validated', recordCount: 1, problems: '[]', keyId: 'reviewer-k1', identity: 'reviewer',
    nonce: 'nonce-before-0004-fixture', receivedAt: AT, quarantineKey: quarantineKey('admission', batchId), revokedSubjects: [],
  }, [recordRow('admission', revoked, 1, recordDigest(revoked))], { requireReleased: true }), true);
  deeper.forEach(rollBack);
  for (const file of [...undone, ...deeper].reverse()) sqlite.exec(read(`intelligence-worker/migrations/${file}.sql`));

  assert.equal((sqlite.prepare('SELECT count(*) AS n FROM evidence_revocations').get() as { n: number }).n, 0);
  assert.throws(() => restoreLocalBackup(input), /revocation ledger is incomplete/);
});

test('a restore refuses a current ledger that does not know a decision in the backup', async () => {
  const r = rig();
  await decideEvidence(r, 'approved');
  const bundle = await captureLocalBackup({
    database: r.env.INTEL_DB.sqlite, quarantine: r.env.INTEL_QUARANTINE, verified: r.env.INTEL_OBJECTS, testedSha: SHA, createdAt: AT,
  });
  assert.throws(() => restoreLocalBackup({ backup: bundle, trustedManifestDigest: bundle.manifestDigest, currentRevocations: rig().env.INTEL_DB.sqlite, restoredAt: RESTORED_AT }), /older than the backup/);
});
