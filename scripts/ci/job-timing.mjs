// Read-only timing of green full-route CI runs (#468). Changes no setting.
//
//   node scripts/ci/job-timing.mjs collect <owner/repo> <heads> > sample.json   (needs `gh`)
//   node scripts/ci/job-timing.mjs report sample.json
//
// A run counts when it is a first attempt, `ci-gate` passed and every browser
// shard ran, however many that run had. Prose-only, cancelled, failed and re-run heads are left out, so
// the figures describe successful work only.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const GATE = 'ci-gate';
const SHARD = /^studio-e2e-shard \(\d+\)$/;
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true });
const seconds = (from, to) => (Date.parse(to) - Date.parse(from)) / 1000;

/** Nearest-rank percentile: always an observed value. */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function usable(run) {
  const shards = run.jobs.filter(j => SHARD.test(j.name));
  return run.attempt === 1 && shards.length > 0 && [run.jobs.find(j => j.name === GATE), ...shards].every(j => j?.conclusion === 'success');
}

/** One run's figures, in seconds. */
export function measure(run) {
  const ran = run.jobs.filter(j => j.conclusion !== 'skipped' && j.started_at && j.completed_at);
  const job = name => ran.find(j => j.name === name);
  const gate = job(GATE);
  const work = ran.filter(j => j !== gate && Date.parse(j.completed_at) <= Date.parse(gate.started_at));
  const last = work.reduce((a, b) => (Date.parse(b.completed_at) > Date.parse(a.completed_at) ? b : a));
  const end = j => seconds(run.created_at, j.completed_at);
  const step = (j, pattern) => {
    const found = j.steps.find(s => pattern.test(s.name) && s.conclusion === 'success');
    return found ? seconds(found.started_at, found.completed_at) : null;
  };
  const shards = ran.filter(j => SHARD.test(j.name)).sort(byName);
  const browser = shards.map(j => step(j, /^Run npm run test:e2e -- --shard=/));
  // Best case for one more shard: the browser steps split evenly over it too,
  // every other step repeated, and no extra wait for a runner. Real gains are smaller.
  const overhead = shards.map((j, i) => seconds(j.started_at, j.completed_at) - browser[i]);
  const oneMore = browser.includes(null) ? null
    : Math.max(...shards.map((j, i) => seconds(run.created_at, j.started_at) + overhead[i])) + browser.reduce((sum, b) => sum + b, 0) / (shards.length + 1);
  const others = Math.max(...work.filter(j => !SHARD.test(j.name) && j.name !== 'studio-e2e').map(end));
  const lastShard = Math.max(...shards.map(end));
  const length = j => (j ? seconds(j.started_at, j.completed_at) : 0);
  const longest = Math.max(...ran.filter(j => ![GATE, 'studio-e2e', 'changes', 'receiving-blender-artifact'].includes(j.name)).map(length));
  return {
    gate: end(gate),
    // The same jobs with a free runner always waiting: route, longest job,
    // shard reconcile, gate. The rest of `gate` is time spent waiting.
    withoutWaiting: length(job('changes')) + longest + length(job('studio-e2e')) + length(gate),
    last: last.name,
    lastWork: last.name === 'studio-e2e' ? 'studio-e2e-shard' : last.name.replace(/ \(\d+\)$/, ''),
    shardStartGap: Math.max(...shards.map(j => Date.parse(j.started_at))) / 1000 - Math.min(...shards.map(j => Date.parse(j.started_at))) / 1000,
    shards: shards.map(j => j.name),
    queue: shards.map(j => seconds(j.created_at, j.started_at)),
    install: shards.map(j => step(j, /^Run npm ci/)),
    browser,
    occupied: ran.reduce((sum, j) => sum + seconds(j.started_at, j.completed_at), 0),
    lastShard,
    others,
    // The gate cannot finish before the slowest job that is not a shard.
    oneMoreShardBestSaving: oneMore === null ? null : Math.max(0, Math.max(lastShard, others) - Math.max(oneMore, others)),
    jobs: Object.fromEntries(ran.map(j => [j.name, { queue: seconds(j.created_at, j.started_at), run: seconds(j.started_at, j.completed_at) }])),
  };
}

export function report(runs) {
  const used = runs.filter(usable);
  const rows = used.map(measure);
  const summary = values => {
    const v = values.filter(x => x !== null);
    return { n: v.length, median: percentile(v, 50), p95: percentile(v, 95) };
  };
  const count = {};
  for (const r of rows) count[r.lastWork] = (count[r.lastWork] ?? 0) + 1;
  const names = [...new Set(rows.flatMap(r => Object.keys(r.jobs)))].sort();
  return {
    runs: used.map(r => r.id),
    heads: new Set(used.map(r => r.head_sha)).size,
    gate: summary(rows.map(r => r.gate)),
    withoutWaiting: summary(rows.map(r => r.withoutWaiting)),
    lastToFinish: count,
    shardStartGap: summary(rows.map(r => r.shardStartGap)),
    shard: names.filter(name => SHARD.test(name)).map(name => ({ name })).sort(byName).map(({ name }) => {
      const of = key => summary(rows.map(r => (r.shards.includes(name) ? r[key][r.shards.indexOf(name)] : null)));
      return { name, queue: of('queue'), install: of('install'), browser: of('browser') };
    }),
    slowestNonShardJob: summary(rows.map(r => r.others)),
    lastShard: summary(rows.map(r => r.lastShard)),
    oneMoreShardBestSaving: summary(rows.map(r => r.oneMoreShardBestSaving)),
    occupied: summary(rows.map(r => r.occupied)),
    jobs: Object.fromEntries(names.map(name => [name, {
      queue: summary(rows.map(r => r.jobs[name]?.queue ?? null)), run: summary(rows.map(r => r.jobs[name]?.run ?? null)) }])),
  };
}

async function collect(repo, heads) {
  const gh = async path => JSON.parse((await promisify(execFile)('gh', ['api', path], { maxBuffer: 1 << 27 })).stdout);
  const kept = [];
  const seen = new Set();
  for (let page = 1; page <= 10 && kept.length < heads; page++) {
    const { workflow_runs: runs } = await gh(`repos/${repo}/actions/workflows/ci.yml/runs?event=pull_request&status=success&per_page=100&page=${page}`);
    if (!runs.length) break;
    const fresh = runs.filter(r => r.run_attempt === 1 && !seen.has(r.head_sha) && seen.add(r.head_sha));
    for (let i = 0; i < fresh.length && kept.length < heads; i += 8) {
      const batch = await Promise.all(fresh.slice(i, i + 8).map(async r => {
        const { jobs } = await gh(`repos/${repo}/actions/runs/${r.id}/jobs?per_page=100`);
        return { id: r.id, head_sha: r.head_sha, attempt: r.run_attempt, created_at: r.created_at,
          jobs: jobs.map(({ name, conclusion, created_at, started_at, completed_at, steps }) => ({ name, conclusion, created_at, started_at, completed_at,
            steps: SHARD.test(name) ? steps.map(s => ({ name: s.name, conclusion: s.conclusion, started_at: s.started_at, completed_at: s.completed_at })) : [] })) };
      }));
      kept.push(...batch.filter(usable));
    }
  }
  return kept.slice(0, heads);
}

async function main([mode, target, heads]) {
  if (mode === 'collect' && /^[\w.-]+\/[\w.-]+$/.test(target ?? '') && Number(heads) > 0) console.log(JSON.stringify(await collect(target, Number(heads))));
  else if (mode === 'report' && target) console.log(JSON.stringify(report(JSON.parse(readFileSync(target, 'utf8'))), null, 1));
  else throw new Error('Usage: job-timing.mjs collect <owner/repo> <heads> | report <sample.json>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
