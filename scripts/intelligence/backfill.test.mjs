// Tests for durable backfill (SCENO-INT-16, #596). Offline: a fake fetch
// serves synthetic responses shaped like the REST API, with injectable
// failures. No token, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SCHEMA, CHECKPOINT_FILE, backfill, backoff, listRuns, readCheckpoint, writeCheckpoint, validateCheckpoint, emptyCheckpoint } from './backfill.mjs';
import { makeTransport, eventId, collectRun, writeCollection } from './collector.mjs';

const CLI = fileURLToPath(new URL('./backfill.mjs', import.meta.url));
const REPO = 'Scenographist/scenographist';
const SHA = 'c'.repeat(40);
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { path, data } of entries) {
    const name = Buffer.from(path, 'latin1');
    const body = Buffer.from(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(body), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(body), 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const report = (text) => zip([{ path: 'report.json', data: Buffer.from(JSON.stringify({ text })) }]);

/** Attempt n of a run starts at hour n and ends 30 minutes later. */
const window = (n) => ({ startedAt: `2026-12-19T${String(n).padStart(2, '0')}:00:00Z`, updatedAt: `2026-12-19T${String(n).padStart(2, '0')}:30:00Z` });
const during = (n) => `2026-12-19T${String(n).padStart(2, '0')}:10:00Z`;

/** A run with `attempts` attempts, each uploading one artifact "report". */
const makeRun = (id, attempts = 1, over = {}) => ({
  id,
  status: 'completed',
  attempts: Array.from({ length: attempts }, (_, i) => ({ ...window(i + 1), artifacts: [{ name: 'report', bytes: report(`${id}/${i + 1}`), createdAt: during(i + 1) }] })),
  ...over,
});

/**
 * Fake API over a mutable list of runs. failures: [{ match: RegExp, statuses: [503, …] }]
 * answers the first matching requests with those statuses, in order.
 */
function fakeApi(runs, { failures = [], now = Date.now, onFetch } = {}) {
  const calls = [];
  let nextId = 1;
  const ids = new Map();
  const artifactId = (runId, a) => {
    const k = `${runId}/${a.name}/${a.createdAt}`;
    if (!ids.has(k)) ids.set(k, { id: nextId++, a });
    return ids.get(k).id;
  };
  const json = (v) => new Response(JSON.stringify(v), { status: 200 });
  const fetch = async (input) => {
    const url = new URL(input);
    calls.push(url.pathname + url.search);
    await onFetch?.(url);
    for (const f of failures)
      if (f.match.test(url.href) && f.statuses.length) {
        const next = f.statuses.shift();
        return typeof next === 'number' ? new Response(null, { status: next }) : new Response(null, next);
      }
    if (url.host !== 'api.github.com') {
      const found = [...ids.values()].find((x) => url.pathname === `/blob/${x.id}`);
      return found ? new Response(found.a.served ?? found.a.bytes, { status: 200 }) : new Response(null, { status: 404 });
    }
    let m;
    if ((m = /^\/repos\/[^/]+\/[^/]+\/actions\/(?:workflows\/[^/]+\/)?runs$/.exec(url.pathname))) {
      const page = Number(url.searchParams.get('page'));
      const sorted = [...runs].sort((a, b) => b.id - a.id);
      const slice = sorted.slice((page - 1) * 100, page * 100).map((r) => ({ id: r.id, run_attempt: r.attempts.length, status: r.status }));
      return json({ total_count: runs.length, workflow_runs: slice });
    }
    if ((m = /\/actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(url.pathname))) {
      const run = runs.find((r) => r.id === Number(m[1]));
      const at = run?.attempts[Number(m[2]) - 1];
      if (!at) return new Response(null, { status: 404 });
      return json({
        id: run.id,
        run_attempt: Number(m[2]),
        path: '.github/workflows/ci.yml',
        head_sha: SHA,
        event: 'push',
        status: 'completed',
        conclusion: 'success',
        run_started_at: at.startedAt,
        updated_at: at.updatedAt,
        repository: { full_name: REPO },
        head_repository: { full_name: REPO },
      });
    }
    if ((m = /\/actions\/runs\/(\d+)\/artifacts$/.exec(url.pathname))) {
      const run = runs.find((r) => r.id === Number(m[1]));
      const all = run.attempts.flatMap((at) => at.artifacts);
      return json({
        total_count: all.length,
        artifacts: all.map((a) => ({
          id: artifactId(run.id, a),
          name: a.name,
          size_in_bytes: a.bytes.length,
          expired: a.expired ?? false,
          digest: `sha256:${sha256(a.bytes)}`,
          created_at: a.createdAt,
          workflow_run: { id: run.id, head_sha: SHA },
        })),
      });
    }
    if ((m = /\/actions\/artifacts\/(\d+)\/zip$/.exec(url.pathname))) {
      return new Response(null, { status: 302, headers: { location: `https://productionresultssa1.blob.core.windows.net/blob/${m[1]}` } });
    }
    return new Response(null, { status: 404 });
  };
  return { transport: makeTransport({ fetch, token: 'test-token', now }), calls };
}

const tmp = () => mkdtempSync(join(tmpdir(), 'backfill-test-'));
function snapshot(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true }))
    if (e.isFile()) {
      const p = join(e.parentPath ?? e.path, e.name);
      out.push([p.slice(dir.length), sha256(readFileSync(p))]);
    }
  return out.sort();
}
const recorder = () => {
  const waits = [];
  return { waits, sleep: async (ms) => void waits.push(ms) };
};
async function withStore(fn) {
  const dir = tmp();
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- positive

test('every attempt of every completed run is collected and checkpointed', () =>
  withStore(async (out) => {
    const runs = [makeRun(101), makeRun(102, 2), makeRun(103, 1, { status: 'in_progress' })];
    const { transport } = fakeApi(runs);
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s, { collected: ['101/1', '102/1', '102/2'], recovered: [], skipped: 0, failed: [], gaveUp: 0, tooManyAttempts: [], complete: false, stopped: null });
    // The run still in progress is on page 1, so the cursor stays there.
    assert.deepEqual(readCheckpoint(out, REPO).cursor, { next: 1, done: false });
    assert.deepEqual(readCheckpoint(out, REPO).attempts, {
      '101/1': { state: 'collected', tries: 1, artifacts: 1 },
      '102/1': { state: 'collected', tries: 1, artifacts: 1 },
      '102/2': { state: 'collected', tries: 1, artifacts: 1 },
    });
    assert.equal(existsSync(join(out, '103')), false, 'a run still in progress is left for later');
    const r = JSON.parse(readFileSync(join(out, '102', '2', 'report', 'record.json'), 'utf8'));
    assert.equal(r.id, eventId(REPO, '102', 2, 'report'));
    assert.equal(readFileSync(join(out, '102', '2', 'report', 'files', 'report.json'), 'utf8'), '{"text":"102/2"}\n');
  }));

// ---------------------------------------------------------------- CI24 9, 10

test('CI24-9: collecting again is idempotent: same IDs, nothing rewritten', () =>
  withStore(async (out) => {
    const runs = [makeRun(101), makeRun(102, 2)];
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    const before = snapshot(out);
    const api = fakeApi(runs);
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s, { collected: [], recovered: [], skipped: 3, failed: [], gaveUp: 0, tooManyAttempts: [], complete: true, stopped: null });
    assert.deepEqual(snapshot(out), before);
    assert.deepEqual(api.calls.filter((c) => !c.includes('/actions/runs?')), [], 'only the run list is read');
  }));

test('CI24-10: a re-run attempt is stored beside the first and never overwrites it', () =>
  withStore(async (out) => {
    const run = makeRun(201);
    await backfill({ transport: fakeApi([run]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    const first = snapshot(join(out, '201', '1'));
    // The run is re-run: attempt 2 uploads an artifact with the same name.
    run.attempts.push({ ...window(2), artifacts: [{ name: 'report', bytes: report('201/2 rerun'), createdAt: during(2) }] });
    const s = await backfill({ transport: fakeApi([run]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.skipped], [['201/2'], 1]);
    assert.deepEqual(snapshot(join(out, '201', '1')), first);
    assert.equal(readFileSync(join(out, '201', '2', 'report', 'files', 'report.json'), 'utf8'), '{"text":"201/2 rerun"}\n');
    const runRecord = JSON.parse(readFileSync(join(out, '201', '2', '_run.json'), 'utf8'));
    assert.equal(runRecord.otherAttempts, 1, "attempt 1's artifact is not taken for attempt 2's");
    assert.notEqual(eventId(REPO, '201', 1, 'report'), eventId(REPO, '201', 2, 'report'));
  }));

test('two artifacts with one name in one attempt are both refused, and neither is downloaded', () =>
  withStore(async (out) => {
    // Names are unique within an attempt; two with one name cannot be told apart, so neither is trusted.
    const run = makeRun(903);
    run.attempts[0].artifacts.push({ name: 'report', bytes: report('second'), createdAt: '2026-12-19T01:20:00Z' });
    const api = fakeApi([run]);
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['903/1']);
    assert.deepEqual(api.calls.filter((c) => /\/zip$|\/blob\//.test(c)), []);
    const { artifacts } = JSON.parse(readFileSync(join(out, '903', '1', '_run.json'), 'utf8'));
    assert.deepEqual(artifacts.map((a) => [a.name, a.outcome, a.problems]), [['report', 'refused', ['duplicate-artifact']]]);
  }));

test('after "re-run failed jobs", artifacts kept from attempt 1 stay with attempt 1', () =>
  withStore(async (out) => {
    // Attempt 2 re-ran only the failed job, which uploads nothing; the listing still shows attempt 1's artifact.
    const run = makeRun(904, 2);
    run.attempts[1].artifacts = [];
    const expect = { report: { manifestDigest: 'a'.repeat(64), job: 'build' } };
    const s = await backfill({ transport: fakeApi([run]).transport, repository: REPO, outDir: out, expectFor: (id, n) => (n === 2 ? expect : {}), sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['904/1', '904/2']);
    const second = JSON.parse(readFileSync(join(out, '904', '2', '_run.json'), 'utf8'));
    assert.equal(second.otherAttempts, 1);
    // Fail closed: an expected artifact the attempt did not upload is missing, not borrowed from attempt 1.
    assert.deepEqual(second.artifacts.map((a) => [a.name, a.outcome, a.problems]), [['report', 'missing', ['not-listed']]]);
    assert.equal(existsSync(join(out, '904', '2', 'report', 'files')), false);
  }));

// ---------------------------------------------------------------- recovery

test('an attempt written before a crash, without its checkpoint, is recovered', () =>
  withStore(async (out) => {
    const runs = [makeRun(301), makeRun(302)];
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    // Simulate a crash after writing 302/1 but before its checkpoint entry.
    const c = readCheckpoint(out, REPO);
    delete c.attempts['302/1'];
    writeCheckpoint(out, c);
    const before = snapshot(join(out, '302'));
    const api = fakeApi(runs);
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.recovered, s.skipped], [[], ['302/1'], 1]);
    assert.deepEqual(snapshot(join(out, '302')), before, 'kept, not rewritten');
    assert.deepEqual(api.calls.filter((c) => /\/zip$|\/blob\//.test(c)), [], 'recovery downloads nothing');
    // The artifact count comes from the stored run record, not from a new listing.
    assert.deepEqual(readCheckpoint(out, REPO).attempts['302/1'], { state: 'collected', tries: 1, artifacts: 1 });
  }));

test('a stored attempt that is not this run is a failure, not a recovery', () =>
  withStore(async (out) => {
    mkdirSync(join(out, '401', '1'), { recursive: true });
    writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify({ schema: 'sceno.intelligence.collection/v1', repository: 'other/repo', run: { id: '401', attempt: 1 }, artifacts: [] }));
    const s = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.failed, [{ key: '401/1', code: 'store-mismatch' }]);
    // An empty claim left by a crash between mkdir and rename is not taken for a collection either.
    rmSync(join(out, '401', '1', '_run.json'));
    const again = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(again.failed, [{ key: '401/1', code: 'store-mismatch' }]);
    assert.deepEqual(readCheckpoint(out, REPO).attempts['401/1'], { state: 'failed', tries: 2, code: 'store-mismatch' });
    // The right repository and run but another attempt is not this attempt.
    writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify({ schema: 'sceno.intelligence.collection/v1', repository: REPO, run: { id: '401', attempt: 2 }, artifacts: [] }));
    const third = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(third.failed, [{ key: '401/1', code: 'store-mismatch' }]);
    // Run id and the artifact list are checked too.
    for (const [run, artifacts] of [[{ id: '402', attempt: 1 }, []], [{ id: '401', attempt: 1 }, {}]]) {
      writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify({ schema: 'sceno.intelligence.collection/v1', repository: REPO, run, artifacts }));
      const r = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
      assert.deepEqual(r.failed, [{ key: '401/1', code: 'store-mismatch' }], JSON.stringify(run));
    }
    // Five failures: the attempt is left for the owner, even once the store would match.
    writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify({ schema: 'sceno.intelligence.collection/v1', repository: REPO, run: { id: '401', attempt: 1 }, artifacts: [] }));
    const left = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([left.failed, left.recovered, left.gaveUp], [[], [], 1]);
    assert.deepEqual(readCheckpoint(out, REPO).attempts['401/1'], { state: 'failed', tries: 5, code: 'store-mismatch' });
    // Below the cap, the matching record is recovered.
    const c = readCheckpoint(out, REPO);
    c.attempts['401/1'].tries = 4;
    writeCheckpoint(out, c);
    const recovered = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(recovered.recovered, ['401/1']);
  }));

// ---------------------------------------------------------------- retries

test('transient API failures are retried with backoff', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    const { transport } = fakeApi([makeRun(501)], { failures: [{ match: /attempts\/1$/, statuses: [503, 429] }, { match: /actions\/runs\?/, statuses: [502] }] });
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual(s.collected, ['501/1']);
    assert.deepEqual(waits, [1000, 1000, 2000], 'one for the list, two for the attempt');
    assert.deepEqual(readCheckpoint(out, REPO).attempts['501/1'], { state: 'collected', tries: 1, artifacts: 1 });
  }));

test('a failure that outlasts its retries is recorded and tried again next time', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    let api = fakeApi([makeRun(601)], { failures: [{ match: /attempts\/1$/, statuses: [500, 500, 500, 500] }] });
    let s = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual(s.failed, [{ key: '601/1', code: 'metadata-unreadable' }]);
    assert.deepEqual(waits, [1000, 2000, 4000]);
    assert.deepEqual(readCheckpoint(out, REPO).attempts['601/1'], { state: 'failed', tries: 1, code: 'metadata-unreadable' });
    s = await backfill({ transport: fakeApi([makeRun(601)]).transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual(s.collected, ['601/1']);
    assert.deepEqual(readCheckpoint(out, REPO).attempts['601/1'], { state: 'collected', tries: 2, artifacts: 1 });
  }));

test('a permanent failure is not retried', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    const { transport } = fakeApi([makeRun(701)], { failures: [{ match: /attempts\/1$/, statuses: [404] }] });
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual(s.failed, [{ key: '701/1', code: 'metadata-unreadable' }]);
    assert.deepEqual(waits, []);
  }));

test('a download that fails transiently is retried, and is not stored while it keeps failing', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    let { transport } = fakeApi([makeRun(801)], { failures: [{ match: /blob\//, statuses: [503] }] });
    let s = await backfill({ transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual([s.collected, waits], [['801/1'], [1000]]);
    assert.equal(JSON.parse(readFileSync(join(out, '801', '1', 'report', 'record.json'), 'utf8')).outcome, 'unbound');
    // Storage keeps failing with a status that may pass: the attempt is not stored, and is tried again later.
    ({ transport } = fakeApi([makeRun(802)], { failures: [{ match: /blob\//, statuses: [503, 503, 503, 503] }] }));
    s = await backfill({ transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.failed, [{ key: '802/1', code: 'download-transient' }]);
    assert.equal(existsSync(join(out, '802')), false);
    s = await backfill({ transport: fakeApi([makeRun(802)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['802/1']);
    assert.deepEqual(readCheckpoint(out, REPO).attempts['802/1'], { state: 'collected', tries: 2, artifacts: 1 });
  }));

test('a download that fails permanently is stored at once as a missing receipt', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    const { transport } = fakeApi([makeRun(803)], { failures: [{ match: /blob\//, statuses: [404] }] });
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual([s.collected, waits], [['803/1'], []]);
    const r = JSON.parse(readFileSync(join(out, '803', '1', 'report', 'record.json'), 'utf8'));
    assert.deepEqual([r.outcome, r.problems], ['missing', ['download-failed']]);
  }));

test('a rate-limited download waits as long as storage asks', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    const { transport } = fakeApi([makeRun(805)], { failures: [{ match: /blob\//, statuses: [{ status: 429, headers: { 'retry-after': '7' } }] }] });
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual([s.collected, waits], [['805/1'], [7000]]);
  }));

test('rate limits answered with 403 are retried after the wait the server asks for', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    // Each signal on its own: the primary limit (remaining 0, wait until reset), a secondary limit (retry-after), and 429.
    const primary = { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(1_000_000 + 3) } };
    const secondary = { status: 403, headers: { 'retry-after': '2' } };
    const reset = { status: 429, headers: { 'x-ratelimit-reset': String(1_000_000 + 5) } };
    const { transport } = fakeApi([makeRun(811)], { now: () => 1_000_000_000, failures: [{ match: /attempts\/1$/, statuses: [primary, secondary, reset] }] });
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep, retries: 3 });
    assert.deepEqual([s.collected, waits], [['811/1'], [3000, 2000, 5000]]);
    // A plain 403 is permanent.
    const plain = await backfill({ transport: fakeApi([makeRun(812)], { failures: [{ match: /attempts\/1$/, statuses: [403] }] }).transport, repository: REPO, outDir: tmp(), sleep: recorder().sleep });
    assert.deepEqual(plain.failed, [{ key: '812/1', code: 'metadata-unreadable' }]);
  }));

test('a rate limit longer than a minute stops the invocation and keeps the checkpoint', () =>
  withStore(async (out) => {
    const long = { status: 403, headers: { 'x-ratelimit-remaining': '0', 'retry-after': '3600' } };
    const { waits, sleep } = recorder();
    const s = await backfill({ transport: fakeApi([makeRun(821), makeRun(822)], { failures: [{ match: /runs\/822\/attempts\/1$/, statuses: [long] }] }).transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual([s.collected, s.stopped, waits], [['821/1'], 'rate-limited', []]);
    const c = readCheckpoint(out, REPO);
    assert.equal(c.attempts['822/1'], undefined, 'not marked failed: nothing was wrong with it');
    assert.deepEqual(c.cursor, { next: 1, done: false }, 'the cursor does not move on a stopped invocation');
    // The run list itself rate-limited past its retries also stops cleanly.
    const many = Array.from({ length: 4 }, () => ({ status: 429 }));
    const listStop = await backfill({ transport: fakeApi([makeRun(823)], { failures: [{ match: /actions\/runs\?/, statuses: many }] }).transport, repository: REPO, outDir: tmp(), sleep: recorder().sleep });
    assert.equal(listStop.stopped, 'rate-limited');
    // So does an attempt's metadata rate-limited past its retries, with short waits each time.
    const short = Array.from({ length: 4 }, () => ({ status: 429, headers: { 'retry-after': '1' } }));
    const metaOut = tmp();
    const metaStop = await backfill({ transport: fakeApi([makeRun(824)], { failures: [{ match: /attempts\/1$/, statuses: short }] }).transport, repository: REPO, outDir: metaOut, sleep: recorder().sleep });
    assert.deepEqual([metaStop.stopped, metaStop.failed], ['rate-limited', []]);
    assert.equal(readCheckpoint(metaOut, REPO).attempts['824/1'], undefined);
  }));

test('CI24-11: expired artifacts get a missing receipt', () =>
  withStore(async (out) => {
    const run = makeRun(901);
    run.attempts[0].artifacts[0].expired = true;
    const s = await backfill({ transport: fakeApi([run]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['901/1']);
    const r = JSON.parse(readFileSync(join(out, '901', '1', '_run.json'), 'utf8'));
    assert.deepEqual(r.artifacts, [{ id: eventId(REPO, '901', 1, 'report'), name: 'report', outcome: 'missing', problems: ['expired'] }]);
  }));

test('backoff doubles from one second and stops at thirty', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(backoff), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

// ---------------------------------------------------------------- run list

test('the run list is paged and bounded, and sends no filter that would cap it at 1,000', async () => {
  const runs = Array.from({ length: 250 }, (_, i) => makeRun(1000 + i));
  const api = fakeApi(runs);
  const part = await listRuns(api.transport, { repository: REPO, from: 1, count: 2 });
  assert.deepEqual([part.runs.length, part.settled, part.last, part.end], [200, 3, 2, false]);
  const rest = await listRuns(fakeApi(runs).transport, { repository: REPO, from: 3, count: 5 });
  assert.deepEqual([rest.runs.length, rest.settled, rest.last, rest.end], [50, 4, 3, true]);
  assert.ok(api.calls.every((c) => /^\/repos\/Scenographist\/scenographist\/actions\/runs\?per_page=100&page=\d+$/.test(c)), api.calls.join(' '));
  const narrowed = fakeApi(runs);
  await listRuns(narrowed.transport, { repository: REPO, workflow: 'ci.yml' });
  assert.deepEqual(narrowed.calls, ['/repos/Scenographist/scenographist/actions/workflows/ci.yml/runs?per_page=100&page=1']);
  // A run still in progress holds the settled page back to its own page.
  runs[10].status = 'in_progress'; // id 1010, on page 3 (newest first)
  const held = await listRuns(fakeApi(runs).transport, { repository: REPO, from: 1, count: 3 });
  assert.deepEqual([held.settled, held.runs.length], [3, 249]);
});

test('the cursor walks the whole history across invocations, past 1,000 runs', () =>
  withStore(async (out) => {
    const runs = Array.from({ length: 250 }, (_, i) => makeRun(5000 + i, 1, { attempts: [{ ...window(1), artifacts: [] }] }));
    const seen = [];
    for (let n = 0; n < 3; n++) {
      const s = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
      seen.push([s.collected.length, s.complete, readCheckpoint(out, REPO).cursor]);
    }
    assert.deepEqual(seen, [
      [100, false, { next: 2, done: false }],
      [100, false, { next: 3, done: false }],
      [50, true, { next: 4, done: true }],
    ]);
    assert.equal(Object.keys(readCheckpoint(out, REPO).attempts).length, 250);
    // Once done, only the newest page is read: new runs are still picked up.
    runs.push(makeRun(9999, 1, { attempts: [{ ...window(1), artifacts: [] }] }));
    const api = fakeApi(runs);
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['9999/1']);
    assert.deepEqual(api.calls.filter((c) => c.includes('/actions/runs?')), ['/repos/Scenographist/scenographist/actions/runs?per_page=100&page=1']);
  }));

test('a failed attempt behind the cursor is tried again by key', () =>
  withStore(async (out) => {
    const runs = Array.from({ length: 150 }, (_, i) => makeRun(8000 + i, 1, { attempts: [{ ...window(1), artifacts: [] }] }));
    // 8000 is the oldest run, on page 2; its metadata fails for one whole invocation.
    const failing = { match: /runs\/8000\/attempts\/1$/, statuses: [500, 500, 500, 500] };
    const first = await backfill({ transport: fakeApi(runs, { failures: [failing] }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([first.failed, first.complete], [[{ key: '8000/1', code: 'metadata-unreadable' }], true]);
    // The walk is complete and page 2 is never read again, but the attempt is.
    const api = fakeApi(runs);
    const second = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(second.collected, ['8000/1']);
    assert.ok(!api.calls.some((c) => c.endsWith('page=2')));
    assert.deepEqual(readCheckpoint(out, REPO).attempts['8000/1'], { state: 'collected', tries: 2, artifacts: 0 });
  }));

test('a run in progress holds the cursor until it completes', () =>
  withStore(async (out) => {
    const runs = Array.from({ length: 150 }, (_, i) => makeRun(7000 + i, 1, { attempts: [{ ...window(1), artifacts: [] }] }));
    runs[20].status = 'in_progress'; // page 2
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(readCheckpoint(out, REPO).cursor, { next: 2, done: false });
    runs[20].status = 'completed';
    const s = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.complete], [['7020/1'], true]);
  }));

test('a run seen on two pages is kept once, with its highest attempt', async () => {
  const pages = [
    { total_count: 101, workflow_runs: [...Array.from({ length: 99 }, (_, i) => ({ id: 2000 - i, run_attempt: 1, status: 'completed' })), { id: 1500, run_attempt: 1, status: 'completed' }] },
    { total_count: 101, workflow_runs: [{ id: 1500, run_attempt: 2, status: 'completed' }] },
  ];
  const transport = { getJson: async (path) => pages[Number(new URL(path, 'https://x').searchParams.get('page')) - 1] };
  const { runs } = await listRuns(transport, { repository: REPO, from: 1, count: 3 });
  assert.equal(runs.length, 100);
  assert.deepEqual(runs.find((r) => r.id === '1500'), { id: '1500', attempts: 2 });
  // Whichever page comes first, the highest attempt wins.
  [pages[0].workflow_runs[99].run_attempt, pages[1].workflow_runs[0].run_attempt] = [2, 1];
  const again = await listRuns(transport, { repository: REPO, from: 1, count: 3 });
  assert.deepEqual(again.runs.find((r) => r.id === '1500'), { id: '1500', attempts: 2 });
});

test('a malformed run list is refused', async () => {
  for (const body of [{}, { total_count: 1, workflow_runs: [{ id: 'x', run_attempt: 1 }] }, { total_count: 1, workflow_runs: [{ id: 1, run_attempt: 0 }] }]) {
    await assert.rejects(listRuns({ getJson: async () => body }, { repository: REPO }), { code: 'runs-unreadable' });
  }
  // Through backfill: refused at once, with no retry.
  const { waits, sleep } = recorder();
  await assert.rejects(backfill({ transport: { getJson: async () => ({}) }, repository: REPO, outDir: tmp(), sleep }), { code: 'runs-unreadable' });
  assert.deepEqual(waits, []);
});

test('a listing that ends on a full page is read to its end without an extra request', async () => {
  const runs = Array.from({ length: 200 }, (_, i) => makeRun(3000 + i, 1, { attempts: [{ ...window(1), artifacts: [] }] }));
  const api = fakeApi(runs);
  const r = await listRuns(api.transport, { repository: REPO, from: 1, count: 10 });
  assert.deepEqual([r.runs.length, r.settled, r.last, r.end, api.calls.length], [200, 3, 2, true, 2]);
});

test('the newest page and the history are merged with the highest attempt seen', () =>
  withStore(async (out) => {
    // The newest page is read first; the history page read next is a stale copy that shows fewer attempts.
    const run = makeRun(960, 2);
    const api = fakeApi([run]);
    let lists = 0;
    const transport = {
      ...api.transport,
      getJson: async (path) => {
        const body = await api.transport.getJson(path);
        if (path.includes('/actions/runs?') && ++lists === 2) body.workflow_runs[0].run_attempt = 1;
        return body;
      },
    };
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['960/1', '960/2']);
  }));

test('an attempt written by another process during the download is recovered, not overwritten', () =>
  withStore(async (out) => {
    const run = makeRun(970);
    let raced = false;
    const api = fakeApi([run], {
      onFetch: async (url) => {
        if (raced || !url.pathname.startsWith('/blob/')) return;
        raced = true;
        // Another collector finishes the same attempt while this one downloads.
        writeCollection(out, await collectRun(fakeApi([run]).transport, { repository: REPO, runId: '970', attempt: 1 }));
      },
    });
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.recovered], [[], ['970/1']]);
    assert.deepEqual(readCheckpoint(out, REPO).attempts['970/1'], { state: 'collected', tries: 1, artifacts: 1 });
  }));

test('runs with too many attempts are capped and reported', () =>
  withStore(async (out) => {
    const s = await backfill({ transport: fakeApi([makeRun(3001, 21)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.tooManyAttempts, ['3001']);
    assert.equal(s.collected.length, 20);
  }));

// ---------------------------------------------------------------- checkpoint

test('the checkpoint is strict and is never reset', () =>
  withStore(async (out) => {
    const good = emptyCheckpoint(REPO);
    good.attempts['12/1'] = { state: 'collected', tries: 1, artifacts: 0 };
    good.attempts['3/2'] = { state: 'failed', tries: 2, code: 'store-error' };
    assert.deepEqual(validateCheckpoint(good, REPO), []);
    writeCheckpoint(out, good);
    const text = readFileSync(join(out, CHECKPOINT_FILE), 'utf8');
    assert.ok(text.indexOf('"3/2"') < text.indexOf('"12/1"'), 'numeric order, deterministic bytes');
    assert.deepEqual(readCheckpoint(out, REPO), { schema: SCHEMA, repository: REPO, workflow: null, cursor: { next: 1, done: false }, attempts: { '3/2': good.attempts['3/2'], '12/1': good.attempts['12/1'] } });
    assert.deepEqual(readdirSync(out), [CHECKPOINT_FILE], 'no temporary file left');

    const bad = [
      { ...good, extra: 1 },
      { ...good, schema: 'v0' },
      { ...good, workflow: '../ci.yml' },
      { ...good, cursor: { next: 0, done: false } },
      { ...good, cursor: { next: 1, done: 'no' } },
      { ...good, cursor: { next: 1 } },
      { ...good, attempts: [] },
      { ...good, attempts: { '1/1': null } },
      { ...good, attempts: { '0/1': { state: 'collected', tries: 1, artifacts: 0 } } },
      { ...good, attempts: { '1/1': { state: 'done', tries: 1, artifacts: 0 } } },
      { ...good, attempts: { '1/1': { state: 'collected', tries: 0, artifacts: 0 } } },
      { ...good, attempts: { '1/1': { state: 'collected', tries: 1 } } },
      { ...good, attempts: { '1/1': { state: 'failed', tries: 1, code: 'Bad Code' } } },
      { ...good, attempts: { '1/1': { state: 'failed', tries: 1, code: 'x', artifacts: 1 } } },
      { ...good, attempts: { '1/1': { state: 'collected', tries: 1, artifacts: 0, code: 'x' } } },
    ];
    for (const c of bad) assert.notDeepEqual(validateCheckpoint(c, REPO), [], JSON.stringify(c));
    assert.deepEqual(validateCheckpoint(good, 'other/repo'), ['repository']);

    // A duplicate key that JSON.parse would quietly resolve is refused, and so is a null entry.
    const duplicate = `{"schema":"${SCHEMA}","repository":"${REPO}","workflow":null,"cursor":{"next":1,"done":false},"attempts":[],"attempts":[{"key":"1/1","state":"collected","tries":1,"artifacts":0}]}`;
    for (const text of ['{"schema":1,"schema":2}', '{', JSON.stringify(bad[1]), JSON.stringify(bad[7]), duplicate]) {
      writeFileSync(join(out, CHECKPOINT_FILE), text);
      await assert.rejects(backfill({ transport: fakeApi([makeRun(1)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-invalid' }, text);
      assert.equal(readFileSync(join(out, CHECKPOINT_FILE), 'utf8'), text, 'left as it was');
    }
    // In the file, attempts are a sorted list; an object, a repeated key or a bad key is refused.
    const head = `"schema":"${SCHEMA}","repository":"${REPO}","workflow":null,"cursor":{"next":1,"done":false}`;
    const entry = (key) => `{"key":"${key}","state":"collected","tries":1,"artifacts":0}`;
    for (const attempts of ['{}', `[${entry('1/1')},${entry('1/1')}]`, `[${entry('__proto__')}]`, '[{"state":"collected","tries":1,"artifacts":0}]', '[null]', `[${entry('1/1')}]`.replace('"artifacts":0', '"artifacts":0,"key2":1')]) {
      const text = `{${head},"attempts":${attempts}}`;
      writeFileSync(join(out, CHECKPOINT_FILE), text);
      assert.throws(() => readCheckpoint(out, REPO), { code: 'checkpoint-invalid' }, text);
    }
    writeCheckpoint(out, good);
    await assert.rejects(backfill({ transport: fakeApi([]).transport, repository: 'other/repo', outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-invalid' });
    // The cursor belongs to one listing: another workflow filter is refused.
    await assert.rejects(backfill({ transport: fakeApi([]).transport, repository: REPO, workflow: 'ci.yml', outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-scope' });
    // An invalid checkpoint is never written.
    assert.throws(() => writeCheckpoint(out, bad[7]), { code: 'checkpoint-invalid' });
    assert.equal(readCheckpoint(out, REPO).attempts['12/1'].state, 'collected');
  }));

test('the checkpoint refuses to grow past its entry limit, and the backfill stops there', () =>
  withStore(async (out) => {
    const full = emptyCheckpoint(REPO);
    for (let i = 1; i <= 100_000; i++) full.attempts[`${i}/1`] = { state: 'collected', tries: 1, artifacts: 0 };
    writeCheckpoint(out, full);
    const over = { ...full, attempts: { ...full.attempts, '100001/1': { state: 'collected', tries: 1, artifacts: 0 } } };
    const before = readFileSync(join(out, CHECKPOINT_FILE));
    assert.throws(() => writeCheckpoint(out, over), { code: 'checkpoint-full' });
    assert.ok(readFileSync(join(out, CHECKPOINT_FILE)).equals(before));
    const s = await backfill({ transport: fakeApi([makeRun(200_000)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.stopped], [[], 'checkpoint-full']);
    assert.equal(existsSync(join(out, '200000')), false);
  }));

test('a checkpoint that cannot be renamed into place leaves no temporary file', () =>
  withStore(async (out) => {
    mkdirSync(join(out, CHECKPOINT_FILE, 'blocker'), { recursive: true });
    assert.throws(() => writeCheckpoint(out, emptyCheckpoint(REPO)));
    assert.deepEqual(readdirSync(out), [CHECKPOINT_FILE]);
  }));

test('options are checked before any call', async () => {
  const api = fakeApi([]);
  const base = { transport: api.transport, repository: REPO, outDir: '/nonexistent-backfill-dir' };
  for (const over of [{ transport: null }, { repository: 'x' }, { outDir: '' }, { workflow: '../ci.yml' }, { retries: 11 }, { retries: -1 }, { pages: 0 }, { pages: 11 }]) {
    await assert.rejects(backfill({ ...base, ...over }), { code: 'bad-request' }, JSON.stringify(over));
  }
  assert.deepEqual(api.calls, []);
});

test('the CLI refuses bad arguments without any network call', () => {
  for (const args of [[], [REPO], [REPO, '--out'], [REPO, '--out', '/tmp/x', '--pages', 'many'], [REPO, '--bogus', 'x']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^backfill: bad-request\n$/);
  }
});
