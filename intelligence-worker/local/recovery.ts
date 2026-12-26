// Offline backup rehearsal for the emulated intelligence stack. This module is outside the Worker graph.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { decodeUtf8, parseJson } from '../../scripts/intelligence/bounded-input.mjs';
import { recordDigest } from '../../scripts/intelligence/schemas.mjs';
import { EVIDENCE_MAX_BYTES, evidenceKey, type VerifiedObjectBucket } from '../src/objects.ts';
import { quarantineKey, type R2Readable } from '../src/stores.ts';

const CONTRACT = 'sceno.intelligence.local-backup/v1';
const MAX_BATCHES = 500;
const MAX_DATABASE_BYTES = 32 * 1024 ** 2;
const MAX_OBJECT_BYTES = 64 * 1024 ** 2;
const MAX_REVOCATIONS = 5_000;
const SHA256 = /^[0-9a-f]{64}$/;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

type Bucket = 'verified' | 'quarantine';
interface ObjectEntry {
  bucket: Bucket;
  key: string;
  bytes: number;
  sha256: string;
}
interface BackupManifest {
  contract: typeof CONTRACT;
  testedSha: string;
  createdAt: string;
  database: { bytes: number; sha256: string };
  objects: ObjectEntry[];
}
interface BackupBundle {
  manifest: BackupManifest;
  manifestDigest: string;
  database: Uint8Array;
  objects: ReadonlyMap<string, Uint8Array>;
}
interface Reference {
  bucket: Bucket;
  key: string;
  digest: string;
  required: boolean;
}
interface Revocation {
  batch_id: string;
  line: number;
  admission_id: string;
  repository: string;
  subject_kind: string;
  subject_digest: string;
  observed_at: string;
}

const payloadKey = (bucket: Bucket, key: string) => `${bucket}:${key}`;
const migrationDir = new URL('../migrations/', import.meta.url);
const schemaRows = (db: DatabaseSync) => db.prepare(
  'SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type, name',
).all();

function assertDatabase(db: DatabaseSync): void {
  const fresh = new DatabaseSync(':memory:');
  try {
    for (const file of readdirSync(migrationDir).filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name)).sort())
      fresh.exec(readFileSync(new URL(file, migrationDir), 'utf8'));
    if (recordDigest(schemaRows(db)) !== recordDigest(schemaRows(fresh)))
      throw new Error('metadata schema does not match this revision');
    const result = db.prepare('PRAGMA integrity_check(1)').get() as { integrity_check?: string } | undefined;
    if (result?.integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length)
      throw new Error('metadata integrity check failed');
  } finally {
    fresh.close();
  }
}

function references(db: DatabaseSync): Map<string, Reference> {
  const rows = db.prepare(
    'SELECT b.batch_id, b.kind, b.quarantine_key, l.state FROM ingestion_batches b ' +
    'LEFT JOIN batch_lifecycle l ON l.batch_id = b.batch_id AND l.kind = b.kind ORDER BY b.batch_id, b.kind LIMIT ?',
  ).all(MAX_BATCHES + 1) as { batch_id: string; kind: string; quarantine_key: string; state: string | null }[];
  if (rows.length > MAX_BATCHES) throw new Error('snapshot exceeds local batch cap');
  const refs = new Map<string, Reference>();
  for (const row of rows) {
    if (!row.state || !SHA256.test(row.batch_id) || !/^[a-z][a-z0-9-]{0,63}$/.test(row.kind) ||
        row.quarantine_key !== quarantineKey(row.kind, row.batch_id))
      throw new Error('invalid metadata object reference');
    const processed = row.state === 'processed';
    refs.set(payloadKey('quarantine', row.quarantine_key),
      { bucket: 'quarantine', key: row.quarantine_key, digest: row.batch_id, required: !processed });
    if (processed) {
      const key = evidenceKey(row.batch_id);
      refs.set(payloadKey('verified', key), { bucket: 'verified', key, digest: row.batch_id, required: true });
    }
  }
  return refs;
}

function assertSnapshotIdentity(testedSha: string, createdAt: string): void {
  if (!/^[a-f0-9]{40}$/.test(testedSha) || !Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt)
    throw new TypeError('snapshot needs a tested commit and an ISO UTC timestamp');
}

/** Capture an isolated, quiesced SQLite/R2 fixture. Only D1-referenced bytes are copied. */
export async function captureLocalBackup(input: {
  database: DatabaseSync;
  quarantine: Pick<R2Readable, 'get'>;
  verified: Pick<VerifiedObjectBucket, 'get'>;
  testedSha: string;
  createdAt: string;
}): Promise<BackupBundle> {
  assertSnapshotIdentity(input.testedSha, input.createdAt);
  const dir = mkdtempSync(join(tmpdir(), 'intel-snapshot-'));
  try {
    const path = join(dir, 'metadata.sqlite');
    await backup(input.database, path);
    if (statSync(path).size > MAX_DATABASE_BYTES) throw new Error('snapshot exceeds local database cap');
    const snap = new DatabaseSync(path);
    let refs: Map<string, Reference>;
    try {
      assertDatabase(snap);
      refs = references(snap);
    } finally {
      snap.close();
    }
    const objects = new Map<string, Uint8Array>();
    const entries: ObjectEntry[] = [];
    let total = 0;
    for (const id of [...refs.keys()].sort()) {
      const ref = refs.get(id)!;
      const obj = await input[ref.bucket].get(ref.key);
      if (!obj) {
        if (ref.required) throw new Error('required snapshot object is missing');
        continue;
      }
      if (obj.size !== undefined && obj.size > EVIDENCE_MAX_BYTES) throw new Error('snapshot object exceeds local byte cap');
      const bytes = new Uint8Array(await obj.arrayBuffer());
      total += bytes.byteLength;
      if (bytes.byteLength > EVIDENCE_MAX_BYTES || total > MAX_OBJECT_BYTES || sha256(bytes) !== ref.digest)
        throw new Error('snapshot object integrity check failed');
      objects.set(id, bytes);
      entries.push({ bucket: ref.bucket, key: ref.key, bytes: bytes.byteLength, sha256: ref.digest });
    }
    const database = readFileSync(path);
    const manifest: BackupManifest = {
      contract: CONTRACT, testedSha: input.testedSha, createdAt: input.createdAt,
      database: { bytes: database.byteLength, sha256: sha256(database) }, objects: entries,
    };
    return { manifest, manifestDigest: recordDigest(manifest), database, objects };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function validateManifest(value: unknown, trustedDigest: string): BackupManifest {
  if (!value || typeof value !== 'object') throw new Error('invalid backup manifest');
  const manifest = value as BackupManifest;
  const fields = (entry: unknown, keys: readonly string[]) => entry !== null && typeof entry === 'object' &&
    Object.keys(entry).length === keys.length && keys.every((key) => Object.hasOwn(entry, key));
  if (!fields(manifest, ['contract', 'testedSha', 'createdAt', 'database', 'objects']) || manifest.contract !== CONTRACT ||
      !fields(manifest.database, ['sha256', 'bytes']) || !SHA256.test(manifest.database.sha256) ||
      !Number.isSafeInteger(manifest.database.bytes) || manifest.database.bytes < 1 || manifest.database.bytes > MAX_DATABASE_BYTES ||
      !Array.isArray(manifest.objects) || manifest.objects.length > MAX_BATCHES * 2)
    throw new Error('invalid backup manifest');
  assertSnapshotIdentity(manifest.testedSha, manifest.createdAt);
  let previous = '';
  let total = 0;
  for (const entry of manifest.objects) {
    if (!fields(entry, ['bucket', 'key', 'bytes', 'sha256']) || !['verified', 'quarantine'].includes(entry.bucket) ||
        !SHA256.test(entry.sha256) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > EVIDENCE_MAX_BYTES ||
        typeof entry.key !== 'string' || entry.key.length > 160) throw new Error('invalid backup object entry');
    const id = payloadKey(entry.bucket, entry.key);
    if (id <= previous) throw new Error('invalid backup manifest order');
    previous = id;
    total += entry.bytes;
  }
  if (total > MAX_OBJECT_BYTES || !SHA256.test(trustedDigest) || recordDigest(manifest) !== trustedDigest)
    throw new Error('backup manifest does not match trusted digest');
  return manifest;
}

function boundedFile(path: string, limit: number): Uint8Array {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > limit) throw new Error('invalid local backup file');
  const bytes = readFileSync(path);
  if (bytes.byteLength > limit) throw new Error('local backup file exceeds byte cap');
  return bytes;
}

function ensureDirectory(path: string): void {
  if (!lstatSync(path).isDirectory()) throw new Error('expected local backup directory');
}

function payloadPath(dir: string, entry: ObjectEntry): string {
  return join(dir, entry.bucket, `${entry.sha256}.jsonl`);
}

function checkBytes(bytes: Uint8Array | undefined, descriptor: { bytes: number; sha256: string }): Uint8Array {
  if (!bytes || bytes.byteLength !== descriptor.bytes || sha256(bytes) !== descriptor.sha256)
    throw new Error('backup file digest mismatch');
  return bytes;
}

/** Persist a private local bundle. The manifest is written last as its commit marker. */
export function writeLocalBackup(parent: string, bundle: BackupBundle) {
  ensureDirectory(parent);
  const manifest = validateManifest(bundle.manifest, bundle.manifestDigest);
  if (bundle.objects.size !== manifest.objects.length) throw new Error('backup inventory mismatch');
  const dir = mkdtempSync(join(parent, 'intel-backup-'));
  try {
    for (const name of ['verified', 'quarantine']) mkdirSync(join(dir, name), { mode: 0o700 });
    const options = { flag: 'wx', mode: 0o600 } as const;
    writeFileSync(join(dir, 'metadata.sqlite'), checkBytes(bundle.database, manifest.database), options);
    const written = new Set<string>();
    for (const entry of manifest.objects) {
      const bytes = checkBytes(bundle.objects.get(payloadKey(entry.bucket, entry.key)), entry);
      const path = payloadPath(dir, entry);
      if (!written.has(path)) {
        writeFileSync(path, bytes, options);
        written.add(path);
      }
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest) + '\n', options);
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Load a private local bundle using a digest supplied independently of the directory. */
export function readLocalBackup(dir: string, trustedDigest: string): BackupBundle {
  ensureDirectory(dir);
  const manifest = validateManifest(parseJson(decodeUtf8(boundedFile(join(dir, 'manifest.json'), 512 * 1024))), trustedDigest);
  const database = checkBytes(boundedFile(join(dir, 'metadata.sqlite'), manifest.database.bytes), manifest.database);
  for (const name of ['verified', 'quarantine']) ensureDirectory(join(dir, name));
  const objects = new Map<string, Uint8Array>();
  for (const entry of manifest.objects)
    objects.set(payloadKey(entry.bucket, entry.key), checkBytes(boundedFile(payloadPath(dir, entry), entry.bytes), entry));
  return { manifest, manifestDigest: trustedDigest, database, objects };
}

/** A newer deny ledger is required even when its current result has zero rows. */
function revocations(db: DatabaseSync): Revocation[] {
  const rows = db.prepare('SELECT * FROM evidence_revocations ORDER BY batch_id, line LIMIT ?').all(MAX_REVOCATIONS + 1) as Revocation[];
  if (rows.length > MAX_REVOCATIONS) throw new Error('revocation overlay exceeds local cap');
  // A revocation accepted while 0004 was rolled back is recorded but not in the ledger, so an older backup would not learn of it.
  const unlisted = db.prepare(
    "SELECT 1 FROM ingestion_records r WHERE r.kind = 'admission' AND r.record_state = 'revoked' " +
    'AND NOT EXISTS (SELECT 1 FROM evidence_revocations v WHERE v.batch_id = r.batch_id AND v.line = r.line) LIMIT 1',
  ).get();
  // Rolling back 0002 deletes the records but keeps their batches: a revocation may have been among them.
  const recordsLost = db.prepare(
    "SELECT 1 FROM ingestion_batches b WHERE b.kind = 'admission' AND b.state = 'validated' AND b.record_count > " +
    '(SELECT count(*) FROM ingestion_records r WHERE r.batch_id = b.batch_id AND r.kind = b.kind) LIMIT 1',
  ).get();
  if (unlisted || recordsLost) throw new Error('revocation ledger is incomplete');
  return rows;
}

/**
 * Restore to a fresh local SQLite file and fresh in-memory object inventory.
 * The expected digest and latest deny ledger come through independent trusted
 * inputs. No existing destination is accepted or modified.
 */
export function restoreLocalBackup(input: {
  backup: BackupBundle;
  trustedManifestDigest: string;
  currentRevocations: DatabaseSync;
  restoredAt: string;
}) {
  const { database, objects } = input.backup;
  const manifest = validateManifest(input.backup.manifest, input.trustedManifestDigest);
  assertSnapshotIdentity(manifest.testedSha, input.restoredAt);
  if (input.restoredAt < manifest.createdAt) throw new Error('restore precedes snapshot');
  if (database.byteLength > MAX_DATABASE_BYTES || database.byteLength !== manifest.database.bytes || sha256(database) !== manifest.database.sha256)
    throw new Error('backup metadata digest mismatch');
  if (objects.size !== manifest.objects.length)
    throw new Error('backup inventory mismatch');

  assertDatabase(input.currentRevocations);
  const overlay = revocations(input.currentRevocations);
  const dir = mkdtempSync(join(tmpdir(), 'intel-restore-'));
  const path = join(dir, 'metadata.sqlite');
  let restored: DatabaseSync | undefined;
  try {
    writeFileSync(path, database, { flag: 'wx', mode: 0o600 });
    restored = new DatabaseSync(path);
    const db = restored;
    assertDatabase(db);
    const refs = references(db);
    // The current ledger must know every decision batch that the backup holds. One that doesn't is older, or another database.
    const known = input.currentRevocations.prepare("SELECT 1 FROM ingestion_batches WHERE kind = 'admission' AND batch_id = ?");
    const held = db.prepare("SELECT batch_id FROM ingestion_batches WHERE kind = 'admission'").all() as { batch_id: string }[];
    if (held.some((batch) => !known.get(batch.batch_id))) throw new Error('current revocation ledger is older than the backup');
    const recovered = new Map<string, Uint8Array>();
    let previous = '';
    let total = 0;
    for (const entry of manifest.objects) {
      const id = payloadKey(entry.bucket, entry.key);
      const ref = refs.get(id);
      const bytes = objects.get(id);
      if (id <= previous || !ref || ref.digest !== entry.sha256 || !bytes ||
          bytes.byteLength > EVIDENCE_MAX_BYTES || bytes.byteLength !== entry.bytes || sha256(bytes) !== entry.sha256)
        throw new Error('backup object digest or inventory mismatch');
      total += bytes.byteLength;
      if (total > MAX_OBJECT_BYTES) throw new Error('restored objects exceed local byte cap');
      previous = id;
      recovered.set(id, Uint8Array.from(bytes));
    }
    for (const [id, ref] of refs) if (ref.required && !recovered.has(id)) throw new Error('required backup object is missing');

    db.exec('BEGIN');
    const exists = db.prepare('SELECT * FROM evidence_revocations WHERE batch_id = ? AND line = ?');
    const insert = db.prepare('INSERT INTO evidence_revocations (batch_id, line, admission_id, repository, subject_kind, subject_digest, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const row of overlay) {
      const original = exists.get(row.batch_id, row.line);
      if (!original) insert.run(row.batch_id, row.line, row.admission_id, row.repository, row.subject_kind, row.subject_digest, row.observed_at);
      else if (recordDigest(original) !== recordDigest(row)) throw new Error('conflicting revocation in recovery evidence');
    }
    db.prepare("UPDATE kill_switch SET engagement = engagement + 1, engaged = 1, alerted = 1, changed_at = ?, changed_by = 'local-recovery', reason_code = NULL, batch_id = NULL WHERE id = 1")
      .run(input.restoredAt);
    db.exec('COMMIT');
    assertDatabase(db);
    return {
      database: db,
      readObject: (bucket: Bucket, key: string) => recovered.get(payloadKey(bucket, key))?.slice() ?? null,
      result: { contract: 'sceno.intelligence.local-restore/v1', testedSha: manifest.testedSha, backupDigest: input.trustedManifestDigest,
        revocationsDigest: recordDigest(overlay), verifiedObjects: recovered.size },
      close() {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    restored?.close();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
