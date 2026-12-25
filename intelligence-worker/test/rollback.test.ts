// Rollback order and the revocation ledger (SCENO-INT-22, #602), on node:sqlite
// running the committed migrations and rollback scripts. Synthetic rows only.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emulatedD1, migrationsSql, MIGRATIONS, read, type EmulatedD1 } from './emulation.ts';

const down = (name: string) => read(`intelligence-worker/rollback/${name}.down.sql`);
const up = (name: string) => read(`intelligence-worker/migrations/${name}.sql`);
const M2 = '0002_metadata_outbox';
const M3 = '0003_queue_dlq';
const M4 = '0004_evidence_revocations';
const M5 = '0005_signed_replays';
const plain = (rows: unknown[]) => rows.map((x) => ({ ...(x as object) }));
const schemaOf = (db: EmulatedD1): Record<string, unknown>[] =>
  plain(db.sqlite.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all());

const BATCH = 'a'.repeat(64);
const ADMISSION = `adm_${'1'.repeat(32)}`;
const revoke = (db: EmulatedD1) =>
  db.sqlite
    .prepare('INSERT INTO evidence_revocations (batch_id, line, admission_id, repository, subject_kind, subject_digest, observed_at) VALUES (?, 1, ?, ?, ?, ?, ?)')
    .run(BATCH, ADMISSION, 'example/fixture', 'test-events', 'd'.repeat(64), '2027-01-15T08:00:00.000Z');

test('these are all the migrations: a new one needs its place in the rollback order', () => {
  assert.deepEqual(MIGRATIONS, ['0001_ingestion.sql', `${M2}.sql`, `${M3}.sql`, `${M4}.sql`, `${M5}.sql`]);
});

test('0002 cannot be rolled back under 0004: it fails before dropping anything, and again on a retry', () => {
  const db = emulatedD1(migrationsSql());
  const before = schemaOf(db);
  for (let i = 0; i < 2; i++) {
    assert.throws(() => db.sqlite.exec(down(M2)), /evidence_revocations already exists/);
    assert.deepEqual(schemaOf(db), before);
  }
  // Rolling back 0005 and 0003 first does not lift the check.
  db.sqlite.exec(down(M5));
  db.sqlite.exec(down(M3));
  assert.throws(() => db.sqlite.exec(down(M2)), /evidence_revocations already exists/);
});

test('0002 cannot be rolled back under 0003: re-applying it would drop the rule that a dead letter needs an approval', () => {
  const db = emulatedD1(migrationsSql(3)); // up to 0003, whatever has been added since
  const before = schemaOf(db);
  assert.ok(before.some((x) => x.name === 'batch_lifecycle_replay_approved' && x.tbl_name === 'batch_lifecycle'));
  for (let i = 0; i < 2; i++) {
    assert.throws(() => db.sqlite.exec(down(M2)), /dlq_replays already exists/);
    assert.deepEqual(schemaOf(db), before);
  }
  db.sqlite.exec(down(M3));
  db.sqlite.exec(down(M2));
  assert.deepEqual(schemaOf(db), schemaOf(emulatedD1(migrationsSql(1))));
});

test('0004 cannot be rolled back once a revocation is recorded: the ledger and its view stay', () => {
  const db = emulatedD1(migrationsSql());
  revoke(db);
  const before = schemaOf(db);
  for (let i = 0; i < 2; i++) {
    assert.throws(() => db.sqlite.exec(down(M4)), /evidence_revocations is append-only/);
    assert.deepEqual(schemaOf(db), before);
  }
  assert.deepEqual(plain(db.sqlite.prepare('SELECT admission_id FROM evidence_revocations').all()), [{ admission_id: ADMISSION }]);
});

test('0005, 0004, 0003, 0002 roll back in that order to each earlier schema exactly, and apply again', () => {
  const db = emulatedD1(migrationsSql());
  for (const [name, left] of [[M5, 4], [M4, 3], [M3, 2], [M2, 1]] as const) {
    db.sqlite.exec(down(name));
    assert.deepEqual(schemaOf(db), schemaOf(emulatedD1(migrationsSql(left))), name);
    assert.ok(down(name).includes(`DELETE FROM d1_migrations WHERE name = '${name}.sql';`), name);
  }
  for (const name of [M2, M3, M4, M5]) db.sqlite.exec(up(name));
  assert.deepEqual(schemaOf(db), schemaOf(emulatedD1(migrationsSql())));
});
