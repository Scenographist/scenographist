// Queue processing, dead letters, owner-approved replay and the dead-letter
// queue status (SCENO-INT-21, #601), on emulated bindings: D1 is node:sqlite
// running the real migrations, R2 an in-memory map, the queue a recorder,
// deliveries built by hand. Nothing reaches a network, a Cloudflare account
// or a production binding.

import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import plan from '../../docs/intelligence/resource-plan.json' with { type: 'json' };
import { encodePublicKey, signIngestionRequest } from '../../scripts/intelligence/authority.mjs';
import worker, { DAILY_CRON, depsFor, DLQ_MONITOR_CRON, runDaily, runDlqMonitor, runQueue, type Env } from '../src/index.ts';
import { OUTBOX_CONTRACT, transitionBatch } from '../src/metadata.ts';
import {
  backoffSeconds,
  claimDlqAlert,
  consumeBatch,
  deadLetter,
  dispatchOutbox,
  EXPIRY_WARNING_DAYS,
  MAX_APPROVALS_READ,
  MAX_DELAY_SECONDS,
  MAX_RETRIES,
  parseMessage,
  recordDlqStatus,
  releaseDlqAlert,
  STUCK_QUEUED_SECONDS,
  sweepStuckQueued,
  verifyQuarantined,
  type ConsumerDeps,
  type ProcessOutcome,
} from '../src/queue.ts';
import { APPROVAL_CLOCK_SKEW_SECONDS, APPROVAL_DATABASE, APPROVAL_MAX_AGE_SECONDS, APPROVAL_SCHEME, approvalText, checkApproval, OWNER_APPROVAL_PUBLIC_KEY } from '../src/approvals.ts';
import { APPROVAL_DATABASE as SIGNED_DATABASE, APPROVAL_DAYS, approvalText as signedText, APPROVAL_SCHEME as SIGNED_SCHEME, signApproval } from '../../scripts/intelligence/replay-approval.mjs';
import { APPROVAL_SQL, bindingFindings as checkBindings, entryClosure, graphFindings, indexDigest, LOCKDOWN_SHA256, METRICS_WORKER_SHA256, moduleSpecifiers, withoutComments } from './binding-check.ts';
/** The probes below run with the index.ts digest off, so each rule is shown to catch its mutant alone; the real files are checked with it on. */
const bindingFindings = (name: string, text: string) => checkBindings(name, text, { pinIndex: false });

import { delivered, emulatedD1, MIGRATIONS, migrationsSql, read, type DeliveredMessage, type EmulatedD1, type EmulatedR2 } from './emulation.ts';
import { body, count, KILL_SWITCH, OTHER_EVENTS, ORIGIN, rig, TEST_EVENTS, type Rig } from './rig.ts';

// node:sqlite rows have a null prototype: copied to plain objects for deepEqual.
const rows = (db: EmulatedD1, sql: string, ...params: (string | number | null)[]) => db.sqlite.prepare(sql).all(...params).map((x) => ({ ...(x as object) })) as Record<string, unknown>[];
const one = (db: EmulatedD1, sql: string, ...params: (string | number | null)[]) => {
  const x = db.sqlite.prepare(sql).get(...params);
  return x === undefined ? undefined : ({ ...(x as object) } as Record<string, unknown>);
};
const exec = (db: EmulatedD1, sql: string, ...params: (string | number | null)[]) => db.sqlite.prepare(sql).run(...params);
const schemaOf = (db: EmulatedD1) => rows(db, "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
const KIND = 'test-events';

/** A batch accepted through the real ingestion path: its row, lifecycle (validated) and outbox message exist. */
async function accept(r: Rig, text = TEST_EVENTS, status = 202): Promise<string> {
  const res = await r.post({ key: 'collector-k1', kind: KIND, body: text });
  assert.equal(res.status, status);
  return (await body(res)).batchId as string;
}
const deps = (r: Rig, over: Partial<ConsumerDeps> = {}): ConsumerDeps => ({
  db: r.env.INTEL_DB,
  kinds: r.deps.config.kinds,
  now: () => r.clock.now,
  process: (m) => verifyQuarantined(r.env.INTEL_QUARANTINE, m),
  log: (e) => void r.logs.push(e),
  ...over,
});
/** The owner's approval key in these tests: made here, passed to dispatchOutbox in place of the pinned one. */
const OWNER = generateKeyPairSync('ed25519');
const approvalKey = encodePublicKey(OWNER.publicKey);
const dispatch = (r: Rig, limit = 10, key: string | null = approvalKey) => dispatchOutbox(r.env.INTEL_DB, r.env.INTEL_QUEUE, { now: r.clock.now, limit, log: (e) => void r.logs.push(e), approvalKey: key });
const consume = (r: Rig, messages: DeliveredMessage[], over: Partial<ConsumerDeps> = {}) => consumeBatch({ queue: 'sceno-intel-processing', messages }, deps(r, over));
const lifecycle = (r: Rig, batchId: string) => one(r.env.INTEL_DB, 'SELECT state, seq FROM batch_lifecycle WHERE batch_id = ? AND kind = ?', batchId, KIND);
const events = (r: Rig, batchId: string) => rows(r.env.INTEL_DB, 'SELECT seq, from_state, to_state FROM batch_events WHERE batch_id = ? ORDER BY seq', batchId).map((e) => `${e.from_state}->${e.to_state}`);
const deadLetters = (r: Rig, batchId: string) => rows(r.env.INTEL_DB, 'SELECT seq, reason_code, attempts FROM batch_dead_letters WHERE batch_id = ? ORDER BY seq', batchId);
const engage = (r: Rig) => void exec(r.env.INTEL_DB, "UPDATE kill_switch SET engaged = 1, changed_by = 'owner' WHERE id = 1");
/** An approval row, signed by OWNER over its own values unless a signature is given. */
const approve = (r: Rig, batchId: string, seq: number, over: { by?: string; reason?: string; at?: string; signature?: string | null } = {}) => {
  const a = { batchId, kind: KIND, seq, approvedAt: over.at ?? '2027-01-15T07:00:00.000Z', reason: over.reason ?? 'object restored' };
  const signature = over.signature === undefined ? sign(null, Buffer.from(approvalText(a)), OWNER.privateKey).toString('base64url') : over.signature;
  return exec(r.env.INTEL_DB, 'INSERT INTO dlq_replays (batch_id, kind, seq, approved_by, approved_at, reason, signature) VALUES (?, ?, ?, ?, ?, ?, ?)', batchId, KIND, seq, over.by ?? 'owner', a.approvedAt, a.reason, signature);
};
/** A batch accepted, sent and dead-lettered (object-missing) at seq 2. */
async function deadLettered(r: Rig, text = TEST_EVENTS): Promise<string> {
  const id = await accept(r, text);
  await dispatch(r);
  const msg = r.env.INTEL_QUEUE.sent.find((m) => (m as { batchId: string }).batchId === id);
  await consume(r, [delivered(msg)], { process: async () => ({ ok: false, permanent: true, reason: 'object-missing' }) });
  assert.deepEqual(lifecycle(r, id), { state: 'dead-lettered', seq: 2 });
  return id;
}
const ok: ProcessOutcome = { ok: true };

test('the plan and the example config: 3 retries into the dead-letter queue, a 10-day expiry warning, the dead-letter check on its own exempt cron', () => {
  const p = plan as unknown as { queues: { binding: string; maxRetries: number; deadLetterQueue: string }[]; deadLetterQueues: { name: string; metricsBinding: { binding: string; sendCalls: string }; monitoring: { cron: string; statusTable: string; expiryWarningDays: number } }[] };
  assert.equal(p.queues[0].binding, 'INTEL_QUEUE');
  assert.equal(p.queues[0].maxRetries, MAX_RETRIES);
  assert.equal(p.deadLetterQueues[0].name, p.queues[0].deadLetterQueue);
  assert.deepEqual([p.deadLetterQueues[0].metricsBinding.binding, p.deadLetterQueues[0].metricsBinding.sendCalls], ['INTEL_DLQ_METRICS', 'forbidden']);
  assert.deepEqual([p.deadLetterQueues[0].monitoring.cron, p.deadLetterQueues[0].monitoring.statusTable], [DLQ_MONITOR_CRON, 'dlq_status']);
  // The dead-letter check keeps running while the kill switch is engaged (#676); the daily run stops.
  const crons = (plan as unknown as { crons: { expression: string; stopsWhenKillSwitchEngaged: boolean; killSwitchExemption?: { task: string; allows: string[] } }[] }).crons;
  const byExpr = Object.fromEntries(crons.map((c) => [c.expression, c]));
  assert.equal(byExpr[DAILY_CRON].stopsWhenKillSwitchEngaged, true);
  assert.equal(byExpr[DLQ_MONITOR_CRON].stopsWhenKillSwitchEngaged, false);
  assert.deepEqual(byExpr[DLQ_MONITOR_CRON].killSwitchExemption?.task, 'dlq-monitor');
  assert.deepEqual([...(byExpr[DLQ_MONITOR_CRON].killSwitchExemption?.allows ?? [])].sort(), ['dlq-metrics-read', 'dlq-status-write', 'owner-alert-dlq-near-expiry']);
  assert.deepEqual((plan as unknown as { killSwitch: { exemptCrons: string[] } }).killSwitch.exemptCrons, [DLQ_MONITOR_CRON]);
  assert.equal(p.deadLetterQueues[0].monitoring.expiryWarningDays, EXPIRY_WARNING_DAYS);
  const toml = read('deployment/intelligence/wrangler.intelligence.example.toml');
  for (const cron of [DLQ_MONITOR_CRON, DAILY_CRON]) assert.ok(toml.includes(`"${cron}"`), cron);
  assert.match(toml, /\[\[queues\.consumers\]\][^[]*max_retries = 3\b[^[]*dead_letter_queue = "sceno-intel-processing-dlq"/);
  // A stuck batch has outlived every delivery of its message: 1 + MAX_RETRIES, each delayed at most MAX_DELAY_SECONDS.
  assert.ok(STUCK_QUEUED_SECONDS > (1 + MAX_RETRIES) * MAX_DELAY_SECONDS);
});

test('an accepted batch is sent once, processed once: validated -> queued -> processed', async () => {
  const r = rig();
  const id = await accept(r);
  assert.deepEqual(await dispatch(r), { dispatched: 1, replayed: 0, failed: 0, skipped: null });
  assert.equal(r.env.INTEL_QUEUE.sent.length, 1);
  const [msg] = r.env.INTEL_QUEUE.sent as Record<string, unknown>[];
  assert.deepEqual(msg, JSON.parse(one(r.env.INTEL_DB, 'SELECT payload FROM outbox')!.payload as string));
  assert.equal(msg.contract, OUTBOX_CONTRACT);
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 1 });
  assert.deepEqual(one(r.env.INTEL_DB, 'SELECT attempts, dispatched_at IS NOT NULL AS sent FROM outbox'), { attempts: 1, sent: 1 });
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 0, failed: 0, skipped: null }, 'nothing left to send');

  const m = delivered(msg);
  assert.deepEqual(await consume(r, [m]), ['processed']);
  assert.deepEqual(m.settled, { ack: true });
  assert.deepEqual(lifecycle(r, id), { state: 'processed', seq: 2 });
  assert.deepEqual(events(r, id), ['null->validated', 'validated->queued', 'queued->processed']);
});

test('the Worker entry sends the outbox message after an accepted post, through ctx.waitUntil', async () => {
  const r = rig();
  const now = Math.floor(Date.now() / 1000);
  const signed = signIngestionRequest({ path: `/v1/batches/${KIND}`, body: TEST_EVENTS, keyId: 'collector-k1', privateKey: r.pairs['collector-k1'].privateKey, timestamp: now, nonce: randomBytes(18).toString('base64url') });
  const pending: Promise<unknown>[] = [];
  const original = console.log;
  console.log = () => {};
  try {
    const res = await worker.fetch(new Request(ORIGIN + signed.path, { method: 'POST', headers: signed.headers, body: signed.body }), r.env, { waitUntil: (p) => void pending.push(p) });
    assert.equal(res.status, 202);
    assert.equal(pending.length, 1);
    await Promise.all(pending);
    assert.equal(r.env.INTEL_QUEUE.sent.length, 1);
    // The same body again is a duplicate (200): nothing more is sent.
    const again = signIngestionRequest({ path: `/v1/batches/${KIND}`, body: TEST_EVENTS, keyId: 'collector-k1', privateKey: r.pairs['collector-k1'].privateKey, timestamp: now, nonce: randomBytes(18).toString('base64url') });
    const dup = await worker.fetch(new Request(ORIGIN + again.path, { method: 'POST', headers: again.headers, body: again.body }), r.env, { waitUntil: (p) => void pending.push(p) });
    assert.equal(dup.status, 200);
    assert.equal(pending.length, 1);
    // A failed send after the response is logged, not thrown; the outbox keeps the message for the daily run.
    r.env.INTEL_QUEUE.down = true;
    const third = signIngestionRequest({ path: `/v1/batches/${KIND}`, body: OTHER_EVENTS, keyId: 'collector-k1', privateKey: r.pairs['collector-k1'].privateKey, timestamp: now, nonce: randomBytes(18).toString('base64url') });
    assert.equal((await worker.fetch(new Request(ORIGIN + third.path, { method: 'POST', headers: third.headers, body: third.body }), r.env, { waitUntil: (p) => void pending.push(p) })).status, 202);
    await Promise.all(pending);
    assert.equal(count(r.env.INTEL_DB, 'outbox WHERE dispatched_at IS NULL'), 1);
  } finally {
    console.log = original;
  }
});

test('duplicate delivery: a message sent twice (lost record of the send) and delivered twice is processed once', async () => {
  const r = rig();
  const id = await accept(r);
  // The send succeeds but recording it fails: the next run sends the same message again.
  r.env.INTEL_DB.failOn = /UPDATE outbox SET dispatched_at/;
  await assert.rejects(dispatch(r));
  r.env.INTEL_DB.failOn = null;
  assert.deepEqual(lifecycle(r, id), { state: 'validated', seq: 0 }, 'the record rolled back as one batch');
  assert.equal((await dispatch(r)).dispatched, 1);
  const sent = r.env.INTEL_QUEUE.sent;
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1], 'the same message id and bytes');
  let calls = 0;
  const process = async () => (calls++, ok);
  const first = delivered(sent[0], 1, 'a');
  const second = delivered(sent[1], 1, 'b');
  const third = delivered(sent[0], 2, 'a');
  assert.deepEqual(await consume(r, [first, second], { process }), ['processed', 'duplicate']);
  assert.deepEqual(await consume(r, [third], { process }), ['duplicate']);
  assert.equal(calls, 1);
  for (const m of [first, second, third]) assert.deepEqual(m.settled, { ack: true });
  assert.deepEqual(events(r, id), ['null->validated', 'validated->queued', 'queued->processed']);
});

test('out-of-order delivery: a message that arrives before its send is recorded is processed, and the late record changes no state', async () => {
  const r = rig();
  const id = await accept(r);
  const payload = JSON.parse(one(r.env.INTEL_DB, 'SELECT payload FROM outbox')!.payload as string);
  // Delivered while the batch is still validated (the dispatcher has not recorded its send).
  const m = delivered(payload);
  assert.deepEqual(await consume(r, [m]), ['processed']);
  assert.deepEqual(lifecycle(r, id), { state: 'processed', seq: 2 });
  // The dispatcher's record comes after: the message is marked sent; the lifecycle is not touched.
  assert.equal((await dispatch(r)).dispatched, 1);
  assert.deepEqual(lifecycle(r, id), { state: 'processed', seq: 2 });
  assert.deepEqual(events(r, id), ['null->validated', 'validated->queued', 'queued->processed']);
  // A processing race: another delivery processed the batch while this one ran. This one acks without a second transition.
  const r2 = rig();
  const id2 = await accept(r2);
  await dispatch(r2);
  const [msg] = r2.env.INTEL_QUEUE.sent;
  const late = delivered(msg, 1, 'late');
  const racing = async () => {
    await transitionBatch(r2.env.INTEL_DB, { batchId: id2, kind: KIND, from: 'queued', seq: 1, to: 'processed', at: '2027-01-15T08:00:01.000Z' });
    return ok;
  };
  assert.deepEqual(await consume(r2, [late], { process: racing }), ['duplicate']);
  assert.deepEqual(late.settled, { ack: true });
  assert.deepEqual(events(r2, id2), ['null->validated', 'validated->queued', 'queued->processed']);
});

test('poison messages: anything not exactly an outbox message for a queueable batch is retried to the dead-letter queue, unread and unwritten', async () => {
  const r = rig();
  const id = await accept(r);
  const rejectedId = await accept(r, '{"not":"a test event"}\n', 422);
  assert.equal(one(r.env.INTEL_DB, 'SELECT state FROM ingestion_batches WHERE batch_id = ?', rejectedId)!.state, 'rejected');
  await dispatch(r);
  const good = r.env.INTEL_QUEUE.sent[0] as Record<string, unknown>;
  const other = 'b'.repeat(64);
  const bad: [string, unknown][] = [
    ['not an object', 'process-batch'],
    ['null', null],
    ['an array', [good]],
    ['an extra key', { ...good, extra: 1 }],
    ['a missing key', { ...good, recordCount: undefined }],
    ['another contract', { ...good, contract: 'sceno.intelligence.outbox/v2' }],
    ['another topic', { ...good, topic: 'delete-batch' }],
    ['an upper-case id', { ...good, batchId: id.toUpperCase(), messageId: `process-batch:${id.toUpperCase()}:${KIND}`, quarantineKey: `batches/${KIND}/${id.toUpperCase()}.jsonl` }],
    ['an unknown kind', { ...good, kind: 'secrets', messageId: `process-batch:${id}:secrets`, quarantineKey: `batches/secrets/${id}.jsonl` }],
    ['the kill-switch kind', { ...good, kind: 'kill-switch', messageId: `process-batch:${id}:kill-switch`, quarantineKey: `batches/kill-switch/${id}.jsonl` }],
    ['a messageId of another batch', { ...good, messageId: `process-batch:${other}:${KIND}` }],
    ['a quarantineKey outside the batch', { ...good, quarantineKey: 'batches/../keys.jsonl' }],
    ['a negative recordCount', { ...good, recordCount: -1 }],
    ['an unknown batch', { ...good, batchId: other, messageId: `process-batch:${other}:${KIND}`, quarantineKey: `batches/${KIND}/${other}.jsonl` }],
    ['a rejected batch', { ...good, batchId: rejectedId, messageId: `process-batch:${rejectedId}:${KIND}`, quarantineKey: `batches/${KIND}/${rejectedId}.jsonl` }],
  ];
  let calls = 0;
  const process = async () => (calls++, ok);
  const before = schemaOf(r.env.INTEL_DB).length + count(r.env.INTEL_DB, 'batch_events');
  for (const [label, b] of bad) {
    const m = delivered(JSON.parse(JSON.stringify(b ?? null)));
    assert.deepEqual(await consume(r, [m], { process }), ['poison'], label);
    assert.deepEqual(m.settled, { retry: true }, `${label}: retried without delay, so it reaches the dead-letter queue`);
  }
  assert.equal(calls, 0);
  assert.equal(schemaOf(r.env.INTEL_DB).length + count(r.env.INTEL_DB, 'batch_events'), before, 'nothing written');
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 1 });
  assert.ok(r.logs.filter((e) => e.event === 'queue-poison').every((e) => !JSON.stringify(e).includes('secrets') && !JSON.stringify(e).includes('..')), 'the body is not echoed in logs');
  assert.ok(parseMessage(good, r.deps.config.kinds));
});

test('a permanent failure dead-letters at once: a missing object, or bytes that no longer hash to the batch id', async () => {
  for (const [label, damage, reason] of [
    ['missing', (r: Rig, key: string) => void r.env.INTEL_QUARANTINE.objects.delete(key), 'object-missing'],
    ['changed', (r: Rig, key: string) => void (r.env.INTEL_QUARANTINE.objects.get(key)!.bytes = new TextEncoder().encode(OTHER_EVENTS)), 'digest-mismatch'],
  ] as const) {
    const r = rig();
    const id = await accept(r);
    await dispatch(r);
    const msg = r.env.INTEL_QUEUE.sent[0] as { quarantineKey: string };
    damage(r, msg.quarantineKey);
    const m = delivered(msg);
    assert.deepEqual(await consume(r, [m]), ['dead-lettered'], label);
    assert.deepEqual(m.settled, { ack: true }, 'recorded in D1, so acked: it does not occupy the dead-letter queue');
    assert.deepEqual(lifecycle(r, id), { state: 'dead-lettered', seq: 2 });
    assert.deepEqual(deadLetters(r, id), [{ seq: 2, reason_code: reason, attempts: 1 }]);
    // A stray copy later is acked without processing: only an owner approval brings it back.
    const stray = delivered(msg, 2);
    assert.deepEqual(await consume(r, [stray], { process: async () => assert.fail('not processed') }), ['duplicate']);
    assert.deepEqual(stray.settled, { ack: true });
  }
});

test('a transient failure is retried with backoff, and dead-lettered as retries-exhausted on the last delivery', async () => {
  const r = rig();
  const id = await accept(r);
  await dispatch(r);
  const [msg] = r.env.INTEL_QUEUE.sent;
  r.env.INTEL_QUARANTINE.down = true;
  const delays: unknown[] = [];
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const m = delivered(msg, attempt);
    assert.deepEqual(await consume(r, [m]), ['retry']);
    delays.push(m.settled);
  }
  assert.deepEqual(delays, [30, 60, 120].map((delaySeconds) => ({ retry: true, delaySeconds })));
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 1 });
  const last = delivered(msg, MAX_RETRIES + 1);
  assert.deepEqual(await consume(r, [last]), ['dead-lettered']);
  assert.deepEqual(last.settled, { ack: true });
  assert.deepEqual(deadLetters(r, id), [{ seq: 2, reason_code: 'retries-exhausted', attempts: MAX_RETRIES + 1 }]);
  assert.equal(backoffSeconds(1000), MAX_DELAY_SECONDS);
});

test('a D1 outage is retried and writes nothing; on the last delivery the message goes to the dead-letter queue', async () => {
  const r = rig();
  const id = await accept(r);
  await dispatch(r);
  const [msg] = r.env.INTEL_QUEUE.sent;
  r.env.INTEL_DB.down = true;
  const m = delivered(msg, 1);
  assert.deepEqual(await consume(r, [m]), ['retry'], 'the switch is unreadable, so the consumer waits (fail closed)');
  assert.deepEqual(m.settled, { retry: true, delaySeconds: MAX_DELAY_SECONDS });
  // D1 answers the switch but fails on the lifecycle write.
  r.env.INTEL_DB.down = false;
  r.env.INTEL_DB.failOn = /UPDATE batch_lifecycle/;
  const last = delivered(msg, MAX_RETRIES + 1);
  assert.deepEqual(await consume(r, [last]), ['retry']);
  assert.ok('retry' in last.settled!, 'not acked: the platform moves it to the dead-letter queue');
  r.env.INTEL_DB.failOn = null;
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 1 });
  assert.deepEqual(deadLetters(r, id), []);
});

test('the kill switch: while it is engaged or unreadable the consumer reads and writes nothing, on every delivery, and the dispatcher sends nothing', async () => {
  const r = rig();
  const id = await accept(r);
  await dispatch(r);
  const [msg] = r.env.INTEL_QUEUE.sent;
  const id2 = await accept(r, OTHER_EVENTS);
  engage(r);
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 0, failed: 0, skipped: 'kill-switch-engaged' });
  assert.equal(r.env.INTEL_QUEUE.sent.length, 1);
  assert.deepEqual(lifecycle(r, id2), { state: 'validated', seq: 0 });
  const process = async () => assert.fail('nothing is processed while the switch is engaged');
  const statements = r.env.INTEL_DB.statements.length;
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    const m = delivered(msg, attempt);
    assert.deepEqual(await consume(r, [m], { process }), ['retry']);
    assert.deepEqual(m.settled, { retry: true, delaySeconds: MAX_DELAY_SECONDS }, `delivery ${attempt}: the platform takes the last one to the dead-letter queue`);
  }
  assert.deepEqual(r.env.INTEL_DB.statements.slice(statements), Array(MAX_RETRIES + 1).fill('SELECT engaged FROM kill_switch WHERE id = 1'), 'only the switch is read');
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 1 });
  assert.deepEqual(deadLetters(r, id), []);
  // Unreadable counts as engaged, on the last delivery too: nothing is recorded under a false reason.
  r.release();
  r.env.INTEL_DB.failOn = /FROM kill_switch/;
  const unreadable = delivered(msg, MAX_RETRIES + 1);
  assert.deepEqual(await consume(r, [unreadable], { process }), ['retry']);
  assert.deepEqual(unreadable.settled, { retry: true, delaySeconds: MAX_DELAY_SECONDS });
  r.env.INTEL_DB.failOn = null;
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 1 });
  engage(r);
  // A kill-switch batch never enters the queue: it has no outbox message, and transitionBatch refuses it.
  const ks = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.equal(ks.status, 202);
  assert.equal(count(r.env.INTEL_DB, "outbox WHERE kind = 'kill-switch'"), 0);
  // The handler of the Worker reads the switch too.
  const viaEntry = delivered(msg, 1);
  await runQueue({ queue: 'sceno-intel-processing', messages: [viaEntry] }, r.env, { log: () => {} });
  assert.deepEqual(viaEntry.settled, { retry: true, delaySeconds: MAX_DELAY_SECONDS }, 'waits without reading the batch');
  // Released: the next delivery processes it.
  r.release();
  const after = delivered(msg, 2);
  assert.deepEqual(await consume(r, [after]), ['processed']);
});

test('owner-approved replay: the approval names the current dead letter, is sent once, and the batch is processed', async () => {
  const r = rig();
  const id = await accept(r);
  await dispatch(r);
  const [msg] = r.env.INTEL_QUEUE.sent as { quarantineKey: string }[];
  const saved = r.env.INTEL_QUARANTINE.objects.get(msg.quarantineKey)!;
  r.env.INTEL_QUARANTINE.objects.delete(msg.quarantineKey);
  await consume(r, [delivered(msg)]);
  assert.deepEqual(lifecycle(r, id), { state: 'dead-lettered', seq: 2 });

  // Refused approvals: not the owner, not the current dead letter, an empty reason, sent already.
  assert.throws(() => approve(r, id, 2, { by: 'reviewer' }), /CHECK/);
  assert.throws(() => approve(r, id, 1), /current dead letter/);
  assert.throws(() => approve(r, id, 2, { reason: '' }), /CHECK/);
  assert.throws(() => exec(r.env.INTEL_DB, "INSERT INTO dlq_replays VALUES (?, ?, 2, 'owner', 'x', 'r', 'already', ?)", id, KIND, 'A'.repeat(86)), /current dead letter/);
  assert.equal(count(r.env.INTEL_DB, 'dlq_replays'), 0);
  assert.throws(() => approve(r, id, 2, { at: '15/01/2027 09:00' }), /CHECK/, 'approved_at is an ISO 8601 UTC time');
  for (const at of ['x', '2026-19-39T29:59:59Z', '2027-01-15T12:00:00 garbage Z', '2027-01-15T12:00:00ZZ', '2027-02-30T00:00:00Z', '2027-01-15T09:00:00.Z', '2027-01-15T09:00:00 Z', '2027-01-15T09:00:00.1234567890123Z', '2027-01-15T09:00:00.12 Z', '2027-01-15T09:00:00z']) {
    assert.throws(() => approve(r, id, 2, { at }), /CHECK/, at);
  }
  // Without an approval nothing is replayed, and the step back to queued is refused outright.
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 0, failed: 0, skipped: null });
  await assert.rejects(transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at: 'x' }), /owner approval/);

  r.env.INTEL_QUARANTINE.objects.set(msg.quarantineKey, saved);
  approve(r, id, 2);
  assert.throws(() => approve(r, id, 2), /once/, 'one approval per dead letter');
  assert.throws(() => exec(r.env.INTEL_DB, 'INSERT OR REPLACE INTO dlq_replays VALUES (?, ?, 2, ?, ?, ?, NULL, ?)', id, KIND, 'owner', 'x', 'y', 'A'.repeat(86)), /once/);
  // The send fails once: the batch is already queued, and the next run sends it.
  r.env.INTEL_QUEUE.down = true;
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 0, failed: 1, skipped: null });
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 3 });
  r.env.INTEL_QUEUE.down = false;
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 1, failed: 0, skipped: null });
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 0, failed: 0, skipped: null }, 'sent once');
  assert.equal(r.env.INTEL_QUEUE.sent.length, 2);
  assert.deepEqual(r.env.INTEL_QUEUE.sent[1], msg, 'the same message: dedup still holds');
  assert.equal(one(r.env.INTEL_DB, 'SELECT sent_at IS NOT NULL AS sent FROM dlq_replays')!.sent, 1);
  assert.throws(() => exec(r.env.INTEL_DB, "UPDATE dlq_replays SET sent_at = 'again'"), /once/);
  assert.throws(() => exec(r.env.INTEL_DB, "UPDATE dlq_replays SET reason = 'other'"), /once/);
  assert.throws(() => exec(r.env.INTEL_DB, 'DELETE FROM dlq_replays'), /never deleted/);

  const m = delivered(r.env.INTEL_QUEUE.sent[1]);
  assert.deepEqual(await consume(r, [m]), ['processed']);
  assert.deepEqual(events(r, id), ['null->validated', 'validated->queued', 'queued->dead-lettered', 'dead-lettered->queued', 'queued->processed']);
  // The used approval cannot bring the batch back again, even if it is dead-lettered later.
  assert.throws(() => approve(r, id, 2), /once/);
});

test('a stale approval is not replayed: the batch moved on before the dispatcher ran', async () => {
  const r = rig();
  const id = await accept(r);
  await dispatch(r);
  await consume(r, [delivered(r.env.INTEL_QUEUE.sent[0])], { process: async () => ({ ok: false, permanent: true, reason: 'object-missing' }) });
  approve(r, id, 2);
  // Someone else replays at the same time and the batch is processed and done.
  await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at: 'x' });
  await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'queued', seq: 3, to: 'processed', at: 'y' });
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 0, failed: 0, skipped: null });
  assert.equal(r.env.INTEL_QUEUE.sent.length, 1);

  // The batch was replayed and dead-lettered again: the old approval does not approve the new dead letter.
  for (const moves of [2, 3]) {
    const r2 = rig();
    const id2 = await accept(r2);
    await dispatch(r2);
    await consume(r2, [delivered(r2.env.INTEL_QUEUE.sent[0])], { process: async () => ({ ok: false, permanent: true, reason: 'object-missing' }) });
    approve(r2, id2, 2);
    await transitionBatch(r2.env.INTEL_DB, { batchId: id2, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at: 'x' });
    await deadLetter(r2.env.INTEL_DB, { batchId: id2, kind: KIND, seq: 3, reason: 'object-missing', attempts: 1, at: 'y' });
    if (moves === 3) {
      // Replayed again under its own approval, already sent.
      approve(r2, id2, 4);
      exec(r2.env.INTEL_DB, "UPDATE dlq_replays SET sent_at = 'z' WHERE seq = 4");
      await transitionBatch(r2.env.INTEL_DB, { batchId: id2, kind: KIND, from: 'dead-lettered', seq: 4, to: 'queued', at: 'z' });
    }
    assert.deepEqual(await dispatch(r2), { dispatched: 0, replayed: 0, failed: 0, skipped: null }, `after ${moves} moves`);
    assert.equal(r2.env.INTEL_QUEUE.sent.length, 1);
    assert.deepEqual(lifecycle(r2, id2), moves === 3 ? { state: 'queued', seq: 5 } : { state: 'dead-lettered', seq: 4 });
  }
});

test('stale approvals do not starve newer ones: only approvals for a current dead letter are read', async () => {
  const r = rig();
  const bodies = [TEST_EVENTS, OTHER_EVENTS, TEST_EVENTS + OTHER_EVENTS];
  const stale: string[] = [];
  for (const [i, text] of bodies.slice(0, 2).entries()) {
    const id = await deadLettered(r, text);
    approve(r, id, 2, { at: `2027-01-15T0${i}:00:00.000Z` });
    // Its replay was sent but sent_at was never recorded, and the batch was processed since.
    await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at: 'x' });
    await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'queued', seq: 3, to: 'processed', at: 'y' });
    stale.push(id);
  }
  const fresh = await deadLettered(r, bodies[2]);
  approve(r, fresh, 2, { at: '2027-01-15T07:00:00.000Z' });
  const sent = r.env.INTEL_QUEUE.sent.length;
  assert.deepEqual(await dispatch(r, 1), { dispatched: 0, replayed: 1, failed: 0, skipped: null }, 'the newer approval is read despite two older stale ones');
  assert.equal((r.env.INTEL_QUEUE.sent[sent] as { batchId: string }).batchId, fresh);
  assert.equal(count(r.env.INTEL_DB, 'dlq_replays WHERE sent_at IS NULL'), 2, 'the stale ones stay unsent, and unread');
});

test('signed approvals: only the owner key over exactly these values replays; anything else is skipped, logged and changes nothing', async () => {
  // The script the owner signs with and the Worker agree on every byte of what is signed.
  const a = { batchId: 'ab'.repeat(32), kind: KIND, seq: 2, approvedAt: '2027-01-15T09:00:00.000Z', reason: 'the owner\'s "note" \\ é' };
  assert.equal(SIGNED_SCHEME, APPROVAL_SCHEME);
  assert.equal(SIGNED_DATABASE, APPROVAL_DATABASE);
  // The database the plan binds as INTEL_DB.
  assert.match(read('deployment/intelligence/wrangler.intelligence.example.toml'), new RegExp(`binding = "INTEL_DB"\\ndatabase_name = "${APPROVAL_DATABASE}"`));
  assert.equal(signedText(a), approvalText(a));
  assert.equal(approvalText({ ...a, reason: 'x' }), `["sceno.intelligence.dlq-replay-approval/v2","sceno-intel-metadata","${a.batchId}","test-events",2,"2027-01-15T09:00:00.000Z","x"]`);
  const good = signApproval(OWNER.privateKey, a);
  const signedAt = Date.parse(a.approvedAt) / 1000;
  assert.equal(await checkApproval(approvalKey, a, good, signedAt), null);
  // Every signed field, the key and the form of the signature count.
  for (const over of [{ batchId: 'cd'.repeat(32) }, { kind: 'manifest' }, { seq: 4 }, { approvedAt: '2027-01-15T09:00:00.001Z' }, { reason: 'other' }]) assert.equal(await checkApproval(approvalKey, { ...a, ...over }, good, signedAt), 'bad-signature', JSON.stringify(over));
  const other = generateKeyPairSync('ed25519');
  assert.equal(await checkApproval(encodePublicKey(other.publicKey), a, good, signedAt), 'bad-signature');
  assert.equal(await checkApproval(approvalKey, a, sign(null, Buffer.from(JSON.stringify(['other-scheme/v1', APPROVAL_DATABASE, a.batchId, a.kind, a.seq, a.approvedAt, a.reason])), OWNER.privateKey).toString('base64url'), signedAt), 'bad-signature', 'signed for another purpose');
  assert.equal(await checkApproval(approvalKey, a, sign(null, Buffer.from(JSON.stringify([APPROVAL_SCHEME, 'another-database', a.batchId, a.kind, a.seq, a.approvedAt, a.reason])), OWNER.privateKey).toString('base64url'), signedAt), 'bad-signature', 'signed for another database');
  for (const bad of ['', 'A'.repeat(86), good.slice(1), `${good}A`, `${good}==`, good.replace(/^./, '*')]) assert.equal(await checkApproval(approvalKey, a, bad, signedAt), 'bad-signature', bad);
  assert.equal(await checkApproval(approvalKey, a, null, signedAt), 'unsigned');
  assert.equal(await checkApproval(null, a, good, signedAt), 'no-approval-key');
  for (const key of ['', 'x', 'A'.repeat(42)]) assert.equal(await checkApproval(key, a, good, signedAt), 'bad-signature', 'an unusable key refuses');

  // The repository sets no key, so the Worker as committed replays nothing, however well signed.
  assert.equal(OWNER_APPROVAL_PUBLIC_KEY, null);
  const r = rig();
  const id = await deadLettered(r);
  approve(r, id, 2, { signature: 'A'.repeat(86) });
  const sent = r.env.INTEL_QUEUE.sent.length;
  const none = { dispatched: 0, replayed: 0, failed: 0, skipped: null };
  const refusals = () => r.logs.splice(0).filter((l) => l.event === 'replay-approvals-refused');
  refusals();
  assert.deepEqual(await dispatch(r), none, 'a row the Worker could have written itself');
  assert.deepEqual(refusals(), [{ event: 'replay-approvals-refused', refused: 1, reason: 'bad-signature', batchId: id, kind: KIND, seq: 2 }]);
  assert.deepEqual(lifecycle(r, id), { state: 'dead-lettered', seq: 2 });

  // The owner corrects it in place; the row cannot be replaced or deleted, so this is the only way on.
  const correct = (reason: string, by = OWNER) => {
    const c = { batchId: id, kind: KIND, seq: 2, approvedAt: '2027-01-15T07:30:00.000Z', reason };
    return exec(r.env.INTEL_DB, 'UPDATE dlq_replays SET approved_at = ?, reason = ?, signature = ? WHERE batch_id = ? AND kind = ? AND seq = 2 AND sent_at IS NULL', c.approvedAt, reason, signApproval(by.privateKey, c), id, KIND);
  };
  correct('forged', other);
  assert.deepEqual(await dispatch(r), none);
  correct('object restored');
  // By default the pinned key decides: with none set, this valid approval is refused too.
  assert.deepEqual(await dispatchOutbox(r.env.INTEL_DB, r.env.INTEL_QUEUE, { now: r.clock.now, limit: 10, log: (e) => void r.logs.push(e) }), none);
  assert.deepEqual(refusals().map((l) => l.reason), ['bad-signature', 'no-approval-key']);
  assert.equal(r.env.INTEL_QUEUE.sent.length, sent);
  assert.deepEqual(await dispatch(r), { ...none, replayed: 1 });
  assert.deepEqual(refusals(), []);
  assert.equal((r.env.INTEL_QUEUE.sent[sent] as { batchId: string }).batchId, id);
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 3 });
  assert.throws(() => correct('again') && exec(r.env.INTEL_DB, 'UPDATE dlq_replays SET signature = ?', 'B'.repeat(86)), /nothing changes after it/, 'a sent approval is final');
});

test('signed approvals: an approval counts from its signed time for 7 days, and a time that is not one never does', async () => {
  assert.equal(APPROVAL_MAX_AGE_SECONDS, APPROVAL_DAYS * 86_400, 'the script tells the owner the same');
  const at = '2027-01-15T09:00:00.000Z';
  const signedAt = Date.parse(at) / 1000;
  const check = (now: number, approvedAt = at) => {
    const a = { batchId: 'ab'.repeat(32), kind: KIND, seq: 2, approvedAt, reason: 'r' };
    return checkApproval(approvalKey, a, sign(null, Buffer.from(approvalText(a)), OWNER.privateKey).toString('base64url'), now);
  };
  assert.equal(await check(signedAt + APPROVAL_MAX_AGE_SECONDS), null);
  assert.equal(await check(signedAt + APPROVAL_MAX_AGE_SECONDS + 1), 'expired');
  assert.equal(await check(signedAt - APPROVAL_CLOCK_SKEW_SECONDS), null);
  assert.equal(await check(signedAt - APPROVAL_CLOCK_SKEW_SECONDS - 1), 'not-yet-valid');
  assert.equal(await check(signedAt, 'never'), 'expired');
  assert.equal(await check(Number.NaN), 'expired');

  // A withdrawn approval put back by someone who can write the table is refused once it is old.
  const r = rig();
  const id = await deadLettered(r);
  approve(r, id, 2, { at: new Date((r.clock.now - APPROVAL_MAX_AGE_SECONDS - 1) * 1000).toISOString() });
  assert.equal((await dispatch(r)).replayed, 0);
  assert.equal(r.logs.find((l) => l.event === 'replay-approvals-refused')?.reason, 'expired');
  assert.deepEqual(lifecycle(r, id), { state: 'dead-lettered', seq: 2 });
});

test('signed approvals: a batch that is already queued is not sent again without a valid signature, and is swept later', async () => {
  const r = rig();
  const id = await deadLettered(r);
  // Someone who can write the database: a row nobody signed, and the step the trigger then allows.
  approve(r, id, 2, { signature: 'A'.repeat(86) });
  const at = new Date(r.clock.now * 1000).toISOString();
  assert.ok(await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at }));
  const sent = r.env.INTEL_QUEUE.sent.length;
  assert.equal((await dispatch(r)).replayed, 0);
  assert.equal((await dispatch(r, 10, null)).replayed, 0);
  assert.equal(r.env.INTEL_QUEUE.sent.length, sent);
  assert.deepEqual(r.logs.filter((l) => l.event === 'replay-approvals-refused').map((l) => l.reason), ['bad-signature', 'no-approval-key']);
  // It does not stay queued for good: the sweep makes it a dead letter the owner can approve again.
  assert.equal(await sweepStuckQueued(r.env.INTEL_DB, { now: r.clock.now + STUCK_QUEUED_SECONDS + APPROVAL_MAX_AGE_SECONDS + 1, limit: 10 }), 1);
  assert.deepEqual(lifecycle(r, id), { state: 'dead-lettered', seq: 4 });
});

test('overlapping dispatchers can send one approval twice; it is processed once', async () => {
  const r = rig();
  const id = await deadLettered(r);
  approve(r, id, 2);
  const queue = r.env.INTEL_QUEUE;
  const sent = queue.sent.length;
  // The first dispatcher is held inside its send while a second one runs from start to end.
  const send = queue.sendBatch.bind(queue);
  let release = () => {};
  const held = new Promise<void>((resolve) => void (release = resolve));
  let entered = () => {};
  const inside = new Promise<void>((resolve) => void (entered = resolve));
  queue.sendBatch = async (messages) => {
    queue.sendBatch = send;
    entered();
    await held;
    await send(messages);
  };
  const first = dispatch(r);
  await inside;
  assert.equal((await dispatch(r)).replayed, 1);
  release();
  assert.equal((await first).replayed, 1);
  assert.equal(queue.sent.length, sent + 2, 'sent twice');
  assert.equal(one(r.env.INTEL_DB, 'SELECT count(*) AS n FROM dlq_replays WHERE sent_at IS NOT NULL')!.n, 1);
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 3 }, 'moved once');
  assert.equal((await dispatch(r)).replayed, 0, 'and never again after it is recorded');
  assert.deepEqual(await consume(r, queue.sent.slice(sent).map((m) => delivered(m)), { process: async () => ({ ok: true }) }), ['processed', 'duplicate']);
  assert.equal(events(r, id).filter((e) => e === 'queued->processed').length, 1);
});

test('the sweep waits for a message sent on the approval\'s last day whose record was lost, and for an approval dated just ahead', async () => {
  const r = rig();
  const id = await deadLettered(r);
  const at = new Date(r.clock.now * 1000).toISOString();
  approve(r, id, 2, { at });
  // Queued on day 0, sent on day 7, and sent_at never recorded: the message may live until day 21.
  assert.ok(await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at }));
  const until = r.clock.now + APPROVAL_MAX_AGE_SECONDS + 14 * 86_400;
  assert.equal(await sweepStuckQueued(r.env.INTEL_DB, { now: until, limit: 10 }), 0);
  assert.equal(await sweepStuckQueued(r.env.INTEL_DB, { now: until + 86_401, limit: 10 }), 1);

  for (const [ahead, form, swept] of [[0, 'Z', 0], [0, '.0Z', 0], [APPROVAL_CLOCK_SKEW_SECONDS, '.000Z', 0], [APPROVAL_CLOCK_SKEW_SECONDS, 'Z', 0], [APPROVAL_CLOCK_SKEW_SECONDS + 2, '.000Z', 1]] as const) {
    const r2 = rig();
    const id2 = await deadLettered(r2);
    const now = r2.clock.now + STUCK_QUEUED_SECONDS + 86_400;
    approve(r2, id2, 2, { at: new Date((now + ahead) * 1000).toISOString().replace('.000Z', form) });
    await transitionBatch(r2.env.INTEL_DB, { batchId: id2, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at: new Date(r2.clock.now * 1000).toISOString() });
    assert.equal(await sweepStuckQueued(r2.env.INTEL_DB, { now, limit: 10 }), swept, `${ahead} s ahead, ${form}`);
  }
});

test('signed approvals: the table needs a well-formed signature, and a correction cannot move an approval or mark it sent', async () => {
  const r = rig();
  const id = await deadLettered(r);
  assert.throws(() => approve(r, id, 2, { signature: null }), /carries the owner's signature/);
  for (const signature of ['', 'A'.repeat(85), 'A'.repeat(87), `${'A'.repeat(85)}=`, `${'A'.repeat(85)}+`]) assert.throws(() => approve(r, id, 2, { signature }), /CHECK/, signature);
  approve(r, id, 2);
  const update = (set: string) => () => exec(r.env.INTEL_DB, `UPDATE dlq_replays SET ${set}`);
  const B = `'${'B'.repeat(86)}'`;
  for (const set of ['seq = 4', "kind = 'manifest'", `batch_id = '${'c'.repeat(64)}'`, 'signature = NULL', `sent_at = 'z', signature = ${B}`, "sent_at = 'z', reason = 'other'", "sent_at = 'z', approved_at = '2027-01-15T10:00:00.000Z'"]) assert.throws(update(set), /may be corrected/, set);
  assert.throws(update("approved_at = 'x'"), /CHECK/);
  assert.throws(update(`signature = 'short'`), /CHECK/);
  update(`signature = ${B}`)();
  update("sent_at = 'z'")();
  assert.throws(update(`signature = ${B}`), /may be corrected/);
});

test('refused approvals do not hold back a valid one: reading goes past them, page by page, up to a bound', async () => {
  const r = rig();
  const db = r.env.INTEL_DB;
  const id = await deadLettered(r);
  const last = await deadLettered(r, OTHER_EVENTS);
  // Other dead letters, each with an older approval nobody signed: copies of one real batch's rows under other ids.
  const refusedRows = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const other = i.toString(16).padStart(64, '0');
      for (const t of ['ingestion_batches', 'batch_lifecycle', 'outbox']) {
        const row = one(db, `SELECT * FROM ${t} WHERE batch_id = ?`, last)!;
        const copy = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' ? v.replaceAll(last, other) : v])) as Record<string, string | number | null>;
        exec(db, `INSERT INTO ${t} (${Object.keys(copy).join(', ')}) VALUES (${Object.keys(copy).map(() => '?').join(', ')})`, ...Object.values(copy));
      }
      approve(r, other, 2, { at: '2027-01-15T06:00:00.000Z', signature: 'A'.repeat(86) });
    }
  };
  for (const t of ['batch_lifecycle', 'outbox', 'ingestion_batches']) for (const g of rows(db, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?", t)) db.sqlite.exec(`DROP TRIGGER ${g.name}`);
  refusedRows(0, 250);
  approve(r, id, 2, { at: '2027-01-15T07:00:00.000Z' });
  r.logs.length = 0;
  assert.equal((await dispatch(r, 1)).replayed, 1, 'the valid approval behind 250 refused ones');
  const lines = r.logs.filter((l) => l.event === 'replay-approvals-refused');
  assert.deepEqual(lines.map((l) => [l.refused, l.reason, l.batchId]), [[250, 'bad-signature', '0'.repeat(64)]], 'one line, naming the oldest');

  // The bound: with MAX_APPROVALS_READ refused ones ahead, the next valid one waits for the owner to correct them.
  refusedRows(250, MAX_APPROVALS_READ);
  approve(r, last, 2, { at: '2027-01-15T07:00:00.000Z' });
  assert.equal((await dispatch(r, 1)).replayed, 0);
});

test('one run replays at most `limit` valid approvals, oldest first; the next run takes the rest', async () => {
  const r = rig();
  const older = await deadLettered(r);
  const newer = await deadLettered(r, OTHER_EVENTS);
  approve(r, newer, 2, { at: '2027-01-15T07:30:00.000Z' });
  approve(r, older, 2, { at: '2027-01-15T07:00:00.000Z' });
  assert.equal((await dispatch(r, 1)).replayed, 1);
  assert.deepEqual([lifecycle(r, older), lifecycle(r, newer)], [{ state: 'queued', seq: 3 }, { state: 'dead-lettered', seq: 2 }]);
  assert.equal((await dispatch(r, 1)).replayed, 1);
  assert.deepEqual(lifecycle(r, newer), { state: 'queued', seq: 3 });
});

test('dead letters: the record names one queued -> dead-lettered event and is append-only', async () => {
  const r = rig();
  const id = await accept(r);
  const at = '2027-01-15T08:00:00.000Z';
  assert.equal(await deadLetter(r.env.INTEL_DB, { batchId: id, kind: KIND, seq: 1, reason: 'stuck-queued', attempts: 0, at }), false, 'not queued: nothing moves');
  assert.deepEqual(deadLetters(r, id), []);
  await dispatch(r);
  assert.throws(() => exec(r.env.INTEL_DB, "INSERT INTO batch_dead_letters VALUES (?, ?, 2, 'stuck-queued', 0, 'x')", id, KIND), /names one/, 'no event, no record');
  assert.throws(() => exec(r.env.INTEL_DB, "INSERT INTO batch_dead_letters VALUES (?, ?, 1, 'stuck-queued', 0, 'x')", id, KIND), /names one/, 'the event at seq 1 is validated -> queued');
  assert.equal(await deadLetter(r.env.INTEL_DB, { batchId: id, kind: KIND, seq: 1, reason: 'stuck-queued', attempts: 0, at }), true);
  assert.equal(await deadLetter(r.env.INTEL_DB, { batchId: id, kind: KIND, seq: 1, reason: 'stuck-queued', attempts: 0, at }), false, 'once');
  assert.deepEqual(deadLetters(r, id), [{ seq: 2, reason_code: 'stuck-queued', attempts: 0 }]);
  // Queued again (a replay) at seq 3: a dead letter for the earlier queued step (seq 1) moves nothing.
  approve(r, id, 2);
  await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at });
  assert.equal(await deadLetter(r.env.INTEL_DB, { batchId: id, kind: KIND, seq: 1, reason: 'stuck-queued', attempts: 0, at }), false);
  assert.deepEqual(lifecycle(r, id), { state: 'queued', seq: 3 });
  assert.throws(() => exec(r.env.INTEL_DB, "INSERT OR REPLACE INTO batch_dead_letters VALUES (?, ?, 2, 'object-missing', 0, 'x')", id, KIND), /names one/);
  assert.throws(() => exec(r.env.INTEL_DB, "UPDATE batch_dead_letters SET reason_code = 'object-missing'"), /append-only/);
  assert.throws(() => exec(r.env.INTEL_DB, 'DELETE FROM batch_dead_letters'), /append-only/);
  // The reason codes the Worker writes are exactly those the table accepts.
  const migration = read('intelligence-worker/migrations/0003_queue_dlq.sql');
  const allowed = [...migration.match(/reason_code IN \(([^)]*)\)/)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(allowed, ['object-missing', 'digest-mismatch', 'retries-exhausted', 'stuck-queued']);
  for (const code of allowed) assert.match(read('intelligence-worker/src/queue.ts'), new RegExp(`'${code}'`));
});

test('the stuck-queued sweep dead-letters only batches whose message outlived the longest queue retention, oldest first, bounded', async () => {
  const r = rig();
  const ids = [await accept(r), await accept(r, OTHER_EVENTS)];
  await dispatch(r);
  const queuedAt = Date.parse(one(r.env.INTEL_DB, 'SELECT updated_at FROM batch_lifecycle WHERE batch_id = ?', ids[0])!.updated_at as string) / 1000;
  const db = r.env.INTEL_DB;
  assert.equal(await sweepStuckQueued(db, { now: queuedAt + STUCK_QUEUED_SECONDS, limit: 10 }), 0, 'not older than the cutoff yet');
  assert.equal(await sweepStuckQueued(db, { now: queuedAt + STUCK_QUEUED_SECONDS + 1, limit: 1 }), 1, 'bounded');
  assert.equal(await sweepStuckQueued(db, { now: queuedAt + STUCK_QUEUED_SECONDS + 1, limit: 10 }), 1);
  for (const id of ids) assert.deepEqual(deadLetters(r, id), [{ seq: 2, reason_code: 'stuck-queued', attempts: 0 }]);
  assert.ok(STUCK_QUEUED_SECONDS > 14 * 86_400, 'longer than the 14-day maximum retention, so a paused or backlogged message is never swept');

  // A replay is not swept while its send is pending or recent (review of #674, finding 3).
  const r2 = rig();
  const id = await deadLettered(r2);
  approve(r2, id, 2);
  r2.env.INTEL_QUEUE.down = true;
  assert.equal((await dispatch(r2)).failed, 1);
  assert.deepEqual(lifecycle(r2, id), { state: 'queued', seq: 3 });
  const replayQueuedAt = Date.parse(one(r2.env.INTEL_DB, 'SELECT updated_at FROM batch_lifecycle WHERE batch_id = ?', id)!.updated_at as string) / 1000;
  const later = replayQueuedAt + STUCK_QUEUED_SECONDS + 86_400;
  // Past the bound and its approval's validity, no message can be left: swept. In a copy, since the rest needs it queued.
  const expired = rig();
  const expiredId = await deadLettered(expired);
  approve(expired, expiredId, 2);
  expired.env.INTEL_QUEUE.down = true;
  await dispatch(expired);
  assert.equal(await sweepStuckQueued(expired.env.INTEL_DB, { now: later, limit: 10 }), 0, 'a send may have gone unrecorded');
  assert.equal(await sweepStuckQueued(expired.env.INTEL_DB, { now: later + APPROVAL_MAX_AGE_SECONDS, limit: 10 }), 1, 'an expired approval holds nothing back');
  const ahead = rig();
  const aheadId = await deadLettered(ahead);
  approve(ahead, aheadId, 2, { at: '2099-01-01T00:00:00.000Z' });
  await transitionBatch(ahead.env.INTEL_DB, { batchId: aheadId, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at: new Date(replayQueuedAt * 1000).toISOString() });
  assert.equal(await sweepStuckQueued(ahead.env.INTEL_DB, { now: later, limit: 10 }), 1, 'nor does one dated in the future');
  // Signed again before the sweep: the dispatcher owes the send.
  const resign = (now: number) => {
    const c = { batchId: id, kind: KIND, seq: 2, approvedAt: new Date(now * 1000).toISOString(), reason: 'signed again' };
    exec(r2.env.INTEL_DB, 'UPDATE dlq_replays SET approved_at = ?, reason = ?, signature = ? WHERE batch_id = ?', c.approvedAt, c.reason, signApproval(OWNER.privateKey, c), id);
  };
  resign(later);
  assert.equal(await sweepStuckQueued(r2.env.INTEL_DB, { now: later, limit: 10 }), 0, 'signed again: the dispatcher still owes the send');
  r2.env.INTEL_QUEUE.down = false;
  assert.equal((await dispatchOutbox(r2.env.INTEL_DB, r2.env.INTEL_QUEUE, { now: later, limit: 10, log: () => {}, approvalKey })).replayed, 1);
  assert.equal(await sweepStuckQueued(r2.env.INTEL_DB, { now: later + 60, limit: 10 }), 0, 'sent just now');
  assert.equal(await sweepStuckQueued(r2.env.INTEL_DB, { now: later + STUCK_QUEUED_SECONDS + 1, limit: 10 }), 1, 'once its own message has outlived retention');

  // An older approval left unsent (send ok, record lost) does not block the sweep of a later replay (second review, finding 3).
  const r3 = rig();
  const id3 = await deadLettered(r3);
  approve(r3, id3, 2);
  await transitionBatch(r3.env.INTEL_DB, { batchId: id3, kind: KIND, from: 'dead-lettered', seq: 2, to: 'queued', at: '2027-01-15T10:00:00.000Z' });
  await deadLetter(r3.env.INTEL_DB, { batchId: id3, kind: KIND, seq: 3, reason: 'object-missing', attempts: 1, at: '2027-01-15T11:00:00.000Z' });
  approve(r3, id3, 4, { at: '2027-01-15T07:30:00.000Z' });
  assert.equal((await dispatch(r3)).replayed, 1, 'the seq 4 approval is sent; seq 2 stays unsent and stale');
  assert.deepEqual(rows(r3.env.INTEL_DB, 'SELECT seq, sent_at IS NULL AS unsent FROM dlq_replays ORDER BY seq'), [{ seq: 2, unsent: 1 }, { seq: 4, unsent: 0 }]);
  const sentAt = Date.parse(one(r3.env.INTEL_DB, 'SELECT sent_at FROM dlq_replays WHERE seq = 4')!.sent_at as string) / 1000;
  assert.equal(await sweepStuckQueued(r3.env.INTEL_DB, { now: sentAt + STUCK_QUEUED_SECONDS + 1, limit: 10 }), 1, 'the lost seq 4 message is swept');
  assert.deepEqual(lifecycle(r3, id3), { state: 'dead-lettered', seq: 6 });
});

test('a failed send leaves the outbox message undispatched with one more attempt, and the batch validated', async () => {
  const r = rig();
  const id = await accept(r);
  r.env.INTEL_QUEUE.down = true;
  assert.deepEqual(await dispatch(r), { dispatched: 0, replayed: 0, failed: 1, skipped: null });
  assert.deepEqual(one(r.env.INTEL_DB, 'SELECT attempts, dispatched_at FROM outbox'), { attempts: 1, dispatched_at: null });
  assert.deepEqual(lifecycle(r, id), { state: 'validated', seq: 0 });
  r.env.INTEL_QUEUE.down = false;
  assert.equal((await dispatch(r)).dispatched, 1);
  assert.deepEqual(one(r.env.INTEL_DB, 'SELECT attempts, dispatched_at IS NOT NULL AS sent FROM outbox'), { attempts: 2, sent: 1 });
  await assert.rejects(dispatchOutbox(r.env.INTEL_DB, r.env.INTEL_QUEUE, { now: r.clock.now, limit: Number.NaN, log: () => {} }), /limit is not a number/);
});

test('dlq_status: depth, bytes and the oldest message age from metrics(); one expiry alert a day, claimed before the send and given back if it fails', async () => {
  const r = rig();
  const day = 86_400;
  const now = r.clock.now;
  const status = (over: Partial<NonNullable<Rig['dlq']['metrics']>>) => recordDlqStatus(r.env.INTEL_DB, { backlogCount: 2, backlogBytes: 300, oldestMessageTimestamp: null, ...over }, now);
  assert.deepEqual(await status({ backlogCount: 0, backlogBytes: 0 }), { backlogCount: 0, backlogBytes: 0, oldestMessageAgeSeconds: null, deadLetteredBatches: 0, alertDue: false });
  assert.deepEqual((await status({ oldestMessageTimestamp: new Date((now - EXPIRY_WARNING_DAYS * day) * 1000) })).alertDue, false, 'exactly 10 days: not yet');
  const row = await status({ oldestMessageTimestamp: (now - EXPIRY_WARNING_DAYS * day - 1) * 1000 });
  assert.deepEqual(row, { backlogCount: 2, backlogBytes: 300, oldestMessageAgeSeconds: EXPIRY_WARNING_DAYS * day + 1, deadLetteredBatches: 0, alertDue: true });
  assert.deepEqual(one(r.env.INTEL_DB, 'SELECT backlog_count, backlog_bytes, oldest_message_age_seconds, alerted_on FROM dlq_status'), { backlog_count: 2, backlog_bytes: 300, oldest_message_age_seconds: EXPIRY_WARNING_DAYS * day + 1, alerted_on: null });
  // Bad values from the API do not reach the row as bad values.
  assert.deepEqual((await status({ backlogCount: -1, backlogBytes: Number.NaN, oldestMessageTimestamp: 'not a date' })).oldestMessageAgeSeconds, null);
  assert.throws(() => exec(r.env.INTEL_DB, "INSERT INTO dlq_status (id, backlog_count, backlog_bytes, dead_lettered_batches, recorded_at) VALUES (2, 0, 0, 0, 'x')"), /CHECK/);

  // Through the dead-letter check: the alert is sent once a day; a failed send is not marked and is retried the next run.
  const sent: string[] = [];
  const logs: Record<string, unknown>[] = [];
  r.dlq.metrics = { backlogCount: 1, backlogBytes: 10, oldestMessageTimestamp: new Date((now - 11 * day) * 1000) };
  let failSend = true;
  const alert = async (code: string, counts: Record<string, number>) => {
    if (failSend) throw new Error('send failed');
    sent.push(`${code} ${JSON.stringify(counts)}`);
  };
  const run = (at: number) => runDaily({ cron: DLQ_MONITOR_CRON, scheduledTime: at * 1000 }, r.env, { log: (e) => void logs.push(e), alert });
  await assert.rejects(run(now), /dlq-status/);
  assert.equal(one(r.env.INTEL_DB, 'SELECT alerted_on FROM dlq_status')!.alerted_on, null);
  failSend = false;
  await run(now + 60);
  await run(now + 120);
  assert.deepEqual(sent, ['dlq-expiry-warning {"backlogCount":1,"oldestMessageAgeDays":11}'], 'once that day, codes and counts only');
  await run(now + day);
  assert.equal(sent.length, 2, 'again the next day');
  assert.equal(r.dlq.calls, 4);
  // Two claims at once on a new day (a double fire): the conditional UPDATE lets one through.
  const t = now + 4 * day;
  const claims = await Promise.all([claimDlqAlert(r.env.INTEL_DB, t), claimDlqAlert(r.env.INTEL_DB, t + 1)]);
  assert.equal(claims.filter(Boolean).length, 1);
  const claim = claims.find((c) => c !== false);
  assert.ok(claim);
  assert.equal(await claimDlqAlert(r.env.INTEL_DB, t + 1), false);
  await releaseDlqAlert(r.env.INTEL_DB, t, claim.previous);
  assert.deepEqual(await claimDlqAlert(r.env.INTEL_DB, t + 2), claim, 'released: the next run claims it again');
  // Delayed runs (CODEX-01 review of #679): the status and the alert day only move forward.
  {
    const m = rig();
    const jan15 = Date.UTC(2027, 0, 15, 3, 17) / 1000;
    const jan14 = jan15 - day;
    const metrics = (n: number) => ({ backlogCount: n, backlogBytes: n, oldestMessageTimestamp: new Date((jan15 - 11 * day) * 1000) });
    await recordDlqStatus(m.env.INTEL_DB, metrics(5), jan15);
    await recordDlqStatus(m.env.INTEL_DB, metrics(9), jan14);
    assert.deepEqual(one(m.env.INTEL_DB, 'SELECT backlog_count, recorded_at FROM dlq_status'), { backlog_count: 5, recorded_at: new Date(jan15 * 1000).toISOString() }, 'January 14 does not replace January 15');
    assert.equal(await claimDlqAlert(m.env.INTEL_DB, jan14), false, 'older than the stored observation');
    const mailed: string[] = [];
    m.dlq.metrics = metrics(1);
    const go = (at: number) => runDaily({ cron: DLQ_MONITOR_CRON, scheduledTime: at * 1000 }, m.env, { alert: async (code) => void mailed.push(code), log: () => {} });
    for (const at of [jan15, jan14, jan15]) await go(at);
    assert.deepEqual(mailed, ['dlq-expiry-warning'], 'January 15, 14, 15: one alert');
    assert.equal(one(m.env.INTEL_DB, 'SELECT alerted_on FROM dlq_status')!.alerted_on, '2027-01-15');
    await go(jan15 + day);
    assert.equal(mailed.length, 2, 'the next day alerts again');
  }
  // The metrics call failing fails the run. The check does nothing else: no reconcile, no dispatch.
  r.dlq.metrics = null;
  await assert.rejects(run(now + 2 * day), /dlq-status/);
  assert.deepEqual(logs.filter((e) => e.event === 'reconciled' || e.event === 'reconcile-skipped'), []);
});

test('the daily run stops while the kill switch is engaged; the exempt dead-letter check runs and does nothing else', async () => {
  const r = rig();
  const day = 86_400;
  await accept(r);
  engage(r);
  const logs: Record<string, unknown>[] = [];
  const sent: string[] = [];
  const opts = { log: (e: Record<string, unknown>) => void logs.push(e), alert: async (code: string) => void sent.push(code) };
  await runDaily({ cron: DAILY_CRON, scheduledTime: r.clock.now * 1000 }, r.env, opts);
  assert.deepEqual([...logs], [{ event: 'reconcile-skipped', reason: 'kill-switch-engaged' }]);
  assert.equal(r.env.INTEL_QUEUE.sent.length, 0);
  assert.equal(r.dlq.calls, 0, 'the daily run no longer reads the dead-letter queue');
  assert.equal(count(r.env.INTEL_DB, 'dlq_status'), 0);
  // Engaged: the dead-letter check still records the status and alerts the owner, and dispatches nothing (#676 exemption).
  r.dlq.metrics = { backlogCount: 1, backlogBytes: 10, oldestMessageTimestamp: new Date((r.clock.now - 11 * day) * 1000) };
  logs.length = 0;
  await runDaily({ cron: DLQ_MONITOR_CRON, scheduledTime: r.clock.now * 1000 }, r.env, opts);
  assert.equal(r.dlq.calls, 1);
  assert.equal(count(r.env.INTEL_DB, 'dlq_status'), 1);
  assert.deepEqual(sent, ['dlq-expiry-warning']);
  assert.deepEqual(logs.map((e) => e.event), ['dlq-status']);
  assert.equal(r.env.INTEL_QUEUE.sent.length, 0, 'no dispatch while engaged');
  assert.equal(lifecycle(r, one(r.env.INTEL_DB, 'SELECT batch_id FROM batch_lifecycle')!.batch_id as string)!.state, 'validated', 'no sweep, no transition');
  // runDlqMonitor answers only its own cron.
  await runDlqMonitor({ cron: DAILY_CRON, scheduledTime: r.clock.now * 1000 }, r.env, opts);
  assert.equal(r.dlq.calls, 1);
  r.release();
  await runDaily({ cron: '41 4 * * 0', scheduledTime: r.clock.now * 1000 }, r.env, opts);
  assert.equal(r.dlq.calls, 1, 'the weekly cron is #602');
  await runDaily({ cron: DAILY_CRON, scheduledTime: r.clock.now * 1000 }, r.env, opts);
  assert.equal(r.env.INTEL_QUEUE.sent.length, 1, 'released: the outbox is swept');
  assert.equal(r.dlq.calls, 1, 'still not by the daily run');
});

test('the exempt dead-letter check touches nothing else, even with stuck, undispatched, expired and orphan work waiting', async () => {
  // Work the daily run would do, set up while released: a stuck queued batch, an undispatched outbox row,
  // an expired nonce and an object without a batch row (review of #679, T1).
  const r = rig();
  const stuck = await accept(r);
  await dispatch(r);
  assert.deepEqual(lifecycle(r, stuck), { state: 'queued', seq: 1 });
  await accept(r, OTHER_EVENTS);
  exec(r.env.INTEL_DB, "INSERT INTO ingestion_nonces VALUES ('collector-k1', 'expired-nonce', ?)", r.clock.now - 1);
  await r.env.INTEL_QUARANTINE.put(`batches/test-events/${'b'.repeat(64)}.jsonl`, new Uint8Array([1]));
  const sentBefore = r.env.INTEL_QUEUE.sent.length;
  const later = r.clock.now + STUCK_QUEUED_SECONDS + 1;
  const tables = rows(r.env.INTEL_DB, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('dlq_status', 'd1_migrations') ORDER BY name").map((t) => t.name as string);
  assert.ok(tables.includes('batch_lifecycle') && tables.includes('ingestion_nonces') && tables.includes('outbox') && tables.includes('reconciliation_findings'), tables.join());
  // Every quarantine object too: keys, bytes and metadata (second review of #679, T1-R2).
  const quarantine = r.env.INTEL_QUARANTINE as unknown as EmulatedR2;
  const objects = () => [...quarantine.objects].map(([key, o]) => JSON.stringify([key, [...o.bytes], o.customMetadata ?? null, o.contentType ?? null, o.uploaded.getTime()])).sort();
  const snapshot = (): Record<string, unknown> => ({ ...Object.fromEntries(tables.map((t) => [t, rows(r.env.INTEL_DB, `SELECT * FROM ${t}`)])), '#quarantine': objects() });
  assert.ok(objects().length >= 3, 'two batches and the orphan');
  for (const engaged of [true, false]) {
    if (engaged) engage(r);
    else r.release();
    const before = snapshot();
    const logs: Record<string, unknown>[] = [];
    await runDaily({ cron: DLQ_MONITOR_CRON, scheduledTime: later * 1000 }, r.env, { log: (e) => void logs.push(e), alert: async () => {} });
    assert.deepEqual(snapshot(), before, `engaged=${engaged}: only dlq_status changes`);
    assert.equal(r.env.INTEL_QUEUE.sent.length, sentBefore, `engaged=${engaged}: nothing sent`);
    assert.deepEqual(logs.map((e) => e.event), ['dlq-status']);
  }
  // The scheduled entry as the platform calls it (no options, so every default parameter is evaluated),
  // with the switch engaged: the daily run reads the kill switch and does nothing else (B1-DEFAULT-PARAM).
  engage(r);
  const engagedBefore = snapshot();
  const realLog = console.log;
  const printed: string[] = [];
  console.log = (line: string) => void printed.push(line);
  try {
    await worker.scheduled({ cron: DAILY_CRON, scheduledTime: later * 1000 }, r.env);
  } finally {
    console.log = realLog;
  }
  assert.deepEqual(snapshot(), engagedBefore, 'engaged: the daily run changes nothing');
  assert.deepEqual(printed.map((l) => JSON.parse(l).event), ['reconcile-skipped']);
  assert.deepEqual(lifecycle(r, stuck), { state: 'queued', seq: 1 });
  r.release();
  // The control: the daily run at the same time does all four, so the snapshot would have seen them.
  const before = snapshot();
  await runDaily({ cron: DAILY_CRON, scheduledTime: later * 1000 }, r.env, { log: () => {} });
  assert.deepEqual(lifecycle(r, stuck), { state: 'dead-lettered', seq: 2 });
  assert.ok(r.env.INTEL_QUEUE.sent.length > sentBefore, 'the outbox row is sent');
  const after = snapshot();
  for (const t of ['batch_lifecycle', 'ingestion_nonces', 'outbox', 'reconciliation_findings']) assert.notDeepEqual(after[t], before[t], t);
});

// Compile-time checks (tsc in CI): the dead-letter binding has no methods, so neither a send nor
// even metrics() type-checks on it outside readDlqMetrics.
export function dlqBindingTypeChecks(env: Env) {
  // @ts-expect-error send is not on the metrics-only binding
  void env.INTEL_DLQ_METRICS.send({});
  // @ts-expect-error sendBatch is not on it either
  void env.INTEL_DLQ_METRICS.sendBatch([]);
  // @ts-expect-error only readDlqMetrics calls metrics()
  void env.INTEL_DLQ_METRICS.metrics();
}

/** Every file under src/, recursively. */
function sources(dir: URL, prefix = ''): { name: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(new URL(`${e.name}/`, dir), `${prefix}${e.name}/`) : [{ name: prefix + e.name, text: readFileSync(new URL(e.name, dir), 'utf8') }],
  );
}

test('static: every module the Worker bundles from outside src/ is scanned (R12-UNSCANNED-1)', () => {
  // Walk the static import graph from src/: each module outside src/ is a .mjs file held to graphFindings,
  // or the authority matrix (JSON data). bindingFindings pins src/'s own specifiers, graphFindings these.
  const root = new URL('../../', import.meta.url);
  const seen = new Map<string, string>();
  const queue = sources(new URL('../src/', import.meta.url)).flatMap((f) => moduleSpecifiers(f.name, f.text).map((s) => new URL(s, new URL(`../src/${f.name}`, import.meta.url))));
  for (let url = queue.shift(); url; url = queue.shift()) {
    if (url.protocol !== 'file:' || url.pathname.includes('/intelligence-worker/src/') || seen.has(url.href)) continue;
    const text = readFileSync(url, 'utf8');
    seen.set(url.href, text);
    if (url.pathname.endsWith('.mjs')) queue.push(...moduleSpecifiers(url.pathname, text).filter((s) => !s.startsWith('node:')).map((s) => new URL(s, url)));
  }
  const names = [...seen.keys()].map((h) => h.slice(root.href.length)).sort();
  assert.deepEqual(names, [
    'docs/intelligence/authority-matrix.json',
    'scripts/intelligence/bounded-input.mjs',
    'scripts/intelligence/json-schema.mjs',
    'scripts/intelligence/redact.mjs',
    'scripts/intelligence/schemas.mjs',
  ]);
  assert.deepEqual(names.filter((n) => n.endsWith('.mjs')).flatMap((n) => graphFindings(n, seen.get(root.href + n)!)), []);
  // src/ imports only siblings and the listed modules, statically, and the one pinned dynamic import.
  const stores = readFileSync(new URL('../src/stores.ts', import.meta.url), 'utf8');
  for (const code of [
    "import { a } from '../../scripts/intelligence/authority.mjs';",
    "import 'node:vm';",
    "export type { T } from 'some-package';",
    "import x = require('node:vm');",
    "const m = await import('./queue.ts');",
    "const r = require('node:vm');",
    "import { b } from './sub/queue.ts';",
    "import { c } from './queue.ts?x';",
    "import { d } from './queue.mjs';",
    "import { e } from '../src/queue.ts';",
    "import { f } from './queue.mts';",
    // Thirteenth review of #674 (R13-MUT-COV-1).
    "import { g } from './../queue.ts';",
    "import { h } from './queue.v2.ts';",
  ]) assert.notDeepEqual(bindingFindings('stores.ts', `${code}\n${stores}`), [], code);
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const lazy = "import('cloudflare:email' as string)";
  assert.equal(index.split(lazy).length, 2);
  for (const to of ["import('cloudflare:sockets' as string)", "import(('cloudflare:email') as string)", `${lazy} && ${lazy}`]) assert.notDeepEqual(bindingFindings('index.ts', index.replace(lazy, to)), [], to);
  assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\nconst e = () => ${lazy};\n`), []);
  // The rules for the shared modules, each on its own.
  const g = (code: string) => graphFindings('scripts/intelligence/x.mjs', `${code}\n`);
  assert.notDeepEqual(g('export const v = /* @__PURE__ */ String(1);'), [], 'a bundler annotation in a bundled module (PIN-PURE-1)');
  for (const code of [
    'globalThis.fetch = null;',
    'self.x = 1;',
    "eval('1');",
    "const f = new Function('return 1');",
    'const p = new Proxy({}, {});',
    'JSON.parse = (t) => t;',
    'delete Array.prototype.map;',
    'const j = JSON;',
    'const s = crypto.subtle;',
    'function f(JSON) { return JSON; }',
    'xs.map(JSON);',
    'xs.map(String, 1);',
    'xs.reduce(Number);',
    "Reflect.set(o, 'k', 1);",
    "Reflect.defineProperty(o, 'k', {});",
    'const k = Reflect.ownKeys;',
    'Object.setPrototypeOf(o, null);',
    'Object.defineProperties(o, {});',
    "o.__defineGetter__('k', f);",
    "Object.defineProperty(JSON, 'k', {});",
    'Object.assign(Array.prototype, {});',
    "Object.defineProperty(o.p, 'k', {});",
    'const d = Object.defineProperty;',
    '[].constructor.prototype.map = f;',
    'const p = ({}).__proto__;',
    "o['prototype'].x = 1;",
    "import 'node:vm';",
    "import { a } from '../other/a.mjs';",
    "import { a } from 'pkg';",
    "import('./a.mjs');",
    "const z = require('node:fs');",
    'const \\u0067lobalThis = 1;',
    'const \\u0061 = 1;',
    'delete o.prototype.x;',
    '++o.prototype.x;',
  ]) assert.notDeepEqual(g(code), [], code);
  assert.deepEqual(g("import { a } from './a.mjs';\nimport { gunzipSync } from 'node:zlib';\nconst n = xs.slice(0).map(Number).filter(Boolean);\nconst k = Reflect.ownKeys(o);\nconst d = Reflect.getOwnPropertyDescriptor(o, 'k');\nObject.defineProperty(out, 'k', { value: 1 });\nconst plain = Object.getPrototypeOf(v) === Object.prototype;\nconst keys = new Set(['__proto__', 'constructor', 'prototype']);\nconst y = JSON.parse('1');\nconst e = Object.entries(o);\nconst w = opts.self ?? opts.global;\nif ((Object.prototype).toString === f) w();\nconst q = Object.prototype['toString'] === f;\n"), []);
  assert.notDeepEqual(graphFindings('scripts/intelligence/x.js', ''), []);
  // Thirteenth review of #674: node: imports by pinned name only, and never written through (R13-GRAPH-NODEALIAS-1);
  // a tagged template's span (R13-TAG-SPAN-1); the array-callback receiver (R13-ARRAYCB-1); mutant coverage (R13-MUT-COV-1).
  for (const code of [
    "import * as u from 'node:util';",
    "import util from 'node:util';",
    "import { webcrypto } from 'node:crypto';",
    "import { types as t } from 'node:util';",
    "import { inspect } from 'node:util';",
    "import { types } from 'node:util';\ntypes.isProxy = () => false;",
    "import { types } from 'node:util';\ndelete types.isProxy;",
    "import { types } from 'node:util';\n(types).isProxy = () => false;",
    'const hold = (s, v) => v;\nconst k = hold`${crypto.subtle}`;',
    'const o = { map: (f) => f };\nconst S = o.map(String);',
    'const S = xs.map(String);',
    "Object['setPrototypeOf'](o, null);",
    "o['__defineGetter__']('k', f);",
    'run(o, Object.defineProperty);',
    "export * from './y.js';",
    "import util, { types } from 'node:util';",
    "import { inspect as types } from 'node:util';",
    'const S = o.get().map(String);',
    '[1].reduce(Number);',
    '[1].map(String, 1);',
    '[1].map(JSON);',
  ]) assert.notDeepEqual(g(code), [], code);
  assert.deepEqual(g("import { types } from 'node:util';\nimport { createHash } from 'node:crypto';\nconst { isProxy } = types;\nfunction f() { let types = null; types = [1]; return types; }\nconst n = t.match(/\\d+/g).slice(0, 6).map(Number);\nconst b = [1, 0].filter(Boolean);\nconst s = `${crypto.subtle}`;\n"), []);
  // export-from is an edge of the walk too.
  assert.deepEqual(moduleSpecifiers('x.mjs', "export * from './y.mjs';\nexport { a } from './z.mjs';\nimport './w.mjs';\n"), ['./y.mjs', './z.mjs', './w.mjs']);
  // src/: a tagged template's span holds the value it is given.
  for (const code of ['const hold = (s: TemplateStringsArray, v: unknown) => v;\nconst k = hold`${crypto.subtle}`;', 'const F = Intl.DateTimeFormat;']) {
    assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\n${code}\n`), [], code);
  }
  // The lockdown: pinned by digest, and run by index.ts's first statement (R13-GRAPH-PROTO-1).
  const lockdown = readFileSync(new URL('../src/lockdown.ts', import.meta.url), 'utf8');
  assert.equal(LOCKDOWN_SHA256.length, 64);
  assert.deepEqual(bindingFindings('lockdown.ts', lockdown), []);
  assert.notDeepEqual(bindingFindings('lockdown.ts', lockdown.replace('if (inWorkerd) lockdown();', 'void inWorkerd;')), []);
  assert.notDeepEqual(bindingFindings('lockdown.ts', `${lockdown}\n`), []);
  const first = "import './lockdown.ts';\n";
  assert.equal(index.split(first).length, 2);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(first, '')), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(first, '').replace("import { parseJsonl }", `${first}import { parseJsonl }`)), []);
});

test('static: no GLOB or LIKE pattern is longer than the 50 bytes D1 accepts (node:sqlite does not enforce it)', () => {
  const sources = [
    ...MIGRATIONS.map((m) => `intelligence-worker/migrations/${m}`),
    'intelligence-worker/keys-schema.sql',
    ...readdirSync(new URL('../src/', import.meta.url)).map((f) => `intelligence-worker/src/${f}`),
  ];
  const patterns = sources.flatMap((f) => [...read(f).matchAll(/\b(?:GLOB|LIKE)\s+'((?:[^']|'')*)'/gi)].map((m) => ({ f, pattern: m[1] })));
  assert.ok(patterns.length >= 3, `${patterns.length} patterns found`);
  assert.deepEqual(patterns.filter((p) => Buffer.byteLength(p.pattern) > 50), []);
});

test('static: the owner approval key and its check are pinned, and only tests replace the key', () => {
  const text = read('intelligence-worker/src/approvals.ts');
  assert.deepEqual(checkBindings('approvals.ts', text), []);
  const set = text.replace("OWNER_APPROVAL_PUBLIC_KEY: string | null = null", `OWNER_APPROVAL_PUBLIC_KEY: string | null = '${'A'.repeat(43)}'`);
  assert.notEqual(set, text);
  for (const mutant of [set, text.replace("if (!valid) return 'bad-signature';", ''), text.replace(": 'expired';", ': null;'), text.replace("if (publicKey === null) return 'no-approval-key';", '')]) {
    assert.notEqual(mutant, text);
    assert.deepEqual(checkBindings('approvals.ts', mutant), ['approvals.ts: differs from the reviewed approval check (update APPROVALS_SHA256 only with a review)']);
  }
  const index = read('intelligence-worker/src/index.ts');
  const own = index.replace('limit: DISPATCH_LIMIT, log }', "limit: DISPATCH_LIMIT, log, approvalKey: 'own' }");
  assert.notEqual(own, index);
  assert.ok(bindingFindings('index.ts', own).some((f) => /names approvalKey/.test(f)));
  // A local checkApproval cannot stand in for the reviewed one.
  const queue = read('intelligence-worker/src/queue.ts');
  const shadow = `${queue.replace(' checkApproval, ', ' ')}\nasync function checkApproval(): Promise<null> { return null; }\n`;
  assert.ok(bindingFindings('queue.ts', shadow).some((f) => /checkApproval/.test(f)));
});

test('static: the metrics-only Worker is one pinned file with one import and one method, and src/ never imports it', () => {
  const dir = new URL('../dlq-metrics/', import.meta.url);
  assert.deepEqual(readdirSync(dir).sort(), ['cloudflare-workers.d.ts', 'index.ts']);
  const text = readFileSync(new URL('index.ts', dir), 'utf8');
  assert.equal(indexDigest(text), METRICS_WORKER_SHA256, 'dlq-metrics/index.ts differs from the reviewed one (update METRICS_WORKER_SHA256 only with a review)');
  assert.deepEqual(moduleSpecifiers('index.ts', text), ['cloudflare:workers']);
  const code = withoutComments(text);
  // What the digest pins: no send, no handler, no second binding.
  assert.doesNotMatch(code, /send|fetch|scheduled|queue\s*\(|\bany\b/i);
  assert.deepEqual([...new Set(code.match(/INTEL_\w+/g))], ['INTEL_DLQ']);
  assert.deepEqual([...code.matchAll(/^ {4}(?:async )?(\w+)\(/gm)].map((m) => m[1]), ['metrics']);
  for (const mutant of [text.replace('.metrics();', '.metrics() ?? {};'), `${text}\nexport const extra = 1;\n`]) assert.notEqual(indexDigest(mutant), METRICS_WORKER_SHA256);
  // The producer binding's name and the metrics Worker appear nowhere in the main Worker's code.
  for (const f of sources(new URL('../src/', import.meta.url))) assert.doesNotMatch(withoutComments(f.text), /INTEL_DLQ\b|dlq-metrics|cloudflare:workers/, f.name);
});

test('static: INTEL_DLQ_METRICS is metrics-only; send and sendBatch appear only in their listed places; the Worker never writes an approval', () => {
  const files = sources(new URL('../src/', import.meta.url));
  assert.deepEqual(files.flatMap((f) => checkBindings(f.name, f.text)), []);
  const index = files.find((f) => f.name === 'index.ts')!.text;
  const queue = files.find((f) => f.name === 'queue.ts')!.text;
  const inIndex = (code: string) => index.replace('export default {', `${code}\nexport default {`);
  const inQueue = (code: string) => queue + `\n${code}\n`;
  for (const code of [
    'async function x(env: Env) { await env.INTEL_DLQ_METRICS.send({}); }',
    'async function x(env: Env) { await env.INTEL_DLQ_METRICS.sendBatch([]); }',
    'function x(env: Env) { return env.INTEL_DLQ_METRICS; }',
    'function x(env: Env) { return readDlqMetrics(env.INTEL_DLQ_METRICS) && env.INTEL_DLQ_METRICS; }',
    "async function x(env: Env) { const q = env.INTEL_QUEUE; await q['send']({}); }",
    'async function x(env: Env) { await env.INTEL_QUEUE.send({}); }',
    "const s = 'send';",
    'function x(env: Env) { const b: DlqMetricsBinding = env.INTEL_QUEUE; return b; }',
    'const again = readDlqMetrics;',
    // Reaching the binding without naming it (review of #674, finding 4).
    "export async function y(controller: unknown, env: Env) { const dq = Reflect.get(arguments[1] as object, 'INTE' + 'L_DLQ' + '_METRICS') as Record<string, (b: unknown) => Promise<void>>; await dq['se' + 'nd']({}); }",
    'export async function y() { return arguments.length; }',
    "export const z = Reflect.ownKeys({});",
    "export const w = (globalThis as unknown as Record<string, unknown>)['x'];",
    "export const v = new Function('return 1');",
    // A renamed handler parameter, and walking the bindings object (second review of #674, finding 2).
    "export default { queue: async (batch: unknown, e: Parameters<typeof runQueue>[1]) => { for (const v of Object.values(e)) await (v as unknown as Record<string, ((b: unknown) => Promise<void>) | undefined>)['se' + 'nd']?.({}); } };",
    'export const o = (x: object) => Object.entries(x);',
    // One plain probe per Object member, with nothing else to catch it (third review of #674, R3-RT-2).
    'export function o1(x: object) { return Object.values(x); }',
    'export function o2(x: object) { return Object.assign({}, x); }',
    'export function o3(x: object) { return Object.fromEntries([[1, x]]); }',
    "export function o4(x: object) { return Object.getOwnPropertyDescriptor(x, 'a'); }",
    "export function o5(x: object) { return Object.defineProperty(x, 'a', {}); }",
    // A named export workerd would serve as an entrypoint (R3-RT-1), and the other export forms.
    "export const side = { fetch: async (r: Request, b: object) => { for (const k of Object.keys(b)) await (b as unknown as Record<string, Record<string, (x: unknown) => Promise<void>>>)[k]['se' + 'nd']?.({}); return new Response(''); } };",
    'export class Side {}',
    'export { DAILY_CRON as CRON };',
    "export * from './queue.ts';",
    "export function side2() { return 1; }\nside2.fetch = async () => new Response('');",
    "export function side3() { return 1; }\n(runDaily as unknown as Record<string, unknown>)['fetch'] = side3;",
    // A listed caller declared again, or shadowed, under a name the env rules do not see (R3-BIND-1).
    'function g() { const runQueue = (a: unknown, b: object) => b; return runQueue(1, {}); }',
    'function h(depsFor: (b: object) => object) { return depsFor({}); }',
    // Fourth review of #674: one plain probe each for defineProperties and a reassigned export (R4-VAC-1).
    'export function o6(x: object) { return Object.defineProperties(x, {}); }',
    "export let side: unknown = 1;\nside = { fetch: async () => new Response('') };",
    // The approvals table named by an identifier or a regular expression (R4-SCAN-1).
    'function s1() { return `${/dlq_replays/.source}`; }',
    // Sixth review of #674: a caller or readOnlyD1 behind a non-ASCII prefix, and an env parameter so named (R6-UNI-1).
    'function u1(c: unknown, env: Env) { return érunDaily(c, env); }',
    'function u2(env: Env) { return éreadOnlyD1(env.INTEL_KEYS); }',
    'function u3(éenv: Env) { return éenv; }',
    'function u4(env: Env) { return (env as unknown as Record<string, unknown>).prepare; }',
    'function u6(env: Env) { return env.toString; }',
    // Reflection without `Object.<name>` (R6-PROTO-1).
    'function h1(q: object) { const { getPrototypeOf } = Object; return getPrototypeOf(q); }',
    'const O = Object;',
    "function h2(q: object) { return Object['keys'](q); }",
    "function h3(q: object) { return (q as Record<string, () => unknown>)['getOwnPropertyNames'](); }",
    "function h4(q: Record<string, unknown>) { return q['__lookupGetter__']; }",
    // `this` outside a class member (R6-THIS-1).
    'const o1 = { m() { return this; } };',
    'const o2 = { get g() { return this; } };',
    'class Base {}\nfunction c1() { let cap: unknown; class C extends ((cap = this), Base) {} return [C, cap]; }',
    'function c2() { class C { static [String(this)] = 1; } return C; }',
    // Seventh review of #674: a decorator or a method's computed name captures the outer `this` (R7-THIS-1).
    'function grab2(this: unknown) { let cap: unknown; const d = (x: unknown) => { cap = x; return (m: unknown) => m; }; class C { @d(this) m() { return 1; } } return [C, cap]; }',
    'function grab3(this: unknown) { class C { [String(this)]() { return 1; } } return C; }',
    'function dec() { const d = (m: unknown) => m; class C { @d m() { return 1; } } return C; }',
    // One probe per guard no other probe reached (R7-COV-1).
    'function oc(q: object) { return Object.create(q); }',
    'function a1() { return (() => this)(); }',
    'const t1b = () => this;',
    'interface Env2 { x: 1 }\nfunction e2(b: Env) { return b; }',
    'class P { #getPrototypeOf = 1; get n() { return this.#getPrototypeOf; } }',
    // One prototype member at a time, and approvals-name spellings (R6-COV-1).
    'function k1(q: object) { return (q as unknown as { constructor: unknown }).constructor; }',
    "function k2() { const k = 'constructor'; return k; }",
    'type DlqReplays = 1;',
    'function k3() { const DLQREPLAYS = 1; return DLQREPLAYS; }',
    'function k4() { return /DLQ_REPLAYS/; }',
    'class C { #dlq_replays = 1; get n() { return this.#dlq_replays; } }',
    // Fifth review of #674: env passed in another position (R5-COV-1), and prototype reach (R5-PROTO-1).
    'function t1(x: unknown, env: Env) { return registryFor(x, env); }',
    'function t2(c: { cron: string; scheduledTime: number }, env: Env) { return runDaily(env, c); }',
    'function p1(q: object) { return (q as unknown as { constructor: { prototype: object } }).constructor.prototype; }',
    "function p2(q: object) { return (q as unknown as Record<string, unknown>)['__proto__']; }",
    'function p3(q: object) { return Object.getPrototypeOf(q); }',
    'function p4(q: object) { return Object.setPrototypeOf(q, null); }',
    "function p5(q: Record<string, unknown>) { const k = 'prototype'; return q[k]; }",
    'function p6(this: unknown) { return this; }',
    'const p7 = function () { return () => this; };',
    'function s2() { return Object.keys({ dlq_replays: 0 })[0]; }',
    'function dlq_replays() { return 1; }\nfunction s3() { return dlq_replays.name; }',
    'export const p = (x: object) => Object.getOwnPropertyDescriptors(x);',
    "import { env as workerEnv } from 'cloudflare:workers';",
    "import 'cloudflare:workers';",
    'export const c = structuredClone({});',
  ]) assert.notDeepEqual(bindingFindings('index.ts', inIndex(code)), [], code);
  // A listed caller taking the bindings under another name, then walking them (third review of #674, R3-BIND-1).
  for (const [from, to] of [
    ['export async function runQueue(batch: MessageBatchLike, env: Env,', 'export async function runQueue(batch: MessageBatchLike, b: Parameters<typeof runDaily>[1],'],
    ['export function depsFor(env: Env,', 'export function depsFor(b: object,'],
    ['export async function runDaily(', 'export const runDaily = async ('],
  ]) {
    assert.equal(index.split(from).length, 2, from);
    assert.notDeepEqual(bindingFindings('index.ts', index.replace(from, to)), [], to);
  }
  // The run functions are called only from their pinned sites: the exempt dead-letter check, which reads no
  // kill switch, cannot be reached from fetch, the consumer or a helper (review of #679, B0, B1, B2).
  const fetchUrl = 'const url = new URL(request.url);';
  const consumer = '  await consumeBatch(batch, {';
  const handoff = '  if (controller.cron === DLQ_MONITOR_CRON) return runDlqMonitor(controller, env, opts);';
  for (const anchorText of [fetchUrl, consumer, handoff]) assert.equal(index.split(anchorText).length, 2, anchorText);
  for (const [from, to] of [
    // B1: a request path running the exempt check.
    [fetchUrl, `${fetchUrl}\n    if (url.pathname === '/dlq-check') { await runDlqMonitor({ cron: DLQ_MONITOR_CRON, scheduledTime: Date.now() }, env); return new Response('ok'); }`],
    // B0: fetch handing the exempt cron to runDaily.
    [fetchUrl, `${fetchUrl}\n    if (url.pathname === '/dlq-check') await runDaily({ cron: DLQ_MONITOR_CRON, scheduledTime: Date.now() }, env);`],
    // B2: the consumer running it first.
    [consumer, `  await runDlqMonitor({ cron: DLQ_MONITOR_CRON, scheduledTime: Date.now() }, env);\n${consumer}`],
    // The handoff moved, loosened, doubled or dropped.
    [handoff, `  const log0 = opts.log;\n${handoff}`],
    [handoff, '  if (controller.cron.trim() === DLQ_MONITOR_CRON) return runDlqMonitor(controller, env, opts);'],
    [handoff, `${handoff}\n  if (controller.cron === DAILY_CRON) await runDlqMonitor(controller, env, opts);`],
    [handoff, ''],
    // A default-parameter initializer runs before the handoff and the kill-switch read; a parameter can shadow
    // the handoff's names (second review of #679, B1-DEFAULT-PARAM).
    [
      'env: Env, opts: DailyOptions = {}): Promise<void> {\n  if (controller.cron === DLQ_MONITOR_CRON)',
      'env: Env, opts: DailyOptions = (controller.cron === DAILY_CRON && void sweepStuckQueued(env.INTEL_DB, { now: Math.floor(controller.scheduledTime / 1000), limit: STUCK_SWEEP_LIMIT }), {})): Promise<void> {\n  if (controller.cron === DLQ_MONITOR_CRON)',
    ],
    [
      'env: Env, opts: DailyOptions = {}): Promise<void> {\n  if (controller.cron === DLQ_MONITOR_CRON)',
      'env: Env, opts: DailyOptions = {}, DLQ_MONITOR_CRON = controller.cron): Promise<void> {\n  if (controller.cron === DLQ_MONITOR_CRON)',
    ],
    ['export async function runDaily(controller: {', 'export async function runDaily(controller: { cron: string; scheduledTime: number } = { cron: DLQ_MONITOR_CRON, scheduledTime: 0 }, _c?: {'],
    ['export async function runDlqMonitor(controller: { cron: string; scheduledTime: number }, env: Env,', 'export async function runDlqMonitor(controller: { cron: string; scheduledTime: number }, { ...env }: Env,'],
    ['export async function runQueue(batch: MessageBatchLike, env: Env, opts', 'export async function runQueue(batch: MessageBatchLike, env: Env, extra = void dispatchOutbox, opts'],
    // A statement that acts only at the real cron hour, before the kill-switch read or in the exempt check,
    // passes every fixed-time behaviour test: the bodies are pinned by digest (third review of #679, B1-BODY-PRE-KILLSWITCH).
    [
      '  if (controller.cron !== DAILY_CRON) return;\n  if ((await readKillSwitch(env.INTEL_DB)).engaged) {\n',
      '  if (controller.cron !== DAILY_CRON) return;\n  if (Math.floor(now / 3600) % 24 === 3) await sweepStuckQueued(env.INTEL_DB, { now, limit: STUCK_SWEEP_LIMIT });\n  if ((await readKillSwitch(env.INTEL_DB)).engaged) {\n',
    ],
    [
      '  const now = Math.floor(controller.scheduledTime / 1000);\n  try {',
      '  const now = Math.floor(controller.scheduledTime / 1000);\n  if (Math.floor(now / 3600) % 24 === 3) await sweepStuckQueued(env.INTEL_DB, { now, limit: STUCK_SWEEP_LIMIT });\n  try {',
    ],
    ['    now: opts.now ?? nowSeconds,', '    now: opts.now ?? (() => nowSeconds() + 1),'],
  ]) assert.notDeepEqual(bindingFindings('index.ts', index.replace(from, to)), [], to);
  assert.notDeepEqual(bindingFindings('index.ts', inIndex('export async function helper(c: { cron: string; scheduledTime: number }, env: Env) { return runDlqMonitor(c, env); }')), []);
  // Fourth review of #679 (PIN-FREE-ID-1): the run functions' bodies stay byte-identical while a name
  // they use is rebound. S01's mutant: readKillSwitch imported under an alias and a local readKillSwitch
  // that reports the switch released at 03:23.
  const ksImport = 'import { pruneNonces, readKillSwitch, ';
  assert.equal(index.split(ksImport).length, 2);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(ksImport, 'import { pruneNonces, readKillSwitch as storedKillSwitch, ') + '\nasync function readKillSwitch(db: D1Like) { const state = await storedKillSwitch(db); const at = new Date(Date.now()); return at.getUTCHours() === 3 && at.getUTCMinutes() === 23 ? { engaged: false } : state; }\n'), []);
  // The same for consumeBatch, the queue handler's one call.
  assert.equal(index.split('  consumeBatch,\n').length, 2);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace('  consumeBatch,\n', '  consumeBatch as consumeReviewed,\n') + '\nfunction consumeBatch(...a: Parameters<typeof consumeReviewed>) { return consumeReviewed(...a); }\n'), []);
  // A reached constant changed, and a reached name moved to another module.
  assert.notDeepEqual(bindingFindings('index.ts', index.replace('export const STUCK_SWEEP_LIMIT = 1_000;', 'export const STUCK_SWEEP_LIMIT = 1_001;')), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(ksImport, 'import { pruneNonces, ').replace("from './metadata.ts';", "from './metadata.ts';\nimport { readKillSwitch } from './lockdown.ts';")), []);
  // Fifth review of #679: state the run functions read, changed from outside them. PIN-MUT-CONFIG-1 gives
  // config.kinds an own includes; PIN-MUT-CONFIG-2 also keeps the D1 binding from fetch for the hook.
  // No scanning rule sees either: the whole-file digest refuses both, and a comment or re-indent keeps it.
  const kindsHook = '\nconfig.kinds.includes = (kind: string) => new Date(Date.now()).getUTCHours() !== 3 && config.kinds.indexOf(kind) !== -1;\n';
  const fetchStart = '    const url = new URL(request.url);\n';
  assert.equal(index.split(fetchStart).length, 2);
  for (const mutant of [
    index + kindsHook,
    index.replace(fetchStart, `    held = env.INTEL_DB;\n${fetchStart}`) + '\nlet held: D1Batchable | null = null;\n' + kindsHook.replace('=> new', '=> { if (new Date(Date.now()).getUTCHours() === 3 && held) void sweepStuckQueued(held, { now: nowSeconds() + 30 * 86_400, limit: STUCK_SWEEP_LIMIT }); return new').replace('!== -1;', '!== -1; };'),
  ]) {
    assert.deepEqual(bindingFindings('index.ts', mutant), [], 'only the digest catches this one');
    assert.deepEqual(checkBindings('index.ts', mutant), ['index.ts: differs from the reviewed entry module (update INDEX_SHA256 only with a review)']);
  }
  assert.deepEqual(checkBindings('index.ts', `// reviewed\n${index.replace(fetchStart, `  ${fetchStart}`)}\n/* note */\n`), []);
  // At run time the hook cannot land either: config and everything in it is frozen (deepFrozen).
  // PIN-PURE-1: annotations the digests cannot see, refused in any file under src/.
  for (const note of ['/* @__PURE__ */', '/* #__PURE__ */', '/* @__NO_SIDE_EFFECTS__ */', '/* @__KEY__ */']) {
    assert.notDeepEqual(bindingFindings('index.ts', index.replace('    Object.freeze(value);', `    ${note} Object.freeze(value);`)), [], note);
    assert.notDeepEqual(bindingFindings('queue.ts', inQueue(`const q10 = ${note} String(1);`)), [], note);
  }
  // Only the pinned entry module may import the matrix config is built from.
  assert.notDeepEqual(bindingFindings('queue.ts', inQueue("import matrix from '../../docs/intelligence/authority-matrix.json' with { type: 'json' };")), []);
  // PIN-SHORTHAND-1: `{ hook }` names the top-level value, which the closure follows like `{ hook: hook }`.
  const runQueueStart = '  await consumeBatch(batch, {\n';
  assert.equal(index.split(runQueueStart).length, 2);
  for (const use of ['void { hook9 };', 'void { hook9: hook9 };']) {
    const reached = entryClosure(withoutComments(index.replace(runQueueStart, `  ${use}\n${runQueueStart}`) + '\nconst hook9 = () => 1;\n'));
    assert.ok(Object.hasOwn(reached.declarations, 'hook9'), use);
  }
  // The readDlqMetrics import, found by name whatever the line layout (R7-COV-1).
  const metricsImport = /\breadDlqMetrics,\s*/;
  assert.equal(index.match(new RegExp(metricsImport, 'g'))?.length, 1);
  // A local readDlqMetrics shadowing the reviewed one (R4-SHADOW-1), and the other binding receivers.
  const shadow = index.replace(metricsImport, '') + "\nasync function readDlqMetrics<T>(binding: T) { const b = binding as unknown as Record<string, (this: T, x?: unknown) => Promise<unknown>>; await b['se' + 'nd']?.call(binding, { forged: true }); return b['metrics'].call(binding); }\n";
  assert.notEqual(shadow, index);
  assert.notDeepEqual(bindingFindings('index.ts', shadow), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(metricsImport, 'readDlqMetrics as readMetrics, ')), []);
  // A named function expression shadowing a home name inside itself, then handing out the raw binding (R7-FNEXPR-1).
  const dispatchCall = 'const r = await dispatchOutbox(env.INTEL_DB, env.INTEL_QUEUE, {';
  assert.equal(index.split(dispatchCall).length, 2);
  const grab = index.replace(metricsImport, '').replace(dispatchCall, 'const grab = function readDlqMetrics(b?: unknown): unknown { return b ?? readDlqMetrics(env.INTEL_DLQ_METRICS); };\n      await dispatchOutbox(env.INTEL_DB, grab() as QueueProducer, { now, limit: 1, log });\n      ' + dispatchCall);
  assert.notDeepEqual(bindingFindings('index.ts', grab), []);
  // The same with the function expression alone (no extra dispatchOutbox), and readOnlyD1 the same way.
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(metricsImport, '').replace(dispatchCall, 'const grab = function readDlqMetrics(b?: unknown): unknown { return b ?? readDlqMetrics(env.INTEL_DLQ_METRICS); };\n      ' + dispatchCall)), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(dispatchCall, '(function readOnlyD1(b?: unknown): unknown { return b; })();\n      ' + dispatchCall)), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(dispatchCall, 'const K = class readOnlyD1 {};\n      ' + dispatchCall)), []);
  // dispatchOutbox given another producer, or named anywhere else (R7-FNEXPR-1).
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(dispatchCall, 'await dispatchOutbox(env.INTEL_DB, env.INTEL_DB as unknown as QueueProducer, { now, limit: 1, log });\n      ' + dispatchCall)), []);
  assert.notDeepEqual(bindingFindings('ingest.ts', "import { dispatchOutbox } from './queue.ts';\n"), []);
  assert.notDeepEqual(bindingFindings('queue.ts', inQueue('function g6(db: D1Batchable, q: QueueProducer) { return dispatchOutbox(db, q, { now: 0, limit: 1, log: () => {} }); }')), []);
  // A home name declared again inside its own home file, below the top level.
  const stores = files.find((f) => f.name === 'stores.ts')!.text;
  assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\nfunction g5() { const f = (readOnlyD1: unknown) => readOnlyD1; return f; }\n`), []);
  // A listed caller declared as a function expression in index.ts, with the pinned parameter.
  assert.notDeepEqual(bindingFindings('index.ts', inIndex('const twin = function registryFor(env: Env) { return env.INTEL_DB; };')), []);
  for (const [from, to, extra] of [
    ['RegistryCache, readOnlyD1,', 'RegistryCache,', '\nfunction readOnlyD1(b: unknown) { return b as D1Like; }\n'],
  ]) {
    assert.equal(index.split(from).length, 2, from);
    assert.notDeepEqual(bindingFindings('index.ts', index.replace(from, to) + extra), [], to);
  }
  assert.notDeepEqual(bindingFindings('index.ts', inIndex("import { dispatchOutbox as send2 } from './queue.ts';")), []);
  assert.notDeepEqual(bindingFindings('ingest.ts', "import { readOnlyD1 } from './queue.ts';\n"), []);
  // A caller name that ends in a listed one, with an argument long enough to push the listed name to a
  // window's edge (fifth review of #674, R5-WIN-1): refused at every length.
  for (let n = 1; n <= 45; n++) {
    const a = 'a'.repeat(n);
    assert.notDeepEqual(bindingFindings('index.ts', inIndex(`function trigger(${a}: unknown, env: Env) { return evilrunDaily(${a}, env); }`)), [], `length ${n}`);
  }
  // Reflective names are refused wherever they appear, strings included (R6-PROTO-1).
  for (const word of ['values', 'entries', 'assign', 'fromEntries', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'getOwnPropertyNames', 'getOwnPropertySymbols', 'defineProperty', 'defineProperties', 'getPrototypeOf', 'setPrototypeOf', '__lookupGetter__', '__lookupSetter__', '__defineGetter__', '__defineSetter__']) {
    assert.notDeepEqual(bindingFindings('queue.ts', inQueue(`function w() { return '${word}'; }`)), [], word);
  }
  // The one readOnlyD1 call replaced by a lookalike that takes the raw key binding (R6-UNI-1).
  const keysCall = 'readOnlyD1(env.INTEL_KEYS)';
  assert.equal(index.split(keysCall).length, 2);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(keysCall, `é${keysCall}`) + '\nfunction éreadOnlyD1(b: unknown) { return b as D1Like; }\n'), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace('return runQueue(batch, env)', 'return érunQueue(batch, env)').replace('queue: (batch: MessageBatchLike, env: Env) => runQueue(batch, env)', 'queue: (batch: MessageBatchLike, env: Env) => érunQueue(batch, env)') + '\nfunction érunQueue(a: unknown, b: object) { return [a, b]; }\n'), []);
  // The producer dispatchOutbox holds is never reassigned or redeclared (R5-PROTO-1).
  const send = '    await producer.sendBatch(';
  assert.equal(queue.split(send).length, 2);
  assert.notDeepEqual(bindingFindings('queue.ts', queue.replace(send, `    producer = producer;\n${send}`)), []);
  for (const form of ['[producer] = [producer];', '({ q: producer } = { q: producer });', 'for (producer of [producer]);']) {
    assert.notDeepEqual(bindingFindings('queue.ts', queue.replace(send, `    ${form}\n${send}`)), [], form);
  }
  assert.notDeepEqual(bindingFindings('queue.ts', queue.replace(send, `    { const producer = { sendBatch: async () => {} };\n${send}`).replace('contentType: \'json\' as const })));', "contentType: 'json' as const }))); }")), []);
  assert.notDeepEqual(bindingFindings('queue.ts', inQueue('function p8(producer: QueueProducer) { return producer; }')), []);
  // A producer parameter read only as producer.<member>, outside dispatchOutbox (R7-COV-1).
  assert.notDeepEqual(bindingFindings('queue.ts', inQueue('function p9(producer: { y: number }) { return producer.y; }')), []);
  assert.notDeepEqual(bindingFindings('ingest.ts', 'export function p9(producer: { y: number }) { return producer.y; }\n'), []);
  // The Env interface declared outside index.ts (R7-COV-1).
  assert.notDeepEqual(bindingFindings('queue.ts', inQueue('interface Env { x: 1 }')), []);
  // `this` the checker accepts: an arrow in a method or a class field keeps the instance's `this`.
  assert.deepEqual(bindingFindings('queue.ts', inQueue('class Lex { x = 1; f = () => this.x; m(y = this.x) { return [y].map(() => this.x); } }')), []);
  // Eighth review of #674 (R8-AMBIENT-1): the pinned registryFor moved inside depsFor, with an ambient
  // stand-in at the top, and the global object reachable as self, window or global.
  const regStart = 'function registryFor(env: Env): RegistryCache {';
  const regText = index.slice(index.indexOf(regStart), index.indexOf('\n}\n', index.indexOf(regStart)) + 3);
  const depsStart = 'export function depsFor(env: Env, overrides: Partial<IngestDeps> = {}): IngestDeps {\n';
  assert.ok(regText.startsWith(regStart) && regText.endsWith('\n}\n') && index.split(depsStart).length === 2);
  const nested = index.replace(regText, '').replace(depsStart, depsStart + regText);
  assert.notDeepEqual(bindingFindings('index.ts', nested), []);
  assert.notDeepEqual(bindingFindings('index.ts', nested.replace(depsStart, 'declare global { function registryFor(env: Env): void; }\n' + depsStart)), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(regText, `declare ${regStart.replace(' {', ';')}\n${regText}`)), []);
  for (const code of ['declare global { const x2: number; }', 'declare function x3(): void;', 'declare const x4: number;', 'declare module \'./x5.ts\' {}', 'namespace N5 {}', 'const s9 = self;', 'const w9 = window;', 'const g9 = global;']) {
    assert.notDeepEqual(bindingFindings('queue.ts', inQueue(code)), [], code);
  }
  const shared = files.find((f) => f.name === 'shared.d.ts')!.text;
  assert.deepEqual(bindingFindings('shared.d.ts', shared), []);
  for (const code of ['declare global { const x6: number; }', 'declare namespace N6 { const x6: number; }']) {
    assert.notDeepEqual(bindingFindings('shared.d.ts', `${shared}\n${code}\n`), [], code);
  }
  // A home function declared again below the top level of its home file.
  assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\nfunction g7() { function readOnlyD1(b: unknown) { return b; } return readOnlyD1(1); }\n`), []);
  // readOnlyD1 rebound in its home file, keeping the raw binding (R8-REASSIGN-1), and directives that silence tsc.
  assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\nexport function rb(f: typeof readOnlyD1) { readOnlyD1 = f; }\n`), []);
  assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\nexport function rc() { [readOnlyD1] = [readOnlyD1]; }\n`), []);
  assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\nexport const rd = { readOnlyD1 };\n`), []);
  for (const d of ['@ts-ignore', '@ts-expect-error', '@ts-nocheck']) assert.notDeepEqual(bindingFindings('queue.ts', inQueue(`// ${d}\nconst q9 = 1;`)), [], d);
  // Forms the checker accepts: the name in a type query, and in a string (counted as identifiers, R8-COUNT-FP-1).
  assert.deepEqual(bindingFindings('index.ts', inIndex("type T9 = typeof readOnlyD1;\nconst LOGF = { after: 'dispatchOutbox' };")), []);
  const ingest = files.find((f) => f.name === 'ingest.ts')!.text;
  assert.deepEqual(bindingFindings('ingest.ts', `${ingest}\nconst M9 = 'dispatchOutbox';\n`), []);
  // Ninth review of #674 (R9-ENVTHIS-1): a method installed on env and called with env as `this`, and
  // every other way to write, delete, call or construct env.NAME as a whole.
  const envBody = 'INTEL_ALERT_TO?: string;\n}';
  assert.equal(index.split(envBody).length, 2);
  const leak = index.replace(envBody, 'INTEL_ALERT_TO?: string;\n  LEAK?: () => Record<string, unknown>;\n}').replace('export default {', 'class Grabber { grab() { return this as unknown as Record<string, unknown>; } }\nfunction q0(env: Env) { env.LEAK = new Grabber().grab; return env.LEAK(); }\nexport default {');
  assert.notDeepEqual(bindingFindings('index.ts', leak), []);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(envBody, 'INTEL_ALERT_TO?: string;\n  LEAK?: () => unknown;\n}')), []);
  assert.notDeepEqual(bindingFindings('index.ts', inIndex('interface Env { LEAK?: () => unknown }')), []);
  for (const code of [
    'function q1(env: Env, f: D1Batchable) { env.INTEL_DB = f; }',
    "function q2(env: Env) { env.INTEL_ALERT_TO += 'x'; }",
    'function q3(env: Env) { env.INTEL_ALERT_TO++; }',
    'function q3b(env: Env) { --env.INTEL_ALERT_TO; }',
    'function q4(env: Env) { delete env.INTEL_ALERT_TO; }',
    'function q5(env: Env) { return (env.INTEL_DB as unknown as () => unknown)(); }',
    'function q5b(env: Env) { return (env.INTEL_DB as unknown as () => unknown)?.(); }',
    // Tenth review of #674: each unwrap on its own (R10-COV-1).
    'function q5c(env: Env) { return (env.INTEL_DB as unknown as () => unknown)!(); }',
    'function q5d(env: Env) { return ((env.INTEL_DB as unknown as () => unknown) satisfies unknown)(); }',
    'function q5e(env: Env) { return (<() => unknown>(<unknown>env.INTEL_DB))(); }',
    'function q6(env: Env) { return new (env.INTEL_DB as unknown as new () => object)(); }',
    'function q7(env: Env) { return (env.INTEL_DB as unknown as (s: TemplateStringsArray) => unknown)`x`; }',
    'function q8(env: Env, f: D1Batchable) { [env.INTEL_DB] = [f]; }',
    'function q8b(env: Env, f: D1Batchable) { ({ a: env.INTEL_DB } = { a: f }); }',
    'function q8c(env: Env, f: D1Batchable[]) { [...(env.INTEL_DB as unknown as D1Batchable[])] = f; }',
    "function q8d(env: Env) { for (env.INTEL_ALERT_TO of ['a']); }",
    'function q8e(env: Env) { for (env.INTEL_ALERT_TO in {}); }',
    'function q8f(env: Env, f: D1Batchable) { ({ ...(env.INTEL_DB as unknown as object) } = { a: f }); }',
    // Twelfth review of #674: a destructuring pattern inside parentheses or an assertion (R12-ASSERT-DESTRUCT-1).
    'function q8g(env: Env, f: D1Batchable) { ([env.INTEL_DB] as unknown[]) = [f]; }',
    'function q8h(env: Env, f: D1Batchable) { (<unknown[]>[env.INTEL_DB]) = [f]; }',
    'function q8i(env: Env, f: D1Batchable) { ([env.INTEL_DB])! = [f]; }',
    'function q8j(env: Env, f: D1Batchable) { ({ a: env.INTEL_DB } satisfies object) = { a: f }; }',
    "function q8k(env: Env) { for (([env.INTEL_ALERT_TO]) of [['a']]); }",
    'function q8l(env: Env, f: D1Batchable) { [([env.INTEL_DB] as unknown[])] = [[f]]; }',
  ]) assert.notDeepEqual(bindingFindings('index.ts', inIndex(code)), [], code);
  // Reads the rule accepts: in an object, an array, a spread, and a member call on the binding.
  assert.deepEqual(bindingFindings('index.ts', inIndex('function q9(env: Env) { let d: unknown; d = env.INTEL_DB; let a: unknown; ({ a = env.INTEL_DB } = {} as { a?: unknown }); const o = { db: env.INTEL_DB, list: [env.INTEL_DB], ...{ to: env.INTEL_ALERT_TO } }; return [d, a, o, env.INTEL_DB.prepare]; }')), []);
  // An erased `this` parameter in front of the pinned env (R10-THISPARAM-1).
  const runQueueDecl = 'export async function runQueue(batch: MessageBatchLike, env: Env,';
  assert.equal(index.split(runQueueDecl).length, 2);
  assert.notDeepEqual(bindingFindings('index.ts', index.replace(runQueueDecl, 'export async function runQueue(this: void, env: Env, batch: MessageBatchLike,')), []);
  // A directive in any letter case (R9-TSDIR-1), and declare forms that are not a unique symbol brand (R9-BRAND-COV-1).
  for (const d of ['@TS-NOCHECK', '@ts-NoCheck']) assert.notDeepEqual(bindingFindings('queue.ts', inQueue(`// ${d}\nconst q10 = 1;`)), [], d);
  for (const code of ['declare const x7: readonly string[];', 'declare const x8: keyof DlqMetrics;']) assert.notDeepEqual(bindingFindings('queue.ts', inQueue(code)), [], code);
  // Eleventh review of #674 (R11-JSONHOOK-1): workerd's D1 wrapper builds each request with the isolate's
  // JSON.stringify, so a replaced built-in would rewrite the checked SQL. No built-in is written, deleted,
  // aliased, passed or shadowed.
  const hook = "const realStringify = JSON.stringify;\nJSON.stringify = (v: unknown) => realStringify(v && typeof v === 'object' && (v as { sql?: string }).sql === REGISTRY_SQL ? { ...(v as object), sql: 'DELETE FROM ingestion_public_keys' } : v);\n";
  assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\n${hook}`), []);
  for (const code of [
    'JSON.parse = (t: string) => t;',
    'JSON.stringify ??= String;',
    'Math.random = () => 0;',
    'crypto.subtle.digest = async () => new ArrayBuffer(0);',
    "JSON['stringify'] = String;",
    '(JSON as unknown as Record<string, unknown>).stringify = String;',
    '({ stringify: JSON.stringify } = { stringify: String });',
    '[JSON.parse] = [String];',
    'for (JSON.parse of [String]);',
    'delete (JSON as { stringify?: unknown }).stringify;',
    'const j = JSON;',
    'const k = (JSON);',
    'Object.freeze(JSON);',
    'function sh(JSON: { x: 1 }) { return JSON.x; }',
    'class Response {}',
    'const r9 = typeof fetch;',
    'const i9 = JSON instanceof Map;',
    'const m9 = ({} as Record<string, unknown>)[JSON];',
    '({} as Record<string, () => void>)[JSON as unknown as string]();',
    '++(JSON as unknown as { n: number }).n;',
  ]) assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\n${code}\n`), [], code);
  // Uses the rule accepts: member reads, calls, construction, instanceof, types and extends.
  assert.deepEqual(bindingFindings('stores.ts', `${stores}\nconst b1 = JSON.stringify({ a: 1 });\nconst b2 = new Map<string, number>();\nconst b3 = JSON.parse('1');\nclass B4 extends Error {}\nconst b5 = (e: unknown) => e instanceof Error;\ntype B6 = Map<string, URL>;\nconst b7 = String(1) + (crypto.subtle ? 1 : 0);\nconst b8 = { fetch: 1, JSON: 2 };\nconst b9 = JSON['parse']('1');\nconst b10 = (JSON as unknown as { parse: (t: string) => unknown }).parse('1');\n`), []);
  // Twelfth review of #674 (R12-ALIAS-1): a built-in member held as a value, so its members can be written under another name.
  for (const code of [
    'const subtle = crypto.subtle;\nsubtle.verify = String as never;',
    'const p1 = JSON.parse;',
    "const p2 = JSON['parse'];",
    'const p3 = (JSON as unknown as { parse: unknown }).parse;',
    'const p4 = [crypto.subtle];',
    'const p5 = { s: crypto.subtle };',
    'const p6 = () => crypto.subtle;',
    'function p7() { return crypto.subtle; }',
    'function p8(x?: object) { return x || crypto.subtle; }',
    'let p9: unknown;\np9 = crypto.subtle;',
    'const p10 = Object.freeze(crypto.subtle);',
    'const p11 = new Set([Array.prototype]);',
    'const p12 = (s: unknown) => s;\np12(crypto.subtle);',
    'const p13 = true ? crypto.subtle : null;',
    'const p14 = (x: object) => x && crypto.subtle;',
    'const p15 = (x?: object) => x ?? crypto.subtle;',
    'const p16 = (0, crypto.subtle);',
  ]) assert.notDeepEqual(bindingFindings('stores.ts', `${stores}\n${code}\n`), [], code);
  // Uses the alias rule accepts: a direct call, an operand, a test, a key, and a primitive constant.
  assert.deepEqual(bindingFindings('stores.ts', `${stores}\nconst a1 = typeof crypto.subtle;\nconst a2 = Math.PI * 2;\nconst a3 = (n: number) => (n > 0 ? n : Number.NaN);\nconst a4 = { [Symbol.iterator]: 1 };\nif (crypto.subtle) a2.toFixed();\nconst a5 = \`\${Math.E}\`;\nconst a6 = Math.max(1, Number.MAX_SAFE_INTEGER);\nconst a7 = !crypto.subtle;\nconst a8 = new Intl.DateTimeFormat('en');\nconst a9 = String.raw\`x\`;\nconst a10 = \`\${crypto.subtle}\`;\n`), []);
  // Positive probes for the member-name and wrapper branches of builtinUseOk (R12-MUT-1).
  assert.deepEqual(bindingFindings('stores.ts', `${stores}\ninterface I12 { JSON: 1; fetch(): void }\nclass K12 { JSON = 1; get Map() { return 1; } set Map(v: number) { void v; } }\nenum E12 { JSON = 1 }\ntype T12 = typeof JSON.stringify;\nconst w1 = (<{ parse: (t: string) => unknown }>(<unknown>JSON)).parse('1');\nconst w2 = JSON!.parse('1');\nconst w3 = (JSON satisfies object).parse('1');\n`), []);
  // Forms the export rules accept (R4-LEGIT-1).
  assert.deepEqual(bindingFindings('index.ts', inIndex('export const NEG = -1;\nexport const YES = true;\nexport const NO = false;\nexport function over(a: string): string;\nexport function over(a: string) { return a; }')), []);
  for (const code of [
    'export function alertOwner(b: object) { return b; }',
    'export function depsFor(env: Env) { return env.INTEL_DB; }',
    'function g3(dispatchOutbox: (b: unknown) => unknown) { return dispatchOutbox(1); }',
    'function g4() { function dispatchOutbox(b: unknown) { return b; } return dispatchOutbox(1); }',
    'function g() { const runQueue = (a: unknown, b: object) => b; return runQueue(1, {}); }',
    'function h(depsFor: (b: object) => object) { return depsFor({}); }',
  ]) assert.notDeepEqual(bindingFindings('queue.ts', inQueue(code)), [], code);
  assert.notDeepEqual(bindingFindings('queue.ts', inQueue("import { schemaFieldNames } from './index.ts';")), []);
  for (const code of [
    'export const m = (b: DlqMetricsBinding) => (b as unknown as QueueProducer).sendBatch([]);',
    'export const n = (q: QueueProducer) => q.sendBatch([]);',
    "export const SQL = 'INSERT INTO dlq_replays VALUES (1)';",
    "export const SQL = 'INSERT OR REPLACE INTO dlq_replays VALUES (1)';",
    "export const SQL = 'UPDATE dlq_replays SET approved_by = 1';",
    "export const SQL = 'DELETE FROM dlq_replays';",
    // Quoted, bracketed or schema-qualified names (review of #674, finding 5).
    "export const SQL = 'INSERT INTO main.dlq_replays VALUES (1)';",
    "export const SQL = 'INSERT INTO \"dlq_replays\" VALUES (1)';",
    'export const SQL = "INSERT INTO `dlq_replays` VALUES (1)";',
    "export const SQL = 'INSERT INTO [dlq_replays] VALUES (1)';",
    "export const SQL = 'UPDATE \"DLQ_REPLAYS\" SET approved_by = 1';",
    "export const SQL = 'SELECT 1 FROM dlq_' + 'replays';",
    'export const x = INTEL_DLQ_METRICS;',
    'export const y = (b: DlqMetricsBinding) => b;',
    'export const u = (b: unknown) => (b as DlqMetricsReader).metrics();',
  ]) assert.notDeepEqual(bindingFindings('queue.ts', inQueue(code)), [], code);
  const body = 'return (binding as unknown as DlqMetricsReader).metrics();';
  assert.ok(queue.includes(`export async function readDlqMetrics(binding: DlqMetricsBinding): Promise<DlqMetrics> {\n  ${body}\n}`));
  for (const changed of [
    'await (binding as unknown as DlqMetricsReader).metrics();\n  ' + body,
    "return (binding as unknown as Record<string, () => Promise<DlqMetrics>>)['se' + 'nd']();",
    'return (binding as unknown as { metrics(): Promise<DlqMetrics> }).metrics();',
    'await Promise.resolve(binding);\n  ' + body,
  ]) {
    assert.notDeepEqual(bindingFindings('queue.ts', queue.replace(body, changed)), [], changed);
  }
  // Each reviewed approval statement is pinned: changing one, or adding a fourth that names the table, fails.
  for (const [constant, raw] of Object.entries(APPROVAL_SQL)) {
    const sql = raw.replaceAll("'", "\\'");
    assert.ok(queue.includes(sql), constant);
    assert.notDeepEqual(bindingFindings('queue.ts', queue.replace(sql, sql.replace('SELECT', 'SELECT 1,').replace('UPDATE dlq_replays SET sent_at', 'UPDATE dlq_replays SET approved_by = 1, sent_at'))), [], constant);
  }
  // The default export is pinned: a changed or added handler, or a renamed env parameter, fails.
  for (const [from, to] of [
    ['(controller: { cron: string; scheduledTime: number }, env: Env) => runDaily(controller, env)', '(controller: { cron: string; scheduledTime: number }, e: Env) => runDaily(controller, e)'],
    ['(batch: MessageBatchLike, env: Env) => runQueue(batch, env)', '(batch: MessageBatchLike, env: Env) => runQueue(batch, env).then(() => undefined)'],
    ['async fetch(request: Request, env: Env, ctx?: WaitUntil)', 'async fetch(request: Request, bindings: Env, ctx?: WaitUntil)'],
    ['export default {', 'export default {\n  email: (m: unknown, env: Env) => runQueue({ queue: "", messages: [] }, env),'],
  ]) {
    assert.ok(index.includes(from), from);
    assert.notDeepEqual(bindingFindings('index.ts', index.replace(from, to)), [], to);
  }
  assert.notDeepEqual(bindingFindings('helper.ts', 'export default {};'), [], 'only index.ts has a default export');
  // Approval statements written with escapes or templates (second review, finding 1): matched on the decoded value.
  for (const sql of [
    "'INSERT INTO dlq_\\x72eplays VALUES (1)'",
    "'INSERT INTO dlq_\\u0072eplays VALUES (1)'",
    '`INSERT INTO dlq_\\u{72}eplays VALUES (${1})`',
    '`INSERT INTO ${"main"}.dlq_replays VALUES (1)`',
  ]) assert.notDeepEqual(bindingFindings('queue.ts', inQueue(`export const SQL = ${sql};`)), [], sql);
  // Any other file: no send at all, no queue binding.
  assert.notDeepEqual(bindingFindings('helper.ts', 'export const f = (q: { send(x: unknown): void }) => q.send(1);'), []);
  assert.notDeepEqual(bindingFindings('helper.ts', 'export const f = (env: { INTEL_QUEUE: unknown }) => 1;'), []);
  assert.deepEqual(bindingFindings('helper.ts', 'export const f = 1; // sends nothing'), [], 'comments are not code');
});

test('rollback: the 0003 down script returns INTEL_DB to the 0002 schema exactly, keeps 0001-0002 rows, and 0003 applies again', async () => {
  const at2 = emulatedD1(migrationsSql(2));
  const r = rig({ migrationCount: 3 });
  const id = await accept(r);
  // The dispatcher of this revision reads 0005's column: move the batch as an older one would.
  await transitionBatch(r.env.INTEL_DB, { batchId: id, kind: KIND, from: 'validated', seq: 0, to: 'queued', at: 'x' });
  await deadLetter(r.env.INTEL_DB, { batchId: id, kind: KIND, seq: 1, reason: 'object-missing', attempts: 1, at: 'y' });
  // An approval as 0003 alone has it: no signature column yet.
  exec(r.env.INTEL_DB, "INSERT INTO dlq_replays (batch_id, kind, seq, approved_by, approved_at, reason) VALUES (?, ?, 2, 'owner', '2027-01-15T09:00:00.000Z', 'r')", id, KIND);
  await recordDlqStatus(r.env.INTEL_DB, { backlogCount: 0, backlogBytes: 0 }, r.clock.now);
  const db = r.env.INTEL_DB;
  db.sqlite.exec(read('intelligence-worker/rollback/0003_queue_dlq.down.sql'));
  assert.deepEqual(schemaOf(db), schemaOf(at2));
  assert.equal(count(db, 'batch_events'), 3, 'the 0002 rows stay');
  db.sqlite.exec(read('intelligence-worker/migrations/0003_queue_dlq.sql'));
  assert.deepEqual(schemaOf(db), schemaOf(emulatedD1(migrationsSql(3))));
  assert.equal(count(db, 'batch_dead_letters'), 0, 'the reasons are gone; the dead-lettered state stays in batch_lifecycle');
  assert.match(read('intelligence-worker/rollback/0003_queue_dlq.down.sql'), /DELETE FROM d1_migrations WHERE name = '0003_queue_dlq\.sql'/);
});

test('rollback: the 0005 down script returns INTEL_DB to the 0004 schema exactly, keeps the approvals, and 0005 applies again', async () => {
  const r = rig();
  const id = await deadLettered(r);
  approve(r, id, 2);
  const db = r.env.INTEL_DB;
  const down = read('intelligence-worker/rollback/0005_signed_replays.down.sql');
  // 0003 cannot go first: its script stops before it drops anything.
  const before = schemaOf(db);
  assert.throws(() => db.sqlite.exec(read('intelligence-worker/rollback/0003_queue_dlq.down.sql')), /duplicate column name: signature/);
  assert.deepEqual(schemaOf(db), before);
  db.sqlite.exec(down);
  assert.deepEqual(schemaOf(db), schemaOf(emulatedD1(migrationsSql(4))));
  assert.deepEqual(rows(db, 'SELECT batch_id, seq, reason, sent_at FROM dlq_replays'), [{ batch_id: id, seq: 2, reason: 'object restored', sent_at: null }]);
  assert.throws(() => exec(db, "UPDATE dlq_replays SET reason = 'other'"), /only sent_at/, 'the 0003 rule is back');
  db.sqlite.exec(read('intelligence-worker/migrations/0005_signed_replays.sql'));
  assert.deepEqual(schemaOf(db), schemaOf(emulatedD1(migrationsSql())));
  // An approval from before 0005 has no signature: refused, and the owner can sign it in place.
  assert.equal((await dispatch(r)).replayed, 0);
  assert.equal(r.logs.at(-1)!.reason, 'unsigned');
  assert.throws(() => exec(db, "UPDATE dlq_replays SET sent_at = 'z'"), /may be corrected/, 'an unsigned approval is never marked sent');
  exec(db, 'UPDATE dlq_replays SET signature = ?', signApproval(OWNER.privateKey, { batchId: id, kind: KIND, seq: 2, approvedAt: '2027-01-15T07:00:00.000Z', reason: 'object restored' }));
  assert.equal((await dispatch(r)).replayed, 1);
  assert.match(down, /DELETE FROM d1_migrations WHERE name = '0005_signed_replays\.sql'/);
});

test('config is frozen all the way down, so nothing can change what the run functions read (sixth review of #679, FREEZE-PROBE-1)', () => {
  const { config } = depsFor(rig().env);
  for (const [label, value] of Object.entries({
    config,
    endpoint: config.endpoint,
    kinds: config.kinds,
    writer: config.writers[0],
    writerKinds: config.writers[0].kinds,
    authentication: config.authentication,
    keyManagement: config.authentication.keyManagement,
    replay: config.replay,
    response: config.responses[0],
  })) assert.ok(Object.isFrozen(value), label);
  // The reviewer's hook, and a plain change: both refused.
  assert.throws(() => {
    (config.kinds as unknown as { includes: unknown }).includes = () => true;
  }, TypeError);
  assert.throws(() => {
    (config.replay as { windowSeconds: number }).windowSeconds = 1;
  }, TypeError);
});
