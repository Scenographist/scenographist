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
import { readOnlyD1, ReadOnlyViolation, REGISTRY_SQL, type KeysBinding } from '../src/stores.ts';
import { bindingFindings, withoutComments } from './binding-check.ts';
import { emulatedDatabases, emulatedR2, read, type EmulatedD1, type EmulatedR2 } from './emulation.ts';

const ORIGIN = 'https://intel.invalid';
const golden = (path: string) => JSON.stringify(JSON.parse(read(`scripts/intelligence/fixtures/int-03/${path}`))) + '\n';
const TEST_EVENTS = golden('test-events/golden-client-mixed.json');
// A second, different body (its digest differs), for posts that must not count as a repeat of TEST_EVENTS.
const OTHER_EVENTS = TEST_EVENTS + TEST_EVENTS;
const KILL_SWITCH = golden('kill-switch/golden-engage.json');

type Pair = { publicKey: KeyObject; privateKey: KeyObject };

/** The emulated key database, typed as the Worker's raw binding (as Cloudflare passes it in). */
const asKeysBinding = (d: EmulatedD1) => d as EmulatedD1 & KeysBinding;

// Compile-time check (tsc in CI): the raw key binding has no methods, so a direct use does not type-check.
export function rawKeysUseDoesNotCompile(env: Env): void {
  // @ts-expect-error KeysBinding has no prepare: only readOnlyD1 accepts it.
  env.INTEL_KEYS.prepare('DELETE FROM ingestion_public_keys');
  // @ts-expect-error nor does it pass as a D1 database anywhere else.
  const d1: import('../src/stores.ts').D1Like = env.INTEL_KEYS;
  void d1;
}

interface Rig {
  env: Env & { INTEL_DB: EmulatedD1; INTEL_KEYS: EmulatedD1 & KeysBinding; INTEL_QUARANTINE: EmulatedR2 };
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
  const env = { INTEL_DB: db, INTEL_KEYS: asKeysBinding(keys), INTEL_QUARANTINE: emulatedR2() };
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
  const record = { events: [{ durationMs: 1 }, { 123: 'x' }], 'a/b': { events: 1 }, 123456789: 'x' };
  for (const [path, want] of [
    ['', ''], ['/events/0/durationMs', '/events/0/durationMs'], ['/events/0/x-secret/durationMs', '/events/0'], ['/invented', ''],
    ['/events/01', '/events'], ['/a~1b/events', '/a~1b/events'], ['events', ''],
    // Digits are kept only as indices into an array of the record.
    ['/123456789', ''], ['/events/0/987654321', '/events/0'], ['/events/1/123', '/events/1'], ['/events/2', '/events'],
    ['/4111/1111/1111/1111', ''], ['/events/0/missing/durationMs', '/events/0'],
  ]) assert.equal(safePointer(path, names, record), want, path);
  // Through the validator, with keys made of digits and slashes.
  const digits = JSON.parse(TEST_EVENTS);
  digits['123456789'] = '[REDACTED:token]';
  digits.events[0]['4111/1111/1111/1111'] = '[REDACTED:token]';
  const d = await r.post({ key: 'collector-k1', kind: 'test-events', body: JSON.stringify(digits) + '\n' });
  const dt = await d.text();
  assert.equal(d.status, 422);
  assert.ok(!dt.includes('123456789') && !dt.includes('1111'), dt);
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

test('the owner alert is not lost: an engage that committed but failed, a failed send, or an unconfigured alert is sent by the next post', async () => {
  // (a) The engage commits, then the store reports an error: the retry finds the switch engaged and still alerts.
  const a = rig();
  a.env.INTEL_DB.before = (sql) => {
    if (/^INSERT INTO kill_switch/.test(sql)) {
      a.env.INTEL_DB.before = null;
      a.env.INTEL_DB.sqlite.prepare('UPDATE kill_switch SET engaged = 1, alerted = 0 WHERE id = 1').run();
      throw new Error('D1 unavailable after commit');
    }
  };
  assert.equal((await a.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH })).status, 503);
  assert.deepEqual([a.engaged(), a.alerts], [true, []]);
  assert.equal((await a.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH })).status, 200);
  assert.deepEqual(a.alerts, ['kill-switch-engaged']);

  // (c) The send fails: 202, the alert stays pending, the next post sends it, and the one after does not.
  const c = rig();
  let failSend = true;
  c.deps.alertOwner = async (code) => {
    if (failSend) throw new Error('send failed');
    c.alerts.push(code);
  };
  assert.equal((await c.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH })).status, 202);
  assert.ok(c.logs.some((e) => e.event === 'owner-alert-failed'));
  assert.equal((c.env.INTEL_DB.sqlite.prepare('SELECT alerted FROM kill_switch').get() as { alerted: number }).alerted, 0);
  failSend = false;
  await c.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  await c.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.deepEqual(c.alerts, ['kill-switch-engaged']);

  // The reviewer is told: the failing post answered pending, the next one sent, the last one none.
  const d = rig();
  d.deps.alertOwner = async () => {
    throw new Error('send failed');
  };
  assert.equal((await body(await d.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH }))).ownerAlert, 'pending');
  d.deps.alertOwner = async (code) => void d.alerts.push(code);
  assert.equal((await body(await d.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH }))).ownerAlert, 'sent');
  assert.equal((await body(await d.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH }))).ownerAlert, 'none');
  assert.equal((await body(await d.post({ key: 'collector-k1', kind: 'test-events', body: TEST_EVENTS }))).ownerAlert, undefined);

  // An unreadable alert state after the engage is pending, never none.
  const u = rig();
  u.env.INTEL_DB.failOn = /^SELECT engaged, alerted, engagement FROM kill_switch/;
  const ur = await u.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.deepEqual([ur.status, (await body(ur)).ownerAlert, u.engaged(), u.alerts], [202, 'pending', true, []]);

  // A mark lands only on the engagement it was sent for: while A sends, the owner releases and B re-engages.
  const e = rig();
  e.deps.alertOwner = async (code) => {
    e.alerts.push(code);
    e.env.INTEL_DB.sqlite.prepare('UPDATE kill_switch SET engaged = 1, alerted = 0, engagement = engagement + 1 WHERE id = 1').run();
  };
  await e.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH });
  assert.equal((e.env.INTEL_DB.sqlite.prepare('SELECT alerted FROM kill_switch').get() as { alerted: number }).alerted, 0, "B's engagement is still pending");

  // (b) A request that stops after the engage (a disconnect) leaves the same pending row as (c).
  // Not configured: the real alertOwner refuses, so the alert stays pending until it is configured.
  const n = rig();
  n.deps.alertOwner = (code, counts) => alertOwner(n.env, code, counts, n.deps.log, async () => ({ EmailMessage: class {} as never }));
  assert.equal((await n.post({ key: 'reviewer-k1', kind: 'kill-switch', body: KILL_SWITCH })).status, 202);
  assert.ok(n.logs.some((e) => e.event === 'owner-alert-not-configured'));
  assert.equal((n.env.INTEL_DB.sqlite.prepare('SELECT alerted FROM kill_switch').get() as { alerted: number }).alerted, 0);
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

test('the key table refuses rows that would make the Worker refuse the whole registry', () => {
  const { keys } = emulatedDatabases();
  const pk = () => encodePublicKey(generateKeyPairSync('ed25519').publicKey);
  const insert = (sql: string, ...args: (string | number)[]) => () => keys.sqlite.prepare(sql).run(...args);
  const row = 'INSERT INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)';
  insert(row, 'collector-a', 'collector', 'Ed25519', pk(), 'active')();
  insert(row, 'collector-b', 'collector', 'Ed25519', pk(), 'active')();
  assert.throws(insert(row, 'collector-c', 'collector', 'Ed25519', pk(), 'active'), /at most 2 active keys/, 'a rotation revokes first');
  // A rotation: revoke, then add.
  insert("UPDATE ingestion_public_keys SET status = 'revoked' WHERE key_id = 'collector-a'")();
  insert(row, 'collector-c', 'collector', 'Ed25519', pk(), 'active')();
  // Revocation is final, and a key id never points at other key material.
  insert("UPDATE ingestion_public_keys SET status = 'revoked' WHERE key_id = 'collector-b'")();
  assert.throws(insert("UPDATE ingestion_public_keys SET status = 'active' WHERE key_id = 'collector-a'"), /never reactivated/);
  for (const set of [`public_key = '${pk()}'`, "identity = 'reviewer'", "key_id = 'collector-z'"]) {
    assert.throws(insert(`UPDATE ingestion_public_keys SET ${set} WHERE key_id = 'collector-c'`), /only status may change/, set);
  }
  // Never deleted, and never replaced: INSERT OR REPLACE on a used key id or public key is refused before conflict resolution.
  assert.throws(insert("DELETE FROM ingestion_public_keys WHERE key_id = 'collector-a'"), /never deleted/);
  const aKey = (keys.sqlite.prepare("SELECT public_key FROM ingestion_public_keys WHERE key_id = 'collector-a'").get() as { public_key: string }).public_key;
  assert.throws(insert('INSERT OR REPLACE INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)', 'collector-d', 'collector', 'Ed25519', aKey, 'active'), /never reused/);
  assert.throws(insert('INSERT OR REPLACE INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)', 'collector-a', 'collector', 'Ed25519', pk(), 'revoked'), /never reused/);
  assert.equal((keys.sqlite.prepare("SELECT status FROM ingestion_public_keys WHERE key_id = 'collector-a'").get() as { status: string }).status, 'revoked');
  for (const [why, sql] of [
    ['NUL in key id', `INSERT INTO ingestion_public_keys VALUES ('abc' || char(0) || 'Z', 'reviewer', 'Ed25519', '${pk()}', 'revoked')`],
    ['BLOB public key', `INSERT INTO ingestion_public_keys VALUES ('abd', 'reviewer', 'Ed25519', X'${'41'.repeat(43)}', 'revoked')`],
    ['bad key id', `INSERT INTO ingestion_public_keys VALUES ('ab_C!', 'reviewer', 'Ed25519', '${pk()}', 'revoked')`],
    ['non-base64url key', `INSERT INTO ingestion_public_keys VALUES ('abe', 'reviewer', 'Ed25519', '${'A'.repeat(42)}+', 'revoked')`],
    ['non-canonical last character', `INSERT INTO ingestion_public_keys VALUES ('abf', 'reviewer', 'Ed25519', '${'A'.repeat(42)}B', 'revoked')`],
  ]) assert.throws(() => keys.sqlite.exec(sql), Error, why);
  for (let i = count(keys, 'ingestion_public_keys'); i < 64; i++) insert(row, `reviewer-${i}`, 'reviewer', 'Ed25519', pk(), 'revoked')();
  assert.throws(insert(row, 'reviewer-x', 'reviewer', 'Ed25519', pk(), 'revoked'), /at most 64 keys/);

  // The cap is for the table's lifetime; keys-prune.sql is the owner's reviewed way out.
  const prune = read('intelligence-worker/keys-prune.sql');
  const schema = () => keys.sqlite.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all();
  const before = schema();
  const active = keys.sqlite.prepare("SELECT key_id FROM ingestion_public_keys WHERE status = 'active' ORDER BY key_id").all();
  const revoked = keys.sqlite.prepare("SELECT key_id, public_key FROM ingestion_public_keys WHERE status = 'revoked' ORDER BY key_id").all() as { key_id: string; public_key: string }[];
  keys.sqlite.exec(prune);
  assert.deepEqual(schema(), before, 'every table, index and trigger is as it was');
  assert.deepEqual(keys.sqlite.prepare('SELECT key_id FROM ingestion_public_keys ORDER BY key_id').all(), active, 'only active keys remain');
  assert.equal(count(keys, 'revoked_key_tombstones'), revoked.length, 'every pruned key is tombstoned');
  assert.throws(insert("DELETE FROM ingestion_public_keys WHERE key_id = 'collector-c'"), /never deleted/, 'the trigger is back');
  // A pruned key never comes back, by id or by key material.
  const gone = revoked.find((r) => r.key_id === 'collector-a')!;
  assert.throws(insert(row, gone.key_id, 'collector', 'Ed25519', pk(), 'revoked'), /never reused/);
  assert.throws(insert(row, 'collector-new', 'collector', 'Ed25519', gone.public_key, 'revoked'), /never reused/);
  assert.throws(insert('DELETE FROM revoked_key_tombstones'), /never deleted/);
  assert.throws(insert("UPDATE revoked_key_tombstones SET key_id = 'x'"), /never changed/);
  assert.throws(insert('INSERT OR REPLACE INTO revoked_key_tombstones VALUES (?, ?)', gone.key_id, pk()), /never replaced/);
  assert.throws(insert(row, 'collector-y', 'collector', 'Ed25519', gone.public_key, 'active'), /never reused/, 'the tombstone survived');

  // New keys still insert, up to the cap again.
  for (let i = count(keys, 'ingestion_public_keys'); i < 64; i++) insert(row, `reviewer-n${i}`, 'reviewer', 'Ed25519', pk(), 'revoked')();
  assert.throws(insert(row, 'reviewer-z', 'reviewer', 'Ed25519', pk(), 'revoked'), /at most 64 keys/);
  // A second prune tombstones the keys revoked since and skips those already tombstoned.
  const tombstones = count(keys, 'revoked_key_tombstones');
  keys.sqlite.exec(prune);
  assert.deepEqual(schema(), before);
  assert.deepEqual(keys.sqlite.prepare('SELECT key_id FROM ingestion_public_keys ORDER BY key_id').all(), active);
  assert.equal(count(keys, 'revoked_key_tombstones'), tombstones + 64 - active.length);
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

/** Every file under src/, recursively, whatever its extension: bindingFindings refuses any that is not .ts. */
function sources(dir: URL, prefix = ''): { name: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(new URL(`${e.name}/`, dir), `${prefix}${e.name}/`) : [{ name: prefix + e.name, text: readFileSync(new URL(e.name, dir), 'utf8') }],
  );
}

test('static: INTEL_KEYS is named in exactly one place, inside readOnlyD1(...), and env is never aliased or reached by a computed name', () => {
  const files = sources(new URL('../src/', import.meta.url));
  assert.ok(files.length >= 4);
  assert.deepEqual(files.flatMap((f) => bindingFindings(f.name, f.text)), []);
  assert.match(withoutComments(files.find((f) => f.name === 'index.ts')!.text), /const keys = readOnlyD1\(env\.INTEL_KEYS\);/, 'the cache keeps only the read-only view');
});

test('the static check fails on the bypasses it is meant to catch', () => {
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const inject = (code: string) => index.replace('function registryFor(env: Env): RegistryCache {', `function registryFor(env: Env): RegistryCache {\n  ${code}`);
  assert.deepEqual(bindingFindings('index.ts', index), [], 'the real file passes');
  for (const code of [
    "env['INTEL_KEYS'].prepare('DELETE FROM ingestion_public_keys');",
    'env.INTEL_KEYS.prepare(sql);',
    'env?.["INTEL_" + "KEYS"].prepare(sql);',
    'Reflect.get(env, `INTEL_${"KEYS"}`);',
    'const { ["INTEL_" + "KEYS"]: k } = env;',
    'const copy = Object.assign({}, env);',
    'const e = env as any;',
    'const all = { ...env };',
    'Object.values(env);',
    'leak(env);',
    'const f = (e: Env) => e;',
    // Strings that look like comment openers must not hide what follows.
    "const s = 'a//'; const t = env['INTEL_KEYS'];",
    "const a = '/*'; const t = env['INTEL_KEYS']; const b = '*/';",
    'const myregistryFor = (x: unknown) => x; myregistryFor(env);',
    // A Unicode escape spells INTEL_KEYS without the text INTEL_KEYS; any erases the brand.
    "const k: any = env.INTEL\\u005fKEYS; k.prepare('DELETE FROM ingestion_public_keys');",
    "const k = env.INTEL\\u{5f}KEYS;",
    'const k = env.INTEL_DB as any;',
  ]) assert.notDeepEqual(bindingFindings('index.ts', inject(code)), [], code);
  for (const name of ['helper.js', 'sub/helper.mjs', 'view.tsx', 'x.mts']) assert.notDeepEqual(bindingFindings(name, 'export {};'), [], name);
  assert.deepEqual(bindingFindings('sub/helper.ts', 'export const x = 1;'), []);
  // A comment naming the binding is not a use.
  assert.deepEqual(bindingFindings('index.ts', inject('// env.INTEL_KEYS is read-only')), []);
});

test('the owner alert sends codes and counts only, and is refused (left pending) when not configured', async () => {
  const logs: Record<string, unknown>[] = [];
  const sent: unknown[] = [];
  const binding = { send: async (m: unknown) => void sent.push(m) };
  class EmailMessage {
    constructor(readonly from: string, readonly to: string, readonly raw: string) {}
  }
  const loadEmail = async () => ({ EmailMessage });
  const base = { INTEL_DB: emulatedDatabases().db, INTEL_KEYS: asKeysBinding(emulatedDatabases().keys), INTEL_QUARANTINE: emulatedR2() };
  await assert.rejects(alertOwner({ ...base, INTEL_OWNER_ALERT: binding }, 'kill-switch-engaged', { batches: 1 }, (e) => logs.push(e), loadEmail), /owner-alert-not-configured/);
  assert.deepEqual([...logs], [{ event: 'owner-alert-not-configured', code: 'kill-switch-engaged' }], 'not sent, so the caller leaves it pending');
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
