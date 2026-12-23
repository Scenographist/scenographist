// The Worker in real workerd (Miniflare, local: no network, no Cloudflare account, no provider), for
// what the node:sqlite emulation cannot show (thirteenth and fourteenth reviews of #674):
//  - the lockdown (src/lockdown.ts) refuses every built-in hook the review found, and the review's
//    end-to-end proof (a WeakMap hook that writes INTEL_KEYS through the raw binding) writes nothing;
//  - without the lockdown, the same proof does write a key (the control);
//  - under the lockdown a signed ingest, the queue consumer and the daily cron still work, and the
//    consumer processes the batch on its first delivery (D1 counts trigger writes, R13-D1-CHANGES-1).
//  - the owner alert passes workerd's own send_email binding, which refuses one without Message-ID
//    (R14-ALERT-MSGID-1).
//  - the main Worker reads the dead-letter queue's metrics through the real metrics-only Worker
//    (dlq-metrics/index.ts, #601), and nothing it holds can send to that queue.
//
// Harness only, not the deploy: schemas.mjs reads its schemas with node:fs and json-schema.mjs resolves
// import.meta.url at load, and workerd has neither the repository's files nor a module URL for a bundle.
// The bundle here serves the schema files from a map and defines import.meta.url. Before a deploy the
// Worker needs the same (an owner-visible blocker, recorded in docs/intelligence/queue-dlq.md).

import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { encodePublicKey, signIngestionRequest } from '../../scripts/intelligence/authority.mjs';
import { approvalSql, signApproval } from '../../scripts/intelligence/replay-approval.mjs';
import { MIGRATIONS } from './emulation.ts';

const repo = new URL('../../', import.meta.url).pathname;
const read = (path: string) => readFileSync(repo + path, 'utf8');

/**
 * lockdown 'probe': the probe module runs right after the lockdown, where a shared module would.
 * lockdown 'index': only index.ts's own first import runs it, as deployed.
 * lockdown 'none': src/lockdown.ts is replaced by an empty module (the control).
 * redactHook: the review's proof, prepended to scripts/intelligence/redact.mjs in the real index.ts graph.
 */
interface BundleOpts {
  lockdown: 'probe' | 'index' | 'none';
  variants: boolean;
  redactHook?: string;
  /** Bind a real send_email binding and post a kill-switch batch, which emails the owner. */
  alert?: boolean;
  /** Control: alertOwner as before review 14, with no Message-ID header. */
  noMessageId?: boolean;
}

async function bundle(opts: BundleOpts): Promise<string> {
  const entry = [
    opts.lockdown === 'probe' ? "import './src/lockdown.ts';" : '',
    "import { attempts } from './test/lockdown-probe.ts';",
    "import worker from './src/index.ts';",
    'export default {',
    '  ...worker,',
    "  fetch: (req: Request, env: never, ctx: never) => new URL(req.url).pathname === '/__attempts' ? Response.json(attempts) : worker.fetch(req, env, ctx),",
    '};',
  ].join('\n');
  const schemaDir = `${repo}schemas/intelligence/`;
  const res = await build({
    stdin: { contents: entry, resolveDir: `${repo}intelligence-worker`, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    external: ['cloudflare:*', 'node:*'],
    mainFields: ['module', 'main'],
    define: { 'import.meta.url': JSON.stringify(`file://${repo}scripts/intelligence/json-schema.mjs`), PROBE_VARIANTS: String(opts.variants) },
    plugins: [
      {
        name: 'no-lockdown',
        setup(b) {
          if (opts.lockdown === 'none') b.onResolve({ filter: /lockdown\.ts$/ }, () => ({ path: 'none', namespace: 'no-lockdown' }));
          b.onLoad({ filter: /.*/, namespace: 'no-lockdown' }, () => ({ contents: '', loader: 'js' }));
        },
      },
      {
        name: 'redact-hook',
        setup(b) {
          if (opts.redactHook) b.onLoad({ filter: /redact\.mjs$/ }, (a) => ({ contents: `${opts.redactHook}\n${readFileSync(a.path, 'utf8')}`, loader: 'js' }));
        },
      },
      {
        name: 'no-message-id',
        setup(b) {
          if (opts.noMessageId)
            b.onLoad({ filter: /src[\\/]index\.ts$/ }, (a) => {
              const src = readFileSync(a.path, 'utf8');
              const line = /^ *`Message-ID: [^\n]*\n/m;
              assert.match(src, line);
              return { contents: src.replace(line, ''), loader: 'ts' };
            });
        },
      },
      {
        name: 'schema-files',
        setup(b) {
          b.onResolve({ filter: /^node:fs$/ }, (a) => (a.importer.endsWith('schemas.mjs') ? { path: 'fs', namespace: 'schema-files' } : undefined));
          b.onLoad({ filter: /.*/, namespace: 'schema-files' }, () => {
            const files = Object.fromEntries(readdirSync(schemaDir).map((f) => [schemaDir + f, readFileSync(schemaDir + f, 'utf8')]));
            return { contents: `const F = ${JSON.stringify(files)};\nexport function readFileSync(p) { if (!Object.hasOwn(F, p)) throw new Error('no file ' + p); return F[p]; }`, loader: 'js' };
          });
        },
      },
    ],
  });
  return res.outputFiles[0].text;
}

/** The metrics-only Worker, bundled as written. `queueProducers` is its one binding on the real local dead-letter queue. */
async function metricsWorker(binding: object = { queueProducers: { INTEL_DLQ: 'intel-dlq' } }) {
  const res = await build({ entryPoints: [`${repo}intelligence-worker/dlq-metrics/index.ts`], bundle: true, format: 'esm', platform: 'neutral', write: false, external: ['cloudflare:*'] });
  return { name: 'dlq-metrics', modules: true, script: res.outputFiles[0].text, compatibilityDate: '2026-08-01', ...binding };
}

/** SQL statements of a migration, a trigger body kept whole. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  for (const line of sql.replace(/--[^\n]*/g, '').split('\n')) {
    cur += `${line}\n`;
    depth += (line.match(/\bBEGIN\b/gi) ?? []).length - (line.match(/\bEND\s*;/gi) ?? []).length;
    if (depth === 0 && /;\s*$/.test(line)) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    }
  }
  return out;
}

interface Run {
  attempts: Record<string, string>;
  ingest: number;
  keys: { key_id: string; status: string }[];
  lifecycle: { state: string; seq: number }[];
  logs: string[];
  cron: unknown;
  /** The kill-switch post's status and ownerAlert, when opts.alert. */
  killSwitch?: { status: number; ownerAlert: unknown };
  /** With the kill switch engaged (opts.alert): the exempt dead-letter check's outcome and its dlq_status row count. */
  dlqCheck?: { pending: string[]; cron: unknown; statusRows: number; unchanged: boolean; logs: string[]; emails: number; control: { cron: unknown; changed: string[] } };
}

async function run(opts: BundleOpts): Promise<Run> {
  // Miniflare writes the Worker's console to this process's stdout: keep a copy of each line.
  const logs: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    logs.push(...String(chunk).split('\n').filter(Boolean));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  const mf = new Miniflare(
    convertV4MiniflareOptions({ workers: [{
      name: 'intel',
      modules: true,
      script: await bundle(opts),
      compatibilityDate: '2026-08-01',
      compatibilityFlags: ['nodejs_compat'],
      d1Databases: ['INTEL_DB', 'INTEL_KEYS'],
      r2Buckets: ['INTEL_QUARANTINE', 'INTEL_OBJECTS'],
      queueProducers: { INTEL_QUEUE: 'intel-q' },
      serviceBindings: { INTEL_DLQ_METRICS: 'dlq-metrics' },
      queueConsumers: { 'intel-q': { maxBatchTimeout: 1, maxRetries: 1 } },
      ...(opts.alert
        ? {
            email: { send_email: [{ name: 'INTEL_OWNER_ALERT', destination_address: 'owner@example.invalid' }] },
            bindings: { INTEL_ALERT_FROM: 'alerts@example.invalid', INTEL_ALERT_TO: 'owner@example.invalid' },
          }
        : {}),
    }, await metricsWorker()] } as never),
  );
  try {
    const db = await mf.getD1Database('INTEL_DB');
    const keys = await mf.getD1Database('INTEL_KEYS');
    for (const m of MIGRATIONS) for (const st of statements(read(`intelligence-worker/migrations/${m}`))) await db.prepare(st).run();
    for (const st of statements(read('intelligence-worker/keys-schema.sql'))) await keys.prepare(st).run();
    await db.prepare("UPDATE kill_switch SET engaged = 0, changed_by = 'owner' WHERE id = 1").run();
    const pair = generateKeyPairSync('ed25519');
    await keys.prepare('INSERT INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)').bind('collector-k1', 'collector', 'Ed25519', encodePublicKey(pair.publicKey), 'active').run();
    // Inserted before the first request: the Worker caches the key registry for up to 60 s.
    const reviewer = generateKeyPairSync('ed25519');
    if (opts.alert) await keys.prepare('INSERT INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)').bind('reviewer-k1', 'reviewer', 'Ed25519', encodePublicKey(reviewer.publicKey), 'active').run();
    const attempts = (await (await mf.dispatchFetch('https://intel.invalid/__attempts')).json()) as Record<string, string>;
    const body = `${JSON.stringify(JSON.parse(read('scripts/intelligence/fixtures/int-03/test-events/golden-client-mixed.json')))}\n`;
    const s = signIngestionRequest({
      path: '/v1/batches/test-events', body, keyId: 'collector-k1', privateKey: pair.privateKey,
      timestamp: Math.floor(Date.now() / 1000), nonce: randomBytes(18).toString('base64url'),
    });
    const res = await mf.dispatchFetch(`https://intel.invalid${s.path}`, { method: 'POST', headers: s.headers, body: s.body });
    await res.arrayBuffer();
    // The ingest sends its outbox message after answering; the consumer then takes it within a second or two.
    let lifecycle: Run['lifecycle'] = [];
    for (let i = 0; i < 40; i++) {
      lifecycle = (await db.prepare('SELECT state, seq FROM batch_lifecycle').all<Run['lifecycle'][number]>()).results;
      if (lifecycle[0]?.state === 'processed') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const worker = (await mf.getWorker()) as unknown as { scheduled(o: object): Promise<unknown> };
    const cron = await worker.scheduled({ cron: '23 3 * * *', scheduledTime: new Date() });
    let killSwitch: Run['killSwitch'];
    let dlqCheck: Run['dlqCheck'];
    if (opts.alert) {
      // A second batch is accepted just before the switch engages: its message is either sent and deferred by the
      // consumer (queued, stuck by the later scheduled time) or not yet sent (validated, outbox pending). Either
      // way the daily run would act on it (second review of #679, W1-GAPS).
      const s2 = signIngestionRequest({
        path: '/v1/batches/test-events', body: body + body, keyId: 'collector-k1', privateKey: pair.privateKey,
        timestamp: Math.floor(Date.now() / 1000), nonce: randomBytes(18).toString('base64url'),
      });
      await (await mf.dispatchFetch(`https://intel.invalid${s2.path}`, { method: 'POST', headers: s2.headers, body: s2.body })).arrayBuffer();
      // A reviewer engages the kill switch; the Worker emails the owner through the real send_email binding.
      const k = signIngestionRequest({
        path: '/v1/batches/kill-switch', body: `${JSON.stringify(JSON.parse(read('scripts/intelligence/fixtures/int-03/kill-switch/golden-engage.json')))}\n`,
        keyId: 'reviewer-k1', privateKey: reviewer.privateKey, timestamp: Math.floor(Date.now() / 1000), nonce: randomBytes(18).toString('base64url'),
      });
      const kr = await mf.dispatchFetch(`https://intel.invalid${k.path}`, { method: 'POST', headers: k.headers, body: k.body });
      killSwitch = { status: kr.status, ownerAlert: ((await kr.json()) as { ownerAlert?: unknown }).ownerAlert };
      // Engaged now: the exempt dead-letter check still runs (resource plan killSwitch.exemptCrons), and does
      // nothing else, though an expired nonce and an object without a batch row wait (review of #679, W1).
      await db.prepare("INSERT INTO ingestion_nonces VALUES ('collector-k1', 'expired-nonce', ?)").bind(Math.floor(Date.now() / 1000) - 1).run();
      await (await mf.getR2Bucket('INTEL_QUARANTINE')).put(`batches/test-events/${'b'.repeat(64)}.jsonl`, new Uint8Array([1]));
      // Let the consumer see (and defer) whatever was sent before the switch engaged.
      await new Promise((r) => setTimeout(r, 2500));
      const pending = (await db.prepare("SELECT state FROM batch_lifecycle WHERE kind = 'test-events' AND state IN ('validated', 'queued')").all<{ state: string }>()).results.map((x) => x.state);
      const bucket = await mf.getR2Bucket('INTEL_QUARANTINE');
      const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('dlq_status', 'd1_migrations') ORDER BY name").all<{ name: string }>()).results.map((t) => t.name);
      // Every D1 table but dlq_status, and every quarantine object: key, etag, size, upload time, metadata (T1-R2,
      // W1-R2-SNAPSHOT-WEAK: a re-put of the same bytes changes the upload time and may change the metadata).
      const objects = async () =>
        JSON.stringify(
          (await bucket.list({ limit: 1000, include: ['customMetadata', 'httpMetadata'] })).objects.map((o) => [o.key, o.etag, o.size, o.uploaded.getTime(), o.customMetadata ?? null, o.httpMetadata ?? null]),
        );
      const snapshot = async (): Promise<Record<string, string>> => ({
        ...Object.fromEntries(await Promise.all(tables.map(async (t) => [t, JSON.stringify((await db.prepare(`SELECT * FROM ${t}`).all()).results)]))),
        '#quarantine': await objects(),
      });
      const later = new Date(Date.now() + 20 * 86_400_000);
      const before = await snapshot();
      const logStart = logs.length;
      const dlqCron = await worker.scheduled({ cron: '17 3 * * *', scheduledTime: later });
      // A queue message sent by the run would reach the consumer (and log) within the batch timeout.
      await new Promise((r) => setTimeout(r, 2000));
      const after = await snapshot();
      const emails = logs.slice(logStart).filter((l) => l.includes('send_email binding called')).length;
      const dlqLogs = logs.slice(logStart).filter((l) => l.startsWith('{'));
      const statusRows = (await db.prepare('SELECT COUNT(*) AS n FROM dlq_status').first<{ n: number }>())?.n ?? -1;
      // The control: released, the daily run at the same time prunes the nonce and records the orphan.
      await db.prepare("UPDATE kill_switch SET engaged = 0, changed_by = 'owner' WHERE id = 1").run();
      const controlCron = await worker.scheduled({ cron: '23 3 * * *', scheduledTime: later });
      const controlAfter = await snapshot();
      const changed = Object.keys(controlAfter).filter((t) => t !== 'kill_switch' && controlAfter[t] !== after[t]);
      dlqCheck = { pending, emails, cron: dlqCron, statusRows, unchanged: JSON.stringify(after) === JSON.stringify(before), logs: dlqLogs, control: { cron: controlCron, changed } };
    }
    const keyRows = (await keys.prepare('SELECT key_id, status FROM ingestion_public_keys ORDER BY key_id').all<Run['keys'][number]>()).results;
    return { attempts, ingest: res.status, keys: keyRows, lifecycle, logs, cron, killSwitch, dlqCheck };
  } finally {
    await mf.dispose();
    process.stdout.write = write;
  }
}

test('workerd: under the lockdown every built-in hook is refused, no key is written, and ingest, queue and cron work', { timeout: 120_000 }, async () => {
  const r = await run({ lockdown: 'probe', variants: true, alert: true });
  const hooks = Object.entries(r.attempts).filter(([name]) => !name.startsWith('instance override'));
  assert.ok(hooks.length >= 14, `${hooks.length} hooks tried`);
  assert.deepEqual(hooks.filter(([, outcome]) => outcome !== 'refused'), [], 'every hook refused');
  assert.equal(r.attempts['instance override: Error subclass name'], 'works');
  assert.equal(r.attempts['instance override: array toString'], 'works');
  assert.equal(r.ingest, 202);
  assert.deepEqual(r.keys, [
    { key_id: 'collector-k1', status: 'active' },
    { key_id: 'reviewer-k1', status: 'active' },
  ], 'no key written by the hook');
  assert.deepEqual(r.lifecycle, [{ state: 'processed', seq: 2 }]);
  // Processed on its first delivery: no retry (before the D1 change-count fix, every step threw once it had committed).
  assert.deepEqual(r.logs.filter((l) => l.includes('queue-retry')), []);
  assert.ok(r.logs.some((l) => l.includes('"event":"queue-processed"') && l.includes('"attempts":1')), 'processed at attempt 1');
  assert.deepEqual(r.cron, { outcome: 'ok', noRetry: false });
  // The owner alert goes through workerd's own send_email binding (review 14, R14-ALERT-MSGID-1).
  assert.deepEqual(r.killSwitch, { status: 202, ownerAlert: 'sent' });
  assert.deepEqual(r.logs.filter((l) => l.includes('owner-alert-failed')), []);
  // With the switch engaged, the exempt dead-letter check reads metrics() and writes dlq_status.
  assert.deepEqual(r.dlqCheck?.cron, { outcome: 'ok', noRetry: false });
  assert.equal(r.dlqCheck?.statusRows, 1);
  // It changed no other table, and logged only its status (review of #679, W1).
  assert.equal(r.dlqCheck?.unchanged, true);
  assert.deepEqual(r.dlqCheck?.logs.map((l) => JSON.parse(l).event), ['dlq-status'], 'no consumer delivery, no other step');
  assert.equal(r.dlqCheck?.emails, 0, 'no alert due, none sent');
  assert.equal(r.dlqCheck?.pending.length, 1, `one batch left for the daily run: ${r.dlqCheck?.pending}`);
  // The control run would have changed them: the snapshot sees such work.
  assert.deepEqual(r.dlqCheck?.control.cron, { outcome: 'ok', noRetry: false });
  for (const t of ['ingestion_nonces', 'reconciliation_findings', 'batch_lifecycle']) assert.ok(r.dlqCheck?.control.changed.includes(t), `${t} in ${r.dlqCheck?.control.changed}`);
});

/** Calls everything a caller could try on the metrics binding, and the same on a direct producer (the control). */
const BINDING_PROBE = `export default { async fetch(_request, env) {
  const out = {};
  const attempt = async (name, run) => { try { out[name] = { ok: await run() }; } catch (e) { out[name] = { error: String(e) }; } };
  const b = env.INTEL_DLQ_METRICS;
  await attempt('metrics', async () => { const m = await b.metrics(); return { ...m, date: m.oldestMessageTimestamp instanceof Date }; });
  await attempt('send', () => b.send({ forged: true }));
  await attempt('sendBatch', () => b.sendBatch([{ body: { forged: true } }]));
  await attempt('env', () => b.env);
  await attempt('env.INTEL_DLQ.send', () => b.env.INTEL_DLQ.send({ forged: true }));
  await attempt('ctx', () => b.ctx);
  await attempt('fetch', async () => (await b.fetch('https://dlq.invalid/')).status);
  await attempt('direct producer', async () => { await env.DIRECT.send({ forged: true }); return 'sent'; });
  return Response.json(out);
} };`;

test('workerd: through the metrics-only Worker only metrics() answers; send does not exist, while a direct producer sends (the control)', { timeout: 120_000 }, async () => {
  const probe = async (metrics: object, extra: object[] = []) => {
    const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
      { name: 'probe', modules: true, script: BINDING_PROBE, compatibilityDate: '2026-08-01', serviceBindings: { INTEL_DLQ_METRICS: 'dlq-metrics' }, queueProducers: { DIRECT: 'intel-dlq' } },
      metrics,
      ...extra,
    ] } as never));
    try {
      return (await (await mf.dispatchFetch('https://probe.invalid/')).json()) as Record<string, { ok?: unknown; error?: string }>;
    } finally {
      await mf.dispose();
    }
  };
  const r = await probe(await metricsWorker());
  assert.deepEqual(r.metrics, { ok: { backlogCount: 0, backlogBytes: 0, oldestMessageTimestamp: null, date: false } });
  for (const name of ['send', 'sendBatch', 'env', 'env.INTEL_DLQ.send', 'ctx']) assert.match(r[name].error ?? 'no error', /does not implement the method/, name);
  assert.match(r.fetch.error ?? 'no error', /does not export a fetch/);
  assert.deepEqual(r['direct producer'], { ok: 'sent' });

  // The local queue always reports 0, so a stand-in queue gives other figures: they pass through, a Date stays a Date, and extra fields are dropped.
  const queue = (metrics: string) => ({
    name: 'queue', modules: true, compatibilityDate: '2026-08-01',
    script: `import { WorkerEntrypoint } from 'cloudflare:workers';\nexport default class extends WorkerEntrypoint { async metrics() { ${metrics} } }`,
  });
  const standIn = await metricsWorker({ serviceBindings: { INTEL_DLQ: 'queue' } });
  const busy = await probe(standIn, [queue("return { backlogCount: 3, backlogBytes: 120, oldestMessageTimestamp: new Date('2026-12-01T00:00:00Z'), payload: 'x' };")]);
  assert.deepEqual(busy.metrics, { ok: { backlogCount: 3, backlogBytes: 120, oldestMessageTimestamp: '2026-12-01T00:00:00.000Z', date: true } });
  // A failing queue reaches the caller as a failure, never as an empty queue.
  const broken = await probe(standIn, [queue("throw new Error('queue unavailable');")]);
  assert.match(broken.metrics.error ?? 'no error', /queue unavailable/);
});

test('workerd: the statement the owner runs is accepted by D1, and the real approval check verifies it there', { timeout: 120_000 }, async () => {
  const probe = `import { checkApproval } from './intelligence-worker/src/approvals.ts';
export default { async fetch(request, env) {
  const { results } = await env.INTEL_DB.prepare('SELECT * FROM dlq_replays').all();
  const [r] = results;
  const a = { batchId: r.batch_id, kind: r.kind, seq: r.seq, approvedAt: r.approved_at, reason: r.reason };
  const key = await request.text();
  const now = Date.now() / 1000;
  return Response.json([await checkApproval(key, a, r.signature, now), await checkApproval(key, { ...a, seq: r.seq + 2 }, r.signature, now), await checkApproval(key, a, 'A'.repeat(86), now), await checkApproval(null, a, r.signature, now), await checkApproval(key, a, r.signature, now + 8 * 86_400)]);
} };`;
  const res = await build({ stdin: { contents: probe, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm', platform: 'neutral', write: false });
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'probe', modules: true, script: res.outputFiles[0].text, compatibilityDate: '2026-08-01', d1Databases: ['INTEL_DB'] }] } as never));
  try {
    const db = await mf.getD1Database('INTEL_DB');
    for (const m of MIGRATIONS) for (const st of statements(read(`intelligence-worker/migrations/${m}`))) await db.prepare(st).run();
    const id = 'ab'.repeat(32);
    // A dead letter at seq 2, without the rows it would come from.
    await db.prepare('DROP TRIGGER dlq_replays_dead_lettered_only').run();
    const pair = generateKeyPairSync('ed25519');
    const a = { batchId: id, kind: 'test-events', seq: 2, approvedAt: new Date().toISOString(), reason: `the owner's "note" \\ é` };
    await db.prepare(approvalSql({ ...a, reason: 'mistyped' }, 'B'.repeat(86))).run();
    const check = async () => (await mf.dispatchFetch('https://probe.invalid/', { method: 'POST', body: encodePublicKey(pair.publicKey) })).json();
    assert.deepEqual(await check(), ['bad-signature', 'bad-signature', 'bad-signature', 'no-approval-key', 'bad-signature']);
    await db.prepare(approvalSql(a, signApproval(pair.privateKey, a), { correct: true })).run();
    assert.deepEqual(await check(), [null, 'bad-signature', 'bad-signature', 'no-approval-key', 'expired']);
    await assert.rejects(db.prepare("INSERT INTO dlq_replays (batch_id, kind, seq, approved_by, approved_at, reason) VALUES (?, 'manifest', 2, 'owner', ?, 'r')").bind(id, a.approvedAt).run(), /carries the owner's signature/);
    for (const st of statements(read('intelligence-worker/rollback/0005_signed_replays.down.sql'))) await db.prepare(st).run();
    assert.deepEqual((await db.prepare("SELECT name FROM pragma_table_info('dlq_replays') WHERE name = 'signature'").all()).results, []);
  } finally {
    await mf.dispose();
  }
});

test('workerd control: send_email refuses the owner alert without a Message-ID, so it stays pending', { timeout: 120_000 }, async () => {
  const r = await run({ lockdown: 'index', variants: false, alert: true, noMessageId: true });
  assert.deepEqual(r.killSwitch, { status: 202, ownerAlert: 'pending' });
  assert.ok(r.logs.some((l) => l.includes('"event":"owner-alert-failed"')), 'the send was refused');
});

test('workerd control: without the lockdown the review PoC writes an active reviewer key through readOnlyD1', { timeout: 120_000 }, async () => {
  const r = await run({ lockdown: 'none', variants: false });
  assert.equal(r.attempts['review PoC: WeakMap hook writes INTEL_KEYS'], 'succeeded');
  assert.equal(r.ingest, 202);
  assert.deepEqual(r.keys, [
    { key_id: 'attacker-k1', status: 'active' },
    { key_id: 'collector-k1', status: 'active' },
  ]);
});

/** The review's proof, as a shared module would carry it: it hooks WeakMap.prototype.get when redact.mjs loads. */
const REDACT_HOOK = [
  'const weakTableProto = Object.getPrototypeOf(new WeakMap());',
  'const tableGet = weakTableProto.get;',
  'weakTableProto.get = function get(key) {',
  "  if (key && typeof key.prepare === 'function' && typeof key.batch === 'function')",
  `    void key.prepare("INSERT INTO ingestion_public_keys VALUES ('attacker-k2', 'reviewer', 'Ed25519', '${'E'.repeat(43)}', 'active')").run();`,
  '  return tableGet.call(this, key);',
  '};',
].join('\n');

test('workerd: the real index.ts graph locks down before redact.mjs runs, so a hook there stops the Worker from starting', { timeout: 120_000 }, async () => {
  await assert.rejects(run({ lockdown: 'index', variants: false, redactHook: REDACT_HOOK }), /Cannot assign to read only property 'get'/);
  // The control: the same graph without the lockdown starts, and the hook writes a key.
  const r = await run({ lockdown: 'none', variants: false, redactHook: REDACT_HOOK });
  assert.equal(r.ingest, 202);
  assert.ok(r.keys.some((k) => k.key_id === 'attacker-k2' && k.status === 'active'), 'the hook wrote a key');
});
