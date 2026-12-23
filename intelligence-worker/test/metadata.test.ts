// Batch metadata, provenance, rights, the closed state machine, the outbox
// and reconciliation (SCENO-INT-20, #600), on emulated bindings: D1 is
// node:sqlite running the real migrations, R2 an in-memory map. Nothing
// reaches a network, a Cloudflare account or a production binding.

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { recordDigest } from '../../scripts/intelligence/schemas.mjs';
import plan from '../../docs/intelligence/resource-plan.json' with { type: 'json' };
import worker, { DAILY_CRON } from '../src/index.ts';
import {
  batchStatements,
  chunkRows,
  OUTBOX_CONTRACT,
  pendingOutbox,
  reconcile,
  recordBatch,
  recordRow,
  NotATransition,
  transitionBatch,
  TRANSITIONS,
  type BatchInput,
  type RecordRow,
} from '../src/metadata.ts';
import { emulatedD1, emulatedR2, migrationsSql, MIGRATIONS, read, type EmulatedD1 } from './emulation.ts';
import { body, count, golden, KILL_SWITCH, OTHER_EVENTS, rig, signedDecision, TEST_EVENTS } from './rig.ts';

const fixture = (kind: string, name: string) => JSON.parse(read(`scripts/intelligence/fixtures/int-03/${kind}/${name}.json`)) as Record<string, unknown>;
// node:sqlite rows have a null prototype: copied to plain objects for deepEqual.
const rows = (db: EmulatedD1, sql: string, ...params: (string | number | null)[]) => db.sqlite.prepare(sql).all(...params).map((x) => ({ ...(x as object) })) as Record<string, unknown>[];
const one = (db: EmulatedD1, sql: string, ...params: (string | number | null)[]) => {
  const x = db.sqlite.prepare(sql).get(...params);
  return x === undefined ? undefined : ({ ...(x as object) } as Record<string, unknown>);
};
const exec = (db: EmulatedD1, sql: string, ...params: (string | number | null)[]) => db.sqlite.prepare(sql).run(...params);
const schemaOf = (db: EmulatedD1) => rows(db, "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
const T0 = 1_800_000_000;

/** A batch row input for direct store tests. */
const input = (over: Partial<BatchInput> = {}): BatchInput => ({
  batchId: 'a'.repeat(64),
  kind: 'test-events',
  state: 'validated',
  recordCount: 1,
  problems: '[]',
  keyId: 'collector-k1',
  identity: 'collector',
  nonce: 'n'.repeat(24),
  receivedAt: '2027-01-15T08:00:00.000Z',
  quarantineKey: `batches/test-events/${'a'.repeat(64)}.jsonl`,
  ...over,
});
const row1 = (line = 1): RecordRow => [line, 'd'.repeat(64), 'sceno.intelligence.test-events/v1', null, 'Scenographist/scenographist', 'f'.repeat(40), '1', 1, null, null, null, null, null, null];

test('emulation: meta.changes counts trigger writes, as D1 does (checked in workerd, #674 review 13)', async () => {
  const d1 = emulatedD1('');
  d1.sqlite.exec('CREATE TABLE t (x); CREATE TABLE u (y); CREATE TRIGGER t_log AFTER INSERT ON t BEGIN INSERT INTO u VALUES (NEW.x); END;');
  assert.equal((await d1.prepare('INSERT INTO t VALUES (1)').run()).meta?.changes, 2);
  assert.equal((await d1.prepare('INSERT INTO u VALUES (2)').run()).meta?.changes, 1);
  assert.equal((await d1.prepare('DELETE FROM u WHERE y = 9').run()).meta?.changes, 0);
});

test('migrations: the emulation applies every file in migrations/, in name order', () => {
  const files = readdirSync(new URL('../migrations/', import.meta.url)).sort();
  assert.deepEqual(files, MIGRATIONS);
});

test('a validated batch writes its row, records, lifecycle, first event and outbox message in one D1 batch', async () => {
  const r = rig();
  let batches = 0;
  const realBatch = r.env.INTEL_DB.batch.bind(r.env.INTEL_DB);
  r.env.INTEL_DB.batch = async (s) => (batches++, realBatch(s));
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  const b = await body(res);
  assert.equal(res.status, 202, JSON.stringify(b));
  assert.equal(batches, 1, 'one transaction');
  const db = r.env.INTEL_DB;
  const record = JSON.parse(TEST_EVENTS) as Record<string, any>;
  assert.deepEqual(rows(db, 'SELECT * FROM ingestion_records'), [
    {
      batch_id: b.batchId, kind: 'test-events', line: 1, record_digest: recordDigest(record), schema: 'sceno.intelligence.test-events/v1', record_key: null,
      repository: record.repository, tested_sha: record.testedSha, run_id: record.run.id, run_attempt: record.run.attempt,
      key_id: 'collector-k1', identity: 'collector', received_at: new Date(T0 * 1000).toISOString(),
      rights_retrieval: null, rights_evaluation: null, rights_repair: null, rights_training: null, record_state: null, record_version: null,
    },
  ]);
  assert.deepEqual(rows(db, 'SELECT batch_id, kind, state, seq FROM batch_lifecycle'), [{ batch_id: b.batchId, kind: 'test-events', state: 'validated', seq: 0 }]);
  assert.deepEqual(rows(db, 'SELECT event_id, seq, from_state, to_state FROM batch_events'), [{ event_id: `${b.batchId}:test-events:0`, seq: 0, from_state: null, to_state: 'validated' }]);
  const [message] = await pendingOutbox(db, 10);
  assert.deepEqual(message, {
    contract: OUTBOX_CONTRACT, messageId: `process-batch:${b.batchId}:test-events`, topic: 'process-batch',
    batchId: b.batchId, kind: 'test-events', quarantineKey: `batches/test-events/${b.batchId}.jsonl`, recordCount: 1,
  });
  assert.equal(one(db, 'SELECT dispatched_at FROM outbox')?.dispatched_at, null);
});

test('the same body again writes nothing more: one row of each, one outbox message', async () => {
  const r = rig();
  await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  const again = await body(await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS }));
  assert.equal(again.duplicate, true);
  for (const table of ['ingestion_batches', 'ingestion_records', 'batch_lifecycle', 'batch_events', 'outbox']) assert.equal(count(r.env.INTEL_DB, table), 1, table);
});

test('a two-record batch has two record ids; a rejected batch has a lifecycle row and nothing to process', async () => {
  const r = rig();
  const two = await body(await r.post({ key: 'collector-k1', kind: 'test-events', body: OTHER_EVENTS }));
  assert.deepEqual(rows(r.env.INTEL_DB, 'SELECT line FROM ingestion_records WHERE batch_id = ?', two.batchId).map((x) => x.line), [1, 2]);
  const bad = TEST_EVENTS.replace('"suite":"client"', '"suite":"nope"');
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: bad });
  const rej = await body(res);
  assert.equal(res.status, 422);
  const db = r.env.INTEL_DB;
  assert.equal(count(db, 'ingestion_records'), 2, 'no records of a rejected batch');
  assert.deepEqual(one(db, 'SELECT state, seq FROM batch_lifecycle WHERE batch_id = ?', rej.batchId), { state: 'rejected', seq: 0 });
  assert.equal(one(db, 'SELECT count(*) AS n FROM outbox WHERE batch_id = ?', rej.batchId)?.n, 0);
});

test('provenance and rights: an admission keeps its id and rights; a manifest its workflow run; a kill switch is never queued', async () => {
  const r = rig();
  const admission = signedDecision(r, 'admission/golden-approved.json');
  const a = await body(await r.post({ key: 'reviewer-k1', kind: 'admission', body: JSON.stringify(admission) + '\n' }));
  assert.equal(a.state, 'validated', JSON.stringify(a));
  const db = r.env.INTEL_DB;
  assert.deepEqual(one(db, 'SELECT record_key, identity, key_id, run_id, rights_retrieval, rights_evaluation, rights_repair, rights_training, record_state, record_version FROM ingestion_records WHERE kind = ?', 'admission'), {
    record_key: admission.id, identity: 'reviewer', key_id: 'reviewer-k1', run_id: null,
    rights_retrieval: 'granted', rights_evaluation: 'granted', rights_repair: 'granted', rights_training: 'denied', record_state: 'approved', record_version: 2,
  });
  const current = () => one(db, 'SELECT * FROM admission_rights_current WHERE admission_id = ?', admission.id as string);
  assert.deepEqual(current(), { admission_id: admission.id, version: 2, state: 'approved', retrieval: 'granted', evaluation: 'granted', repair_guidance: 'granted', training: 'denied' });
  // The revocation of the same admission: its row grants nothing, and the current rights of the id are denied.
  const revoked = signedDecision(r, 'admission/golden-revoked.json');
  assert.equal((await body(await r.post({ key: 'reviewer-k1', kind: 'admission', body: JSON.stringify(revoked) + '\n' }))).state, 'validated');
  assert.deepEqual(one(db, "SELECT rights_retrieval, rights_evaluation, rights_repair, rights_training FROM ingestion_records WHERE record_state = 'revoked'"), {
    rights_retrieval: 'denied', rights_evaluation: 'denied', rights_repair: 'denied', rights_training: 'denied',
  });
  assert.deepEqual(current(), { admission_id: admission.id, version: 3, state: 'revoked', retrieval: 'denied', evaluation: 'denied', repair_guidance: 'denied', training: 'denied' });
  const m = await body(await r.post({ key: 'collector-k1', kind: 'manifest', body: golden('manifest/golden-artifact.json') }));
  assert.equal(m.state, 'validated', JSON.stringify(m));
  assert.deepEqual(one(db, 'SELECT record_key, run_id, run_attempt FROM ingestion_records WHERE kind = ?', 'manifest'), { record_key: '555.1.studio-e2e-shard', run_id: '555', run_attempt: 1 });
  const k = await body(await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH }));
  assert.equal(k.state, 'validated');
  assert.equal(one(db, 'SELECT count(*) AS n FROM outbox WHERE kind = ?', 'kill-switch')?.n, 0);
  assert.equal(one(db, 'SELECT state FROM batch_lifecycle WHERE kind = ?', 'kill-switch')?.state, 'validated');
  await assert.rejects(transitionBatch(db, { batchId: k.batchId, kind: 'kill-switch', from: 'validated', seq: 0, to: 'queued', at: 't' }), NotATransition);
  assert.throws(() => exec(db, "UPDATE batch_lifecycle SET state = 'queued', seq = 1 WHERE kind = 'kill-switch'"), /not a transition/);
  assert.deepEqual((await pendingOutbox(db, 10)).map((x) => x.kind).sort(), ['admission', 'admission', 'manifest']);
});

test('recordRow: per-kind keys, and rights stored only when complete with training denied', () => {
  const gen = fixture('generation', 'golden-gen-1');
  assert.deepEqual(recordRow('generation', gen, 1, 'd'.repeat(64)).slice(3, 4), ['generation-1']);
  assert.deepEqual(recordRow('generation', gen, 1, 'd'.repeat(64)).slice(8), ['granted', 'granted', 'denied', 'denied', null, null]);
  const repair = fixture('repair', 'golden-verified');
  assert.deepEqual(recordRow('repair', repair, 3, 'd'.repeat(64)).slice(0, 8), [3, 'd'.repeat(64), 'sceno.intelligence.repair/v1', repair.id, repair.repository, repair.testedSha, '557', 1]);
  const admission = fixture('admission', 'golden-approved');
  // Adversarial: these never reach recordRow through ingestion (the schema refuses them), and are not trusted if they did.
  for (const rights of [
    { ...(admission.rights as object), training: 'granted' },
    { retrieval: 'granted' },
    { retrieval: 'yes', evaluation: 'granted', 'repair-guidance': 'granted', training: 'denied' },
    'granted',
    null,
  ]) assert.deepEqual(recordRow('admission', { ...admission, rights }, 1, 'd'.repeat(64)).slice(8), ['denied', 'denied', 'denied', 'denied', 'approved', 2], JSON.stringify(rights));
  // An admission grants only while approved: pending, rejected and revoked grant nothing whatever their rights block says.
  for (const name of ['golden-pending', 'golden-rejected', 'golden-revoked']) {
    const doc = fixture('admission', name);
    const row = recordRow('admission', { ...doc, rights: admission.rights }, 1, 'd'.repeat(64));
    assert.deepEqual(row.slice(8), ['denied', 'denied', 'denied', 'denied', doc.state, (doc.history as unknown[]).length], name);
  }
  // Rights of a kind that has none are ignored.
  assert.deepEqual(recordRow('test-events', { rights: admission.rights }, 1, 'd'.repeat(64)).slice(8), [null, null, null, null, null, null]);
  // Wrong types are stored as NULL, never as text.
  assert.deepEqual(recordRow('repair', { id: 7, run: { id: 5, attempt: '1' }, repository: ['x'] }, 1, 'd'.repeat(64)).slice(2, 8), ['', null, null, null, null, null]);
});

test('the tables refuse what the code never writes: training granted, partial rights, records or outbox of a rejected batch', async () => {
  const db = emulatedD1(migrationsSql());
  await recordBatch(db, input(), [row1()], { requireReleased: false });
  const insertRecord = (line: number, rights: (string | null)[]) =>
    exec(db, 'INSERT INTO ingestion_records VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)',
      'a'.repeat(64), 'test-events', line, 'd'.repeat(64), 's', 'k', 'collector', 't', ...rights);
  assert.throws(() => insertRecord(2, ['granted', 'granted', 'granted', 'granted']), /CHECK/);
  assert.throws(() => insertRecord(3, ['granted', null, null, null]), /CHECK/);
  assert.throws(() => insertRecord(4, [null, null, null, null].map(() => 'maybe')), /CHECK/);
  assert.throws(() => exec(db, 'UPDATE ingestion_records SET repository = ?', 'x'), /append-only/);
  assert.throws(() => exec(db, 'DELETE FROM ingestion_records'), /append-only/);
  // An admission row grants only while approved, and every admission row carries its state and version.
  const adm = input({ batchId: 'c'.repeat(64), kind: 'admission', keyId: 'reviewer-k1', identity: 'reviewer', quarantineKey: `batches/admission/${'c'.repeat(64)}.jsonl` });
  await recordBatch(db, adm, [], { requireReleased: false });
  const insertAdmission = (line: number, state: string | null, version: number | null, rights: string) =>
    exec(db, 'INSERT INTO ingestion_records VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      adm.batchId, 'admission', line, 'd'.repeat(64), 's', 'k', 'reviewer', 't', state, version, rights, rights, rights, 'denied');
  assert.throws(() => insertAdmission(1, 'revoked', 3, 'granted'), /CHECK/);
  assert.throws(() => insertAdmission(2, 'pending-review', 1, 'granted'), /CHECK/);
  assert.throws(() => insertAdmission(3, null, null, 'denied'), /CHECK/);
  assert.throws(() => insertAdmission(4, 'approved', 4, 'granted'), /CHECK/);
  // State and version go together, and an admission row always carries its four rights.
  for (const [state, version] of [['revoked', 1], ['pending-review', 3], ['approved', 1], ['rejected', 3]] as const) {
    assert.throws(() => insertAdmission(7, state, version, 'denied'), /CHECK/, `${state} v${version}`);
  }
  assert.throws(() => exec(db, 'INSERT INTO ingestion_records VALUES (?, ?, 8, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)',
    adm.batchId, 'admission', 'd'.repeat(64), 's', 'k', 'reviewer', 't', 'approved', 2), /CHECK/);
  insertAdmission(5, 'approved', 2, 'granted');
  insertAdmission(6, 'revoked', 3, 'denied');
  const rejected = input({ batchId: 'b'.repeat(64), state: 'rejected', problems: '[{"line":1,"code":"x","path":""}]' });
  await recordBatch(db, rejected, [row1()], { requireReleased: false });
  assert.equal(one(db, 'SELECT count(*) AS n FROM ingestion_records WHERE batch_id = ?', rejected.batchId)?.n, 0, 'rows passed with a rejected batch are not written');
  assert.throws(() => exec(db, 'INSERT INTO ingestion_records SELECT ?, kind, 9, record_digest, schema, record_key, repository, tested_sha, run_id, run_attempt, key_id, identity, received_at, record_state, record_version, rights_retrieval, rights_evaluation, rights_repair, rights_training FROM ingestion_records WHERE line = 1', rejected.batchId), /for validated batches/);
  // The statements select from the stored row, not from the input: a validated input over a rejected row writes no record and no message.
  assert.equal(await recordBatch(db, { ...rejected, state: 'validated' }, [row1()], { requireReleased: false }), false);
  assert.equal(one(db, 'SELECT count(*) AS n FROM ingestion_records WHERE batch_id = ?', rejected.batchId)?.n, 0);
  assert.equal(one(db, 'SELECT count(*) AS n FROM outbox WHERE batch_id = ?', rejected.batchId)?.n, 0);
  assert.throws(() => exec(db, "INSERT INTO outbox (message_id, batch_id, kind, topic, payload, created_at) VALUES ('m', ?, 'test-events', 'process-batch', '{}', 't')", rejected.batchId), /validated batches only/);
  assert.throws(() => exec(db, "INSERT INTO outbox (message_id, batch_id, kind, topic, payload, created_at) VALUES ('m', ?, 'test-events', 'other', '{}', 't')", 'a'.repeat(64)), /CHECK/);
  assert.throws(() => exec(db, "INSERT INTO batch_lifecycle VALUES (?, 'test-events', 'queued', 0, 't')", 'c'.repeat(64)), /starts once/);
});

test('state machine: only the closed transitions, one step at a time, each one an event with a unique id', async () => {
  const db = emulatedD1(migrationsSql());
  const b = input();
  await recordBatch(db, b, [row1()], { requireReleased: false });
  const step = (from: Parameters<typeof transitionBatch>[1]['from'], seq: number, to: Parameters<typeof transitionBatch>[1]['to']) =>
    transitionBatch(db, { batchId: b.batchId, kind: b.kind, from, seq, to, at: `2027-01-15T08:00:0${seq + 1}.000Z` });
  assert.deepEqual(rows(db, 'SELECT from_state, to_state FROM batch_state_transitions ORDER BY 1, 2').map((x) => [x.from_state, x.to_state]), [...TRANSITIONS].map((t) => [...t]).sort());
  await assert.rejects(step('validated', 0, 'processed'), /not a transition/);
  assert.equal(await step('validated', 0, 'queued'), true);
  assert.equal(await step('validated', 0, 'queued'), false, 'a second writer that read the same state moves nothing');
  assert.equal(await step('queued', 1, 'dead-lettered'), true);
  // A replay needs the owner's approval of this dead letter (0003, #601).
  await assert.rejects(step('dead-lettered', 2, 'queued'), /owner approval/);
  exec(db, "INSERT INTO dlq_replays (batch_id, kind, seq, approved_by, approved_at, reason, signature) VALUES (?, ?, 2, 'owner', '2027-01-15T09:00:00.000Z', 'test', ?)", b.batchId, b.kind, 'A'.repeat(86));
  assert.equal(await step('dead-lettered', 2, 'queued'), true, 'replay');
  assert.equal(await step('queued', 3, 'processed'), true);
  await assert.rejects(step('processed', 4, 'queued'), /not a transition/);
  assert.deepEqual(rows(db, 'SELECT event_id, from_state, to_state FROM batch_events ORDER BY seq').map((e) => `${(e.event_id as string).slice(65)} ${e.from_state}>${e.to_state}`), [
    'test-events:0 null>validated', 'test-events:1 validated>queued', 'test-events:2 queued>dead-lettered', 'test-events:3 dead-lettered>queued', 'test-events:4 queued>processed',
  ]);
  // Direct writes that skip a step, rewrite history or widen the machine are refused.
  assert.throws(() => exec(db, "UPDATE batch_lifecycle SET state = 'queued', seq = seq + 2"), /not a transition/);
  assert.throws(() => exec(db, "UPDATE batch_lifecycle SET batch_id = ?, seq = seq + 1, state = 'queued'", 'e'.repeat(64)), /not a transition/);
  assert.throws(() => exec(db, 'DELETE FROM batch_lifecycle'), /never deleted/);
  assert.throws(() => exec(db, "UPDATE batch_events SET to_state = 'queued'"), /append-only/);
  assert.throws(() => exec(db, 'DELETE FROM batch_events'), /append-only/);
  assert.throws(() => exec(db, "INSERT INTO batch_state_transitions VALUES ('rejected', 'queued')"), /closed/);
  assert.throws(() => exec(db, "UPDATE batch_state_transitions SET to_state = 'processed'"), /closed/);
  assert.throws(() => exec(db, 'DELETE FROM batch_state_transitions'), /closed/);
  // A valid transition that skips or repeats a seq is refused.
  const other = input({ batchId: 'f'.repeat(64) });
  await recordBatch(db, other, [row1()], { requireReleased: false });
  for (const seq of ['seq', 'seq + 2', '0']) {
    assert.throws(() => exec(db, `UPDATE batch_lifecycle SET state = 'queued', seq = ${seq} WHERE batch_id = ?`, other.batchId), /not a transition/, seq);
  }
  // A rejected batch cannot be moved at all.
  const rej = input({ batchId: 'b'.repeat(64), state: 'rejected' });
  await recordBatch(db, rej, [], { requireReleased: false });
  await assert.rejects(transitionBatch(db, { batchId: rej.batchId, kind: rej.kind, from: 'rejected', seq: 0, to: 'queued', at: 't' }), /not a transition/);
});

test('outbox: payload and identity are fixed, dispatched_at is set once, attempts only grow, nothing is deleted', async () => {
  const db = emulatedD1(migrationsSql());
  await recordBatch(db, input(), [row1()], { requireReleased: false });
  assert.throws(() => exec(db, "UPDATE outbox SET payload = '{}'"), /only dispatched_at/);
  assert.throws(() => exec(db, "UPDATE outbox SET message_id = 'x'"), /only dispatched_at/);
  exec(db, "UPDATE outbox SET attempts = attempts + 1, dispatched_at = '2027-01-15T08:00:05.000Z'");
  assert.throws(() => exec(db, "UPDATE outbox SET dispatched_at = '2027-01-15T09:00:00.000Z'"), /only dispatched_at/);
  assert.throws(() => exec(db, 'UPDATE outbox SET dispatched_at = NULL'), /only dispatched_at/);
  assert.throws(() => exec(db, 'UPDATE outbox SET attempts = 0'), /only dispatched_at/);
  // NULL is not a way around the comparison: UPDATE OR REPLACE would otherwise write the default 0.
  for (const verb of ['UPDATE', 'UPDATE OR REPLACE', 'UPDATE OR IGNORE']) assert.throws(() => exec(db, `${verb} outbox SET attempts = NULL`), /only dispatched_at/, verb);
  assert.equal(one(db, 'SELECT attempts FROM outbox')?.attempts, 1);
  assert.throws(() => exec(db, 'DELETE FROM outbox'), /never deleted/);
  assert.deepEqual(await pendingOutbox(db, 10), [], 'a dispatched message is no longer pending');
  for (const bad of [0, 1001, 1.5, Number.NaN]) await assert.rejects(pendingOutbox(db, bad), RangeError);
});

test('INSERT OR REPLACE, REPLACE and forged inserts cannot rewrite, reset or invent any append-only or closed row', async () => {
  const db = emulatedD1(migrationsSql());
  const b = input();
  await recordBatch(db, b, [row1()], { requireReleased: false });
  await transitionBatch(db, { batchId: b.batchId, kind: b.kind, from: 'validated', seq: 0, to: 'queued', at: 't1' });
  await transitionBatch(db, { batchId: b.batchId, kind: b.kind, from: 'queued', seq: 1, to: 'processed', at: 't2' });
  exec(db, "UPDATE outbox SET dispatched_at = 't1', attempts = 1");
  const before = ['ingestion_batches', 'ingestion_records', 'batch_lifecycle', 'batch_events', 'outbox', 'batch_state_transitions'].map((t) => rows(db, `SELECT * FROM ${t}`));
  for (const verb of ['INSERT OR REPLACE', 'REPLACE', 'INSERT OR IGNORE', 'INSERT']) {
    const tries: [string, unknown[]][] = [
      [`${verb} INTO batch_lifecycle VALUES (?, 'test-events', 'validated', 0, 'tX')`, [b.batchId]],
      [`${verb} INTO outbox (message_id, batch_id, kind, topic, payload, created_at) SELECT message_id, batch_id, kind, topic, '{}', created_at FROM outbox`, []],
      [`${verb} INTO ingestion_records SELECT batch_id, kind, line, ?, schema, record_key, repository, tested_sha, run_id, run_attempt, key_id, identity, received_at, record_state, record_version, rights_retrieval, rights_evaluation, rights_repair, rights_training FROM ingestion_records`, ['e'.repeat(64)]],
      [`${verb} INTO batch_events VALUES (? || ':test-events:0', ?, 'test-events', 0, NULL, 'validated', 'tX')`, [b.batchId, b.batchId]],
      [`${verb} INTO batch_events VALUES (? || ':test-events:3', ?, 'test-events', 3, 'processed', 'validated', 'tX')`, [b.batchId, b.batchId]],
      [`${verb} INTO ingestion_batches SELECT batch_id, kind, 'rejected', record_count, problems, key_id, identity, nonce, received_at, quarantine_key FROM ingestion_batches`, []],
      [`${verb} INTO batch_state_transitions VALUES ('processed', 'queued')`, []],
      [`${verb} INTO batch_state_transitions VALUES ('validated', 'queued')`, []],
    ];
    for (const [sql, params] of tries) assert.throws(() => exec(db, sql, ...(params as string[])), /append-only|closed|starts once|new, for validated|written by the lifecycle/, sql);
  }
  // The current step's event cannot be forged either: the lifecycle row already has its event.
  assert.throws(() => exec(db, "INSERT INTO batch_events VALUES (? || ':test-events:2', ?, 'test-events', 2, 'queued', 'processed', 't2')", b.batchId, b.batchId), /written by the lifecycle/);
  assert.throws(() => exec(db, "UPDATE ingestion_batches SET state = 'rejected'"), /append-only/);
  assert.throws(() => exec(db, 'DELETE FROM ingestion_batches'), /append-only/);
  const after = ['ingestion_batches', 'ingestion_records', 'batch_lifecycle', 'batch_events', 'outbox', 'batch_state_transitions'].map((t) => rows(db, `SELECT * FROM ${t}`));
  assert.deepEqual(after, before, 'nothing changed');
  assert.deepEqual(await pendingOutbox(db, 10), []);
});

test('atomicity: a failure in any statement of the batch leaves no row at all; the object in quarantine is the only trace', async () => {
  for (const failing of [/INTO ingestion_records/, /INTO batch_lifecycle/, /INTO outbox/]) {
    const r = rig();
    r.env.INTEL_DB.failOn = failing;
    const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
    assert.equal(res.status, 503, String(failing));
    for (const table of ['ingestion_batches', 'ingestion_records', 'batch_lifecycle', 'batch_events', 'outbox']) assert.equal(count(r.env.INTEL_DB, table), 0, `${failing} ${table}`);
    assert.equal(r.env.INTEL_QUARANTINE.objects.size, 1);
    // The sender's retry of the same body completes the write.
    r.env.INTEL_DB.failOn = null;
    const retry = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
    assert.equal(retry.status, 202);
    for (const table of ['ingestion_batches', 'ingestion_records', 'batch_lifecycle', 'outbox']) assert.equal(count(r.env.INTEL_DB, table), 1, `${failing} ${table} after retry`);
  }
});

test('an engage between the switch read and the write leaves no metadata row and no outbox message', async () => {
  const r = rig();
  r.env.INTEL_DB.before = (sql) => {
    if (sql.startsWith('INSERT INTO ingestion_batches')) {
      r.env.INTEL_DB.before = null;
      exec(r.env.INTEL_DB, 'UPDATE kill_switch SET engaged = 1 WHERE id = 1');
    }
  };
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.equal(res.status, 503);
  assert.equal((await body(res)).error, 'kill-switch-engaged');
  for (const table of ['ingestion_batches', 'ingestion_records', 'batch_lifecycle', 'batch_events', 'outbox']) assert.equal(count(r.env.INTEL_DB, table), 0, table);
});

test('records are split across statements of the same transaction when large, and all are written', async () => {
  const many = Array.from({ length: 6000 }, (_, i) => row1(i + 1));
  const chunks = chunkRows(many);
  assert.ok(chunks.length > 1, `${chunks.length} chunks`);
  assert.ok(chunks.every((c) => c.length <= 512 * 1024));
  assert.deepEqual(chunks.flatMap((c) => JSON.parse(c)), many);
  assert.deepEqual(chunkRows([row1()], 10), [JSON.stringify([row1()])], 'a row larger than the limit goes alone');
  assert.deepEqual(chunkRows([]), []);
  const db = emulatedD1(migrationsSql());
  const statements = batchStatements(db, input({ recordCount: many.length }), many, { requireReleased: false });
  assert.equal(statements.length, 1 + chunks.length + 2);
  assert.equal(await recordBatch(db, input({ recordCount: many.length }), many, { requireReleased: false }), true);
  assert.equal(count(db, 'ingestion_records'), many.length);
  // A failure in the last chunk rolls back the whole batch.
  const db2 = emulatedD1(migrationsSql());
  let n = 0;
  db2.before = (sql) => {
    if (sql.startsWith('INSERT INTO ingestion_records') && ++n === chunks.length) throw new Error('D1 unavailable');
  };
  await assert.rejects(recordBatch(db2, input({ recordCount: many.length }), many, { requireReleased: false }));
  assert.equal(count(db2, 'ingestion_batches') + count(db2, 'ingestion_records'), 0);
});

test('reconcile: adds the missing outbox message of a batch recorded before 0002; a second run adds nothing', async () => {
  // INTEL_DB at 0001 with one validated and one rejected batch, as #599 wrote them.
  const db = emulatedD1(migrationsSql(1));
  const ins = (b: BatchInput) =>
    exec(db, 'INSERT INTO ingestion_batches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', b.batchId, b.kind, b.state, b.recordCount, b.problems, b.keyId, b.identity, b.nonce, b.receivedAt, b.quarantineKey);
  const v = input();
  const rej = input({ batchId: 'b'.repeat(64), state: 'rejected', quarantineKey: `batches/test-events/${'b'.repeat(64)}.jsonl` });
  ins(v);
  ins(rej);
  db.sqlite.exec(read('intelligence-worker/migrations/0002_metadata_outbox.sql'));
  assert.deepEqual(rows(db, 'SELECT state, seq FROM batch_lifecycle ORDER BY batch_id'), [{ state: 'validated', seq: 0 }, { state: 'rejected', seq: 0 }], 'the migration starts their lifecycle');
  assert.equal(count(db, 'outbox'), 0);
  const q = emulatedR2();
  for (const b of [v, rej]) await q.put(b.quarantineKey, new Uint8Array([1]));
  const opts = { now: T0, graceSeconds: 900, maxObjects: 1000, maxRows: 100 };
  assert.deepEqual(await reconcile(db, q, opts), { outboxAdded: 1, objectsWithoutBatch: 0, batchesWithoutObject: 0, findingsWritten: 0, resolved: 0, complete: true });
  const [m] = await pendingOutbox(db, 10);
  assert.equal(m.batchId, v.batchId);
  // The message reconciliation adds is the one ingestion would have written.
  const fresh = emulatedD1(migrationsSql());
  await recordBatch(fresh, v, [row1()], { requireReleased: false });
  assert.deepEqual(rows(db, 'SELECT * FROM outbox'), rows(fresh, 'SELECT * FROM outbox'));
  assert.deepEqual(await reconcile(db, q, opts), { outboxAdded: 0, objectsWithoutBatch: 0, batchesWithoutObject: 0, findingsWritten: 0, resolved: 0, complete: true });
});

test('reconcile: an object without a batch row after the grace period, and a row without its object, are findings; a retry resolves them', async () => {
  const r = rig();
  r.env.INTEL_QUARANTINE.clock = () => new Date(T0 * 1000);
  r.env.INTEL_DB.failOn = /INTO outbox/;
  assert.equal((await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS })).status, 503);
  r.env.INTEL_DB.failOn = null;
  const db = r.env.INTEL_DB;
  const q = r.env.INTEL_QUARANTINE;
  const opts = { now: T0 + 60, graceSeconds: 900, maxObjects: 1000, maxRows: 100 };
  assert.equal((await reconcile(db, q, opts)).objectsWithoutBatch, 0, 'within the grace period, a write may still be in flight');
  const late = { ...opts, now: T0 + 901 };
  assert.deepEqual(await reconcile(db, q, late), { outboxAdded: 0, objectsWithoutBatch: 1, batchesWithoutObject: 0, findingsWritten: 1, resolved: 0, complete: true });
  const [key] = [...q.objects.keys()];
  assert.deepEqual(rows(db, 'SELECT finding_id, code, subject, resolved_at FROM reconciliation_findings'), [{ finding_id: `object-without-batch:${key}`, code: 'object-without-batch', subject: key, resolved_at: null }]);
  assert.equal((await reconcile(db, q, late)).findingsWritten, 0, 'an open finding is not rewritten');
  assert.equal(count(db, 'reconciliation_findings'), 1);
  // The sender retries; the row is written, the finding resolved, nothing else changes.
  assert.equal((await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS })).status, 202);
  assert.equal((await reconcile(db, q, late)).resolved, 1);
  assert.notEqual(one(db, 'SELECT resolved_at FROM reconciliation_findings')?.resolved_at, null);
  // An object that went missing (never deleted here) is a finding about its row.
  q.objects.delete(key);
  const report = await reconcile(db, q, late);
  assert.equal(report.batchesWithoutObject, 1);
  assert.equal(one(db, "SELECT count(*) AS n FROM reconciliation_findings WHERE code = 'batch-without-object' AND resolved_at IS NULL")?.n, 1);
  assert.equal(count(db, 'ingestion_batches'), 1, 'reconciliation deletes nothing');
  // Once processed, the batch no longer needs its object: the finding is resolved, and not raised again.
  const [{ batch_id: id }] = rows(db, 'SELECT batch_id FROM ingestion_batches') as { batch_id: string }[];
  await transitionBatch(db, { batchId: id, kind: 'test-events', from: 'validated', seq: 0, to: 'queued', at: 't1' });
  await transitionBatch(db, { batchId: id, kind: 'test-events', from: 'queued', seq: 1, to: 'processed', at: 't2' });
  assert.deepEqual(await reconcile(db, q, late), { outboxAdded: 0, objectsWithoutBatch: 0, batchesWithoutObject: 0, findingsWritten: 0, resolved: 1, complete: true });
  assert.equal(one(db, 'SELECT count(*) AS n FROM reconciliation_findings WHERE resolved_at IS NULL')?.n, 0);
});

test('reconcile is bounded: retired batches cost nothing, rows newer than the grace period are not findings, the scan cursor covers every batch and keeps open findings it did not page', async () => {
  const db = emulatedD1(migrationsSql());
  const q = emulatedR2();
  const at = (s: number) => new Date(s * 1000).toISOString();
  // 120 processed batches whose objects retention has deleted.
  for (let i = 0; i < 120; i++) {
    const id = i.toString(16).padStart(64, '0');
    await recordBatch(db, input({ batchId: id, nonce: `n${i}`.padEnd(24, 'x'), receivedAt: at(T0 - 86400), quarantineKey: `batches/test-events/${id}.jsonl` }), [row1()], { requireReleased: false });
    await transitionBatch(db, { batchId: id, kind: 'test-events', from: 'validated', seq: 0, to: 'queued', at: 't1' });
    await transitionBatch(db, { batchId: id, kind: 'test-events', from: 'queued', seq: 1, to: 'processed', at: 't2' });
  }
  const opts = { now: T0, graceSeconds: 900, maxObjects: 1000, maxRows: 5 };
  for (let run = 0; run < 3; run++) {
    db.statements.length = 0;
    assert.deepEqual(await reconcile(db, q, opts), { outboxAdded: 0, objectsWithoutBatch: 0, batchesWithoutObject: 0, findingsWritten: 0, resolved: 0, complete: true });
    assert.ok(!db.statements.some((sql) => sql.includes('reconciliation_findings (')), 'no finding written');
  }
  // A batch received during the listing (after the cutoff) with no object yet is not a finding.
  const fresh = 'f'.repeat(64);
  await recordBatch(db, input({ batchId: fresh, receivedAt: at(T0 - 10), quarantineKey: `batches/test-events/${fresh}.jsonl` }), [row1()], { requireReleased: false });
  assert.equal((await reconcile(db, q, opts)).batchesWithoutObject, 0);
  // Ten unprocessed batches without objects and maxRows 5: the cursor covers five per run, then wraps.
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const id = (1000 + i).toString(16).padStart(64, 'e');
    ids.push(id);
    await recordBatch(db, input({ batchId: id, nonce: `m${i}`.padEnd(24, 'x'), receivedAt: at(T0 - 3600 + i), quarantineKey: `batches/test-events/${id}.jsonl` }), [row1()], { requireReleased: false });
  }
  const first = await reconcile(db, q, opts);
  assert.deepEqual([first.batchesWithoutObject, first.findingsWritten, first.complete], [5, 5, false]);
  const second = await reconcile(db, q, opts);
  assert.deepEqual([second.batchesWithoutObject, second.findingsWritten, second.resolved, second.complete], [5, 5, 0, true], 'the next five, and the scan wraps');
  assert.deepEqual({ ...(one(db, 'SELECT scan_received_at, scan_batch_id, scan_kind FROM reconcile_state') as object) }, { scan_received_at: '', scan_batch_id: '', scan_kind: '' });
  const third = await reconcile(db, q, opts);
  assert.deepEqual([third.findingsWritten, third.resolved], [0, 0], 'open findings outside the page stay open while still true');
  assert.equal(one(db, 'SELECT count(*) AS n FROM reconciliation_findings WHERE resolved_at IS NULL')?.n, 10);
  // An object that reappears for a batch outside the current page is resolved by the direct re-check.
  await q.put(`batches/test-events/${ids[9]}.jsonl`, new Uint8Array([1]));
  const fourth = await reconcile(db, q, opts);
  assert.equal(fourth.resolved, 1);
  assert.equal(one(db, 'SELECT resolved_at FROM reconciliation_findings WHERE subject = ?', `batches/test-events/${ids[9]}.jsonl`)?.resolved_at, at(T0));
});

test('reconcile does not starve newer batches: past maxRows old rows, a newer batch without its object is reported within the cycle', async () => {
  const db = emulatedD1(migrationsSql());
  const q = emulatedR2();
  const at = (s: number) => new Date(s * 1000).toISOString();
  for (let i = 0; i < 5; i++) {
    const id = (3000 + i).toString(16).padStart(64, 'c');
    const key = `batches/test-events/${id}.jsonl`;
    await recordBatch(db, input({ batchId: id, nonce: `p${i}`.padEnd(24, 'x'), receivedAt: at(T0 - 7200 + i), quarantineKey: key }), [row1()], { requireReleased: false });
    await q.put(key, new Uint8Array([1]));
  }
  const newer = 'd'.repeat(64);
  await recordBatch(db, input({ batchId: newer, receivedAt: at(T0 - 3600), quarantineKey: `batches/test-events/${newer}.jsonl` }), [row1()], { requireReleased: false });
  const opts = { now: T0, graceSeconds: 900, maxObjects: 1000, maxRows: 5 };
  const found = [];
  for (let run = 0; run < 3; run++) found.push((await reconcile(db, q, opts)).batchesWithoutObject);
  assert.deepEqual(found, [0, 1, 0], 'second run reaches it; the third (wrapped) leaves the finding open without rewriting it');
  assert.equal(one(db, "SELECT count(*) AS n FROM reconciliation_findings WHERE code = 'batch-without-object' AND resolved_at IS NULL")?.n, 1);
});

test('admission_rights_current: the latest version of an id decides; two different records at that version grant nothing', async () => {
  const db = emulatedD1(migrationsSql());
  const adm = input({ kind: 'admission', keyId: 'reviewer-k1', identity: 'reviewer', quarantineKey: `batches/admission/${'a'.repeat(64)}.jsonl` });
  const row = (line: number, digest: string, id: string, state: string, version: number, right: string): RecordRow =>
    [line, digest.repeat(64), 'sceno.intelligence.admission/v1', id, null, null, null, null, right, right, right, 'denied', state, version];
  await recordBatch(db, adm, [
    row(1, '1', 'adm_a', 'pending-review', 1, 'denied'),
    row(2, '2', 'adm_a', 'approved', 2, 'granted'),
    row(3, '3', 'adm_b', 'approved', 2, 'granted'),
    row(4, '4', 'adm_b', 'approved', 2, 'granted'),
  ], { requireReleased: false });
  assert.deepEqual(rows(db, 'SELECT admission_id, version, state, retrieval, evaluation, repair_guidance, training FROM admission_rights_current ORDER BY admission_id'), [
    { admission_id: 'adm_a', version: 2, state: 'approved', retrieval: 'granted', evaluation: 'granted', repair_guidance: 'granted', training: 'denied' },
    { admission_id: 'adm_b', version: 2, state: 'conflict', retrieval: 'denied', evaluation: 'denied', repair_guidance: 'denied', training: 'denied' },
  ]);
});

test('reconcile: a listing over maxObjects is not complete, and records no object finding', async () => {
  const db = emulatedD1(migrationsSql());
  const q = emulatedR2();
  for (let i = 0; i < 5; i++) await q.put(`batches/test-events/${String(i).repeat(64)}.jsonl`, new Uint8Array([1]));
  const report = await reconcile(db, q, { now: T0, graceSeconds: 0, maxObjects: 3, maxRows: 100 });
  assert.equal(report.complete, false);
  assert.equal(count(db, 'reconciliation_findings'), 0);
  // Paged listing: every object is seen across pages.
  const full = await reconcile(db, q, { now: T0, graceSeconds: 0, maxObjects: 10, maxRows: 100 });
  assert.equal(full.objectsWithoutBatch, 5);
  q.down = true;
  await assert.rejects(reconcile(db, q, { now: T0, graceSeconds: 0, maxObjects: 10, maxRows: 100 }), /R2 unavailable/);
  // A key in quarantine that is not a batch key is reported, never parsed into a lookup.
  q.down = false;
  await q.put('batches/x/../../etc.jsonl', new Uint8Array([1]));
  assert.equal((await reconcile(db, q, { now: T0, graceSeconds: 0, maxObjects: 10, maxRows: 100 })).objectsWithoutBatch, 6);
});

test('rollback: the down script returns INTEL_DB to the 0001 schema exactly, keeps 0001 rows, and 0002 applies again', async () => {
  const at1 = emulatedD1(migrationsSql(1));
  const db = emulatedD1(migrationsSql(2));
  await recordBatch(db, input(), [row1()], { requireReleased: false });
  db.sqlite.exec(read('intelligence-worker/rollback/0002_metadata_outbox.down.sql'));
  assert.deepEqual(schemaOf(db), schemaOf(at1));
  assert.equal(count(db, 'ingestion_batches'), 1, 'the 0001 rows stay');
  db.sqlite.exec(read('intelligence-worker/migrations/0002_metadata_outbox.sql'));
  assert.deepEqual(schemaOf(db), schemaOf(emulatedD1(migrationsSql(2))));
  assert.equal(count(db, 'batch_lifecycle'), 1, 'the re-applied migration starts the lifecycle of the kept row');
});

test('the daily cron: stops while the kill switch is engaged; otherwise deletes expired nonces and reconciles; other crons do nothing', async () => {
  const [daily] = (plan as unknown as { crons: { expression: string; purpose: string; stopsWhenKillSwitchEngaged: boolean }[] }).crons;
  assert.equal(daily.expression, DAILY_CRON);
  assert.match(daily.purpose, /reconciliation/);
  assert.equal(daily.stopsWhenKillSwitchEngaged, true);
  const r = rig({ released: false });
  const db = r.env.INTEL_DB;
  exec(db, "INSERT INTO ingestion_nonces VALUES ('collector-k1', 'old', ?), ('collector-k1', 'live', ?)", T0 - 1, T0 + 1);
  await r.env.INTEL_QUARANTINE.put(`batches/test-events/${'a'.repeat(64)}.jsonl`, new Uint8Array([1]));
  const logs: string[] = [];
  const realLog = console.log;
  console.log = (line: string) => void logs.push(line);
  try {
    const run = (cron: string) => worker.scheduled({ cron, scheduledTime: T0 * 1000 }, r.env);
    await run(DAILY_CRON);
    assert.equal(count(db, 'ingestion_nonces'), 2, 'engaged: nothing done');
    assert.deepEqual(logs.map((l) => JSON.parse(l).event), ['reconcile-skipped']);
    r.release();
    await run('41 4 * * 0');
    assert.equal(count(db, 'ingestion_nonces'), 2, 'the weekly cron is #602');
    await run(DAILY_CRON);
    assert.deepEqual(rows(db, 'SELECT nonce FROM ingestion_nonces'), [{ nonce: 'live' }]);
    assert.equal(count(db, 'reconciliation_findings'), 1);
    assert.deepEqual(logs.map((l) => JSON.parse(l)).find((e) => e.event === 'reconciled'), { event: 'reconciled', noncesDeleted: 1, outboxAdded: 0, objectsWithoutBatch: 1, batchesWithoutObject: 0, findingsWritten: 1, resolved: 0, complete: true });
  } finally {
    console.log = realLog;
  }
});
