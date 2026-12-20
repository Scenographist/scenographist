// Batch metadata, provenance, the closed batch state machine, the outbox and
// reconciliation of partial writes, in INTEL_DB (SCENO-INT-20, #600).
//
// Schema: intelligence-worker/migrations/0002_metadata_outbox.sql.
// Contract and failure handling: docs/intelligence/metadata-outbox.md.
//
// Nothing here sends to a queue or deletes an object: the outbox is read and
// dispatched by #601, and retention is #602.

import type { BatchState, D1Batchable, D1Like, D1Statement, R2Listable } from './stores.ts';

/** The version of the outbox message, and of the metadata this module writes. */
export const OUTBOX_CONTRACT = 'sceno.intelligence.outbox/v1';
export const OUTBOX_TOPIC = 'process-batch';

/**
 * A sceno.intelligence.outbox/v1 message: the payload column of an outbox
 * row, built in SQL from the batch row alone (OUTBOX_PAYLOAD_SQL), so the
 * ingest write and reconciliation produce the same bytes. messageId is the
 * consumer's deduplication key.
 */
export interface OutboxMessage {
  contract: typeof OUTBOX_CONTRACT;
  messageId: string;
  topic: typeof OUTBOX_TOPIC;
  batchId: string;
  kind: string;
  quarantineKey: string;
  recordCount: number;
}

/** States of batch_lifecycle, and the closed transitions between them (seeded by the migration). */
export type LifecycleState = BatchState | 'queued' | 'processed' | 'dead-lettered';
export const TRANSITIONS: readonly (readonly [LifecycleState, LifecycleState])[] = [
  ['validated', 'queued'],
  ['queued', 'processed'],
  ['queued', 'dead-lettered'],
  ['dead-lettered', 'queued'],
];

/** One row of ingestion_records, as a compact array (see RECORD_COLUMNS). */
export type RecordRow = [
  line: number,
  recordDigest: string,
  schema: string,
  recordKey: string | null,
  repository: string | null,
  testedSha: string | null,
  runId: string | null,
  runAttempt: number | null,
  retrieval: string | null,
  evaluation: string | null,
  repair: string | null,
  training: string | null,
];

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (Number.isSafeInteger(v) ? (v as number) : null);
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * The provenance and rights of one validated record. Called on records that
 * passed the kind's schema (#583), so every field read here has its declared
 * type; anything else is stored as NULL rather than trusted.
 *   recordKey: admission and repair ids, "generation-<n>" for a generation,
 *   "<runId>.<attempt>.<job>" for a manifest; NULL for the others.
 *   run: the record's run object, or a manifest's workflow run.
 *   rights: admission and generation only, all four or none.
 */
export function recordRow(kind: string, record: unknown, line: number, digest: string): RecordRow {
  const r = obj(record) ?? {};
  const run = obj(r.run);
  const workflow = kind === 'manifest' ? obj(r.workflow) : null;
  let recordKey: string | null = null;
  if (kind === 'admission' || kind === 'repair') recordKey = str(r.id);
  else if (kind === 'generation' && int(r.number) !== null) recordKey = `generation-${r.number}`;
  else if (workflow && str(workflow.runId) && int(workflow.runAttempt) !== null && str(workflow.job)) recordKey = `${workflow.runId}.${workflow.runAttempt}.${workflow.job}`;
  const rights = kind === 'admission' || kind === 'generation' ? obj(r.rights) : null;
  const right = (name: string) => {
    const v = rights ? rights[name] : null;
    return v === 'granted' || v === 'denied' ? v : null;
  };
  let granted: [string | null, string | null, string | null, string | null] = [right('retrieval'), right('evaluation'), right('repair-guidance'), right('training')];
  // All four or none, and training is never granted: anything else stores none (the CHECK would refuse it).
  if (granted.some((v) => v === null) || granted[3] !== 'denied') granted = [null, null, null, null];
  return [
    line,
    digest,
    str(r.schema) ?? '',
    recordKey,
    str(r.repository),
    str(r.testedSha),
    run ? str(run.id) : workflow ? str(workflow.runId) : null,
    run ? int(run.attempt) : workflow ? int(workflow.runAttempt) : null,
    ...granted,
  ];
}

/** At most this many bytes of record rows per statement, so no bound value nears D1's 2 MB limit. */
export const MAX_ROWS_JSON_BYTES = 512 * 1024;

/** Splits rows into JSON arrays of at most maxBytes each (a single larger row goes alone). */
export function chunkRows(rows: readonly RecordRow[], maxBytes = MAX_ROWS_JSON_BYTES): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let size = 2;
  for (const row of rows) {
    const text = JSON.stringify(row);
    if (current.length && size + text.length + 1 > maxBytes) {
      out.push(`[${current.join(',')}]`);
      current = [];
      size = 2;
    }
    current.push(text);
    size += text.length + 1;
  }
  if (current.length) out.push(`[${current.join(',')}]`);
  return out;
}

/** The outbox payload of batch row b, in SQL. */
const OUTBOX_PAYLOAD_SQL =
  `json_object('contract', '${OUTBOX_CONTRACT}', 'messageId', '${OUTBOX_TOPIC}:' || b.batch_id || ':' || b.kind, 'topic', '${OUTBOX_TOPIC}', ` +
  `'batchId', b.batch_id, 'kind', b.kind, 'quarantineKey', b.quarantine_key, 'recordCount', b.record_count)`;

/** Inserts the outbox message of every batch row b that the WHERE clause selects and that needs one. */
const OUTBOX_INSERT =
  'INSERT INTO outbox (message_id, batch_id, kind, topic, payload, created_at) ' +
  `SELECT '${OUTBOX_TOPIC}:' || b.batch_id || ':' || b.kind, b.batch_id, b.kind, '${OUTBOX_TOPIC}', ${OUTBOX_PAYLOAD_SQL}, b.received_at ` +
  "FROM ingestion_batches b WHERE b.state = 'validated' AND b.kind <> 'kill-switch' AND ";

const LIFECYCLE_INSERT = 'INSERT INTO batch_lifecycle (batch_id, kind, state, seq, updated_at) SELECT b.batch_id, b.kind, b.state, 0, b.received_at FROM ingestion_batches b WHERE ';

export interface BatchInput {
  batchId: string;
  kind: string;
  state: BatchState;
  recordCount: number;
  problems: string;
  keyId: string;
  identity: string;
  nonce: string;
  receivedAt: string;
  quarantineKey: string;
}

/**
 * The statements that record one batch, for one D1 batch (one transaction):
 *   1. the ingestion_batches row (#599), conditional on the kill switch being
 *      released when requireReleased, and on no row for (batch_id, kind);
 *   2. its records (validated only), in chunks read with json_each;
 *   3. its lifecycle row (the first batch_events row follows by trigger);
 *   4. its outbox message (validated, not kill-switch).
 * Statements 2 to 4 select from the batch row, so when statement 1 changed
 * nothing (switch engaged: no row) they write nothing either, and when a row
 * already existed they hit their primary keys and change nothing.
 */
export function batchStatements(db: D1Like, b: BatchInput, rows: readonly RecordRow[], { requireReleased }: { requireReleased: boolean }): D1Statement[] {
  const statements: D1Statement[] = [
    db
      .prepare(
        'INSERT INTO ingestion_batches (batch_id, kind, state, record_count, problems, key_id, identity, nonce, received_at, quarantine_key) ' +
          'SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 ' +
          (requireReleased ? 'WHERE (SELECT engaged FROM kill_switch WHERE id = 1) = 0 ' : 'WHERE 1 ') +
          'ON CONFLICT (batch_id, kind) DO NOTHING',
      )
      .bind(b.batchId, b.kind, b.state, b.recordCount, b.problems, b.keyId, b.identity, b.nonce, b.receivedAt, b.quarantineKey),
  ];
  if (b.state === 'validated') {
    for (const chunk of chunkRows(rows)) {
      statements.push(
        db
          .prepare(
            'INSERT INTO ingestion_records (batch_id, kind, line, record_digest, schema, record_key, repository, tested_sha, run_id, run_attempt, key_id, identity, received_at, ' +
              'rights_retrieval, rights_evaluation, rights_repair, rights_training) ' +
              "SELECT b.batch_id, b.kind, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]'), " +
              "json_extract(j.value, '$[4]'), json_extract(j.value, '$[5]'), json_extract(j.value, '$[6]'), json_extract(j.value, '$[7]'), b.key_id, b.identity, b.received_at, " +
              "json_extract(j.value, '$[8]'), json_extract(j.value, '$[9]'), json_extract(j.value, '$[10]'), json_extract(j.value, '$[11]') " +
              "FROM ingestion_batches b, json_each(?3) j WHERE b.batch_id = ?1 AND b.kind = ?2 AND b.state = 'validated' " +
              'ON CONFLICT (batch_id, kind, line) DO NOTHING',
          )
          .bind(b.batchId, b.kind, chunk),
      );
    }
  }
  statements.push(db.prepare(LIFECYCLE_INSERT + 'b.batch_id = ?1 AND b.kind = ?2 ON CONFLICT (batch_id, kind) DO NOTHING').bind(b.batchId, b.kind));
  statements.push(db.prepare(OUTBOX_INSERT + 'b.batch_id = ?1 AND b.kind = ?2 ON CONFLICT DO NOTHING').bind(b.batchId, b.kind));
  return statements;
}

/**
 * Records a batch, its records, lifecycle and outbox message atomically.
 * Answers true when this call created the batch row, false when it changed
 * nothing (a row already existed, or requireReleased and the switch was
 * engaged at the write).
 */
export async function recordBatch(db: D1Batchable, b: BatchInput, rows: readonly RecordRow[], opts: { requireReleased: boolean }): Promise<boolean> {
  const results = await db.batch(batchStatements(db, b, rows, opts));
  const changes = results[0]?.meta?.changes;
  if (changes === 1) return true;
  if (changes === 0) return false;
  throw new Error('metadata store gave no change count');
}

/** Up to `limit` undispatched outbox messages, oldest first (#601 sends them). */
export async function pendingOutbox(db: D1Like, limit: number): Promise<OutboxMessage[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit must be 1 to 1000');
  const { results } = await db
    .prepare('SELECT payload FROM outbox WHERE dispatched_at IS NULL ORDER BY created_at, message_id LIMIT ?1')
    .bind(limit)
    .all<{ payload: string }>();
  return (results ?? []).map((r) => JSON.parse(r.payload) as OutboxMessage);
}

/**
 * Moves a batch one step, from `from` at `seq` to `to`. Answers true when it
 * moved, false when the batch was no longer at (from, seq): another writer
 * moved it first. A step outside the closed transitions throws (the trigger
 * refuses it).
 */
export async function transitionBatch(db: D1Like, p: { batchId: string; kind: string; from: LifecycleState; seq: number; to: LifecycleState; at: string }): Promise<boolean> {
  const res = await db
    .prepare('UPDATE batch_lifecycle SET state = ?5, seq = seq + 1, updated_at = ?6 WHERE batch_id = ?1 AND kind = ?2 AND state = ?3 AND seq = ?4')
    .bind(p.batchId, p.kind, p.from, p.seq, p.to, p.at)
    .run();
  const changes = res?.meta?.changes;
  if (changes === 1) return true;
  if (changes === 0) return false;
  throw new Error('metadata store gave no change count');
}

// ---------------------------------------------------------------- reconciliation

export interface ReconcileOptions {
  /** Unix seconds. */
  now: number;
  /** An object younger than this may belong to a write still in flight: not a finding yet. */
  graceSeconds: number;
  /** The listing stops after this many objects; the object checks are then skipped (complete: false). */
  maxObjects: number;
}

export interface ReconcileReport {
  /** Outbox messages added for validated batches that had none. */
  outboxAdded: number;
  /** Lifecycle rows added for batches that had none. */
  lifecycleAdded: number;
  /** Quarantine objects past the grace period with no batch row. */
  objectsWithoutBatch: number;
  /** Batch rows whose quarantine object is missing. */
  batchesWithoutObject: number;
  /** Earlier findings no longer true (a retry wrote the row). */
  resolved: number;
  /** false when the listing stopped at maxObjects or was cut short: the object checks did not run. */
  complete: boolean;
}

/**
 * Repairs what one transaction per batch cannot leave behind but older or
 * interrupted writes can, and records what it cannot repair:
 *   - a validated batch row with no outbox message: the message is added;
 *   - a batch row with no lifecycle row: the row is added;
 *   - a quarantine object with no batch row (the put succeeded, the D1 write
 *     did not): recorded as object-without-batch; the sender's retry of the
 *     same signed body writes the row, and the finding is then resolved;
 *   - a batch row whose quarantine object is missing: batch-without-object.
 * It deletes nothing and never moves a batch along the state machine. Every
 * statement is idempotent, so two runs at once only repeat work.
 */
export async function reconcile(db: D1Batchable, quarantine: R2Listable, opts: ReconcileOptions): Promise<ReconcileReport> {
  const at = new Date(opts.now * 1000).toISOString();
  const [outbox, lifecycle] = await db.batch([
    db.prepare(OUTBOX_INSERT + 'NOT EXISTS (SELECT 1 FROM outbox o WHERE o.batch_id = b.batch_id AND o.kind = b.kind) ON CONFLICT DO NOTHING'),
    db.prepare(LIFECYCLE_INSERT + 'NOT EXISTS (SELECT 1 FROM batch_lifecycle l WHERE l.batch_id = b.batch_id AND l.kind = b.kind) ON CONFLICT DO NOTHING'),
  ]);
  const report: ReconcileReport = {
    outboxAdded: outbox?.meta?.changes ?? 0,
    lifecycleAdded: lifecycle?.meta?.changes ?? 0,
    objectsWithoutBatch: 0,
    batchesWithoutObject: 0,
    resolved: 0,
    complete: false,
  };

  // List the quarantine under batches/, up to maxObjects.
  const objects = new Map<string, number>();
  let cursor: string | undefined;
  for (;;) {
    const page = await quarantine.list({ prefix: 'batches/', cursor, limit: 1000 });
    for (const o of page.objects) objects.set(o.key, Math.floor(new Date(o.uploaded).getTime() / 1000));
    if (objects.size > opts.maxObjects) return report;
    if (!page.truncated) break;
    if (!page.cursor) return report;
    cursor = page.cursor;
  }

  const finding = (code: string, subject: string) =>
    db
      .prepare(
        'INSERT INTO reconciliation_findings (finding_id, code, subject, first_seen, last_seen) VALUES (?1, ?2, ?3, ?4, ?4) ' +
          'ON CONFLICT (finding_id) DO UPDATE SET last_seen = ?4, resolved_at = NULL',
      )
      .bind(`${code}:${subject}`, code, subject, at);

  const statements: D1Statement[] = [];
  const rows = await db.prepare('SELECT batch_id, kind, quarantine_key FROM ingestion_batches').all<{ batch_id: string; kind: string; quarantine_key: string }>();
  const rowKeys = new Set<string>();
  for (const r of rows.results ?? []) {
    rowKeys.add(r.quarantine_key);
    if (!objects.has(r.quarantine_key)) {
      report.batchesWithoutObject++;
      statements.push(finding('batch-without-object', r.quarantine_key));
    }
  }
  for (const [key, uploaded] of objects) {
    if (rowKeys.has(key) || opts.now - uploaded < opts.graceSeconds) continue;
    report.objectsWithoutBatch++;
    statements.push(finding('object-without-batch', key));
  }
  // A finding whose subject is consistent again (row written, object present) is resolved.
  const open = await db.prepare('SELECT finding_id, code, subject FROM reconciliation_findings WHERE resolved_at IS NULL').all<{ finding_id: string; code: string; subject: string }>();
  for (const f of open.results ?? []) {
    const fixed = f.code === 'object-without-batch' ? rowKeys.has(f.subject) || !objects.has(f.subject) : objects.has(f.subject) || !rowKeys.has(f.subject);
    if (fixed) {
      report.resolved++;
      statements.push(db.prepare('UPDATE reconciliation_findings SET resolved_at = ?2 WHERE finding_id = ?1 AND resolved_at IS NULL').bind(f.finding_id, at));
    }
  }
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
  report.complete = true;
  return report;
}
