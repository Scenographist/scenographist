import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backfill, readCheckpoint } from './backfill.mjs';
import { collectRun, makeTransport, writeCollection } from './collector.mjs';
import { manifestDigest } from './manifest.mjs';
import { storedZip } from './fixtures/stored-zip.mjs';

const repository = 'example/fixture';
const headSha = 'c'.repeat(40);
const started = '2027-01-01T01:00:00Z';
const updated = '2027-01-01T02:00:00Z';
const artifactName = 'report';
const digest = (data) => createHash('sha256').update(data).digest('hex');
const job = 'validate';

function fixture(runId, producer = job) {
  const report = Buffer.from('{"sample":"offline fixture"}\n');
  const manifest = {
    schema: 'sceno.intelligence.manifest/v1',
    repository,
    testedSha: headSha,
    workflow: { path: '.github/workflows/ci.yml', runId: String(runId), runAttempt: 1, job: producer },
    artifact: { name: artifactName },
    members: [{ path: 'report.json', size: report.length, sha256: digest(report) }],
  };
  const zip = storedZip([
    { path: 'report.json', data: report },
    { path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
  ]);
  return { zip, expect: { [artifactName]: { job, manifestDigest: manifestDigest(manifest) } } };
}

function fakeTransport(artifacts, { storage = (item) => new Response(item.zip) } = {}) {
  const requests = [];
  const entries = [...artifacts.entries()];
  const respond = (data) => Response.json(data);
  const run = (id) => ({ id, run_attempt: 1, status: 'completed' });
  const metadata = (id) => ({
    ...run(id), head_sha: headSha, event: 'push', conclusion: 'success', path: '.github/workflows/ci.yml',
    repository: { full_name: repository }, head_repository: { full_name: repository },
    run_started_at: started, updated_at: updated,
  });
  const transport = makeTransport({
    async fetch(input, options) {
      const url = new URL(input);
      assert.equal(options.method, 'GET');
      requests.push(url.pathname);
      if (url.hostname === 'fixtures.actions.githubusercontent.com') {
        assert.equal(new Headers(options.headers).has('authorization'), false);
        return storage(artifacts.get(Number(url.pathname.slice(1))));
      }
      assert.equal(url.hostname, 'api.github.com');
      const route = url.pathname.replace(`/repos/${repository}/actions`, '');
      if (route === '/runs') return respond({ total_count: entries.length, workflow_runs: entries.map(([id]) => run(id)).sort((a, b) => b.id - a.id) });
      const attempt = /^\/runs\/(\d+)\/attempts\/1$/.exec(route);
      if (attempt) return respond(metadata(Number(attempt[1])));
      const latest = /^\/runs\/(\d+)$/.exec(route);
      if (latest) return respond(run(Number(latest[1])));
      const list = /^\/runs\/(\d+)\/artifacts$/.exec(route);
      if (list) {
        const id = Number(list[1]);
        const { zip } = artifacts.get(id);
        return respond({ total_count: 1, artifacts: [{
          id, name: artifactName, size_in_bytes: zip.length, digest: `sha256:${digest(zip)}`,
          workflow_run: { id, head_sha: headSha }, created_at: started,
        }] });
      }
      const download = /^\/artifacts\/(\d+)\/zip$/.exec(route);
      if (download) return new Response(null, { status: 302, headers: { location: `https://fixtures.actions.githubusercontent.com/${download[1]}` } });
      assert.fail(`unexpected mocked request: ${route}`);
    },
  });
  return { requests, transport };
}

function store(t) {
  const path = mkdtempSync(join(tmpdir(), 'sceno-ci24-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('CI24-1 persistence: an artifact from the wrong producer leaves no artifact record or payload', async (t) => {
  const out = store(t);
  const item = fixture(21, 'other-job');
  const { transport } = fakeTransport(new Map([[21, item]]));
  const collection = await collectRun(transport, { repository, runId: '21', attempt: 1, expect: item.expect });
  assert.equal(collection.artifacts[0].outcome, 'refused');
  assert.deepEqual(collection.artifacts[0].problems, ['identity-mismatch']);
  writeCollection(out, collection);
  const run = JSON.parse(readFileSync(join(out, '21', '1', '_run.json'), 'utf8'));
  assert.equal(run.artifacts[0].outcome, 'refused');
  assert.equal(existsSync(join(out, '21', '1', artifactName)), false);
});

test('storage rate limit at the retry boundary stops the invocation without advancing the checkpoint', async (t) => {
  const outDir = store(t);
  const { transport, requests } = fakeTransport(new Map([[21, fixture(21)], [22, fixture(22)]]), {
    storage: () => new Response(null, { status: 429, headers: { 'retry-after': '120' } }),
  });
  const summary = await backfill({ transport, repository, outDir, retries: 0, sleep: () => assert.fail('sleep was not permitted') });
  assert.deepEqual({ stopped: summary.stopped, failed: summary.failed }, { stopped: 'rate-limited', failed: [] });
  assert.deepEqual(readCheckpoint(outDir, repository).attempts, {});
  assert.equal(requests.includes('/repos/example/fixture/actions/runs/22/attempts/1'), false);
});

async function verifiedCollection(outDir) {
  const item = fixture(21);
  const { transport } = fakeTransport(new Map([[21, item]]));
  const collection = await collectRun(transport, { repository, runId: '21', attempt: 1, expect: item.expect });
  assert.equal(collection.artifacts[0].outcome, 'verified');
  writeCollection(outDir, collection);
  return { transport, attempt: join(outDir, '21', '1') };
}

test('restart does not checkpoint a collection whose artifact record is missing', async (t) => {
  const outDir = store(t);
  const { transport, attempt } = await verifiedCollection(outDir);
  rmSync(join(attempt, artifactName, 'record.json'));
  const summary = await backfill({ transport, repository, outDir });
  assert.deepEqual(summary.recovered, []);
  assert.deepEqual(summary.failed, [{ key: '21/1', code: 'store-mismatch' }]);
});

test('restart checks the digest of a persisted member before marking the attempt collected', async (t) => {
  const outDir = store(t);
  const { transport, attempt } = await verifiedCollection(outDir);
  const file = join(attempt, artifactName, 'files', 'report.json');
  writeFileSync(file, '{"sample":"changed after writing"}\n');
  const summary = await backfill({ transport, repository, outDir });
  assert.deepEqual(summary.recovered, []);
  assert.deepEqual(summary.failed, [{ key: '21/1', code: 'store-mismatch' }]);
  assert.match(readFileSync(file, 'utf8'), /changed after writing/);
});

test('restart still recovers an intact collection written before event IDs were added', async (t) => {
  const outDir = store(t);
  const { transport, attempt } = await verifiedCollection(outDir);
  const indexPath = join(attempt, '_run.json');
  const index = JSON.parse(readFileSync(indexPath, 'utf8'));
  delete index.artifacts[0].id;
  writeFileSync(indexPath, JSON.stringify(index));
  const recordPath = join(attempt, artifactName, 'record.json');
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  delete record.id;
  writeFileSync(recordPath, JSON.stringify(record));
  const summary = await backfill({ transport, repository, outDir });
  assert.deepEqual(summary.recovered, ['21/1']);
  assert.deepEqual(summary.failed, []);
});
