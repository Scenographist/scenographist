// Queue processing for the intelligence stack (SCENO-INT-21, #601): outbox
// dispatch to INTEL_QUEUE, the idempotent consumer, dead letters, owner-
// approved replay, the stuck-batch sweep and the dead-letter queue status.
//
// Schema: migrations/0003_queue_dlq.sql (and 0002 for the outbox and the
// batch state machine). Contract and failure handling:
// docs/intelligence/queue-dlq.md.
//
// Delivery is at least once on every edge, so every step here is idempotent:
// a message is identified by its messageId (one per batch), and what to do
// with it is decided by the batch's lifecycle state in D1, not by having
// seen the message before. Processing must be idempotent too.

import { OUTBOX_CONTRACT, OUTBOX_TOPIC, pendingOutbox, transitionBatch, type OutboxMessage } from './metadata.ts';
import { quarantineKey, readKillSwitch, type D1Batchable, type D1Like, type D1Statement, type R2Readable } from './stores.ts';
import { sha256Hex } from './verify.ts';

/** Resource plan queues[0].maxRetries: a message is delivered at most 1 + MAX_RETRIES times. */
export const MAX_RETRIES = 3;
/** The longest retry delay Cloudflare Queues accepts (12 hours). */
export const MAX_DELAY_SECONDS = 43_200;
/** At most this many messages per sendBatch (the Queues limit is 100). */
export const DISPATCH_LIMIT = 100;
/**
 * A batch queued longer than this has outlived every delivery of its message
 * (1 + MAX_RETRIES deliveries, each delayed at most MAX_DELAY_SECONDS): the
 * daily sweep dead-letters it as stuck-queued.
 */
export const STUCK_QUEUED_SECONDS = (1 + MAX_RETRIES) * MAX_DELAY_SECONDS + 3_600;
/** Resource plan deadLetterQueues[0].monitoring.expiryWarningDays. */
export const EXPIRY_WARNING_DAYS = 10;

export type DeadLetterReason = 'object-missing' | 'digest-mismatch' | 'retries-exhausted' | 'kill-switch-engaged' | 'stuck-queued';

// ---------------------------------------------------------------- bindings

/** INTEL_QUEUE, the processing queue's producer binding. */
export interface QueueProducer {
  sendBatch(messages: { body: unknown; contentType?: 'json' }[]): Promise<unknown>;
}

/** What Queues gives for the dead-letter queue (backlogCount, backlogBytes, oldestMessageTimestamp). */
export interface DlqMetrics {
  backlogCount: number;
  backlogBytes: number;
  oldestMessageTimestamp?: Date | number | string | null;
}

/**
 * INTEL_DLQ_METRICS as the Worker's Env declares it: a producer binding on
 * the dead-letter queue, typed with metrics() only, so tsc refuses send and
 * sendBatch on it (resource plan: metrics-only, sendCalls forbidden). The
 * static check in test/binding-check.ts also limits where it is named and
 * where send and sendBatch are called at all.
 */
export interface DlqMetricsBinding {
  metrics(): Promise<DlqMetrics>;
}

/** One delivered message, as the Queues consumer API gives it. */
export interface QueueMessage {
  readonly id: string;
  readonly body: unknown;
  /** 1 on the first delivery. */
  readonly attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}
export interface MessageBatchLike {
  readonly queue: string;
  readonly messages: readonly QueueMessage[];
}

// ---------------------------------------------------------------- messages

const HEX64 = /^[0-9a-f]{64}$/;
const MESSAGE_KEYS = ['batchId', 'contract', 'kind', 'messageId', 'quarantineKey', 'recordCount', 'topic'];

/**
 * The OutboxMessage in a queue body, or null when the body is not exactly a
 * sceno.intelligence.outbox/v1 message for a processable kind: unknown or
 * missing keys, another contract or topic, a malformed id, a messageId or
 * quarantineKey that does not follow from (batchId, kind), or kind
 * kill-switch. Nothing of the body is echoed.
 */
export function parseMessage(body: unknown, kinds: readonly string[]): OutboxMessage | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const m = body as Record<string, unknown>;
  const keys = Object.keys(m).sort();
  if (keys.length !== MESSAGE_KEYS.length || keys.some((k, i) => k !== MESSAGE_KEYS[i])) return null;
  if (m.contract !== OUTBOX_CONTRACT || m.topic !== OUTBOX_TOPIC) return null;
  if (typeof m.batchId !== 'string' || !HEX64.test(m.batchId)) return null;
  if (typeof m.kind !== 'string' || m.kind === 'kill-switch' || !kinds.includes(m.kind)) return null;
  if (m.messageId !== `${OUTBOX_TOPIC}:${m.batchId}:${m.kind}`) return null;
  if (m.quarantineKey !== quarantineKey(m.kind, m.batchId)) return null;
  if (!Number.isSafeInteger(m.recordCount) || (m.recordCount as number) < 0) return null;
  return m as unknown as OutboxMessage;
}

// ---------------------------------------------------------------- dead letters

/**
 * Moves a batch from queued at `seq` to dead-lettered and records why, in
 * one D1 batch. Answers true when it moved, false when the batch was no
 * longer queued at that seq (another delivery or the sweep acted first).
 */
export async function deadLetter(db: D1Batchable, p: { batchId: string; kind: string; seq: number; reason: DeadLetterReason; attempts: number; at: string }): Promise<boolean> {
  const [moved] = await db.batch([
    db
      .prepare("UPDATE batch_lifecycle SET state = 'dead-lettered', seq = seq + 1, updated_at = ?4 WHERE batch_id = ?1 AND kind = ?2 AND state = 'queued' AND seq = ?3")
      .bind(p.batchId, p.kind, p.seq, p.at),
    db
      .prepare(
        'INSERT INTO batch_dead_letters (batch_id, kind, seq, reason_code, attempts, at) SELECT ?1, ?2, ?3 + 1, ?4, ?5, ?6 ' +
          "WHERE EXISTS (SELECT 1 FROM batch_lifecycle l WHERE l.batch_id = ?1 AND l.kind = ?2 AND l.state = 'dead-lettered' AND l.seq = ?3 + 1 AND l.updated_at = ?6) " +
          'AND NOT EXISTS (SELECT 1 FROM batch_dead_letters d WHERE d.batch_id = ?1 AND d.kind = ?2 AND d.seq = ?3 + 1)',
      )
      .bind(p.batchId, p.kind, p.seq, p.reason, p.attempts, p.at),
  ]);
  return moved?.meta?.changes === 1;
}

// ---------------------------------------------------------------- processing

export type ProcessOutcome = { ok: true } | { ok: false; permanent: true; reason: 'object-missing' | 'digest-mismatch' } | { ok: false; permanent: false; code: string };

/**
 * The processing step of #601: the batch's bytes are still in quarantine and
 * still hash to its batch id. Read-only, so idempotent. #602 adds the move to
 * INTEL_OBJECTS after it, under the same rule.
 */
export async function verifyQuarantined(quarantine: R2Readable, message: OutboxMessage): Promise<ProcessOutcome> {
  let object: { arrayBuffer(): Promise<ArrayBuffer> } | null;
  try {
    object = await quarantine.get(message.quarantineKey);
  } catch {
    return { ok: false, permanent: false, code: 'quarantine-unavailable' };
  }
  if (!object) return { ok: false, permanent: true, reason: 'object-missing' };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await object.arrayBuffer());
  } catch {
    return { ok: false, permanent: false, code: 'quarantine-unavailable' };
  }
  return (await sha256Hex(bytes)) === message.batchId ? { ok: true } : { ok: false, permanent: true, reason: 'digest-mismatch' };
}

/** Exponential backoff for a transient failure: 30 s, 60 s, 120 s ..., at most MAX_DELAY_SECONDS. */
export const backoffSeconds = (attempts: number) => Math.min(MAX_DELAY_SECONDS, 30 * 2 ** Math.max(0, Math.min(attempts - 1, 20)));

export interface ConsumerDeps {
  db: D1Batchable;
  /** The kinds of the ingestion API (authority matrix). */
  kinds: readonly string[];
  /** Unix seconds. */
  now: () => number;
  process: (message: OutboxMessage) => Promise<ProcessOutcome>;
  log: (entry: Record<string, unknown>) => void;
}

export type Disposition = 'processed' | 'duplicate' | 'dead-lettered' | 'retry' | 'poison';

interface LifecycleRow {
  state: string;
  seq: number;
}
const readLifecycle = (db: D1Like, batchId: string, kind: string) =>
  db.prepare('SELECT state, seq FROM batch_lifecycle WHERE batch_id = ?1 AND kind = ?2').bind(batchId, kind).first<LifecycleRow>();

/**
 * Handles one delivered message; it acks or retries it exactly once.
 *   - The kill switch is read first (by consumeBatch); engaged, or
 *     unreadable, the message waits without any D1 read: retry after
 *     MAX_DELAY_SECONDS. On the last delivery the batch is dead-lettered
 *     (kill-switch-engaged) and the message acked, so it is recorded in D1
 *     rather than left in the dead-letter queue; nothing is processed.
 *   - A body that is not a valid message, or names no batch, or a batch that
 *     can never be queued (rejected) is poison: retried without delay until
 *     the platform moves it to the dead-letter queue. It cannot be recorded
 *     against a batch, so the dead-letter queue is where the owner sees it.
 *   - processed: a duplicate, acked. dead-lettered: acked without processing
 *     (replay goes through an owner approval, never through a stray copy).
 *   - validated: the message arrived before the dispatcher recorded the send
 *     (out of order); the batch is moved to queued first.
 *   - queued: processed; success moves it to processed, a permanent failure
 *     dead-letters it at once, a transient one is retried with backoff and
 *     dead-lettered (retries-exhausted) on the last delivery.
 * An error reading or writing D1 is retried with backoff; on the last
 * delivery that retry sends the message to the dead-letter queue.
 */
export async function handleMessage(msg: QueueMessage, deps: ConsumerDeps, engaged: boolean): Promise<Disposition> {
  const { db, log } = deps;
  const last = msg.attempts > MAX_RETRIES;
  const at = () => new Date(deps.now() * 1000).toISOString();
  const message = parseMessage(msg.body, deps.kinds);
  if (!message) {
    log({ event: 'queue-poison', reason: 'malformed', attempts: msg.attempts });
    msg.retry();
    return 'poison';
  }
  const { batchId, kind } = message;
  if (engaged && !last) {
    log({ event: 'queue-deferred', reason: 'kill-switch-engaged', batchId, kind, attempts: msg.attempts });
    msg.retry({ delaySeconds: MAX_DELAY_SECONDS });
    return 'retry';
  }
  try {
    for (let step = 0; step < 4; step++) {
      const row = await readLifecycle(db, batchId, kind);
      if (!row || row.state === 'rejected') {
        log({ event: 'queue-poison', reason: row ? 'not-queueable' : 'unknown-batch', batchId, kind, attempts: msg.attempts });
        msg.retry();
        return 'poison';
      }
      if (row.state === 'processed' || row.state === 'dead-lettered') {
        log({ event: 'queue-duplicate', state: row.state, batchId, kind });
        msg.ack();
        return 'duplicate';
      }
      if (row.state === 'validated') {
        // Out of order: delivered before the dispatcher's record. Move it to queued, then read again.
        await transitionBatch(db, { batchId, kind, from: 'validated', seq: row.seq, to: 'queued', at: at() });
        continue;
      }
      // queued
      if (engaged) {
        // The last delivery while the switch is engaged: recorded, not processed.
        if (!(await deadLetter(db, { batchId, kind, seq: row.seq, reason: 'kill-switch-engaged', attempts: msg.attempts, at: at() }))) continue;
        log({ event: 'queue-dead-lettered', reason: 'kill-switch-engaged', batchId, kind, attempts: msg.attempts });
        msg.ack();
        return 'dead-lettered';
      }
      const outcome = await deps.process(message);
      if (outcome.ok) {
        const moved = await transitionBatch(db, { batchId, kind, from: 'queued', seq: row.seq, to: 'processed', at: at() });
        log({ event: moved ? 'queue-processed' : 'queue-duplicate', batchId, kind, attempts: msg.attempts });
        msg.ack();
        return moved ? 'processed' : 'duplicate';
      }
      if (outcome.permanent || last) {
        const reason: DeadLetterReason = outcome.permanent ? outcome.reason : 'retries-exhausted';
        await deadLetter(db, { batchId, kind, seq: row.seq, reason, attempts: msg.attempts, at: at() });
        log({ event: 'queue-dead-lettered', reason, batchId, kind, attempts: msg.attempts });
        msg.ack();
        return 'dead-lettered';
      }
      log({ event: 'queue-retry', code: outcome.code, batchId, kind, attempts: msg.attempts });
      msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
      return 'retry';
    }
    // The state kept moving under us: let a later delivery decide.
    msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
    return 'retry';
  } catch {
    log({ event: 'queue-retry', code: 'store-unavailable', batchId, kind, attempts: msg.attempts });
    msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
    return 'retry';
  }
}

/** The queue consumer: reads the kill switch once (fail closed), then handles every message on its own. */
export async function consumeBatch(batch: MessageBatchLike, deps: ConsumerDeps): Promise<Disposition[]> {
  let engaged = true;
  try {
    engaged = (await readKillSwitch(deps.db)).engaged;
  } catch {
    deps.log({ event: 'queue-kill-switch-unreadable' });
  }
  const out: Disposition[] = [];
  for (const msg of batch.messages) out.push(await handleMessage(msg, deps, engaged));
  return out;
}

// ---------------------------------------------------------------- dispatch and replay

export interface DispatchReport {
  dispatched: number;
  replayed: number;
  failed: number;
  skipped: 'kill-switch-engaged' | null;
}

interface ReplayRow {
  batch_id: string;
  kind: string;
  seq: number;
  state: string;
  lseq: number;
  payload: string;
}

/**
 * Sends undispatched outbox messages and approved replays to INTEL_QUEUE,
 * at most `limit` (≤ DISPATCH_LIMIT) in one sendBatch, then records the
 * send. Send first, record after: a crash between the two sends the message
 * again later, and the consumer's state check makes that harmless; the
 * reverse order could lose a message. Nothing is sent while the kill switch
 * is engaged.
 *   - Outbox: dispatched_at set once, attempts + 1, and the batch moves
 *     validated -> queued (no change if the consumer already moved it).
 *   - Replay: an owner approval (dlq_replays) for the batch's current dead
 *     letter. The batch moves dead-lettered -> queued before the send; the
 *     approval's sent_at is set after it. If the send fails, the next run
 *     finds the batch queued at seq + 1 and sends it again.
 * A failed send adds 1 to attempts of the outbox messages and changes
 * nothing else.
 */
export async function dispatchOutbox(db: D1Batchable, producer: QueueProducer, p: { now: number; limit: number; log: (e: Record<string, unknown>) => void }): Promise<DispatchReport> {
  const report: DispatchReport = { dispatched: 0, replayed: 0, failed: 0, skipped: null };
  if ((await readKillSwitch(db)).engaged) {
    report.skipped = 'kill-switch-engaged';
    return report;
  }
  const limit = Math.min(DISPATCH_LIMIT, Math.max(1, Math.floor(p.limit)));
  const at = new Date(p.now * 1000).toISOString();

  const replayRows = await db
    .prepare(
      'SELECT r.batch_id, r.kind, r.seq, l.state, l.seq AS lseq, o.payload FROM dlq_replays r ' +
        'JOIN batch_lifecycle l ON l.batch_id = r.batch_id AND l.kind = r.kind JOIN outbox o ON o.batch_id = r.batch_id AND o.kind = r.kind ' +
        'WHERE r.sent_at IS NULL ORDER BY r.approved_at LIMIT ?1',
    )
    .bind(limit)
    .all<ReplayRow>();
  const replays: ReplayRow[] = [];
  for (const r of replayRows.results ?? []) {
    if (r.state === 'dead-lettered' && r.lseq === r.seq) {
      if (await transitionBatch(db, { batchId: r.batch_id, kind: r.kind, from: 'dead-lettered', seq: r.seq, to: 'queued', at })) replays.push(r);
    } else if (r.state === 'queued' && r.lseq === r.seq + 1) replays.push(r);
    else p.log({ event: 'replay-stale', batchId: r.batch_id, kind: r.kind, state: r.state });
  }
  const pending = replays.length < limit ? await pendingOutbox(db, limit - replays.length) : [];
  const bodies = [...replays.map((r) => JSON.parse(r.payload) as OutboxMessage), ...pending];
  if (bodies.length === 0) return report;

  try {
    await producer.sendBatch(bodies.map((body) => ({ body, contentType: 'json' as const })));
  } catch {
    report.failed = bodies.length;
    p.log({ event: 'dispatch-failed', messages: bodies.length });
    const bump = pending.map((m) => db.prepare('UPDATE outbox SET attempts = attempts + 1 WHERE message_id = ?1 AND dispatched_at IS NULL').bind(m.messageId));
    if (bump.length) await db.batch(bump);
    return report;
  }
  const record: D1Statement[] = [];
  for (const m of pending) {
    record.push(db.prepare('UPDATE outbox SET dispatched_at = ?2, attempts = attempts + 1 WHERE message_id = ?1 AND dispatched_at IS NULL').bind(m.messageId, at));
    record.push(
      db
        .prepare("UPDATE batch_lifecycle SET state = 'queued', seq = seq + 1, updated_at = ?3 WHERE batch_id = ?1 AND kind = ?2 AND state = 'validated'")
        .bind(m.batchId, m.kind, at),
    );
  }
  for (const r of replays) {
    record.push(db.prepare('UPDATE dlq_replays SET sent_at = ?4 WHERE batch_id = ?1 AND kind = ?2 AND seq = ?3 AND sent_at IS NULL').bind(r.batch_id, r.kind, r.seq, at));
  }
  await db.batch(record);
  report.dispatched = pending.length;
  report.replayed = replays.length;
  p.log({ event: 'dispatched', ...report });
  return report;
}

/**
 * Dead-letters batches queued for longer than STUCK_QUEUED_SECONDS: their
 * message is in neither the queue nor D1's record (every delivery failed to
 * reach D1, or delivery was paused). At most `limit` per run, oldest first.
 */
export async function sweepStuckQueued(db: D1Batchable, p: { now: number; limit: number }): Promise<number> {
  const cutoff = new Date((p.now - STUCK_QUEUED_SECONDS) * 1000).toISOString();
  const at = new Date(p.now * 1000).toISOString();
  const { results } = await db
    .prepare("SELECT batch_id, kind, seq FROM batch_lifecycle WHERE state = 'queued' AND updated_at < ?1 ORDER BY updated_at LIMIT ?2")
    .bind(cutoff, p.limit)
    .all<{ batch_id: string; kind: string; seq: number }>();
  let n = 0;
  for (const r of results ?? []) if (await deadLetter(db, { batchId: r.batch_id, kind: r.kind, seq: r.seq, reason: 'stuck-queued', attempts: 0, at })) n++;
  return n;
}

// ---------------------------------------------------------------- dead-letter queue status

/** The metrics of the dead-letter queue. The only call ever made on INTEL_DLQ_METRICS. */
export async function readDlqMetrics(binding: DlqMetricsBinding): Promise<DlqMetrics> {
  return binding.metrics();
}

export interface DlqStatus {
  backlogCount: number;
  backlogBytes: number;
  oldestMessageAgeSeconds: number | null;
  deadLetteredBatches: number;
  /** An owner alert is due: a message older than EXPIRY_WARNING_DAYS, and none was sent today. */
  alertDue: boolean;
}

/**
 * Writes the dlq_status row from the metrics and answers whether an expiry
 * alert is due. The caller sends it and then calls markDlqAlerted, so a
 * failed send is retried by the next daily run.
 */
export async function recordDlqStatus(db: D1Like, metrics: DlqMetrics, now: number): Promise<DlqStatus> {
  const count = Number.isSafeInteger(metrics.backlogCount) && metrics.backlogCount >= 0 ? metrics.backlogCount : 0;
  const bytes = Number.isSafeInteger(metrics.backlogBytes) && metrics.backlogBytes >= 0 ? metrics.backlogBytes : 0;
  const ts = metrics.oldestMessageTimestamp;
  const oldestMs = count > 0 && ts !== null && ts !== undefined ? new Date(ts as string | number | Date).getTime() : Number.NaN;
  const oldestAt = Number.isFinite(oldestMs) ? new Date(oldestMs).toISOString() : null;
  const age = oldestAt === null ? null : Math.max(0, Math.floor(now - oldestMs / 1000));
  const dead = await db.prepare("SELECT count(*) AS n FROM batch_lifecycle WHERE state = 'dead-lettered'").first<{ n: number }>();
  const recordedAt = new Date(now * 1000).toISOString();
  await db
    .prepare(
      'INSERT INTO dlq_status (id, backlog_count, backlog_bytes, oldest_message_at, oldest_message_age_seconds, dead_lettered_batches, recorded_at) ' +
        'VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (id) DO UPDATE SET backlog_count = ?1, backlog_bytes = ?2, oldest_message_at = ?3, ' +
        'oldest_message_age_seconds = ?4, dead_lettered_batches = ?5, recorded_at = ?6',
    )
    .bind(count, bytes, oldestAt, age, dead?.n ?? 0, recordedAt)
    .run();
  const today = recordedAt.slice(0, 10);
  const row = await db.prepare('SELECT alerted_on FROM dlq_status WHERE id = 1').first<{ alerted_on: string | null }>();
  const alertDue = age !== null && age > EXPIRY_WARNING_DAYS * 86_400 && row?.alerted_on !== today;
  return { backlogCount: count, backlogBytes: bytes, oldestMessageAgeSeconds: age, deadLetteredBatches: dead?.n ?? 0, alertDue };
}

/** Records that today's expiry alert was sent. */
export async function markDlqAlerted(db: D1Like, now: number): Promise<void> {
  await db.prepare('UPDATE dlq_status SET alerted_on = ?1 WHERE id = 1').bind(new Date(now * 1000).toISOString().slice(0, 10)).run();
}
