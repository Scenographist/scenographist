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
import { makeTransport, eventId } from './collector.mjs';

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
function fakeApi(runs, { failures = [] } = {}) {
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
    for (const f of failures) if (f.match.test(url.href) && f.statuses.length) return new Response(null, { status: f.statuses.shift() });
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
  return { transport: makeTransport({ fetch, token: 'test-token' }), calls };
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
    assert.deepEqual(s, { collected: ['101/1', '102/1', '102/2'], recovered: [], skipped: 0, failed: [], tooManyAttempts: [], complete: true });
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
    assert.deepEqual(s, { collected: [], recovered: [], skipped: 3, failed: [], tooManyAttempts: [], complete: true });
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
    const s = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.recovered, s.skipped], [[], ['302/1'], 1]);
    assert.deepEqual(snapshot(join(out, '302')), before, 'kept, not rewritten');
    assert.equal(readCheckpoint(out, REPO).attempts['302/1'].state, 'collected');
  }));

test('a stored attempt that is not this run is a failure, not a recovery', () =>
  withStore(async (out) => {
    mkdirSync(join(out, '401', '1'), { recursive: true });
    writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify({ schema: 'sceno.intelligence.collection/v1', repository: 'other/repo', run: { id: '401', attempt: 1 } }));
    const s = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.failed, [{ key: '401/1', code: 'store-mismatch' }]);
    // An empty claim left by a crash between mkdir and rename is not taken for a collection either.
    rmSync(join(out, '401', '1', '_run.json'));
    const again = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(again.failed, [{ key: '401/1', code: 'store-mismatch' }]);
    assert.deepEqual(readCheckpoint(out, REPO).attempts['401/1'], { state: 'failed', tries: 2, code: 'store-mismatch' });
    // The right repository and run but another attempt is not this attempt.
    writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify({ schema: 'sceno.intelligence.collection/v1', repository: REPO, run: { id: '401', attempt: 2 } }));
    const third = await backfill({ transport: fakeApi([makeRun(401)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(third.failed, [{ key: '401/1', code: 'store-mismatch' }]);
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

test('a download that fails transiently is retried before it becomes a missing receipt', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    let { transport } = fakeApi([makeRun(801)], { failures: [{ match: /blob\//, statuses: [503] }] });
    let s = await backfill({ transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual([s.collected, waits], [['801/1'], [1000]]);
    assert.equal(JSON.parse(readFileSync(join(out, '801', '1', 'report', 'record.json'), 'utf8')).outcome, 'unbound');
    // Storage keeps failing: stored as missing, never as a pass.
    ({ transport } = fakeApi([makeRun(802)], { failures: [{ match: /blob\//, statuses: [503, 503, 503, 503] }] }));
    s = await backfill({ transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['802/1']);
    const r = JSON.parse(readFileSync(join(out, '802', '1', 'report', 'record.json'), 'utf8'));
    assert.deepEqual([r.outcome, r.problems], ['missing', ['download-failed']]);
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

test('the run list is paged, bounded and deduplicated', async () => {
  const runs = Array.from({ length: 250 }, (_, i) => makeRun(1000 + i));
  const api = fakeApi(runs);
  const part = await listRuns(api.transport, { repository: REPO, pages: 2 });
  assert.deepEqual([part.runs.length, part.complete, part.total], [200, false, 250]);
  const all = await listRuns(fakeApi(runs).transport, { repository: REPO, pages: 3 });
  assert.deepEqual([all.runs.length, all.complete], [250, true]);
  // A workflow and branch narrow the walk.
  const narrowed = fakeApi(runs);
  await listRuns(narrowed.transport, { repository: REPO, workflow: 'ci.yml', branch: 'main', pages: 1 });
  assert.match(narrowed.calls[0], /^\/repos\/Scenographist\/scenographist\/actions\/workflows\/ci\.yml\/runs\?per_page=100&status=completed&branch=main&page=1$/);
});

test('a run seen on two pages is kept once, with its highest attempt', async () => {
  const pages = [
    { total_count: 101, workflow_runs: [...Array.from({ length: 99 }, (_, i) => ({ id: 2000 - i, run_attempt: 1, status: 'completed' })), { id: 1500, run_attempt: 1, status: 'completed' }] },
    { total_count: 101, workflow_runs: [{ id: 1500, run_attempt: 2, status: 'completed' }] },
  ];
  const transport = { getJson: async (path) => pages[Number(new URL(path, 'https://x').searchParams.get('page')) - 1] };
  const { runs } = await listRuns(transport, { repository: REPO, pages: 3 });
  assert.equal(runs.length, 100);
  assert.deepEqual(runs.find((r) => r.id === '1500'), { id: '1500', attempts: 2 });
  // Whichever page comes first, the highest attempt wins.
  [pages[0].workflow_runs[99].run_attempt, pages[1].workflow_runs[0].run_attempt] = [2, 1];
  const again = await listRuns(transport, { repository: REPO, pages: 3 });
  assert.deepEqual(again.runs.find((r) => r.id === '1500'), { id: '1500', attempts: 2 });
});

test('a malformed run list is refused', async () => {
  for (const body of [{}, { total_count: 1, workflow_runs: [{ id: 'x', run_attempt: 1 }] }, { total_count: 1, workflow_runs: [{ id: 1, run_attempt: 0 }] }]) {
    await assert.rejects(listRuns({ getJson: async () => body }, { repository: REPO }), { code: 'runs-unreadable' });
  }
});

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
    assert.deepEqual(readCheckpoint(out, REPO), { schema: SCHEMA, repository: REPO, attempts: { '3/2': good.attempts['3/2'], '12/1': good.attempts['12/1'] } });
    assert.deepEqual(readdirSync(out), [CHECKPOINT_FILE], 'no temporary file left');

    const bad = [
      { ...good, extra: 1 },
      { ...good, schema: 'v0' },
      { ...good, attempts: [] },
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

    // A duplicate key that JSON.parse would quietly resolve is refused.
    const duplicate = `{"schema":"${SCHEMA}","repository":"${REPO}","attempts":{},"attempts":{"1/1":{"state":"collected","tries":1,"artifacts":0}}}`;
    for (const text of ['{"schema":1,"schema":2}', '{', JSON.stringify(bad[1]), duplicate]) {
      writeFileSync(join(out, CHECKPOINT_FILE), text);
      await assert.rejects(backfill({ transport: fakeApi([makeRun(1)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-invalid' });
      assert.equal(readFileSync(join(out, CHECKPOINT_FILE), 'utf8'), text, 'left as it was');
    }
    writeCheckpoint(out, good);
    await assert.rejects(backfill({ transport: fakeApi([]).transport, repository: 'other/repo', outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-invalid' });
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
  for (const over of [{ transport: null }, { repository: 'x' }, { outDir: '' }, { workflow: '../ci.yml' }, { branch: 'a b' }, { retries: 11 }, { retries: -1 }, { pages: 0 }, { pages: 11 }]) {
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
