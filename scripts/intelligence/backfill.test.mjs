// Tests for durable backfill (SCENO-INT-16, #596). Offline: a fake fetch
// serves synthetic responses shaped like the REST API, with injectable
// failures. No token, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, lstatSync, renameSync, symlinkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SCHEMA, checkStore, CHECKPOINT_FILE, RECHECK_FILE, RECHECK_SCHEMA, readRecheck, backfill, backoff, readRunPage, readCheckpoint, writeCheckpoint, validateCheckpoint, emptyCheckpoint } from './backfill.mjs';
import { LIMITS as BOUNDS } from './bounded-input.mjs';
import { makeTransport, eventId, collectRun, runRecordOf, storable, validateCollectionRecord, writeCollection } from './collector.mjs';

test('a checkpoint that does not fit on the disk is an error, and the last good one stays', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'backfill-full-'));
  try {
    const code = `process.on('SIGXFSZ', () => {});
      const { writeCheckpoint, emptyCheckpoint } = await import(process.env.MODULE);
      const c = emptyCheckpoint('a/b');
      const entry = { state: 'collected', tries: 1, artifacts: 1 };
      c.attempts['1/1'] = entry;
      writeCheckpoint(process.env.AT, c);
      for (let i = 2; i < 4000; i++) c.attempts[i + '/1'] = entry;
      try { writeCheckpoint(process.env.AT, c); console.log('no error'); } catch (e) { console.log(e.code); }`;
    const r = spawnSync('sh', ['-c', 'ulimit -f 128; exec "$NODE" --input-type=module -'], { encoding: 'utf8', input: code, env: { NODE: process.execPath, MODULE: new URL('./backfill.mjs', import.meta.url).href, AT: dir } });
    assert.equal(r.stdout, 'EFBIG\n', r.stderr);
    assert.deepEqual(Object.keys(readCheckpoint(dir, 'a/b').attempts), ['1/1']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
    if ((m = /\/actions\/runs\/(\d+)$/.exec(url.pathname))) {
      const run = runs.find((r) => r.id === Number(m[1]));
      return run ? json({ id: run.id, run_attempt: run.attempts.length, status: run.status }) : new Response(null, { status: 404 });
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
    assert.deepEqual(s, { collected: ['101/1', '102/1', '102/2'], recovered: [], skipped: 0, failed: [], gaveUp: 0, tooManyAttempts: [], pending: 1, complete: true, stopped: null });
    // The run still in progress is kept as pending; it does not hold the walk back.
    const c = readCheckpoint(out, REPO);
    assert.deepEqual([c.walk, c.pending], [{ newest: { id: '103', rank: 3 }, oldest: { id: '101', rank: 1 }, done: true }, ['103']]);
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
    assert.deepEqual(s, { collected: [], recovered: [], skipped: 3, failed: [], gaveUp: 0, tooManyAttempts: [], pending: 0, complete: true, stopped: null });
    assert.deepEqual(snapshot(out), before);
    assert.deepEqual(api.calls, ['/repos/Scenographist/scenographist/actions/runs?per_page=100&page=1'], 'only the newest page is read');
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

// ---------------------------------------------------------------- re-runs behind page 1

const listPages = (api) => api.calls.filter((c) => c.includes('/actions/runs?')).map((c) => Number(/page=(\d+)$/.exec(c)[1]));
const rerun = (run) => run.attempts.push({ ...window(2), artifacts: [{ name: 'report', bytes: report(`${run.id}/2`), createdAt: during(2) }] });

test('a re-run of the oldest run, long behind page 1, is collected beside its first attempt', () =>
  withStore(async (out) => {
    const runs = range(1000, 250);
    runs[0] = makeRun(1000);
    const go = (opts = {}) => {
      const api = fakeApi(runs);
      return backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep, ...opts }).then((s) => ({ s, pages: listPages(api) }));
    };
    const first = await go();
    assert.deepEqual([first.s.complete, first.pages, existsSync(join(out, RECHECK_FILE))], [true, [1, 2, 3], false], 'the invocation that completes the walk does not read it twice');
    const before = snapshot(join(out, '1000', '1'));
    rerun(runs[0]);
    const { s, pages } = await go();
    assert.deepEqual([s.collected, s.failed, s.stopped, pages], [['1000/2'], [], null, [1, 2, 3]]);
    assert.deepEqual(snapshot(join(out, '1000', '1')), before);
    assert.equal(readFileSync(join(out, '1000', '2', 'report', 'files', 'report.json'), 'utf8'), '{"text":"1000/2"}\n');
    assert.equal(readRecheck(out, REPO), null, 'the pass is finished: the next one starts from page 2');
    assert.deepEqual((await go()).s.collected, []);
  }));

test('a recheck resumes where the page budget ended, also after new runs and deletions', () =>
  withStore(async (out) => {
    const runs = range(1000, 450);
    const go = async (pages) => {
      const api = fakeApi(runs);
      const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, pages, sleep: recorder().sleep });
      return [s.collected, listPages(api)];
    };
    await go(10);
    rerun(runs[0]);
    assert.deepEqual(await go(1), [[], [1, 2]]);
    assert.equal(readRecheck(out, REPO), 250);
    // 30 new runs use this invocation's page: no recheck, and the place is kept.
    runs.push(...range(2000, 30));
    assert.deepEqual((await go(1))[1], [1]);
    assert.equal(readRecheck(out, REPO), 250);
    // Rank 250 of 480 is on page 3. Runs 1210 to 1249 are rechecked last, whatever arrived.
    rerun(runs[249]);
    assert.deepEqual(await go(1), [['1249/2'], [1, 3]]);
    assert.equal(readRecheck(out, REPO), 180);
    // 40 of the newest are deleted: the same runs are found on an earlier page.
    runs.splice(440, 40);
    assert.deepEqual(await go(1), [[], [1, 3]]);
    assert.deepEqual(await go(1), [[], [1, 4]]);
    assert.deepEqual(await go(1), [['1000/2'], [1, 5]]);
    assert.equal(readRecheck(out, REPO), null);
  }));

test('a re-run in progress behind page 1 is pending, then collected by ID', () =>
  withStore(async (out) => {
    const runs = range(1000, 150);
    const go = () => backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    await go();
    rerun(runs[0]);
    runs[0].status = 'in_progress';
    const s = await go();
    assert.deepEqual([s.collected, s.pending, readCheckpoint(out, REPO).pending], [[], 1, ['1000']]);
    runs[0].status = 'completed';
    assert.deepEqual((await go()).collected, ['1000/2']);
  }));

test('a recheck position that cannot be used starts the pass again; it never stops the backfill', () =>
  withStore(async (out) => {
    const runs = range(1000, 350);
    const path = join(out, RECHECK_FILE);
    const go = async (opts = {}) => {
      const api = fakeApi(runs, opts.api);
      const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, pages: 1, retries: 0, sleep: recorder().sleep });
      return [listPages(api).at(-1), s.stopped];
    };
    for (let n = 0; n < 4; n++) await go();
    const good = { schema: RECHECK_SCHEMA, repository: REPO, workflow: null, nextRank: 50 };
    const write = (v) => writeFileSync(path, typeof v === 'string' ? v : JSON.stringify(v));
    write(good);
    assert.deepEqual(await go(), [4, null], 'the position is used');
    for (const bad of ['{', '', '[]', { ...good, schema: 'v0' }, { ...good, repository: 'other/repo' }, { ...good, workflow: 'ci.yml' }, { ...good, nextRank: 0 }, { ...good, nextRank: '50' }, { ...good, extra: 1 }]) {
      write(bad);
      assert.equal(readRecheck(out, REPO), null, JSON.stringify(bad));
      assert.deepEqual(await go(), [2, null], JSON.stringify(bad));
    }
    // A rank above the list, as after many deletions, reads page 2.
    write({ ...good, nextRank: 9999 });
    assert.deepEqual(await go(), [2, null]);
    // A rate limit while rechecking stops the invocation and keeps the place.
    write(good);
    assert.deepEqual(await go({ api: { failures: [{ match: /page=4$/, statuses: [429] }] } }), [4, 'rate-limited']);
    assert.equal(readRecheck(out, REPO), 50);
    // So does one met while collecting a new attempt, not only while reading the list.
    rerun(runs[0]);
    assert.deepEqual(await go({ api: { failures: [{ match: /runs\/1000\/attempts\/2$/, statuses: [429] }] } }), [4, 'rate-limited']);
    assert.equal(readRecheck(out, REPO), 50);
  }));

test('a recheck ends at the last run: no page past a full last one, none for a one-page list, and a count too high ends it too', () =>
  withStore(async (out) => {
    const go = async (runs, dir, inflate = 0) => {
      const api = fakeApi(runs);
      const transport = { ...api.transport, getJson: async (path) => {
        const body = await api.transport.getJson(path);
        return path.includes('/actions/runs?') ? { ...body, total_count: body.total_count + inflate } : body;
      } };
      await backfill({ transport, repository: REPO, outDir: join(out, dir), sleep: recorder().sleep });
      return listPages(api);
    };
    await go(range(1000, 300), 'full');
    assert.deepEqual(await go(range(1000, 300), 'full'), [1, 2, 3]);
    await go(range(1000, 100), 'one');
    assert.deepEqual(await go(range(1000, 100), 'one'), [1]);
    assert.equal(existsSync(join(out, 'one', RECHECK_FILE)), false);
    await go(range(1000, 250), 'high');
    // The walk first looks for its anchor (pages 1 and 2 again); then the recheck reads 2 and 3.
    const high = await go(range(1000, 250), 'high', 150);
    assert.deepEqual([high.at(-1), Math.max(...high)], [3, 3], 'the short page is the end, whatever the count says');
    assert.equal(readRecheck(join(out, 'high'), REPO), null);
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
    // The wrong schema is not this collection either.
    writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify({ schema: 'v0', repository: REPO, run: { id: '401', attempt: 1 }, artifacts: [] }));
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
    const { transport } = fakeApi([makeRun(401)]);
    const collected = await collectRun(transport, { repository: REPO, runId: '401', attempt: 1 });
    writeFileSync(join(out, '401', '1', '_run.json'), JSON.stringify(runRecordOf({ ...collected, artifacts: [] })));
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

test('a partly restored attempt is not recovered: each listed record and stored file is checked', () =>
  withStore(async (out) => {
    const runs = [makeRun(311)];
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    const base = join(out, '311', '1');
    const stored = JSON.parse(readFileSync(join(base, 'report', 'record.json'), 'utf8')).members.filter((m) => m.stored);
    assert.ok(stored.length > 0, 'the fixture stores files');
    const forget = () => {
      const c = readCheckpoint(out, REPO);
      delete c.attempts['311/1'];
      writeCheckpoint(out, c);
    };
    const run = () => backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    const record = readFileSync(join(base, 'report', 'record.json'));
    const file = join(base, 'report', 'files', stored[0].path);
    const text = readFileSync(file);
    // Each way a restore can be incomplete or altered; the store is left as it is.
    const cases = [
      ['record.json removed', () => rmSync(join(base, 'report', 'record.json')), () => writeFileSync(join(base, 'report', 'record.json'), record)],
      ['stored file removed', () => rmSync(file), () => writeFileSync(file, text)],
      ['stored file changed', () => writeFileSync(file, Buffer.concat([text, Buffer.from('x')])), () => writeFileSync(file, text)],
      ['record names another outcome', () => writeFileSync(join(base, 'report', 'record.json'), JSON.stringify({ ...JSON.parse(record), outcome: 'verified' })), () => writeFileSync(join(base, 'report', 'record.json'), record)],
    ];
    // Every field of the record is checked against the run record and this attempt.
    const rec = JSON.parse(record);
    const runText = readFileSync(join(base, '_run.json'));
    const changed = {
      'another schema': { schema: 'v0' },
      'another repository': { repository: 'other/repo' },
      'another run': { run: { ...rec.run, id: '312' } },
      'another attempt': { run: { ...rec.run, attempt: 2 } },
      'another ID': { id: 'x' },
      'another artifact name': { artifact: { ...rec.artifact, name: 'other' } },
      'no member list': { members: {} },
      'a stored flag that is not a boolean': { members: rec.members.map((m) => ({ ...m, stored: 'yes' })) },
      // A stored path outside the artifact's files, even with the right digest.
      'a stored path that climbs out': { members: [{ path: '../../_run.json', size: 1, sha256: 'x', stored: true, storedSha256: sha256(runText) }] },
    };
    for (const [name, over] of Object.entries(changed))
      cases.push([`record with ${name}`, () => writeFileSync(join(base, 'report', 'record.json'), JSON.stringify({ ...rec, ...over })), () => writeFileSync(join(base, 'report', 'record.json'), record)]);
    for (const [name, damage, repair] of cases) {
      forget();
      damage();
      const before = snapshot(base);
      const s = await run();
      assert.deepEqual([s.recovered, s.failed], [[], [{ key: '311/1', code: 'store-mismatch' }]], name);
      assert.deepEqual(snapshot(base), before, `${name}: kept intact`);
      repair();
    }
    // Repaired, it is recovered.
    forget();
    const fine = await run();
    assert.deepEqual([fine.recovered, fine.failed], [['311/1'], []]);
    // A refused artifact, with or without a name, is listed but has no record: still recovered.
    const r = JSON.parse(runText);
    const refused = [{ name: 'other', outcome: 'refused', problems: ['identity-mismatch'] }, { name: null, outcome: 'refused', problems: ['metadata-mismatch'] }];
    writeFileSync(join(base, '_run.json'), JSON.stringify({ ...r, artifacts: [...r.artifacts, ...refused] }));
    // So is a member that was not stored: there is no file to check.
    writeFileSync(join(base, 'report', 'record.json'), JSON.stringify({ ...rec, members: [...rec.members, { path: 'tools/x.mjs', size: 1, sha256: 'a'.repeat(64), stored: false }] }));
    forget();
    assert.deepEqual((await run()).recovered, ['311/1']);
    // A name that is not an artifact name is never joined into a path, even
    // where the path it makes holds a matching record.
    writeFileSync(join(base, '_run.json'), JSON.stringify({ ...r, artifacts: [{ ...r.artifacts[0], name: '../1/report' }] }));
    writeFileSync(join(base, 'report', 'record.json'), JSON.stringify({ ...rec, artifact: { ...rec.artifact, name: '../1/report' } }));
    forget();
    assert.deepEqual((await run()).failed, [{ key: '311/1', code: 'store-mismatch' }]);
  }));

/** One collected attempt, 312/1, and a way to recover it after changing the store. */
async function storedAttempt(out) {
  const runs = [makeRun(312)];
  const invoke = () => backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
  await invoke();
  const base = join(out, '312', '1');
  const paths = { run: join(base, '_run.json'), record: join(base, 'report', 'record.json'), file: join(base, 'report', 'files', 'report.json') };
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  return {
    base,
    paths,
    run: read(paths.run),
    record: read(paths.record),
    recover: () => {
      const c = readCheckpoint(out, REPO);
      delete c.attempts['312/1'];
      writeCheckpoint(out, c);
      return invoke();
    },
  };
}
const MISMATCH = [[], [{ key: '312/1', code: 'store-mismatch' }]];

test('recovery never follows a symbolic link, even to matching content', () =>
  withStore(async (out) => {
    const { base, paths, recover } = await storedAttempt(out);
    const elsewhere = join(out, 'elsewhere');
    for (const path of [join(out, '312'), base, paths.run, join(base, 'report'), paths.record, join(base, 'report', 'files'), paths.file]) {
      renameSync(path, elsewhere);
      symlinkSync(elsewhere, path);
      const s = await recover();
      assert.deepEqual([s.recovered, s.failed], MISMATCH, path.slice(out.length));
      assert.ok(lstatSync(path).isSymbolicLink(), 'the link is left as it was');
      rmSync(path);
      renameSync(elsewhere, path);
    }
    assert.deepEqual((await recover()).recovered, ['312/1'], 'the same content without links is recovered');
  }));

test('recovery checks outcomes, event IDs, the member list and member paths', () =>
  withStore(async (out) => {
    const { paths, run, record, recover } = await storedAttempt(out);
    const [entry] = run.artifacts;
    const [member] = record.members;
    // The run record and the artifact record agree in each case: only the value itself is wrong.
    const cases = {
      'an unknown outcome': [{ ...entry, outcome: 'passed' }, { ...record, outcome: 'passed' }],
      'an ID that is not this artifact’s': [{ ...entry, id: 'col_x' }, { ...record, id: 'col_x' }],
      'an empty string for the member list': [entry, { ...record, members: '' }],
      'a device name as an unstored path': [entry, { ...record, members: [member, { ...member, path: 'nul', stored: false }] }],
    };
    for (const [name, [a, r]] of Object.entries(cases)) {
      writeFileSync(paths.run, JSON.stringify({ ...run, artifacts: [a] }));
      writeFileSync(paths.record, JSON.stringify(r));
      const s = await recover();
      assert.deepEqual([s.recovered, s.failed], MISMATCH, name);
    }
    // An empty string is not an artifact list either.
    writeFileSync(paths.run, JSON.stringify({ ...run, artifacts: '' }));
    const none = await recover();
    assert.deepEqual([none.recovered, none.failed], MISMATCH, 'artifact list');
    const without = ({ id, ...rest }) => rest;
    // With no event ID to give it away, a name that climbs back to the real record is still refused.
    const climbing = '../1/report';
    writeFileSync(paths.run, JSON.stringify({ ...run, artifacts: [{ ...without(entry), name: climbing }] }));
    writeFileSync(paths.record, JSON.stringify({ ...without(record), artifact: { ...record.artifact, name: climbing } }));
    const climbed = await recover();
    assert.deepEqual([climbed.recovered, climbed.failed], MISMATCH, 'climbing name');
    // A record from before event IDs has none in either file, and is still recovered.
    writeFileSync(paths.run, JSON.stringify({ ...run, artifacts: [without(entry)] }));
    writeFileSync(paths.record, JSON.stringify(without(record)));
    assert.deepEqual((await recover()).recovered, ['312/1']);
  }));

test('recovery reads no file over the size limit', () =>
  withStore(async (out) => {
    const { paths, record, recover } = await storedAttempt(out);
    // One byte over the limit for a stored member, sparse on disk, with its true digest in the record.
    const size = BOUNDS.zipEntryBytes + 1;
    truncateSync(paths.file, size);
    const digest = sha256(readFileSync(paths.file));
    writeFileSync(paths.record, JSON.stringify({ ...record, members: [{ ...record.members[0], storedSha256: digest }] }));
    const s = await recover();
    assert.deepEqual([s.recovered, s.failed], MISMATCH);
  }));

test('an empty claim left by a crash inside the write is removed and the attempt collected', () =>
  withStore(async (out) => {
    // writeCollection claims with mkdir, then renames the finished attempt over the claim.
    mkdirSync(join(out, '402', '1'), { recursive: true });
    const s = await backfill({ transport: fakeApi([makeRun(402)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.failed], [['402/1'], []]);
    assert.equal(JSON.parse(readFileSync(join(out, '402', '1', '_run.json'), 'utf8')).run.id, '402');
    // A directory that is not empty and holds no matching record is never removed.
    mkdirSync(join(out, '403', '1'), { recursive: true });
    writeFileSync(join(out, '403', '1', 'note.txt'), 'kept');
    const t = await backfill({ transport: fakeApi([makeRun(403)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(t.failed, [{ key: '403/1', code: 'store-mismatch' }]);
    assert.equal(readFileSync(join(out, '403', '1', 'note.txt'), 'utf8'), 'kept');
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

test('a credential that ran out stores nothing, and the next run collects the evidence', () =>
  withStore(async (out) => {
    for (const [id, status] of [[831, 401], [832, 403], [833, 408]]) {
      const run = makeRun(id);
      const go = (failures) => backfill({ transport: fakeApi([run], { failures }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
      const s = await go([{ match: /blob\//, statuses: Array(4).fill(status) }]);
      assert.deepEqual(s.failed, [{ key: `${id}/1`, code: 'download-transient' }], String(status));
      assert.equal(existsSync(join(out, String(id), '1')), false);
      assert.deepEqual((await go([])).collected, [`${id}/1`]);
    }
  }));

test('a rate-limited download waits as long as storage asks', () =>
  withStore(async (out) => {
    const { waits, sleep } = recorder();
    const { transport } = fakeApi([makeRun(805)], { failures: [{ match: /blob\//, statuses: [{ status: 429, headers: { 'retry-after': '7' } }] }] });
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep });
    assert.deepEqual([s.collected, waits], [['805/1'], [7000]]);
  }));

test('storage still rate-limiting after the last retry stops the invocation, without marking the attempt failed', () =>
  withStore(async (out) => {
    // With no retries left, a long or a short wait asked by storage both stop cleanly.
    for (const retryAfter of ['120', '1']) {
      const dir = join(out, retryAfter);
      const limited = { status: 429, headers: { 'retry-after': retryAfter } };
      const s = await backfill({ transport: fakeApi([makeRun(806), makeRun(807)], { failures: [{ match: /blob\//, statuses: [limited] }] }).transport, repository: REPO, outDir: dir, sleep: recorder().sleep, retries: 0 });
      assert.deepEqual([s.stopped, s.failed, s.collected], ['rate-limited', [], []], retryAfter);
      const c = readCheckpoint(dir, REPO);
      assert.deepEqual(c.attempts, {}, 'not marked failed');
      assert.equal(c.walk.newest, null, 'the walk does not move past it');
      assert.equal(existsSync(join(dir, '806')), false, 'nothing stored');
    }
    // A transient download that is not rate-limited still fails the attempt, to be tried again later.
    const busy = await backfill({ transport: fakeApi([makeRun(808)], { failures: [{ match: /blob\//, statuses: [503] }] }).transport, repository: REPO, outDir: join(out, 'busy'), sleep: recorder().sleep, retries: 0 });
    assert.deepEqual([busy.stopped, busy.failed], [null, [{ key: '808/1', code: 'download-transient' }]]);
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
    assert.equal(c.walk.newest, null, 'the walk does not move past runs not yet taken');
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

// ---------------------------------------------------------------- run list and walk

const bare = (id) => makeRun(id, 1, { attempts: [{ ...window(1), artifacts: [] }] });
const range = (from, n) => Array.from({ length: n }, (_, i) => bare(from + i));

test('a run-list page sends no filter that would cap it at 1,000, and is checked', async () => {
  const api = fakeApi(range(1000, 250));
  const page = await readRunPage(api.transport, { repository: REPO, page: 3 });
  assert.deepEqual([page.total, page.runs.length, page.runs[0], page.runs.at(-1).id], [250, 50, { id: '1049', attempts: 1, completed: true }, '1000']);
  const narrowed = fakeApi([]);
  await readRunPage(narrowed.transport, { repository: REPO, workflow: 'ci.yml', page: 1 });
  assert.deepEqual([...api.calls, ...narrowed.calls], ['/repos/Scenographist/scenographist/actions/runs?per_page=100&page=3', '/repos/Scenographist/scenographist/actions/workflows/ci.yml/runs?per_page=100&page=1']);
  const run = (id, more = {}) => ({ id, run_attempt: 1, status: 'completed', ...more });
  for (const body of [
    {},
    { total_count: 1, workflow_runs: [{ id: 'x', run_attempt: 1, status: 'completed' }] },
    { total_count: 1, workflow_runs: [run(1, { run_attempt: 0 })] },
    { total_count: 1, workflow_runs: [run(1, { status: null })] },
    { total_count: 2, workflow_runs: [run(1), run(2)] }, // not newest first
    { total_count: 2, workflow_runs: [run(2), run(2)] }, // repeated
    { total_count: 101, workflow_runs: Array.from({ length: 101 }, (_, i) => run(200 - i)) },
  ]) {
    await assert.rejects(readRunPage({ getJson: async () => body }, { repository: REPO, page: 1 }), { code: 'runs-unreadable' }, JSON.stringify(body).slice(0, 80));
  }
  // Through backfill: refused at once, with no retry.
  const { waits, sleep } = recorder();
  await assert.rejects(backfill({ transport: { getJson: async () => ({}) }, repository: REPO, outDir: tmp(), sleep }), { code: 'runs-unreadable' });
  assert.deepEqual(waits, []);
});

test('the walk covers the whole history across invocations, past 1,000 runs', () =>
  withStore(async (out) => {
    const runs = range(5000, 250);
    const seen = [];
    for (let n = 0; n < 3; n++) {
      const s = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
      seen.push([s.collected.length, s.complete, readCheckpoint(out, REPO).walk.oldest]);
    }
    assert.deepEqual(seen, [
      [100, false, { id: '5150', rank: 151 }],
      [100, false, { id: '5050', rank: 51 }],
      [50, true, { id: '5000', rank: 1 }],
    ]);
    assert.equal(Object.keys(readCheckpoint(out, REPO).attempts).length, 250);
    // Once complete, only the newest page is read, and new runs are still taken.
    runs.push(bare(9999));
    const api = fakeApi(runs);
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
    assert.deepEqual(s.collected, ['9999/1']);
    assert.deepEqual(api.calls.filter((c) => c.includes('/actions/runs?')), ['/repos/Scenographist/scenographist/actions/runs?per_page=100&page=1']);
    assert.deepEqual(readCheckpoint(out, REPO).walk.newest, { id: '9999', rank: 251 });
  }));

test('more than a page of new runs between invocations leaves no gap', () =>
  withStore(async (out) => {
    const runs = range(1000, 150);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.equal(readCheckpoint(out, REPO).walk.done, true);
    // 250 new runs arrive, and 30 more arrive while the next invocations read.
    runs.push(...range(2000, 250));
    let extra = 3000;
    const collected = [];
    for (let n = 0; n < 8 && collected.length < 280; n++) {
      const api = fakeApi(runs, {
        onFetch: (url) => {
          if (extra < 3030 && url.pathname.endsWith('/actions/runs') && url.searchParams.get('page') !== '1') {
            runs.push(...range(extra, 10));
            extra += 10;
          }
        },
      });
      const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
      collected.push(...s.collected);
    }
    const expected = [...range(2000, 250), ...range(3000, 30)].map((r) => `${r.id}/1`);
    assert.deepEqual([...collected].sort(), [...expected].sort());
    assert.equal(Object.keys(readCheckpoint(out, REPO).attempts).length, 430);
  }));

test('a run that never completes is pending, and the walk moves past it', () =>
  withStore(async (out) => {
    const runs = range(7000, 150);
    runs[20].status = 'waiting'; // page 2, waiting for an approval
    const s = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected.length, s.pending, s.complete], [149, 1, true]);
    assert.deepEqual(readCheckpoint(out, REPO).pending, ['7020']);
    // Still waiting: checked by ID, kept.
    let api = fakeApi(runs);
    let again = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([again.collected, again.pending], [[], 1]);
    assert.ok(api.calls.includes('/repos/Scenographist/scenographist/actions/runs/7020'));
    // Completed, with a second attempt: both taken, and it leaves the pending list.
    runs[20].status = 'completed';
    runs[20].attempts.push({ ...window(2), artifacts: [] });
    again = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([again.collected, again.pending], [['7020/1', '7020/2'], 0]);
    // A pending run that has gone becomes a failed entry, tried and given up like any other.
    runs.push({ ...bare(7999), status: 'queued' });
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(readCheckpoint(out, REPO).pending, ['7999']);
    runs.pop();
    again = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.equal(again.pending, 0);
    assert.equal(readCheckpoint(out, REPO).attempts['7999/1'].state, 'failed');
  }));

test('the pending list is bounded', () =>
  withStore(async (out) => {
    const runs = range(100, 501).map((r) => ({ ...r, status: 'queued' }));
    const s = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 10, sleep: recorder().sleep });
    assert.equal(s.stopped, 'pending-full');
    assert.equal(readCheckpoint(out, REPO).pending.length, 500);
  }));

test('pending runs that cannot be read are kept, failed or stop the invocation, as the error says', () =>
  withStore(async (out) => {
    const runs = range(7100, 3);
    runs[1].status = 'queued';
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(readCheckpoint(out, REPO).pending, ['7101']);
    // A transient error past its retries: kept, not failed.
    let s = await backfill({ transport: fakeApi(runs, { failures: [{ match: /runs\/7101$/, statuses: [503, 503, 503, 503] }] }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.pending, s.failed, readCheckpoint(out, REPO).attempts['7101/1']], [1, [], undefined]);
    // A long rate limit: the invocation stops and the run stays pending.
    const long = { status: 429, headers: { 'retry-after': '3600' } };
    s = await backfill({ transport: fakeApi(runs, { failures: [{ match: /runs\/7101$/, statuses: [long] }] }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.stopped, s.pending], ['rate-limited', 1]);
    // An answer about another run: refused, and kept as a failed entry. (The
    // list still shows the run queued on page 1, so it is pending again too.)
    const api = fakeApi(runs);
    const transport = { ...api.transport, getJson: async (path) => (path.endsWith('/runs/7101') ? { id: 7100, run_attempt: 1, status: 'completed' } : api.transport.getJson(path)) };
    s = await backfill({ transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.pending, readCheckpoint(out, REPO).attempts['7101/1']], [1, { state: 'failed', tries: 1, code: 'runs-unreadable' }]);
  }));

const listCalls = (api) => api.calls.filter((c) => c.includes('/actions/runs?')).map((c) => Number(new URL(c, 'https://x').searchParams.get('page')));

test('the ranks of the anchors find the right page without a search', () =>
  withStore(async (out) => {
    // History: 300 runs taken, the oldest anchor at rank 301 of 600 is the last run of page 3.
    const runs = range(6000, 600);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 3, sleep: recorder().sleep });
    let api = fakeApi(runs);
    await backfill({ transport: api.transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
    assert.deepEqual(listCalls(api), [1, 3, 4]);
    // Forward: 250 new runs; the first invocation takes the 50 oldest of them, from page 3.
    const fresh = range(1000, 150);
    const store = tmp();
    await backfill({ transport: fakeApi(fresh).transport, repository: REPO, outDir: store, sleep: recorder().sleep });
    fresh.push(...range(2000, 250));
    api = fakeApi(fresh);
    await backfill({ transport: api.transport, repository: REPO, outDir: store, pages: 1, sleep: recorder().sleep });
    assert.deepEqual([listCalls(api), readCheckpoint(store, REPO).walk.newest], [[1, 3], { id: '2049', rank: 200 }]);
    // The next one goes straight to the anchor's page, then the page above it,
    // and reads the anchor's page again to confirm nothing moved in between.
    api = fakeApi(fresh);
    await backfill({ transport: api.transport, repository: REPO, outDir: store, pages: 1, sleep: recorder().sleep });
    assert.deepEqual(listCalls(api), [1, 3, 2, 3]);
    // A list of exactly one page is complete after one request.
    const one = fakeApi(range(9000, 100));
    const s = await backfill({ transport: one.transport, repository: REPO, outDir: tmp(), sleep: recorder().sleep });
    assert.deepEqual([listCalls(one), s.complete], [[1], true]);
  }));

test('a run count that is too high does not stop the walk or make it skip runs', () =>
  withStore(async (out) => {
    // After the first invocation, total_count says 150 more runs than the list
    // holds: the next estimate lands two pages past the anchor, and the count
    // never says the list has ended. The last page is full, so only the empty
    // page after it can.
    const runs = range(6500, 400);
    const api = fakeApi(runs);
    let inflate = 0;
    const transport = { ...api.transport, getJson: async (path) => {
      const body = await api.transport.getJson(path);
      return path.includes('/actions/runs?') ? { ...body, total_count: body.total_count + inflate } : body;
    } };
    const taken = [];
    for (let n = 0; n < 6; n++) {
      taken.push(...(await backfill({ transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep })).collected);
      inflate = 150;
    }
    assert.deepEqual(taken.sort(), runs.map((r) => `${r.id}/1`).sort());
    assert.equal(readCheckpoint(out, REPO).walk.done, true);
  }));

test('runs deleted between the anchors: the corrected estimate overshoots, and the walk steps back', () =>
  withStore(async (out) => {
    const runs = range(6000, 600);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 3, sleep: recorder().sleep });
    assert.deepEqual(readCheckpoint(out, REPO).walk.oldest, { id: '6300', rank: 301 });
    // 150 runs between the anchors go. The newest anchor's rank falls by 150,
    // the oldest's does not, so correcting both by the same amount puts the
    // oldest one and a half pages too far down.
    runs.splice(runs.findIndex((r) => r.id === 6400), 150);
    const rest = [];
    for (let n = 0; n < 4; n++) rest.push(...(await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep })).collected);
    assert.deepEqual(rest.sort(), range(6000, 300).map((r) => `${r.id}/1`).sort());
    assert.equal(readCheckpoint(out, REPO).walk.done, true);
  }));

const missing = (out, runs) => runs.map((r) => `${r.id}/1`).filter((k) => readCheckpoint(out, REPO).attempts[k]?.state !== 'collected');

test('runs arriving between two forward page reads are not skipped (Session 04 repro)', () =>
  withStore(async (out) => {
    const runs = range(1000, 150);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    runs.push(...range(2000, 350));
    let added = false;
    const onFetch = (url) => {
      if (!added && url.pathname.endsWith('/actions/runs') && url.searchParams.get('page') === '3') {
        added = true;
        runs.push(...range(4000, 7));
      }
    };
    await backfill({ transport: fakeApi(runs, { onFetch }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(missing(out, runs), []);
  }));

test('arrivals offset by deletions of the oldest runs between two forward reads are not skipped (Session 04 repro)', () =>
  withStore(async (out) => {
    const runs = range(1000, 150);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    runs.push(...range(2000, 350));
    let changed = false;
    const onFetch = (url) => {
      if (!changed && url.pathname.endsWith('/actions/runs') && url.searchParams.get('page') === '3') {
        changed = true;
        // Seven new runs, and the seven oldest deleted: total_count does not change.
        runs.push(...range(4000, 7));
        runs.splice(0, 7);
      }
    };
    await backfill({ transport: fakeApi(runs, { onFetch }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(missing(out, runs), []);
  }));

test('a change undone before the second read is still caught by the run count', () =>
  withStore(async (out) => {
    const runs = range(1000, 150);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    runs.push(...range(2000, 350));
    // Seven runs arrive just before page 3 is read, pushing runs 2050–2056
    // down onto page 4, already read. They are deleted again just before page
    // 4 is read a second time, so its first run is back at the top; only the
    // count tells that page 3 was read while the list was different.
    const fetched = {};
    const onFetch = (url) => {
      if (!url.pathname.endsWith('/actions/runs')) return;
      const page = url.searchParams.get('page');
      fetched[page] = (fetched[page] ?? 0) + 1;
      if (page === '3' && fetched[page] === 1) runs.push(...range(4000, 7));
      if (page === '4' && fetched[page] === 2) runs.splice(runs.findIndex((r) => r.id === 4000), 7);
    };
    await backfill({ transport: fakeApi(runs, { onFetch }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(missing(out, runs), []);
  }));

test('runs deleted between two backward page reads do not hide older ones (Session 04 repro)', () =>
  withStore(async (out) => {
    const runs = range(1000, 450);
    let removed = false;
    const onFetch = (url) => {
      if (!removed && url.pathname.endsWith('/actions/runs') && url.searchParams.get('page') === '3') {
        removed = true;
        runs.splice(runs.findIndex((r) => r.id === 1440), 6);
      }
    };
    await backfill({ transport: fakeApi(runs, { onFetch }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(missing(out, runs), []);
  }));

test('a backward walk that starts on page 1 reads it again once the list has changed', () =>
  withStore(async (out) => {
    // The oldest anchor is the last run of page 1; a run is deleted while page 2 is read.
    const runs = range(1000, 300);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
    let removed = false;
    const api = fakeApi(runs, {
      onFetch: (url) => {
        if (!removed && url.pathname.endsWith('/actions/runs') && url.searchParams.get('page') === '2') {
          removed = true;
          runs.splice(runs.findIndex((r) => r.id === 1250), 1);
        }
      },
    });
    await backfill({ transport: api.transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
    // Page 2 now starts below the anchor and the count changed: step back and
    // read page 1 again (not the copy from the start), where run 1199 now is.
    assert.deepEqual(listCalls(api), [1, 2, 1]);
    assert.equal(readCheckpoint(out, REPO).attempts['1199/1']?.state, 'collected');
    for (let n = 0; n < 3; n++) await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
    assert.deepEqual(missing(out, runs), []);
    assert.equal(readCheckpoint(out, REPO).walk.done, true);
  }));

test('reads made only to find an anchor are bounded', () =>
  withStore(async (out) => {
    // A listing that never reaches the anchor: every page is full of newer runs.
    const c = emptyCheckpoint(REPO);
    c.walk = { newest: { id: '5', rank: 1 }, oldest: { id: '5', rank: 1 }, done: false };
    writeCheckpoint(out, c);
    let lists = 0;
    const transport = {
      getJson: async (path) => {
        const page = Number(new URL(path, 'https://x').searchParams.get('page'));
        if (++lists > 50) throw new Error('unbounded');
        return { total_count: 1_000_000, workflow_runs: Array.from({ length: 100 }, (_, i) => ({ id: 1e9 - page * 100 - i, run_attempt: 1, status: 'queued' })) };
      },
    };
    const s = await backfill({ transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([lists, s.collected, s.complete], [6, [], false]);
  }));

test('a failed attempt behind the walk is tried again by key', () =>
  withStore(async (out) => {
    const runs = range(8000, 150);
    // 8000 is the oldest run, on page 2; its metadata fails for one whole invocation.
    const failing = { match: /runs\/8000\/attempts\/1$/, statuses: [500, 500, 500, 500] };
    const first = await backfill({ transport: fakeApi(runs, { failures: [failing] }).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([first.failed, first.complete], [[{ key: '8000/1', code: 'metadata-unreadable' }], true]);
    // The walk is complete. The attempt is fetched by key, before any page of the list is read.
    const api = fakeApi(runs);
    const second = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(second.collected, ['8000/1']);
    const at = (part) => api.calls.findIndex((c) => c.includes(part));
    assert.ok(at('/runs/8000/attempts/1') !== -1 && at('/runs/8000/attempts/1') < at('/actions/runs?'));
    assert.deepEqual(readCheckpoint(out, REPO).attempts['8000/1'], { state: 'collected', tries: 2, artifacts: 0 });
  }));

test('a listing that ends on a full page is read to its end without an extra request', () =>
  withStore(async (out) => {
    const api = fakeApi(range(3000, 200));
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected.length, s.complete, api.calls.filter((c) => c.includes('/actions/runs?')).length], [200, true, 2]);
  }));

test('runs deleted from the list do not hide older ones', () =>
  withStore(async (out) => {
    const runs = range(4000, 250);
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep });
    // Ten runs newer than the oldest anchor (4150) are deleted: every older run moves up the list.
    runs.splice(runs.findIndex((r) => r.id === 4160), 10);
    const rest = [];
    for (let n = 0; n < 4; n++) rest.push(...(await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, pages: 1, sleep: recorder().sleep })).collected);
    assert.deepEqual(rest.sort(), range(4000, 150).map((r) => `${r.id}/1`).sort());
    assert.equal(readCheckpoint(out, REPO).walk.done, true);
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
    good.walk = { newest: { id: '20', rank: 9 }, oldest: { id: '3', rank: 1 }, done: false };
    good.pending = ['7', '19'];
    assert.deepEqual(validateCheckpoint(good, REPO), []);
    writeCheckpoint(out, good);
    const text = readFileSync(join(out, CHECKPOINT_FILE), 'utf8');
    assert.ok(text.indexOf('"3/2"') < text.indexOf('"12/1"'), 'numeric order, deterministic bytes');
    assert.deepEqual(readCheckpoint(out, REPO), { schema: SCHEMA, repository: REPO, workflow: null, walk: good.walk, pending: ['7', '19'], attempts: { '3/2': good.attempts['3/2'], '12/1': good.attempts['12/1'] } });
    assert.deepEqual(readdirSync(out), [CHECKPOINT_FILE], 'no temporary file left');

    const bad = [
      { ...good, extra: 1 },
      { ...good, schema: 'v0' },
      { ...good, workflow: '../ci.yml' },
      { ...good, walk: { ...good.walk, done: 'no' } },
      { ...good, walk: { newest: good.walk.newest, oldest: null, done: false } },
      { ...good, walk: { ...good.walk, oldest: { id: '21', rank: 1 } } }, // oldest newer than newest
      { ...good, walk: { ...good.walk, oldest: { id: '3', rank: 10 } } }, // ranks out of order
      { ...good, walk: { ...good.walk, newest: { id: '20', rank: 0 } } },
      { ...good, walk: { ...good.walk, newest: { id: 20, rank: 9 } } },
      { ...good, walk: { ...good.walk, newest: { id: '20', rank: 9, page: 1 } } },
      { ...good, walk: { newest: null, oldest: null } },
      { ...good, pending: ['19', '7'] },
      { ...good, pending: ['7', '7'] },
      { ...good, pending: ['07'] },
      { ...good, pending: [7] },
      { ...good, pending: Array.from({ length: 501 }, (_, i) => String(i + 1)) },
      { ...good, pending: {} },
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
    const duplicate = `{"schema":"${SCHEMA}","repository":"${REPO}","workflow":null,"walk":{"newest":null,"oldest":null,"done":false},"pending":[],"attempts":[],"attempts":[{"key":"1/1","state":"collected","tries":1,"artifacts":0}]}`;
    for (const text of ['{"schema":1,"schema":2}', '{', JSON.stringify(bad[1]), JSON.stringify(bad[18]), duplicate]) {
      writeFileSync(join(out, CHECKPOINT_FILE), text);
      await assert.rejects(backfill({ transport: fakeApi([makeRun(1)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-invalid' }, text);
      assert.equal(readFileSync(join(out, CHECKPOINT_FILE), 'utf8'), text, 'left as it was');
    }
    // In the file, attempts are a sorted list; an object, a repeated key or a bad key is refused.
    const head = `"schema":"${SCHEMA}","repository":"${REPO}","workflow":null,"walk":{"newest":null,"oldest":null,"done":false},"pending":[]`;
    const entry = (key) => `{"key":"${key}","state":"collected","tries":1,"artifacts":0}`;
    for (const attempts of ['{}', `[${entry('1/1')},${entry('1/1')}]`, `[${entry('__proto__')}]`, '[{"state":"collected","tries":1,"artifacts":0}]', '[null]', `[${entry('1/1')}]`.replace('"artifacts":0', '"artifacts":0,"key2":1')]) {
      const text = `{${head},"attempts":${attempts}}`;
      writeFileSync(join(out, CHECKPOINT_FILE), text);
      assert.throws(() => readCheckpoint(out, REPO), { code: 'checkpoint-invalid' }, text);
    }
    writeCheckpoint(out, good);
    await assert.rejects(backfill({ transport: fakeApi([]).transport, repository: 'other/repo', outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-invalid' });
    // The walk belongs to one listing: another workflow filter is refused.
    await assert.rejects(backfill({ transport: fakeApi([]).transport, repository: REPO, workflow: 'ci.yml', outDir: out, sleep: recorder().sleep }), { code: 'checkpoint-scope' });
    // An invalid checkpoint is never written.
    assert.throws(() => writeCheckpoint(out, bad[18]), { code: 'checkpoint-invalid' });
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

test('the CLI does not report success while attempts are given up', () =>
  withStore(async (out) => {
    const c = emptyCheckpoint(REPO);
    const go = () => {
      const code = 'globalThis.fetch = async () => new Response(JSON.stringify({ total_count: 1, workflow_runs: [{ id: 951, run_attempt: 1, status: "completed" }] }));';
      return spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(code)}`, CLI, REPO, '--out', out], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    };
    c.attempts['951/1'] = { state: 'failed', tries: 5, code: 'download-transient' };
    writeCheckpoint(out, c);
    const r = go();
    assert.equal(JSON.parse(r.stdout).gaveUp, 1, r.stderr);
    assert.equal(r.status, 1);
    c.attempts['951/1'] = { state: 'collected', tries: 5, artifacts: 0 };
    writeCheckpoint(out, c);
    assert.equal(go().status, 0);
  }));
test('a collection that breaks the record schema fails under its own code and stores nothing', () =>
  withStore(async (out) => {
    // An event name no schema version knows how to write down.
    const run = makeRun(953);
    const api = fakeApi([run]);
    const getJson = api.transport.getJson;
    api.transport = { ...api.transport, getJson: async (path) => {
      const body = await getJson(path);
      return /\/attempts\/\d+$/.test(path) ? { ...body, event: 'Not An Event' } : body;
    } };
    const s = await backfill({ transport: api.transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.collected, s.failed.map((f) => f.code)], [[], ['invalid-record']]);
    assert.equal(readCheckpoint(out, REPO).attempts['953/1'].code, 'invalid-record');
  }));

test('the CLI does not report success when a run has more attempts than are collected', () =>
  withStore(async (out) => {
    const c = emptyCheckpoint(REPO);
    for (let n = 1; n <= 20; n++) c.attempts[`952/${n}`] = { state: 'collected', tries: 1, artifacts: 0 };
    writeCheckpoint(out, c);
    const go = (attempts) => {
      const code = `globalThis.fetch = async () => new Response(JSON.stringify({ total_count: 1, workflow_runs: [{ id: 952, run_attempt: ${attempts}, status: "completed" }] }));`;
      return spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(code)}`, CLI, REPO, '--out', out], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    };
    const r = go(21);
    assert.deepEqual([JSON.parse(r.stdout).tooManyAttempts, r.status], [['952'], 1], r.stderr);
    assert.equal(go(20).status, 0);
  }));


test('the CLI refuses bad arguments without any network call', () => {
  for (const args of [[], [REPO], [REPO, '--out'], [REPO, '--out', '/tmp/x', '--pages', 'many'], [REPO, '--bogus', 'x']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^backfill: bad-request\n$/);
  }
});

test('a store from an older collector is outdated: neither recovered nor passed by the check', () =>
  withStore(async (out) => {
    const runs = [makeRun(331)];
    await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual(checkStore(out, REPO), { checked: 1, unknown: 0, problems: [] });
    const base = join(out, '331', '1', 'report');
    const record = JSON.parse(readFileSync(join(base, 'record.json'), 'utf8'));
    const add = (path, text) => {
      writeFileSync(join(base, 'files', path), text);
      const member = { path, size: text.length, sha256: 'a'.repeat(64), stored: true, storedSha256: createHash('sha256').update(text).digest('hex') };
      writeFileSync(join(base, 'record.json'), JSON.stringify({ ...record, members: [...record.members, member] }));
    };
    const token = ['ghp', 'A'.repeat(36)].join('_'); // synthetic
    for (const [path, text] of [['old.log', 'plain\n'], ['old.txt', 'plain\n'], ['old.json', '{"log":"one\\ntwo"}\n'], ['old2.json', JSON.stringify({ note: token }) + '\n'], ['old.jsonl', JSON.stringify({ note: token }) + '\n']]) {
      add(path, text);
      // The checkpoint calls it collected, so only the check can find it.
      const result = checkStore(out, REPO);
      assert.deepEqual(result.problems, [{ key: '331/1', code: 'store-outdated' }], path);
      const cli = spawnSync(process.execPath, [CLI, REPO, '--check', out], { encoding: 'utf8', env: { PATH: process.env.PATH } });
      assert.deepEqual([cli.status, JSON.parse(cli.stdout), cli.stderr], [1, result, ''], path);
    }
    const before = snapshot(join(out, '331'));
    const c = readCheckpoint(out, REPO);
    delete c.attempts['331/1'];
    writeCheckpoint(out, c);
    const s = await backfill({ transport: fakeApi(runs).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.deepEqual([s.recovered, s.failed], [[], [{ key: '331/1', code: 'store-outdated' }]]);
    assert.deepEqual(snapshot(join(out, '331')), before, 'left as it is');
    // A type no rule keeps is not stored today either.
    add('run.sh', 'exit 0\n');
    assert.equal(checkStore(out, REPO).problems[0].code, 'store-outdated');
  }));

test('the store check never passes an empty store, and counts what it does not know', () =>
  withStore(async (out) => {
    const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(cli(REPO, '--check', out).status, 1);
    await backfill({ transport: fakeApi([makeRun(332)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    assert.equal(cli(REPO, '--check', out).status, 0);
    assert.deepEqual(checkStore(out, 'other/repo').problems, [{ key: '332/1', code: 'store-mismatch' }]);
    mkdirSync(join(out, '332', '.2.abc.tmp'));
    assert.deepEqual([checkStore(out, REPO).unknown, cli(REPO, '--check', out).status], [1, 1]);
    for (const args of [[REPO, '--check'], [REPO, '--check', out, 'x'], ['bad', '--check', out]]) assert.equal(cli(...args).status, 2);
  }));

test('the store check reports what the records do not list and what they should not say', () =>
  withStore(async (out) => {
    await backfill({ transport: fakeApi([makeRun(341)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    const attempt = join(out, '341', '1'), base = join(attempt, 'report');
    const runText = readFileSync(join(attempt, '_run.json'), 'utf8'), recordText = readFileSync(join(base, 'record.json'), 'utf8');
    const run = JSON.parse(runText), record = JSON.parse(recordText);
    const token = ['ghp', 'A'.repeat(36)].join('_'); // synthetic
    const write = (r, a) => { writeFileSync(join(attempt, '_run.json'), JSON.stringify(r)); writeFileSync(join(base, 'record.json'), JSON.stringify(a)); };
    const cases = {
      // Collectors before 20 December kept the record and files of a refused artifact.
      'files of a refused artifact': () => write({ ...run, artifacts: run.artifacts.map((a) => ({ ...a, outcome: 'refused', problems: ['invalid-manifest'] })) }, { ...record, outcome: 'refused', problems: ['invalid-manifest'] }),
      'a secret in a member name': () => write(run, { ...record, members: [...record.members, { path: `${token}.png`, size: 1, sha256: 'a'.repeat(64), stored: false }] }),
      'a field no record has': () => write({ ...run, note: token }, record),
      'a file nobody lists': () => writeFileSync(join(base, 'files', 'raw.log'), 'plain\n'),
      'a link nobody lists': () => symlinkSync('/nowhere', join(base, 'files', 'link')),
      'an artifact nobody lists': () => { mkdirSync(join(attempt, 'other')); writeFileSync(join(attempt, 'other', 'x'), 'x'); },
      'a member said not to be stored': () => { writeFileSync(join(base, 'files', 'a.png'), 'x'); write(run, { ...record, members: [...record.members, { path: 'a.png', size: 1, sha256: 'a'.repeat(64), stored: false }] }); },
    };
    const added = [join(base, 'files', 'raw.log'), join(base, 'files', 'link'), join(base, 'files', 'a.png'), join(attempt, 'other')];
    for (const [name, change] of Object.entries(cases)) {
      change();
      const result = checkStore(out, REPO);
      assert.deepEqual(result.problems, [{ key: '341/1', code: 'store-outdated' }], name);
      assert.ok(!JSON.stringify(result).includes(token), name);
      for (const path of added) rmSync(path, { recursive: true, force: true });
      writeFileSync(join(attempt, '_run.json'), runText); writeFileSync(join(base, 'record.json'), recordText);
      assert.deepEqual(checkStore(out, REPO).problems, [], `after ${name}`);
    }
    // A record from before event IDs still passes.
    const { id: _a, ...oldRecord } = record;
    write({ ...run, artifacts: run.artifacts.map(({ id: _b, ...a }) => a) }, oldRecord);
    assert.deepEqual(checkStore(out, REPO).problems, []);
  }));

test('the store check reports a secret in an artifact name, whatever the outcome', () =>
  withStore(async (out) => {
    await backfill({ transport: fakeApi([makeRun(342)]).transport, repository: REPO, outDir: out, sleep: recorder().sleep });
    const attempt = join(out, '342', '1'), name = ['ghp', 'A'.repeat(36)].join('_'); // synthetic
    const run = JSON.parse(readFileSync(join(attempt, '_run.json'), 'utf8')), record = JSON.parse(readFileSync(join(attempt, 'report', 'record.json'), 'utf8'));
    const id = eventId(REPO, '342', 1, name);
    const refused = { id, name, outcome: 'refused', problems: ['invalid-manifest'] };
    writeFileSync(join(attempt, '_run.json'), JSON.stringify({ ...run, artifacts: [...run.artifacts, refused] }));
    assert.deepEqual(checkStore(out, REPO).problems, [{ key: '342/1', code: 'store-outdated' }], 'refused');
    renameSync(join(attempt, 'report'), join(attempt, name));
    writeFileSync(join(attempt, '_run.json'), JSON.stringify({ ...run, artifacts: run.artifacts.map((a) => ({ ...a, id, name })) }));
    writeFileSync(join(attempt, name, 'record.json'), JSON.stringify({ ...record, id, artifact: { ...record.artifact, name } }));
    assert.deepEqual(checkStore(out, REPO).problems, [{ key: '342/1', code: 'store-outdated' }], 'stored');
    assert.ok(validateCollectionRecord('artifact', { ...record, id, artifact: { ...record.artifact, name } }).includes('/artifact/name is not one to store'));
  }));

test('a value that redaction makes too long to read back is not stored', () => {
  const mail = Array.from({ length: 14000 }, (_, i) => `a${i % 10}@b.example`).join(' ');
  const kept = storable('a.json', Buffer.from(JSON.stringify({ mail })));
  if (kept.text !== undefined) assert.equal(storable('a.json', Buffer.from(kept.text)).text, kept.text);
  else assert.equal(kept.refused, 'string-too-long');
});
