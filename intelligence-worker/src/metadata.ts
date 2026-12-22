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

/** One row of ingestion_records, as a compact array (positions read by the insert's json_extract). */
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
  recordState: string | null,
  recordVersion: number | null,
];

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (Number.isSafeInteger(v) ? (v as number) : null);
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const ADMISSION_STATES = new Set(['pending-review', 'approved', 'rejected', 'revoked']);
const DENIED: [string, string, string, string] = ['denied', 'denied', 'denied', 'denied'];
const NONE: [null, null, null, null] = [null, null, null, null];

/**
 * The provenance and effective rights of one validated record. Called on
 * records that passed the kind's schema (#583), so every field read here has
 * its declared type; anything else is stored as NULL rather than trusted.
 *   recordKey: admission and repair ids, "generation-<n>" for a generation,
 *   "<runId>.<attempt>.<job>" for a manifest; NULL for the others.
 *   run: the record's run object, or a manifest's workflow run.
 *   rights (admission, generation): all four or none, training denied. An
 *   admission grants only while approved; in any other state every right is
 *   denied, whatever its rights block says (schemas.md, admission states).
 *   recordState and recordVersion (history length): admissions only.
 */
export function recordRow(kind: string, record: unknown, line: number, digest: string): RecordRow {
  const r = obj(record) ?? {};
  const run = obj(r.run);
  const workflow = kind === 'manifest' ? obj(r.workflow) : null;
  let recordKey: string | null = null;
  if (kind === 'admission' || kind === 'repair') recordKey = str(r.id);
  else if (kind === 'generation' && int(r.number) !== null) recordKey = `generation-${r.number}`;
  else if (workflow && str(workflow.runId) && int(workflow.runAttempt) !== null && str(workflow.job)) recordKey = `${workflow.runId}.${workflow.runAttempt}.${workflow.job}`;

  let state: string | null = null;
  let version: number | null = null;
  if (kind === 'admission') {
    state = typeof r.state === 'string' && ADMISSION_STATES.has(r.state) ? r.state : 'pending-review';
    const n = Array.isArray(r.history) ? r.history.length : 0;
    version = n >= 1 && n <= 3 ? n : 1;
  }
  const rights = kind === 'admission' || kind === 'generation' ? obj(r.rights) : null;
  const right = (name: string) => {
    const v = rights ? rights[name] : null;
    return v === 'granted' || v === 'denied' ? v : null;
  };
  let granted: [string | null, string | null, string | null, string | null] = [right('retrieval'), right('evaluation'), right('repair-guidance'), right('training')];
  // All four or none, and training is never granted: anything else grants nothing.
  if (granted.some((v) => v === null) || granted[3] !== 'denied') granted = kind === 'admission' ? [...DENIED] : [...NONE];
  // An admission that is not approved grants nothing.
  if (kind === 'admission' && state !== 'approved') granted = [...DENIED];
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
    state,
    version,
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

/** The outbox row of batch row b: its payload is built in SQL from b alone, so ingest and reconciliation write the same bytes. */
const OUTBOX_INSERT =
  'INSERT INTO outbox (message_id, batch_id, kind, topic, payload, created_at) ' +
  `SELECT '${OUTBOX_TOPIC}:' || b.batch_id || ':' || b.kind, b.batch_id, b.kind, '${OUTBOX_TOPIC}', ` +
  `json_object('contract', '${OUTBOX_CONTRACT}', 'messageId', '${OUTBOX_TOPIC}:' || b.batch_id || ':' || b.kind, 'topic', '${OUTBOX_TOPIC}', ` +
  `'batchId', b.batch_id, 'kind', b.kind, 'quarantineKey', b.quarantine_key, 'recordCount', b.record_count), b.received_at `;

export interface RevokedSubject {
  line: number;
  repository: string;
  kind: string;
  digest: string;
}

/** The existing signed admission revocation also blocks reads of its subject. */
export function revokedSubjects(kind: string, records: readonly unknown[]): RevokedSubject[] {
  if (kind !== 'admission') return [];
  const subjects: RevokedSubject[] = [];
  for (let index = 0; index < records.length; index++) {
    const admission = obj(records[index]);
    if (admission?.state !== 'revoked') continue;
    const subject = obj(admission.subject);
    const repository = str(admission.repository);
    const subjectKind = str(subject?.kind);
    const digest = str(subject?.digest);
    if (!repository || !subjectKind || !digest) throw new TypeError('invalid revoked admission subject');
    subjects.push({ line: index + 1, repository: repository.toLowerCase(), kind: subjectKind, digest });
  }
  return subjects;
}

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
  revokedSubjects?: readonly RevokedSubject[];
}

/**
 * The batch row this request wrote: the nonce is claimed once per key
 * (#599), so no other request's row matches. Each child insert also skips a
 * row that already exists, so a repeat writes nothing rather than tripping
 * the append-only triggers and failing the transaction.
 */
const OWN_ROW = 'b.batch_id = ?1 AND b.kind = ?2 AND b.key_id = ?3 AND b.nonce = ?4';

/**
 * The statements that record one batch, for one D1 batch (one transaction):
 *   1. the ingestion_batches row (#599), only when no row exists for
 *      (batch_id, kind) and, with requireReleased, the kill switch is
 *      released at the write;
 *   2. its records (validated only), in chunks read with json_each;
 *   3. its lifecycle row (the first batch_events row follows by trigger);
 *   4. its outbox message (validated, not kill-switch).
 * Statements 2 to 4 select the stored row that this request wrote (same key
 * id and nonce) and take its state from that row, not from the input. When
 * statement 1 wrote nothing (switch engaged, or a row already there), they
 * write nothing.
 */
export function batchStatements(db: D1Like, b: BatchInput, rows: readonly RecordRow[], { requireReleased }: { requireReleased: boolean }): D1Statement[] {
  const statements: D1Statement[] = [
    db
      .prepare(
        'INSERT INTO ingestion_batches (batch_id, kind, state, record_count, problems, key_id, identity, nonce, received_at, quarantine_key) ' +
          'SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 ' +
          'WHERE NOT EXISTS (SELECT 1 FROM ingestion_batches x WHERE x.batch_id = ?1 AND x.kind = ?2)' +
          (requireReleased ? ' AND (SELECT engaged FROM kill_switch WHERE id = 1) = 0' : ''),
      )
      .bind(b.batchId, b.kind, b.state, b.recordCount, b.problems, b.keyId, b.identity, b.nonce, b.receivedAt, b.quarantineKey),
  ];
  const own = (sql: string, ...more: unknown[]) => db.prepare(sql).bind(b.batchId, b.kind, b.keyId, b.nonce, ...more);
  if (b.state === 'validated') {
    for (const chunk of chunkRows(rows)) {
      statements.push(
        own(
          'INSERT INTO ingestion_records (batch_id, kind, line, record_digest, schema, record_key, repository, tested_sha, run_id, run_attempt, key_id, identity, received_at, ' +
            'rights_retrieval, rights_evaluation, rights_repair, rights_training, record_state, record_version) ' +
            "SELECT b.batch_id, b.kind, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]'), " +
            "json_extract(j.value, '$[4]'), json_extract(j.value, '$[5]'), json_extract(j.value, '$[6]'), json_extract(j.value, '$[7]'), b.key_id, b.identity, b.received_at, " +
            "json_extract(j.value, '$[8]'), json_extract(j.value, '$[9]'), json_extract(j.value, '$[10]'), json_extract(j.value, '$[11]'), " +
            "json_extract(j.value, '$[12]'), json_extract(j.value, '$[13]') " +
            `FROM ingestion_batches b, json_each(?5) j WHERE ${OWN_ROW} AND b.state = 'validated' ` +
            'AND NOT EXISTS (SELECT 1 FROM ingestion_records r WHERE r.batch_id = b.batch_id AND r.kind = b.kind AND r.line = json_extract(j.value, \'$[0]\'))',
          chunk,
        ),
      );
    }
  }
  if (b.state === 'validated' && b.kind === 'admission' && b.revokedSubjects?.length) {
    statements.push(own(
      'INSERT INTO evidence_revocations (batch_id, line, admission_id, repository, subject_kind, subject_digest, observed_at) ' +
      "SELECT b.batch_id, r.line, r.record_key, json_extract(j.value, '$.repository'), json_extract(j.value, '$.kind'), json_extract(j.value, '$.digest'), b.received_at " +
      "FROM ingestion_batches b JOIN ingestion_records r ON r.batch_id = b.batch_id AND r.kind = b.kind, json_each(?5) j " +
      `WHERE ${OWN_ROW} AND b.state = 'validated' AND b.identity = 'reviewer' AND r.record_state = 'revoked' ` +
      "AND r.line = json_extract(j.value, '$.line') " +
      'AND NOT EXISTS (SELECT 1 FROM evidence_revocations v WHERE v.batch_id = r.batch_id AND v.line = r.line)',
      JSON.stringify(b.revokedSubjects),
    ));
  }
  statements.push(own(`INSERT INTO batch_lifecycle (batch_id, kind, state, seq, updated_at) SELECT b.batch_id, b.kind, b.state, 0, b.received_at FROM ingestion_batches b WHERE ${OWN_ROW} ` +
    'AND NOT EXISTS (SELECT 1 FROM batch_lifecycle l WHERE l.batch_id = b.batch_id AND l.kind = b.kind)'));
  statements.push(
    own(OUTBOX_INSERT + `FROM ingestion_batches b WHERE ${OWN_ROW} AND b.state = 'validated' AND b.kind <> 'kill-switch' ` +
      'AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.batch_id = b.batch_id AND o.kind = b.kind)'),
  );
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

/** Thrown for a step that is not one of TRANSITIONS, or for a kill-switch batch, before any write. */
export class NotATransition extends Error {
  constructor(from: string, to: string) {
    super(`not a transition: ${from} -> ${to}`);
    this.name = 'NotATransition';
  }
}

/**
 * Moves a batch one step, from `from` at `seq` to `to`. A step outside the
 * closed transitions, or any step of a kill-switch batch, throws
 * NotATransition before the write (the triggers refuse it too). Otherwise
 * answers true when it moved, false when the batch was no longer at
 * (from, seq): another writer moved it first.
 */
export async function transitionBatch(db: D1Like, p: { batchId: string; kind: string; from: LifecycleState; seq: number; to: LifecycleState; at: string }): Promise<boolean> {
  if (p.kind === 'kill-switch' || !TRANSITIONS.some(([f, t]) => f === p.from && t === p.to)) throw new NotATransition(p.from, p.to);
  const res = await db
    .prepare('UPDATE batch_lifecycle SET state = ?5, seq = seq + 1, updated_at = ?6 WHERE batch_id = ?1 AND kind = ?2 AND state = ?3 AND seq = ?4')
    .bind(p.batchId, p.kind, p.from, p.seq, p.to, p.at)
    .run();
  // D1 counts the rows a statement's triggers write: a step also logs its event (batch_lifecycle_next_event),
  // so a moved batch reports 2, not 1. No row matched is 0 (checked in workerd, #674 review 13).
  const changes = res?.meta?.changes;
  if (typeof changes === 'number' && changes > 0) return true;
  if (changes === 0) return false;
  throw new Error('metadata store gave no change count');
}

// ---------------------------------------------------------------- reconciliation

/** The states in which a batch still needs its quarantine object: it has not been processed. */
export const NEEDS_OBJECT: readonly LifecycleState[] = ['validated', 'queued', 'dead-lettered'];

const QUARANTINE_KEY = /^batches\/([a-z][a-z-]{0,31})\/([0-9a-f]{64})\.jsonl$/;

export interface ReconcileOptions {
  /** Unix seconds; the run's start. */
  now: number;
  /** An object or batch row younger than this may belong to a write or a listing still in flight: not a finding yet. */
  graceSeconds: number;
  /** The listing stops after this many objects; the object checks are then skipped (complete: false). */
  maxObjects: number;
  /** At most this many outbox repairs and batch rows checked per run; more leaves complete: false. */
  maxRows: number;
}

export interface ReconcileReport {
  /** Outbox messages added for validated batches that had none. */
  outboxAdded: number;
  /** Quarantine objects past the grace period with no batch row (open now). */
  objectsWithoutBatch: number;
  /** Unprocessed batch rows past the grace period whose quarantine object is missing (open now). */
  batchesWithoutObject: number;
  /** Findings written this run: new, or resolved ones true again. Open ones are not rewritten. */
  findingsWritten: number;
  /** Earlier findings no longer true. */
  resolved: number;
  /** true when the listing was whole, the outbox repairs were under maxRows and the batch scan reached its end (the cursor wrapped). */
  complete: boolean;
}

/**
 * Repairs what one transaction per batch cannot leave behind but older or
 * interrupted writes can, and records what it cannot repair:
 *   - a batch in state validated with no outbox message: the message is
 *     added (the same bytes ingest writes);
 *   - a quarantine object past the grace period with no batch row (the put
 *     succeeded, the D1 write did not): object-without-batch; the sender's
 *     retry of the same signed body writes the row, and the finding is then
 *     resolved;
 *   - a batch not yet processed (NEEDS_OBJECT), received before the grace
 *     period, whose object is missing: batch-without-object.
 * The work is bounded: it reads batches by lifecycle state (unprocessed
 * only, so it does not grow with every batch ever ingested), at most maxRows
 * of them per run from a stored cursor that wraps at the end (so every one
 * is checked within ceil(unprocessed / maxRows) runs), and writes a finding
 * only when it is new or reopened. An open finding is re-checked directly,
 * wherever the cursor is. It
 * deletes nothing and never moves a batch along the state machine. Every
 * statement is idempotent, so two runs at once only repeat work.
 */
export async function reconcile(db: D1Batchable, quarantine: R2Listable, opts: ReconcileOptions): Promise<ReconcileReport> {
  const at = new Date(opts.now * 1000).toISOString();
  const cutoff = new Date((opts.now - opts.graceSeconds) * 1000).toISOString();
  const outbox = await db
    .prepare(
      OUTBOX_INSERT +
        "FROM batch_lifecycle l JOIN ingestion_batches b ON b.batch_id = l.batch_id AND b.kind = l.kind WHERE l.state = 'validated' AND b.kind <> 'kill-switch' " +
        'AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.batch_id = b.batch_id AND o.kind = b.kind) LIMIT ?1',
    )
    .bind(opts.maxRows)
    .run();
  const report: ReconcileReport = { outboxAdded: outbox?.meta?.changes ?? 0, objectsWithoutBatch: 0, batchesWithoutObject: 0, findingsWritten: 0, resolved: 0, complete: false };

  // 1. The quarantine under batches/, up to maxObjects. Past that, no finding is written or resolved.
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

  // 2. Objects past the grace period whose batch row is missing, looked up by primary key in chunks.
  const orphans = new Set<string>();
  const candidates: [string, string, string][] = [];
  for (const [key, uploaded] of objects) {
    if (opts.now - uploaded < opts.graceSeconds) continue;
    const m = QUARANTINE_KEY.exec(key);
    if (m) candidates.push([key, m[1], m[2]]);
    else orphans.add(key);
  }
  for (let i = 0; i < candidates.length; i += 500) {
    const chunk = candidates.slice(i, i + 500);
    const found = await db
      .prepare("SELECT json_extract(j.value, '$[0]') AS k FROM json_each(?1) j JOIN ingestion_batches b ON b.kind = json_extract(j.value, '$[1]') AND b.batch_id = json_extract(j.value, '$[2]')")
      .bind(JSON.stringify(chunk))
      .all<{ k: string }>();
    const present = new Set((found.results ?? []).map((r) => r.k));
    for (const [key] of chunk) if (!present.has(key)) orphans.add(key);
  }

  // 3. Unprocessed batches received before the grace period whose object is missing: the next
  //    maxRows of them after the stored cursor, wrapping at the end, so no batch is starved.
  const needsSql = `l.state IN (${NEEDS_OBJECT.map((st) => `'${st}'`).join(', ')}) AND b.kind <> 'kill-switch' AND b.received_at < ?1`;
  const cur = await db.prepare('SELECT scan_received_at, scan_batch_id, scan_kind FROM reconcile_state WHERE id = 1').first<{ scan_received_at: string; scan_batch_id: string; scan_kind: string }>();
  const from = cur ?? { scan_received_at: '', scan_batch_id: '', scan_kind: '' };
  const page = await db
    .prepare(
      'SELECT b.quarantine_key AS k, b.received_at AS r, b.batch_id AS id, b.kind AS kind FROM batch_lifecycle l JOIN ingestion_batches b ON b.batch_id = l.batch_id AND b.kind = l.kind ' +
        `WHERE ${needsSql} AND (b.received_at, b.batch_id, b.kind) > (?2, ?3, ?4) ORDER BY b.received_at, b.batch_id, b.kind LIMIT ?5`,
    )
    .bind(cutoff, from.scan_received_at, from.scan_batch_id, from.scan_kind, opts.maxRows + 1)
    .all<{ k: string; r: string; id: string; kind: string }>();
  const scanned = (page.results ?? []).slice(0, opts.maxRows);
  const reachedEnd = (page.results ?? []).length <= opts.maxRows;
  const last = scanned[scanned.length - 1];
  const next = reachedEnd || !last ? ['', '', ''] : [last.r, last.id, last.kind];
  const missing = new Set(scanned.map((x) => x.k).filter((k) => !objects.has(k)));

  // 4. Findings: write the new ones, resolve the open ones no longer true.
  const open = await db
    .prepare('SELECT finding_id, code, subject FROM reconciliation_findings WHERE resolved_at IS NULL')
    .all<{ finding_id: string; code: string; subject: string }>();
  const openList = open.results ?? [];
  // An open batch-without-object finding outside this run's page is re-checked directly: still unprocessed and still no object.
  const stillNeeded = new Set<string>();
  const openBatchKeys = openList.filter((f) => f.code === 'batch-without-object').map((f) => f.subject);
  for (let i = 0; i < openBatchKeys.length; i += 500) {
    const res = await db
      .prepare(`SELECT b.quarantine_key AS k FROM json_each(?2) j JOIN ingestion_batches b ON b.quarantine_key = j.value JOIN batch_lifecycle l ON l.batch_id = b.batch_id AND l.kind = b.kind WHERE ${needsSql}`)
      .bind(cutoff, JSON.stringify(openBatchKeys.slice(i, i + 500)))
      .all<{ k: string }>();
    for (const r of res.results ?? []) stillNeeded.add(r.k);
  }
  const openIds = new Set(openList.map((f) => f.finding_id));
  const statements: D1Statement[] = [];
  const finding = (code: string, subject: string) => {
    if (openIds.has(`${code}:${subject}`)) return;
    report.findingsWritten++;
    statements.push(
      db
        .prepare(
          'INSERT INTO reconciliation_findings (finding_id, code, subject, first_seen) VALUES (?1, ?2, ?3, ?4) ' +
            'ON CONFLICT (finding_id) DO UPDATE SET resolved_at = NULL WHERE resolved_at IS NOT NULL',
        )
        .bind(`${code}:${subject}`, code, subject, at),
    );
  };
  for (const key of orphans) finding('object-without-batch', key);
  for (const key of missing) finding('batch-without-object', key);
  report.objectsWithoutBatch = orphans.size;
  report.batchesWithoutObject = missing.size;
  for (const f of openList) {
    const still = f.code === 'object-without-batch' ? orphans.has(f.subject) : missing.has(f.subject) || (stillNeeded.has(f.subject) && !objects.has(f.subject));
    if (still) continue;
    report.resolved++;
    statements.push(db.prepare('UPDATE reconciliation_findings SET resolved_at = ?2 WHERE finding_id = ?1 AND resolved_at IS NULL').bind(f.finding_id, at));
  }
  statements.push(db.prepare('UPDATE reconcile_state SET scan_received_at = ?1, scan_batch_id = ?2, scan_kind = ?3 WHERE id = 1').bind(...next));
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
  report.complete = reachedEnd && report.outboxAdded < opts.maxRows;
  return report;
}
