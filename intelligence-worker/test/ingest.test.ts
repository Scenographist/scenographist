// End-to-end tests of POST /v1/batches/<kind> on emulated bindings
// (SCENO-INT-19, #599). Keys are generated at run time; nothing reaches a
// network, a Cloudflare account or a production binding.

import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { encodePublicKey, signIngestionRequest } from '../../scripts/intelligence/authority.mjs';
import worker, { alertOwner, depsFor, type Env } from '../src/index.ts';
import { handleIngest, safePointer, type IngestDeps } from '../src/ingest.ts';
import { readOnlyD1, ReadOnlyViolation, REGISTRY_SQL } from '../src/stores.ts';
import { emulatedDatabases, emulatedR2, read, type EmulatedD1, type EmulatedR2 } from './emulation.ts';

const ORIGIN = 'https://intel.invalid';
const golden = (path: string) => JSON.stringify(JSON.parse(read(`scripts/intelligence/fixtures/int-03/${path}`))) + '\n';
const TEST_EVENTS = golden('test-events/golden-client-mixed.json');
// A second, different body (its digest differs), for posts that must not count as a repeat of TEST_EVENTS.
const OTHER_EVENTS = TEST_EVENTS + TEST_EVENTS;
const KILL_SWITCH = golden('kill-switch/golden-engage.json');

type Pair = { publicKey: KeyObject; privateKey: KeyObject };

interface Rig {
  env: Env & { INTEL_DB: EmulatedD1; INTEL_KEYS: EmulatedD1; INTEL_QUARANTINE: EmulatedR2 };
  pairs: Record<string, Pair>;
  logs: Record<string, unknown>[];
  alerts: string[];
  clock: { now: number };
  deps: IngestDeps;
  post: (opts: { key: string; kind: string; body: string | Uint8Array; nonce?: string; timestamp?: number; path?: string; mutate?: (r: { headers: Record<string, string> }) => void }) => Promise<Response>;
  request: (opts: Parameters<Rig['post']>[0]) => Request;
  release: () => void;
  engaged: () => boolean;
}

/** Fresh databases, a collector and a reviewer key, the owner's rows written directly (as in the D1 console). */
function rig({ released = true } = {}): Rig {
  const { db, keys } = emulatedDatabases();
  const pairs: Record<string, Pair> = {};
  for (const [keyId, identity] of [['collector-k1', 'collector'], ['reviewer-k1', 'reviewer'], ['collector-k0', 'collector']]) {
    pairs[keyId] = generateKeyPairSync('ed25519');
    keys.sqlite
      .prepare('INSERT INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)')
      .run(keyId, identity, 'Ed25519', encodePublicKey(pairs[keyId].publicKey), keyId === 'collector-k0' ? 'revoked' : 'active');
  }
  pairs.stranger = generateKeyPairSync('ed25519');
  keys.statements.length = 0;
  const env = { INTEL_DB: db, INTEL_KEYS: keys, INTEL_QUARANTINE: emulatedR2() };
  const logs: Record<string, unknown>[] = [];
  const alerts: string[] = [];
  const clock = { now: 1_800_000_000 };
  const deps = depsFor(env, { now: () => clock.now, log: (e) => logs.push(e), alertOwner: async (code) => void alerts.push(code) });
  const r: Rig = {
    env, pairs, logs, alerts, clock, deps,
    request: ({ key, kind, body, nonce, timestamp, path, mutate }) => {
      const signed = signIngestionRequest({
        path: path ?? `/v1/batches/${kind}`, body, keyId: key, privateKey: pairs[key].privateKey,
        timestamp: timestamp ?? clock.now, nonce: nonce ?? randomBytes(18).toString('base64url'),
      });
      mutate?.(signed);
      return new Request(ORIGIN + signed.path, { method: 'POST', headers: signed.headers, body: signed.body });
    },
    post: (opts) => handleIngest(r.request(opts), deps),
    release: () => void db.sqlite.prepare("UPDATE kill_switch SET engaged = 0, changed_by = 'owner' WHERE id = 1").run(),
    engaged: () => (db.sqlite.prepare('SELECT engaged FROM kill_switch WHERE id = 1').get() as { engaged: number }).engaged === 1,
  };
  if (released) r.release();
  return r;
}

const body = async (res: Response) => (await res.json()) as Record<string, any>;
const count = (db: EmulatedD1, table: string) => (db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

test('a valid collector batch is verified, quarantined, validated and recorded once', async () => {
  const r = rig();
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  const b = await body(res);
  assert.equal(res.status, 202, JSON.stringify(b));
  assert.deepEqual({ ...b, batchId: undefined }, { contract: 'sceno.intelligence.ingestion/v1', batchId: undefined, kind: 'test-events', state: 'validated', records: 1, duplicate: false });
  assert.match(b.batchId, /^[0-9a-f]{64}$/);
  const obj = r.env.INTEL_QUARANTINE.objects.get(`batches/test-events/${b.batchId}.jsonl`);
  assert.ok(obj, 'the bytes are in quarantine');
  assert.equal(new TextDecoder().decode(obj.bytes), TEST_EVENTS);
  assert.equal(obj.contentType, 'application/octet-stream');
  assert.deepEqual(Object.keys(obj.customMetadata ?? {}).sort(), ['contract', 'identity', 'keyId', 'kind', 'receivedAt']);
  const row = r.env.INTEL_DB.sqlite.prepare('SELECT * FROM ingestion_batches').get() as Record<string, unknown>;
  assert.equal(row.state, 'validated');
  assert.equal(row.identity, 'collector');
  assert.equal(row.problems, '[]');
  assert.equal(count(r.env.INTEL_DB, 'ingestion_nonces'), 1);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('the same body again, with a new nonce, is idempotent: same batch id, one object, one row', async () => {
  const r = rig();
  const first = await body(await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS }));
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  const again = await body(res);
  assert.equal(res.status, 200);
  assert.equal(again.batchId, first.batchId);
  assert.equal(again.duplicate, true);
  assert.equal(r.env.INTEL_QUARANTINE.objects.size, 1);
  assert.equal(count(r.env.INTEL_DB, 'ingestion_batches'), 1);
  assert.equal(count(r.env.INTEL_DB, 'ingestion_nonces'), 2);
});

test('a replayed request is refused, and of two concurrent copies exactly one is accepted', async () => {
  const r = rig();
  const nonce = randomBytes(18).toString('base64url');
  const a = r.request({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, nonce });
  const b = r.request({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, nonce });
  const statuses = (await Promise.all([handleIngest(a, r.deps), handleIngest(b, r.deps)])).map((x) => x.status).sort();
  assert.deepEqual(statuses, [202, 409]);
  const replay = await handleIngest(r.request({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, nonce }), r.deps);
  assert.equal(replay.status, 409);
  assert.equal((await body(replay)).error, 'replayed-nonce');
  assert.equal(count(r.env.INTEL_DB, 'ingestion_batches'), 1);
});

test('authentication failures answer one generic 401; the log keeps the reason', async () => {
  const r = rig();
  const cases: [string, Parameters<Rig['post']>[0]][] = [
    ['unknown-key', { key: 'stranger', kind: 'test-events', body: TEST_EVENTS, mutate: (x) => void (x.headers['x-sceno-key-id'] = 'collector-k9') }],
    ['revoked-key', { key: 'collector-k0', kind: 'test-events', body: TEST_EVENTS }],
    ['expired', { key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, timestamp: r.clock.now - 301 }],
    ['future-dated', { key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, timestamp: r.clock.now + 31 }],
    ['bad-signature', { key: 'stranger', kind: 'test-events', body: TEST_EVENTS, mutate: (x) => void (x.headers['x-sceno-key-id'] = 'collector-k1') }],
    ['body-digest-mismatch', { key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, mutate: (x) => void (x.headers['x-sceno-content-sha256'] = '0'.repeat(64)) }],
  ];
  const bodies = new Set<string>();
  for (const [reason, opts] of cases) {
    r.logs.length = 0;
    const res = await r.post(opts);
    assert.equal(res.status, 401, reason);
    bodies.add(await res.text());
    assert.ok(r.logs.some((l) => l.reason === reason), `${reason} is logged`);
  }
  assert.equal(bodies.size, 1, 'every authentication failure has the same body');
  assert.deepEqual(JSON.parse([...bodies][0]), { contract: 'sceno.intelligence.ingestion/v1', error: 'unauthorized' });
  assert.equal(r.env.INTEL_QUARANTINE.objects.size, 0, 'nothing written');
  assert.equal(count(r.env.INTEL_DB, 'ingestion_nonces'), 0, 'no nonce consumed');
});

test('scope, method, path and size refusals', async () => {
  const r = rig();
  const scope = await r.post({ key: 'collector-k1', kind: 'admission', body: TEST_EVENTS });
  assert.deepEqual([scope.status, (await body(scope)).error], [403, 'wrong-scope']);
  const killByCollector = await r.post({ key: 'collector-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.deepEqual([killByCollector.status, (await body(killByCollector)).error], [403, 'wrong-scope']);
  const query = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, path: '/v1/batches/test-events?kind=admission' });
  assert.deepEqual([query.status, (await body(query)).error], [404, 'unknown-path']);
  const unknownKind = await r.post({ key: 'collector-k1', kind: 'secrets', body: TEST_EVENTS });
  assert.equal(unknownKind.status, 404);
  const get = await handleIngest(new Request(`${ORIGIN}/v1/batches/test-events`), r.deps);
  assert.equal(get.status, 405);
  const big = 'x'.repeat(r.deps.config.maxBodyBytes + 1);
  const sized = await r.post({ key: 'collector-k1', kind: 'test-events', body: big });
  assert.deepEqual([sized.status, (await body(sized)).error], [413, 'body-too-large']);
  // A declared Content-Length over the limit is refused before any byte is read.
  let touched = false;
  // highWaterMark 0: the stream is not pulled until someone reads it.
  const declaredStream = new ReadableStream<Uint8Array>({ pull: (c) => { touched = true; c.error(new Error('the body was read')); } }, { highWaterMark: 0 });
  const declaredRequest = new Request(`${ORIGIN}/v1/batches/test-events`, { method: 'POST', body: declaredStream, headers: { 'content-length': String(r.deps.config.maxBodyBytes + 1) }, duplex: 'half' } as RequestInit);
  assert.equal(declaredRequest.headers.get('content-length'), String(r.deps.config.maxBodyBytes + 1), 'the header is really set');
  const declared = await handleIngest(declaredRequest, r.deps);
  assert.deepEqual([declared.status, (await body(declared)).error, touched], [413, 'body-too-large', false]);
  for (const value of ['12abc', '-1', '1e3', '9'.repeat(16)]) {
    const bad = await handleIngest(new Request(`${ORIGIN}/v1/batches/test-events`, { method: 'POST', body: declaredStream, headers: { 'content-length': value }, duplex: 'half' } as RequestInit), r.deps);
    assert.deepEqual([bad.status, (await body(bad)).error], [400, 'malformed-request'], value);
  }
  // Method and path are answered before size, as in the reference verifier.
  const bigPut = await handleIngest(new Request(`${ORIGIN}/v1/batches/test-events`, { method: 'PUT', body: big }), r.deps);
  assert.equal(bigPut.status, 405);
  const bigUnknown = await handleIngest(new Request(`${ORIGIN}/v1/batches/secrets`, { method: 'POST', body: big }), r.deps);
  assert.equal(bigUnknown.status, 404);
  // No Content-Length: the stream is cut off at the limit, not buffered whole.
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled += 65536;
      if (pulled > 64 * 1024 * 1024) return c.close();
      c.enqueue(new Uint8Array(65536));
    },
  });
  const streamed = await handleIngest(new Request(`${ORIGIN}/v1/batches/test-events`, { method: 'POST', body: stream, duplex: 'half' } as RequestInit), r.deps);
  assert.equal(streamed.status, 413);
  assert.ok(pulled <= r.deps.config.maxBodyBytes + 2 * 65536, `read ${pulled} bytes`);
  const missing = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS, mutate: (x) => void delete x.headers['x-sceno-nonce'] });
  assert.equal(missing.status, 400);
  assert.equal(count(r.env.INTEL_DB, 'ingestion_nonces'), 0);
});

test('an invalid batch is quarantined and recorded as rejected; problems carry codes, never input text', async () => {
  const r = rig();
  const bad = JSON.stringify({ ...JSON.parse(TEST_EVENTS), unexpected: 'field-value-xyz' }) + '\n';
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: bad });
  const b = await body(res);
  assert.equal(res.status, 422);
  assert.equal(b.error, 'invalid-batch');
  assert.ok(b.problems.some((p: { code: string }) => p.code === 'UNKNOWN_FIELD'), JSON.stringify(b.problems));
  assert.ok(!JSON.stringify(b).includes('field-value-xyz'));
  assert.ok(!JSON.stringify(b).includes('unexpected'), 'an invented key name is not echoed in a path');
  assert.ok(r.env.INTEL_QUARANTINE.objects.has(`batches/test-events/${b.batchId}.jsonl`));
  assert.equal((r.env.INTEL_DB.sqlite.prepare('SELECT state FROM ingestion_batches').get() as { state: string }).state, 'rejected');
  const again = await r.post({ key: 'collector-k1', kind: 'test-events', body: bad });
  assert.deepEqual([again.status, (await body(again)).duplicate], [422, true]);

  for (const [name, text, code] of [
    ['blank line', TEST_EVENTS + '\n', null],
    ['byte order mark', '\ufeff' + TEST_EVENTS, 'bom'],
    ['not JSON', 'nope\n', null],
    ['empty', '', 'empty-batch'],
    ['wrong kind of record', KILL_SWITCH, 'UNKNOWN_SCHEMA_VERSION'],
  ] as const) {
    const x = await r.post({ key: 'collector-k1', kind: 'test-events', body: text });
    const xb = await body(x);
    assert.equal(x.status, 422, name);
    if (code) assert.equal(xb.problems[0].code, code, name);
  }
});

test('problem paths keep schema pointers and cut invented key names', async () => {
  const r = rig();
  const doc = JSON.parse(TEST_EVENTS);
  doc['ATTACKER-TEXT'] = '[REDACTED:token]';
  doc.events[0].durationMs = -5;
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: JSON.stringify(doc) + '\n' });
  const text = await res.text();
  assert.equal(res.status, 422);
  assert.ok(!text.includes('ATTACKER'), text);
  const problems = JSON.parse(text).problems as { code: string; path: string }[];
  assert.ok(problems.some((p) => p.code === 'REDACTED_STRUCTURED_FIELD' && p.path === ''), text);
  assert.ok(problems.some((p) => p.code === 'INVALID_VALUE' && p.path === '/events/0/durationMs'), text);
  const stored = (r.env.INTEL_DB.sqlite.prepare('SELECT problems FROM ingestion_batches').get() as { problems: string }).problems;
  assert.ok(!stored.includes('ATTACKER'), 'nor in the batch row');

  const names = new Set(['events', 'durationMs', 'a/b']);
  for (const [path, want] of [
    ['', ''], ['/events/0/durationMs', '/events/0/durationMs'], ['/events/0/x-secret/durationMs', '/events/0'], ['/invented', ''],
    ['/events/01', '/events'], ['/a~1b/events', '/a~1b/events'], ['events', ''],
  ]) assert.equal(safePointer(path, names), want, path);
});

test('a record with secret residue is refused without echoing the secret or its key', async () => {
  const r = rig();
  const doc = JSON.parse(TEST_EVENTS);
  const secret = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  doc.events[0].titlePath = [...doc.events[0].titlePath.slice(0, -1), `token ${secret}`];
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: JSON.stringify(doc) + '\n' });
  const text = await res.text();
  assert.equal(res.status, 422);
  assert.ok(text.includes('secret-residue'), text);
  assert.ok(!text.includes(secret) && !text.includes("titlePath"), 'neither the secret nor its location is echoed');
});

test('the kill switch starts engaged; it refuses evidence but accepts the reviewer\'s engage request', async () => {
  const r = rig({ released: false });
  assert.equal(r.engaged(), true);
  const refused = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([refused.status, (await body(refused)).error], [503, 'kill-switch-engaged']);
  assert.equal(r.env.INTEL_QUARANTINE.objects.size, 0, 'nothing written while engaged');
  const engage = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.equal(engage.status, 202, JSON.stringify(await body(engage.clone())));
  // Already engaged: the request is recorded, the switch row is left as it was, and no alert is sent.
  const row = r.env.INTEL_DB.sqlite.prepare('SELECT engaged, changed_by FROM kill_switch').get() as { engaged: number; changed_by: string | null };
  assert.equal(row.engaged, 1);
  assert.notEqual(row.changed_by, 'reviewer-k1');
  assert.deepEqual(r.alerts, []);
  assert.equal(count(r.env.INTEL_DB, 'ingestion_batches'), 1);
});

test('the kill switch is read only after verification: an unauthenticated request is 401, not 503', async () => {
  const r = rig({ released: false });
  const forged = await r.post({ key: 'stranger', kind: 'test-events', body: TEST_EVENTS, mutate: (x) => void (x.headers['x-sceno-key-id'] = 'collector-k1') });
  assert.equal(forged.status, 401);
  assert.ok(!r.env.INTEL_DB.statements.some((sql) => /kill_switch/.test(sql)), 'the switch was not read');
});

test('a kill switch engaged between the read and the write still stops the batch', async () => {
  const r = rig();
  r.env.INTEL_DB.before = (sql) => {
    if (/^INSERT INTO ingestion_batches/.test(sql)) r.env.INTEL_DB.sqlite.prepare('UPDATE kill_switch SET engaged = 1 WHERE id = 1').run();
  };
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([res.status, (await body(res)).error], [503, 'kill-switch-engaged']);
  assert.equal(count(r.env.INTEL_DB, 'ingestion_batches'), 0, 'no batch row');
});

test('a failed engage is retried by re-posting: the retry engages the switch and alerts the owner', async () => {
  const r = rig();
  r.env.INTEL_DB.failOn = /^INSERT INTO kill_switch/;
  const first = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.deepEqual([first.status, (await body(first)).error], [503, 'store-unavailable']);
  assert.equal(r.engaged(), false);
  assert.deepEqual(r.alerts, []);
  r.env.INTEL_DB.failOn = null;
  const retry = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.deepEqual([retry.status, (await body(retry)).duplicate], [200, true]);
  assert.equal(r.engaged(), true);
  assert.deepEqual(r.alerts, ['kill-switch-engaged'], 'the request that engaged the switch alerts, duplicate or not');
});

test('a reviewer kill-switch request engages the switch, alerts the owner once, and stops evidence', async () => {
  const r = rig();
  assert.equal((await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS })).status, 202);
  const res = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.equal(res.status, 202);
  assert.equal(r.engaged(), true);
  const row = r.env.INTEL_DB.sqlite.prepare('SELECT * FROM kill_switch').get() as Record<string, unknown>;
  assert.deepEqual([row.changed_by, row.reason_code], ['reviewer-k1', 'unexpected-traffic']);
  assert.deepEqual(r.alerts, ['kill-switch-engaged']);
  const after = await r.post({ key: 'collector-k1', kind: 'test-events', body: OTHER_EVENTS });
  assert.equal(after.status, 503);
  // A second post while engaged changes nothing and sends no alert.
  const repeat = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.deepEqual([repeat.status, (await body(repeat)).duplicate], [200, true]);
  assert.deepEqual(r.alerts, ['kill-switch-engaged']);
  // The owner releases; the reviewer re-posts the same body: the switch is engaged again, and that is a new alert.
  r.release();
  const again = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.deepEqual([again.status, (await body(again)).duplicate], [200, true]);
  assert.equal(r.engaged(), true);
  assert.deepEqual(r.alerts, ['kill-switch-engaged', 'kill-switch-engaged']);
});

test('a malformed kill-switch request does not engage the switch', async () => {
  const r = rig();
  for (const file of ['malformed-release.json', 'malformed-owner-requests.json', 'malformed-free-text-reason.json']) {
    const res = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: golden(`kill-switch/${file}`) });
    assert.equal(res.status, 422, file);
  }
  const two = await r.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH + KILL_SWITCH });
  assert.equal((await body(two)).problems[0].code, 'one-record-only');
  assert.equal(r.engaged(), false);
  assert.deepEqual(r.alerts, []);
});

test('the key registry is cached for at most 60 seconds: a revoked key is refused within that time', async () => {
  const r = rig();
  assert.equal((await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS })).status, 202);
  r.env.INTEL_KEYS.sqlite.prepare("UPDATE ingestion_public_keys SET status = 'revoked' WHERE key_id = 'collector-k1'").run();
  r.clock.now += 59;
  const cached = await r.post({ key: 'collector-k1', kind: 'test-events', body: OTHER_EVENTS });
  assert.equal(cached.status, 202, 'still cached at 59 s');
  r.clock.now += 1;
  const res = await r.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.equal(res.status, 401, 'refused at 60 s');
  assert.ok(r.env.INTEL_KEYS.statements.every((s) => s === REGISTRY_SQL), 'only the registry SELECT reached INTEL_KEYS');
});

test('store outages fail closed with 503 and leave no partial batch', async () => {
  const keysDown = rig();
  keysDown.env.INTEL_KEYS.down = true;
  const k = await keysDown.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([k.status, (await body(k)).error], [503, 'store-unavailable']);
  keysDown.env.INTEL_KEYS.down = false;
  assert.equal((await keysDown.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS })).status, 202, 'a failed load is not cached');

  const dbDown = rig();
  dbDown.env.INTEL_DB.down = true;
  const d = await dbDown.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([d.status, (await body(d)).error], [503, 'nonce-store-unavailable']);

  const r2Down = rig();
  r2Down.env.INTEL_QUARANTINE.down = true;
  const q = await r2Down.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([q.status, (await body(q)).error], [503, 'store-unavailable']);
  assert.equal(count(r2Down.env.INTEL_DB, 'ingestion_batches'), 0, 'no batch row without its bytes');
  r2Down.env.INTEL_QUARANTINE.down = false;
  assert.equal((await r2Down.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS })).status, 202, 'a retry with a new nonce succeeds');

  const switchDown = rig();
  switchDown.env.INTEL_DB.failOn = /FROM kill_switch/;
  const sd = await switchDown.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([sd.status, (await body(sd)).error], [503, 'store-unavailable'], 'an unreadable switch fails closed');
  assert.equal(switchDown.env.INTEL_QUARANTINE.objects.size, 0);

  const insertDown = rig();
  insertDown.env.INTEL_DB.failOn = /^INSERT INTO ingestion_batches/;
  const id = await insertDown.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([id.status, (await body(id)).error], [503, 'store-unavailable']);
  assert.equal(insertDown.env.INTEL_QUARANTINE.objects.size, 1, 'the bytes are in quarantine (inert, content-addressed)');
  assert.equal(count(insertDown.env.INTEL_DB, 'ingestion_batches'), 0, 'no batch row');
  insertDown.env.INTEL_DB.failOn = null;
  const retried = await insertDown.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([retried.status, (await body(retried)).duplicate], [202, false], 'a retry records the batch once');
  assert.equal(insertDown.env.INTEL_QUARANTINE.objects.size, 1);

  const noRow = rig();
  noRow.env.INTEL_DB.sqlite.prepare('DELETE FROM kill_switch').run();
  const n = await noRow.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS });
  assert.deepEqual([n.status, (await body(n)).error], [503, 'kill-switch-engaged'], 'a missing kill switch row counts as engaged');
});

test('INTEL_KEYS is read-only: readOnlyD1 refuses every statement but one SELECT', () => {
  const { keys } = emulatedDatabases();
  const ro = readOnlyD1(keys);
  assert.doesNotThrow(() => ro.prepare(REGISTRY_SQL));
  for (const sql of [
    "INSERT INTO ingestion_public_keys VALUES ('a','b','c','d','e')", "UPDATE ingestion_public_keys SET status = 'active'", 'DELETE FROM ingestion_public_keys',
    'DROP TABLE ingestion_public_keys', 'SELECT 1; DROP TABLE ingestion_public_keys', 'SELECT 1 -- x', 'SELECT /* x */ 1', 'WITH x AS (SELECT 1) SELECT * FROM x',
    'PRAGMA writable_schema = 1', ' select\tkey_id FROM t; ', 'REPLACE INTO ingestion_public_keys VALUES (1)',
  ]) assert.throws(() => ro.prepare(sql), ReadOnlyViolation, sql);
});

/** Every .ts file under src/, recursively. */
function sources(dir: URL, prefix = ''): { name: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(new URL(`${e.name}/`, dir), `${prefix}${e.name}/`) : e.name.endsWith('.ts') ? [{ name: prefix + e.name, text: readFileSync(new URL(e.name, dir), 'utf8') }] : [],
  );
}
/** Source without comments. String literals are kept, so env['INTEL_KEYS'] still counts as a use. */
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

test('static: INTEL_KEYS is named in exactly one place, inside readOnlyD1(...), and no other new binding is used', () => {
  const files = sources(new URL('../src/', import.meta.url));
  assert.ok(files.length >= 4);
  // Every occurrence of the name, strings included, must be one of these, each exactly once.
  const allowed = new Map([
    ['index.ts', ['INTEL_KEYS: D1Like;', 'readOnlyD1(env.INTEL_KEYS)']],
    ['stores.ts', ["'INTEL_KEYS is read-only: one SELECT statement only'"]],
  ]);
  for (const { name, text } of files) {
    let rest = withoutComments(text);
    for (const ok of allowed.get(name) ?? []) {
      assert.equal(rest.split(ok).length - 1, 1, `${name}: ${ok}`);
      rest = rest.replace(ok, '');
    }
    assert.ok(!rest.includes('INTEL_KEYS'), `${name} names INTEL_KEYS outside readOnlyD1`);
    // A computed or spread access to env could reach the binding without naming it.
    assert.doesNotMatch(rest, /\benv\s*\[|\.\.\.\s*env\b|Object\.(values|entries)\(\s*env\b/, `${name}: no computed access to env`);
    for (const binding of ['INTEL_OBJECTS', 'INTEL_QUEUE', 'INTEL_DLQ_METRICS']) assert.ok(!rest.includes(binding), `${name} does not use ${binding}`);
  }
  // The read-only view is the only handle the cache keeps.
  const index = files.find((f) => f.name === 'index.ts')!.text;
  assert.match(withoutComments(index), /const keys = readOnlyD1\(env\.INTEL_KEYS\);/);
});

test('the static check fails on the bypasses it is meant to catch', () => {
  const bypasses = [
    "const k = env['INTEL_KEYS']; k.prepare('DELETE FROM ingestion_public_keys');",
    'readOnlyD1(env.INTEL_KEYS); env.INTEL_KEYS.prepare(x);',
    'const all = Object.values(env);',
  ];
  for (const code of bypasses) {
    const rest = withoutComments(code).replace('readOnlyD1(env.INTEL_KEYS)', '');
    assert.ok(rest.includes('INTEL_KEYS') || /\benv\s*\[|Object\.(values|entries)\(\s*env\b/.test(rest), code);
  }
});

test('the owner alert sends codes and counts only, and is skipped when not configured', async () => {
  const logs: Record<string, unknown>[] = [];
  const sent: unknown[] = [];
  const binding = { send: async (m: unknown) => void sent.push(m) };
  class EmailMessage {
    constructor(readonly from: string, readonly to: string, readonly raw: string) {}
  }
  const loadEmail = async () => ({ EmailMessage });
  const base = { INTEL_DB: emulatedDatabases().db, INTEL_KEYS: emulatedDatabases().keys, INTEL_QUARANTINE: emulatedR2() };
  await alertOwner({ ...base, INTEL_OWNER_ALERT: binding }, 'kill-switch-engaged', { batches: 1 }, (e) => logs.push(e), loadEmail);
  assert.deepEqual([...logs], [{ event: 'owner-alert-not-configured', code: 'kill-switch-engaged' }]);
  assert.equal(sent.length, 0);
  await alertOwner(
    { ...base, INTEL_OWNER_ALERT: binding, INTEL_ALERT_FROM: 'alerts@example.invalid', INTEL_ALERT_TO: 'owner@example.invalid' },
    'kill-switch-engaged', { batches: 1 }, (e) => logs.push(e), loadEmail,
  );
  assert.equal(sent.length, 1);
  const m = sent[0] as EmailMessage;
  assert.deepEqual([m.from, m.to], ['alerts@example.invalid', 'owner@example.invalid']);
  assert.deepEqual(m.raw.split('\r\n\r\n')[1].split('\r\n'), ['code: kill-switch-engaged', 'batches: 1']);
});

test('the Worker entry routes batches and answers 404 elsewhere', async () => {
  const r = rig();
  const now = Math.floor(Date.now() / 1000);
  const signed = signIngestionRequest({ path: '/v1/batches/test-events', body: TEST_EVENTS, keyId: 'collector-k1', privateKey: r.pairs['collector-k1'].privateKey, timestamp: now, nonce: randomBytes(18).toString('base64url') });
  const original = console.log;
  console.log = () => {};
  try {
    const res = await worker.fetch(new Request(ORIGIN + signed.path, { method: 'POST', headers: signed.headers, body: signed.body }), r.env);
    assert.equal(res.status, 202, await res.clone().text());
    const other = await worker.fetch(new Request(`${ORIGIN}/admin`), r.env);
    assert.equal(other.status, 404);
  } finally {
    console.log = original;
  }
});
