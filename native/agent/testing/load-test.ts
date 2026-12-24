/**
 * How long nodes wait for work when many ask at once (#450).
 *
 *   node --import tsx native/agent/testing/load-test.ts [nodes] [jobs] [limit in ms for the 95th percentile]
 *
 * Every simulated node polls the real Worker in local emulation over HTTP,
 * uploads a few bytes and finishes. One machine runs both sides, so the times
 * say how the scheduler behaves under contention, not how fast a deployed
 * service answers. Without a limit it reports no pass or fail: the owner sets
 * the node count and the limit.
 */
import { randomUUID } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { fleetAssignmentSchema, fleetRecipeDigest, sha256Hex } from '../../../shared/fleet';
import { startFleetService } from './fleet-service';

const [nodes, jobs, limitMs] = [Number(process.argv[2] ?? 20), Number(process.argv[3] ?? 200), process.argv[4] ? Number(process.argv[4]) : null];
if (![nodes, jobs].every(n => Number.isInteger(n) && n > 0) || (limitMs !== null && !(limitMs > 0))) throw new Error('usage: load-test.ts [nodes] [jobs] [limit ms]');
const fleet = await startFleetService(), recipe = { id: 'fixture.copy', version: '1' }, source = Buffer.from('{}'), sha256 = await sha256Hex(source);
const claimMs: number[] = [], unexpected = new Map<number, number>();
let empty = 0, finished = 0;

async function call(path: string, credential: string | null, init: RequestInit) {
  const res = await fetch(`${fleet.address}/api/fleet/v1${path}`, { ...init, headers: { ...init.headers, ...(credential ? { authorization: `Bearer ${credential}` } : {}) } });
  if (!res.ok) unexpected.set(res.status, (unexpected.get(res.status) ?? 0) + 1);
  return res;
}
const post = (path: string, credential: string | null, body: unknown) => call(path, credential, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function worker(credential: string) {
  while (finished < jobs) {
    const start = performance.now(), res = await post('/claim', credential, {});
    claimMs.push(performance.now() - start);
    if (res.status !== 200) { await res.arrayBuffer(); empty += 1; await new Promise(r => setTimeout(r, 250 + Math.random() * 250)); // As a waiting agent does.
      if (Date.now() > deadline) return; continue; }
    const lease = await res.json() as { jobId: string; attemptId: string }, at = `/attempts/${lease.jobId}/${lease.attemptId}`;
    await call(`${at}/outputs/copy`, credential, { method: 'PUT', headers: { 'x-content-sha256': sha256 }, body: source });
    if ((await post(`${at}/result`, credential, { status: 'succeeded', outputs: [{ name: 'copy', bytes: source.length, sha256 }] })).ok) finished += 1;
  }
}

let deadline = Infinity;
try {
  await fleet.sql("INSERT INTO fleet_fixture_quotas (environment,tenant_id,pending_cap,compute_cap_ms) VALUES ('test','load',20,86400000)");
  const assignment = fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe, params: {}, inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256 }],
    outputs: [{ name: 'copy', maxBytes: 1024, mediaType: 'application/json' }], limits: { wallClockMs: 1000, scratchBytes: 1024, inputBytes: 1024 } });
  const recipeDigests = [await fleetRecipeDigest(recipe, fleet.runtimeSha256)], credentials: string[] = [];
  for (let i = 0; i < nodes; i++) {
    const { credential } = await (await post('/enroll', null, { code: await fleet.grant(), environment: 'test', pool: 'local', name: `load-${i}`, agentBuild: 'load', runtimeSha256: fleet.runtimeSha256 })).json() as { credential: string };
    await post('/heartbeat', credential, { sequence: 1, agentBuild: 'load', slots: [{ id: 'slot-0', deviceId: 'cpu', deviceClass: 'cpu', vramBytes: 0, runtimeDigests: [fleet.runtimeSha256], recipeDigests }] });
    credentials.push(credential);
  }
  // A node counts as fresh for 45 seconds after its heartbeat.
  const start = performance.now();
  deadline = Date.now() + 40_000;
  // One tenant may have 20 jobs waiting, so the queue is refilled as they finish.
  const refill = async () => { for (let i = 0; i < jobs && Date.now() < deadline;) {
    const res = await fleet.admit(`load-${i}`, assignment, { source }, { tenant: 'load' });
    if (res.ok) i += 1;
    else if (res.status !== 429) throw new Error(await res.text());
    else await new Promise(r => setTimeout(r, 20));
  } };
  await Promise.all([refill(), ...credentials.map(worker)]);
  const seconds = (performance.now() - start) / 1000, sorted = claimMs.sort((a, b) => a - b), at = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]);
  let extra = 0;
  for (let i = 0; i < jobs; i++) if ((await fleet.attempts(`load-${i}`)).length > 1) extra += 1;
  const p95 = at(0.95), whole = finished === jobs && extra === 0 && unexpected.size === 0;
  console.log(JSON.stringify({ run: randomUUID(), measuredAt: new Date().toISOString(), evidence: 'simulated nodes, local emulation on one machine', processors: availableParallelism(), nodes, jobs, finished, seconds: Number(seconds.toFixed(1)),
    claims: claimMs.length, claimsWithoutWork: empty, claimMs: { p50: at(0.5), p95, p99: at(0.99), max: at(1) }, jobsRunMoreThanOnce: extra, refusals: Object.fromEntries(unexpected),
    limitMs, result: !whole ? 'fail' : limitMs === null ? 'no limit set by the owner' : p95 <= limitMs ? 'pass' : 'fail' }, null, 2));
  if (!whole || (limitMs !== null && p95 > limitMs)) process.exitCode = 1;
} finally { await fleet.stop(); }
