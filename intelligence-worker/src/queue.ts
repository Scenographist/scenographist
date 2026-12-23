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

import { APPROVAL_CLOCK_SKEW_SECONDS, APPROVAL_MAX_AGE_SECONDS, checkApproval, OWNER_APPROVAL_PUBLIC_KEY, type ApprovalRefusal } from './approvals.ts';
import { OUTBOX_CONTRACT, OUTBOX_TOPIC, pendingOutbox, transitionBatch, type OutboxMessage } from './metadata.ts';
import { quarantineKey, readKillSwitch, type D1Batchable, type D1Like, type D1Statement, type R2Readable } from './stores.ts';
import { sha256Hex } from './verify.ts';

/** Resource plan queues[0].maxRetries: a message is delivered at most 1 + MAX_RETRIES times. */
export const MAX_RETRIES = 3;
/** The longest retry delay used here: 12 hours, our choice. Cloudflare Queues accepts up to 24 hours (86,400 s). */
export const MAX_DELAY_SECONDS = 43_200;
/** At most this many messages per sendBatch (the Queues limit is 100). */
export const DISPATCH_LIMIT = 100;
/**
 * Approvals read in one dispatch, in pages of DISPATCH_LIMIT. A refused approval stays in the
 * table, so reading goes past it: up to this many, older ones cannot hold back a newer valid one.
 */
export const MAX_APPROVALS_READ = 1_000;
/** The longest a queue keeps a message (Cloudflare Queues' maximum retention, 14 days). */
export const MAX_RETENTION_SECONDS = 14 * 86_400;
/**
 * A batch queued (or its replay sent) longer ago than this has no message
 * left in any queue, whatever the retries, delays, backlog or paused
 * delivery: no queue keeps a message longer than MAX_RETENTION_SECONDS. The
 * daily sweep dead-letters it as stuck-queued.
 */
export const STUCK_QUEUED_SECONDS = MAX_RETENTION_SECONDS + 86_400;
/** Resource plan deadLetterQueues[0].monitoring.expiryWarningDays. */
export const EXPIRY_WARNING_DAYS = 10;

export type DeadLetterReason = 'object-missing' | 'digest-mismatch' | 'retries-exhausted' | 'stuck-queued';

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

declare const dlqMetricsBinding: unique symbol;
/**
 * INTEL_DLQ_METRICS as the Worker's Env declares it: a service binding to
 * the metrics-only Worker (../dlq-metrics/index.ts), which alone holds a
 * producer on the dead-letter queue (resource plan metricsWorker). At run
 * time metrics() is the one RPC method it answers; send and sendBatch do not
 * exist on it. The type keeps the use as narrow as the plan declares it:
 * like KeysBinding it has no methods, so tsc refuses metrics(), send and
 * sendBatch on it alike, and only readDlqMetrics accepts it. The
 * static check in test/binding-check.ts limits where it and send are named,
 * refuses the any type, `arguments` and Reflect in src/, and pins
 * readDlqMetrics's body.
 */
export interface DlqMetricsBinding {
  readonly [dlqMetricsBinding]: never;
}
/** The one call readDlqMetrics makes. Named nowhere else. */
interface DlqMetricsReader {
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
  // The lifecycle step's own trigger logs its event, and D1 counts that write too (see transitionBatch).
  const changes = moved?.meta?.changes;
  return typeof changes === 'number' && changes > 0;
}

// ---------------------------------------------------------------- processing

export type ProcessOutcome = { ok: true } | { ok: false; permanent: true; reason: 'object-missing' | 'digest-mismatch' } | { ok: false; permanent: false; code: string };

/** Verify the quarantine bytes once and pass the same buffer to promotion. */
export async function readVerifiedQuarantine(
  quarantine: R2Readable, message: OutboxMessage, maxBytes = 1_048_576,
): Promise<{ ok: true; bytes: Uint8Array } | Exclude<ProcessOutcome, { ok: true }>> {
  try {
    const object = await quarantine.get(message.quarantineKey);
    if (!object) return { ok: false, permanent: true, reason: 'object-missing' };
    if (object.size !== undefined && object.size > maxBytes) return { ok: false, permanent: true, reason: 'digest-mismatch' };
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength > maxBytes || (await sha256Hex(bytes)) !== message.batchId)
      return { ok: false, permanent: true, reason: 'digest-mismatch' };
    return { ok: true, bytes };
  } catch {
    return { ok: false, permanent: false, code: 'quarantine-unavailable' };
  }
}

export async function verifyQuarantined(quarantine: R2Readable, message: OutboxMessage): Promise<ProcessOutcome> {
  const outcome = await readVerifiedQuarantine(quarantine, message);
  return outcome.ok ? { ok: true } : outcome;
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
 *   - The kill switch is read first (by consumeBatch). Engaged, or
 *     unreadable, the consumer does nothing (resource plan: the switch
 *     disables the queue consumer): no D1 read or write, the message is
 *     retried after MAX_DELAY_SECONDS, on every delivery. The owner pauses
 *     delivery for a long engagement; otherwise the platform moves the
 *     message to the dead-letter queue after the last retry, and the batch
 *     stays queued until the stuck-queued sweep records it.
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
  if (engaged) {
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

interface ApprovalRow {
  batch_id: string;
  kind: string;
  seq: number;
  state: string;
  lseq: number;
  payload: string;
  approved_at: string;
  reason: string;
  signature: string | null;
}

// Every statement naming the approvals table: the static check allows these three
// constants and refuses the table's name anywhere else in src/, so the Worker
// cannot write an approval (only sent_at, once).
const APPROVALS_SQL =
  'SELECT r.batch_id, r.kind, r.seq, r.approved_at, r.reason, r.signature, l.state, l.seq AS lseq, o.payload FROM dlq_replays r JOIN batch_lifecycle l ON l.batch_id = r.batch_id AND l.kind = r.kind JOIN outbox o ON o.batch_id = r.batch_id AND o.kind = r.kind WHERE r.sent_at IS NULL AND ((l.state = \'dead-lettered\' AND l.seq = r.seq) OR (l.state = \'queued\' AND l.seq = r.seq + 1)) ORDER BY r.approved_at, r.batch_id, r.kind LIMIT ?1 OFFSET ?2';
const APPROVAL_SENT_SQL = 'UPDATE dlq_replays SET sent_at = ?4 WHERE batch_id = ?1 AND kind = ?2 AND seq = ?3 AND sent_at IS NULL';
const STUCK_SQL =
  'SELECT l.batch_id, l.kind, l.seq FROM batch_lifecycle l WHERE l.state = \'queued\' AND l.updated_at < ?1 AND NOT EXISTS (SELECT 1 FROM dlq_replays r WHERE r.batch_id = l.batch_id AND r.kind = l.kind AND r.seq = l.seq - 1 AND (r.sent_at >= ?1 OR (r.sent_at IS NULL AND r.approved_at >= ?3 AND r.approved_at <= ?4))) ORDER BY l.updated_at LIMIT ?2';

/**
 * Sends undispatched outbox messages and approved replays to INTEL_QUEUE,
 * at most `limit` (≤ DISPATCH_LIMIT) in one sendBatch, then records the
 * send. Send first, record after: a crash between the two sends the message
 * again later, and the consumer's state check makes that harmless; the
 * reverse order could lose a message. Nothing is sent while the kill switch
 * is engaged.
 *   - Outbox: dispatched_at set once, attempts + 1, and the batch moves
 *     validated -> queued (no change if the consumer already moved it).
 *   - Replay: an owner approval for the batch's current dead letter, signed
 *     by the owner's key within the last 7 days (approvals.ts). Any other,
 *     including one for a batch already queued by an earlier run, is skipped, logged and left for the owner to
 *     correct; with no key set, every one is. Otherwise the batch moves
 *     dead-lettered -> queued before the send (the migration refuses that
 *     step without an approval); the approval's sent_at is set after it. If
 *     the send fails, the next run finds the batch queued at seq + 1 and
 *     sends it again.
 * A failed send adds 1 to attempts of the outbox messages and changes
 * nothing else.
 */
export async function dispatchOutbox(db: D1Batchable, producer: QueueProducer, p: { now: number; limit: number; log: (e: Record<string, unknown>) => void; /** Tests only: index.ts never passes it (its text is pinned). */ approvalKey?: string | null }): Promise<DispatchReport> {
  const report: DispatchReport = { dispatched: 0, replayed: 0, failed: 0, skipped: null };
  if ((await readKillSwitch(db)).engaged) {
    report.skipped = 'kill-switch-engaged';
    return report;
  }
  if (Number.isNaN(p.limit)) throw new Error('dispatch limit is not a number');
  const limit = Math.min(DISPATCH_LIMIT, Math.max(1, Math.floor(p.limit)));
  const at = new Date(p.now * 1000).toISOString();

  // Only approvals that still name the batch's current dead letter, or its replay
  // in flight: one whose batch moved on is never selected, so it cannot starve newer ones.
  const approvalKey = p.approvalKey === undefined ? OWNER_APPROVAL_PUBLIC_KEY : p.approvalKey;
  const approved: ApprovalRow[] = [];
  let refused = 0;
  let firstRefused: { reason: ApprovalRefusal; batchId: string; kind: string; seq: number } | null = null;
  for (let offset = 0; approved.length < limit && offset < MAX_APPROVALS_READ; offset += DISPATCH_LIMIT) {
    const { results } = await db.prepare(APPROVALS_SQL).bind(DISPATCH_LIMIT, offset).all<ApprovalRow>();
    const page = results ?? [];
    for (const r of page) {
      if (approved.length === limit) break;
      // The signature first: nothing moves on an approval the owner did not sign.
      const refusal = await checkApproval(approvalKey, { batchId: r.batch_id, kind: r.kind, seq: r.seq, approvedAt: r.approved_at, reason: r.reason }, r.signature, p.now);
      if (refusal !== null) {
        refused++;
        firstRefused ??= { reason: refusal, batchId: r.batch_id, kind: r.kind, seq: r.seq };
        continue;
      }
      // dead-lettered at the approved seq: queue it now (refused if another writer moved it first).
      // queued at seq + 1: queued by an earlier run whose send failed; send it again.
      if (r.state === 'queued' || (await transitionBatch(db, { batchId: r.batch_id, kind: r.kind, from: 'dead-lettered', seq: r.seq, to: 'queued', at }))) approved.push(r);
    }
    if (page.length < DISPATCH_LIMIT) break;
  }
  // One line for all of them, naming the oldest.
  if (firstRefused) p.log({ event: 'replay-approvals-refused', refused, ...firstRefused });
  const pending = approved.length < limit ? await pendingOutbox(db, limit - approved.length) : [];
  const bodies = [...approved.map((r) => JSON.parse(r.payload) as OutboxMessage), ...pending];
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
  for (const r of approved) record.push(db.prepare(APPROVAL_SENT_SQL).bind(r.batch_id, r.kind, r.seq, at));
  await db.batch(record);
  report.dispatched = pending.length;
  report.replayed = approved.length;
  p.log({ event: 'dispatched', ...report });
  return report;
}

/**
 * Dead-letters batches whose message can no longer be in any queue: queued
 * longer ago than STUCK_QUEUED_SECONDS, with no replay sent since then and
 * none the dispatcher could still send (every delivery failed to reach D1,
 * the message went to the dead-letter queue, or it expired). An unsent
 * approval may have been sent with the record lost, as late as its last valid
 * day, so it holds its batch for the bound plus its own validity. One dated
 * further ahead than approvals.ts allows holds nothing back. At most `limit`
 * per run, oldest first.
 */
export async function sweepStuckQueued(db: D1Batchable, p: { now: number; limit: number }): Promise<number> {
  const cutoff = new Date((p.now - STUCK_QUEUED_SECONDS) * 1000).toISOString();
  const at = new Date(p.now * 1000).toISOString();
  const oldest = new Date((p.now - STUCK_QUEUED_SECONDS - APPROVAL_MAX_AGE_SECONDS) * 1000).toISOString();
  // One second more: times are compared as text, where `…:00Z` sorts after `…:00.000Z`.
  const newest = new Date((p.now + APPROVAL_CLOCK_SKEW_SECONDS + 1) * 1000).toISOString();
  const { results } = await db
    .prepare(STUCK_SQL)
    .bind(cutoff, p.limit, oldest, newest)
    .all<{ batch_id: string; kind: string; seq: number }>();
  let n = 0;
  for (const r of results ?? []) if (await deadLetter(db, { batchId: r.batch_id, kind: r.kind, seq: r.seq, reason: 'stuck-queued', attempts: 0, at })) n++;
  return n;
}

// ---------------------------------------------------------------- dead-letter queue status

/** The metrics of the dead-letter queue. The only call ever made on INTEL_DLQ_METRICS. */
export async function readDlqMetrics(binding: DlqMetricsBinding): Promise<DlqMetrics> {
  return (binding as unknown as DlqMetricsReader).metrics();
}

export interface DlqStatus {
  backlogCount: number;
  backlogBytes: number;
  oldestMessageAgeSeconds: number | null;
  deadLetteredBatches: number;
  /** A message is older than EXPIRY_WARNING_DAYS. Whether today's alert is already sent is claimDlqAlert's answer. */
  alertDue: boolean;
}

/**
 * Writes the dlq_status row from the metrics and answers whether an expiry
 * alert is due. The caller claims it (claimDlqAlert), sends it, and gives
 * the claim back if the send fails, so the next daily run sends it. A row
 * recorded later is kept: a delayed run never moves the status back.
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
        'oldest_message_age_seconds = ?4, dead_lettered_batches = ?5, recorded_at = ?6 WHERE dlq_status.recorded_at <= ?6',
    )
    .bind(count, bytes, oldestAt, age, dead?.n ?? 0, recordedAt)
    .run();
  const alertDue = age !== null && age > EXPIRY_WARNING_DAYS * 86_400;
  return { backlogCount: count, backlogBytes: bytes, oldestMessageAgeSeconds: age, deadLetteredBatches: dead?.n ?? 0, alertDue };
}

/**
 * Claims today's expiry alert before it is sent: answers the previous
 * alerted_on (to give back with releaseDlqAlert if the send fails), or
 * false when today's alert is already claimed. One conditional UPDATE, so
 * two runs on one day cannot both send. Days only move forward: a delayed
 * run for an earlier day, or one older than the stored observation, claims
 * nothing (CODEX-01 review of #679).
 */
export async function claimDlqAlert(db: D1Like, now: number): Promise<{ previous: string | null } | false> {
  const today = new Date(now * 1000).toISOString().slice(0, 10);
  const at = new Date(now * 1000).toISOString();
  const row = await db.prepare('SELECT alerted_on, recorded_at FROM dlq_status WHERE id = 1').first<{ alerted_on: string | null; recorded_at: string }>();
  if (!row || (row.alerted_on !== null && row.alerted_on >= today) || row.recorded_at > at) return false;
  const res = await db
    .prepare('UPDATE dlq_status SET alerted_on = ?1 WHERE id = 1 AND alerted_on IS ?2 AND recorded_at <= ?3')
    .bind(today, row.alerted_on, at)
    .run();
  return res?.meta?.changes === 1 ? { previous: row.alerted_on } : false;
}

/** Gives back a claim whose send failed, so the next run sends the alert. */
export async function releaseDlqAlert(db: D1Like, now: number, previous: string | null): Promise<void> {
  const today = new Date(now * 1000).toISOString().slice(0, 10);
  await db.prepare('UPDATE dlq_status SET alerted_on = ?1 WHERE id = 1 AND alerted_on = ?2').bind(previous, today).run();
}
