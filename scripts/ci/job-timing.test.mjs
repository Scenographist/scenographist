// Offline tests for scripts/ci/job-timing.mjs (#468), on synthetic runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measure, percentile, report, usable } from './job-timing.mjs';

const at = s => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
const job = (name, created, started, completed, steps = []) => ({ name, conclusion: 'success', created_at: at(created), started_at: at(started), completed_at: at(completed), steps });
const step = (name, from, to) => ({ name, conclusion: 'success', started_at: at(from), completed_at: at(to) });
const shard = (n, created, started, browser) => job(`studio-e2e-shard (${n})`, created, started, started + 60 + browser,
  [step('Run npm ci', started, started + 10), step(`Run npm run test:e2e -- --shard=${n}/2`, started + 60, started + 60 + browser)]);

function run({ wait = 0, validate = 100, extra = {} } = {}) {
  const s1 = shard(1, 10, 10 + wait, 300);
  const s2 = shard(2, 10, 10 + wait, 600);
  const end = 10 + wait + 660;
  return { id: 1, head_sha: 'a', attempt: 1, created_at: at(0), ...extra, jobs: [
    job('changes', 0, 0, 10), job('validate', 10, 10, 10 + validate), s1, s2,
    job('studio-e2e', end, end, end + 5), job('ci-gate', end + 5, end + 5, end + 10)] };
}

test('percentiles are observed values', () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 95), 5);
  assert.equal(percentile([], 50), null);
});

test('waiting for a runner is kept apart from the work itself', () => {
  const quick = measure(run());
  const queued = measure(run({ wait: 1000 }));
  assert.equal(quick.gate, 680);
  assert.equal(queued.gate, 1680);
  assert.equal(quick.withoutWaiting, 680);
  assert.equal(queued.withoutWaiting, 680);
  assert.deepEqual(queued.queue, [1000, 1000]);
  assert.deepEqual(queued.browser, [300, 600]);
  assert.equal(queued.lastWork, 'studio-e2e-shard');
});

test('one more shard saves nothing when another job finishes last', () => {
  assert.equal(measure(run()).oneMoreShardBestSaving, 300);
  assert.equal(measure(run({ validate: 655 })).oneMoreShardBestSaving, 5);
  assert.equal(measure(run({ validate: 660 })).oneMoreShardBestSaving, 0);
});

test('only green first attempts with every shard count', () => {
  const skipped = run();
  skipped.jobs[2].conclusion = 'skipped';
  const failed = run();
  failed.jobs.at(-1).conclusion = 'failure';
  const rerun = run({ extra: { attempt: 2 } });
  assert.deepEqual([run(), skipped, failed, rerun].map(usable), [true, false, false, false]);
  assert.equal(report([run(), skipped, failed, rerun]).gate.n, 1);
});

test('runs with two and with three shards are read together, each shard by its name', () => {
  const three = run();
  three.jobs.splice(4, 0, shard(3, 10, 40, 450));
  const m = measure(three);
  assert.deepEqual(m.browser, [300, 600, 450]);
  assert.equal(m.shardStartGap, 30);
  // 1,350 s over four, after the last start at 40 s and its 60 s of set-up: 437.5 s, against 670.
  assert.equal(m.oneMoreShardBestSaving, 232.5);
  const { shard: rows } = report([run(), three]);
  assert.deepEqual(rows.map(r => [r.name, r.browser.n]), [['studio-e2e-shard (1)', 2], ['studio-e2e-shard (2)', 2], ['studio-e2e-shard (3)', 1]]);
});
