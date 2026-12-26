/**
 * What the fleet service does when many nodes ask for work at once (#450).
 *
 *   node --import tsx native/agent/testing/load-test.ts [nodes] [jobs] [limit in ms for the 95th percentile]
 *     --tenants a:70,b:30   share of the jobs of each tenant (default: one tenant)
 *     --bad b:12            a tenant with this many extra jobs that always fail
 *     --lose 3              this many nodes vanish while they hold a job
 *     --bytes 65536         size of the file moved in and out for each job
 *
 * Every simulated node uses the real Worker in local emulation over HTTP: it
 * claims, reads its job and input, renews its credential once, uploads, sends
 * its log and finishes. One machine runs both sides, so the times say how the
 * scheduler behaves under contention, not how fast a deployed service answers.
 * Without a limit there is no pass or fail for speed: the owner sets the node
 * count and the limit. Lost work, work done twice or a wrong count always fails.
 */
import { randomUUID } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { fleetAssignmentSchema, fleetRecipeDigest, sha256Hex } from '../../../shared/fleet';
import { startFleetService } from './fleet-service';

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { tenants: { type: 'string', default: 'load:1' }, bad: { type: 'string' }, lose: { type: 'string', default: '0' }, bytes: { type: 'string', default: '65536' } } });
const [nodes, jobs, limitMs] = [Number(positionals[0] ?? 20), Number(positionals[1] ?? 200), positionals[2] ? Number(positionals[2]) : null];
const pair = (text: string) => { const m = /^([a-z][a-z0-9-]*):([1-9]\d*)$/.exec(text); return m ? { name: m[1], count: Number(m[2]) } : null; };
const shares = o.tenants.split(',').map(pair), bad = o.bad ? pair(o.bad) : null, lose = Number(o.lose), size = Number(o.bytes);
if (![nodes, jobs, size].every(n => Number.isInteger(n) && n > 0) || !Number.isInteger(lose) || lose < 0 || lose >= nodes || size > 32 * 1024 ** 2 || (limitMs !== null && !(limitMs > 0)) || shares.some(s => !s) || (o.bad && !bad)
  || new Set([...shares.map(s => s?.name), bad?.name]).size !== shares.length + 1) throw new Error('usage: load-test.ts [nodes] [jobs] [limit ms] [--tenants name:share,...] [--bad name:jobs] [--lose nodes] [--bytes n]');

const tenants = shares.map(s => s!), total = tenants.reduce((n, t) => n + t.count, 0);
/** Each job's tenant, spread evenly in time by share. */
const owners = Array.from({ length: jobs }, (_, i) => tenants.map(t => ({ t, due: (i + 1) * t.count / total }))).reduce<{ made: Map<string, number>; list: string[] }>((state, row) => {
  const pick = row.map(({ t, due }) => ({ name: t.name, lag: due - (state.made.get(t.name) ?? 0) })).sort((a, b) => b.lag - a.lag)[0].name;
  state.made.set(pick, (state.made.get(pick) ?? 0) + 1); state.list.push(pick); return state;
}, { made: new Map(), list: [] }).list;
const fleet = await startFleetService(), recipe = { id: 'fixture.copy', version: '1' };
/** Valid JSON of exactly this size, because the service checks the type of an output. */
const source = Buffer.from(size < 2 ? '1' : `"${'x'.repeat(size - 2)}"`), sha256 = await sha256Hex(source);
const ms: Record<'claim' | 'read' | 'upload' | 'credential' | 'finish', number[]> = { claim: [], read: [], upload: [], credential: [], finish: [] };
const unexpected = new Map<string, number>(), lostAt = new Map<string, number>(), recoveredMs: number[] = [], repeats = { sent: 0, different: 0 }, stale = { sent: 0, refused: 0 };
const doneBy = new Map<string, number>(), leases = new Map<string, number>();
let empty = 0, lost = 0, stop = false, finished = 0;

async function call(path: string, credential: string | null, init: RequestInit, expect = [200, 201, 204]) {
  const res = await fetch(`${fleet.address}/api/fleet/v1${path}`, { ...init, headers: { ...init.headers, ...(credential ? { authorization: `Bearer ${credential}` } : {}) } });
  const body = new Uint8Array(await res.arrayBuffer());
  if (!expect.includes(res.status)) { const key = `${path.split('/').at(-1)} ${res.status}`; unexpected.set(key, (unexpected.get(key) ?? 0) + 1); }
  return { status: res.status, ok: res.ok, body, json: <T>() => JSON.parse(Buffer.from(body).toString()) as T };
}
const post = (path: string, credential: string | null, body: unknown, expect?: number[]) => call(path, credential, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, expect);
const timed = async <T>(kind: keyof typeof ms, work: Promise<T>) => { const start = performance.now(), result = await work; ms[kind].push(performance.now() - start); return result; };
const pause = (t: number) => new Promise(r => setTimeout(r, t));

async function node(first: string, slots: unknown) {
  let credential = first, beats = 1, beatAt = Date.now(), renewed = false;
  const vanish = async (lease: { jobId: string; attemptId: string }) => {
    // This node vanishes. Long after its lease, its late result must be refused.
    lost += 1; lostAt.set(lease.jobId, performance.now());
    while (!stop && !recovered.has(lease.jobId)) await pause(100);
    if (!recovered.has(lease.jobId)) return;
    stale.sent += 1;
    if ((await post(`/attempts/${lease.jobId}/${lease.attemptId}/result`, credential, { status: 'failed', outputs: [], failure: 'recipe' }, [409])).status === 409) stale.refused += 1;
  };
  while (!stop) {
    if (Date.now() - beatAt > 15_000) { beatAt = Date.now(); await post('/heartbeat', credential, { sequence: ++beats, agentBuild: 'load', slots }); }
    const claim = await timed('claim', post('/claim', credential, {}));
    if (claim.status !== 200) { empty += 1; await pause(250 + Math.random() * 250); continue; } // As a waiting agent does.
    const lease = claim.json<{ jobId: string; attemptId: string }>(), at = `/attempts/${lease.jobId}/${lease.attemptId}`;
    leases.set(lease.jobId, (leases.get(lease.jobId) ?? 0) + 1);
    const gone = lostAt.get(lease.jobId);
    if (gone && !recovered.has(lease.jobId)) { recovered.add(lease.jobId); recoveredMs.push(performance.now() - gone); }
    if (lost < lose && !gone && !lease.jobId.startsWith('bad-')) return vanish(lease);
    await timed('read', (async () => { await call(at, credential, {}); const input = await call(`${at}/inputs/source`, credential, {}); if (await sha256Hex(input.body) !== sha256) unexpected.set('input differs', 1); })());
    if (lease.jobId.startsWith('bad-')) {
      await post(`${at}/log`, credential, { entries: [{ atMs: 1, event: 'stopped', failure: 'recipe' }] });
      await post(`${at}/result`, credential, { status: 'failed', outputs: [], failure: 'recipe' });
      continue;
    }
    if (!renewed) {
      renewed = true;
      const old = credential;
      credential = (await timed('credential', post('/rotate', old, {}))).json<{ credential: string }>().credential;
      if ((await post('/claim', old, {}, [401])).status !== 401) unexpected.set('old credential still works', 1);
    }
    await timed('upload', call(`${at}/outputs/copy`, credential, { method: 'PUT', headers: { 'x-content-sha256': sha256 }, body: source }));
    await post(`${at}/log`, credential, { entries: ['inputs-verified', 'running', 'outputs-written', 'uploaded'].map((step, i) => ({ atMs: i * 10, event: 'step', step })) });
    const result = { status: 'succeeded', outputs: [{ name: 'copy', bytes: source.length, sha256 }] }, answer = await timed('finish', post(`${at}/result`, credential, result));
    if (!answer.ok) { await pause(250); continue; }
    finished += 1;
    const owner = owners[Number(lease.jobId.slice(5))];
    doneBy.set(owner, (doneBy.get(owner) ?? 0) + 1);
    // Every fifth reply is treated as lost, so the same result is sent again.
    if (finished % 5 === 0) { repeats.sent += 1; if (Buffer.compare((await post(`${at}/result`, credential, result)).body, answer.body)) repeats.different += 1; }
  }
}
const recovered = new Set<string>();

try {
  const cap = (n: number) => Math.max(2, Math.floor(20 * n / (total + (bad ? total / 4 : 0))));
  const caps = new Map([...tenants.map(t => [t.name, cap(t.count)] as const), ...(bad ? [[bad.name, 4] as const] : [])]);
  await fleet.sql(...[...caps].map(([name, pending]) => `INSERT INTO fleet_fixture_quotas (environment,tenant_id,pending_cap,compute_cap_ms) VALUES ('test','${name}',${pending},864000000)`));
  const assignment = fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe, params: {}, inputs: [{ name: 'source', kind: 'scene-package', bytes: size, sha256 }],
    outputs: [{ name: 'copy', maxBytes: size, mediaType: 'application/json' }], limits: { wallClockMs: 1000, scratchBytes: 4 * size, inputBytes: size } });
  const slots = [{ id: 'slot-0', deviceId: 'cpu', deviceClass: 'cpu', vramBytes: 0, runtimeDigests: [fleet.runtimeSha256], recipeDigests: [await fleetRecipeDigest(recipe, fleet.runtimeSha256)] }], credentials: string[] = [];
  for (let i = 0; i < nodes; i++) {
    const { credential } = (await post('/enroll', null, { code: await fleet.grant(), environment: 'test', pool: 'local', name: `load-${i}`, agentBuild: 'load', runtimeSha256: fleet.runtimeSha256 })).json<{ credential: string }>();
    await post('/heartbeat', credential, { sequence: 1, agentBuild: 'load', slots });
    credentials.push(credential);
  }
  await fleet.measure();
  const start = performance.now(), deadline = Date.now() + (lose ? 75_000 : 45_000), refusals = new Map<string, number>();
  // Four at a time for each tenant, so that feeding the queue is not what limits the nodes.
  const admit = async (tenant: string, ids: string[]) => { const waiting = [...ids]; await Promise.all([0, 1, 2, 3].map(async () => { for (let id = waiting.shift(); id && !stop && Date.now() < deadline;) {
    const res = await fleet.admit(id, assignment, { source }, { tenant });
    if (res.ok) id = waiting.shift();
    else if (res.status !== 429) throw new Error(await res.text());
    else { refusals.set(tenant, (refusals.get(tenant) ?? 0) + 1); await pause(40); }
  } })); };
  // The most jobs each tenant had waiting or running at once, seen from outside.
  const most = new Map<string, number>(), watch = async () => { while (!stop) {
    const open = Map.groupBy((await fleet.jobs()).filter(j => ['queued', 'leased'].includes(j.status)), j => j.tenant);
    for (const [t, list] of open) most.set(t, Math.max(most.get(t) ?? 0, list.length));
    if (finished >= jobs && recovered.size === lost || Date.now() > deadline) stop = true;
    await pause(150);
  } };
  await Promise.all([...tenants.map(t => admit(t.name, owners.flatMap((owner, i) => owner === t.name ? [`load-${i}`] : []))),
    ...(bad ? [admit(bad.name, Array.from({ length: bad.count }, (_, i) => `bad-${i}`))] : []), watch(), ...credentials.map(c => node(c, slots))]);
  const seconds = (performance.now() - start) / 1000, calls = await fleet.measure(), all = await fleet.jobs();
  const spread = (list: number[]) => { const sorted = [...list].sort((a, b) => a - b), at = (p: number) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]) : null; return { count: list.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }; };
  const good = all.filter(j => !j.id.startsWith('bad-')), claim = spread(ms.claim);
  const logs = Object.fromEntries(await Promise.all([...caps.keys()].map(async t => [t, await fleet.logs(t)] as const)));
  const problems = [
    finished < jobs && `${jobs - finished} jobs not finished`, good.some(j => j.succeeded > 1) && 'a job succeeded twice',
    good.some(j => j.attempts > 1 + (lostAt.has(j.id) ? 1 : 0)) && 'a job ran again without a lost node', recovered.size < lost && 'a lost job did not come back',
    repeats.different && 'a repeated result got another answer', stale.refused < stale.sent && 'a late result was accepted', unexpected.size && 'unexpected answers',
    [...most].some(([t, n]) => n > caps.get(t)!) && 'a tenant went over its cap', all.some(j => j.id.startsWith('bad-') && j.succeeded) && 'a failing job succeeded',
    Object.values(logs).some(l => l.endedWithoutLog || l.logsWithoutAttempt) && 'attempts and logs do not match',
  ].filter(Boolean);
  const transfers = ms.read.length + ms.upload.length;
  console.log(JSON.stringify({ run: randomUUID(), measuredAt: new Date().toISOString(), evidence: 'simulated nodes, local emulation on one machine', processors: availableParallelism(), nodes, jobs, bytesPerFile: size, seconds: Number(seconds.toFixed(1)), jobsPerSecond: Number((finished / seconds).toFixed(1)),
    claimsPerSecond: Number((ms.claim.length / seconds).toFixed(1)), claimsWithoutWork: empty, claimMs: claim, readJobAndInputMs: spread(ms.read), uploadMs: spread(ms.upload), finishMs: spread(ms.finish), renewCredentialMs: spread(ms.credential),
    transferredMiBPerSecond: Number((transfers * size / 1024 ** 2 / seconds).toFixed(1)),
    tenants: Object.fromEntries(tenants.map(t => [t.name, { jobs: owners.filter(w => w === t.name).length, finished: doneBy.get(t.name) ?? 0, cap: caps.get(t.name), mostAtOnce: most.get(t.name) ?? 0, refusedOverCap: refusals.get(t.name) ?? 0 }])),
    ...(bad ? { failingTenant: { name: bad.name, cap: caps.get(bad.name), mostAtOnce: most.get(bad.name) ?? 0, states: Object.fromEntries([...Map.groupBy(all.filter(j => j.tenant === bad.name), j => j.status)].map(([s, l]) => [s, l.length])) } } : {}),
    lostNodes: { lost, recovered: recovered.size, recoveryMs: spread(recoveredMs), lateResultsRefused: `${stale.refused} of ${stale.sent}` },
    repeatedResults: repeats, jobsThatSucceededTwice: good.filter(j => j.succeeded > 1).length, logs,
    calls: { ...calls, perFinishedJob: Object.fromEntries(Object.entries(calls).map(([k, n]) => [k, Number((n / Math.max(1, finished)).toFixed(1))])) },
    unexpected: Object.fromEntries(unexpected), problems, limitMs, result: problems.length ? 'fail' : limitMs === null ? 'correct; no speed limit set by the owner' : claim.p95! <= limitMs ? 'pass' : 'fail' }, null, 2));
  if (problems.length || (limitMs !== null && claim.p95! > limitMs)) process.exitCode = 1;
} finally { stop = true; await fleet.stop(); }
