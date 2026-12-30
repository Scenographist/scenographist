/**
 * Failure injection (#375, #376, #388, #390, #449): the real agent and the real
 * Worker in local emulation, with one thing broken at a time. Each case checks
 * what the service accepted, not only what the agent reported.
 * CPU fixture jobs. It says nothing about a GPU, a rented machine or a real network.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { fleetAssignmentSchema, sha256Hex, verifyFleetReceipt, type FleetAssignment } from '../../shared/fleet';
import type { AgentOptions } from './agent';
import { HttpControlPlane } from './http-client';
import { probeIsolation } from './isolation';
import { fakeProbes, tempConfig, waitFor } from './testing/harness';
import { SERVICE, startFleetService, type FleetService } from './testing/fleet-service';

let fleet: FleetService, isolated: boolean;
before(async () => { fleet = await startFleetService(); isolated = (await probeIsolation(await tempConfig({ recipeIsolation: 'required' }))).isolated; });
after(() => fleet?.stop());
// One failed case must not leave work for the next.
afterEach(async () => { fleet.intercept = null; await fleet.sql("UPDATE fleet_fixture_jobs SET status='cancelled',finished_ms=1 WHERE status IN ('queued','leased')"); });

const source = Buffer.from('{"stage":"left"}');
async function admitCopy(jobId: string, params: Record<string, unknown> = {}, over: { limits?: Partial<FleetAssignment['limits']>; tenant?: string; maxAttempts?: number } = {}) {
  return fleet.admit(jobId, fleetAssignmentSchema.parse({
    schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'fixture.copy', version: '1' }, params,
    inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256: await sha256Hex(source) }],
    outputs: [{ name: 'copy', maxBytes: 1024, mediaType: 'application/json' }],
    limits: { wallClockMs: 15_000, scratchBytes: 32 * 1024 * 1024, inputBytes: 1024, ...over.limits },
  }), { source }, over);
}
const expire = (jobId: string) => fleet.sql(`UPDATE fleet_fixture_jobs SET deadline_ms=1 WHERE id='${jobId}'`);
const outcomes = async (jobId: string) => (await fleet.attempts(jobId)).map(a => a.outcome);
const delivered = async (jobId: string) => { const res = await fleet.open(jobId, 'copy'); return res.status === 200 ? await res.text() : null; };
/** Resolves when the recipe of the next job has started. */
function whenRunning() {
  let started = false;
  fleet.intercept = async (p, send, init) => { const res = await send(); if (p.endsWith('/progress') && String(init.body).includes('"running"')) started = true; return res; };
  return waitFor(() => started);
}
const scratchLeft = async (folder: string) => (await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])).filter(e => e.isFile()).length;

test('worker crash: a killed agent leaves no recipe running, and another node finishes the job once', async () => {
  const config = await tempConfig({ environment: 'test', pool: 'local', slots: 1, serviceUrl: SERVICE, ...(isolated ? { recipeIsolation: 'required' as const } : {}) });
  assert.equal((await admitCopy('crash', { stepMs: 3000 })).status, 200);
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, 'testing/agent-process.ts')], {
    cwd: path.join(import.meta.dirname, '../..'), stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, FLEET_TEST: JSON.stringify({ config, address: fleet.address, code: await fleet.grant() }) } });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  await waitFor(() => log.includes('recipe checkpoint'), 30_000);
  const recipes = () => { try { return execFileSync('pgrep', ['-f', config.scratchRoot]).toString().trim(); } catch { return ''; } };
  assert.notEqual(recipes(), '');
  child.kill('SIGKILL');
  if (isolated) await waitFor(() => recipes() === '', 2000);
  assert.equal(await delivered('crash'), null);
  await expire('crash');
  const { agent } = await fleet.agent();
  await agent.run(1);
  assert.deepEqual(await outcomes('crash'), ['expired', 'succeeded']);
  assert.equal(await delivered('crash'), String(source));
});

test('lost lease: the first node stops, its late result is refused, and the second node\'s result stands', async () => {
  await admitCopy('lost', { stepMs: 1500 });
  const first = await fleet.agent({ renewEveryMs: 100 }), running = whenRunning(), run = first.agent.run(1);
  await running;
  const [{ id }] = await fleet.attempts('lost');
  await expire('lost');
  await run;
  assert.deepEqual(first.agent.results, []);
  assert.equal(await scratchLeft(first.config.scratchRoot), 0);
  const second = await fleet.agent();
  await second.agent.run(1);
  const late = new HttpControlPlane(SERVICE, fleet.wire).complete(first.agent.identity!, { jobId: 'lost', attemptId: id, status: 'succeeded', binding: { assignmentSha256: '0'.repeat(64), runtimeSha256: fleet.runtimeSha256 },
    outputs: [{ name: 'copy', bytes: source.length, sha256: await sha256Hex(source) }] });
  await assert.rejects(late);
  assert.deepEqual(await outcomes('lost'), ['expired', 'succeeded']);
  assert.equal((await fleet.attempts('lost'))[1].nodeId, second.agent.identity!.nodeId);
});

test('duplicate messages: every request arriving twice gives one attempt, one result and one valid receipt', async () => {
  const { agent } = await fleet.agent();
  await admitCopy('twice');
  fleet.intercept = async (_p, send) => { await (await send()).arrayBuffer(); return send(); };
  await agent.run(1);
  assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
  assert.deepEqual(await outcomes('twice'), ['succeeded']);
  // The same request again admits nothing; the same request ID for other work is refused.
  assert.deepEqual([(await admitCopy('twice')).status, (await admitCopy('twice', { stepMs: 1 })).status], [200, 409]);
  const kept = (await fleet.receipt((await fleet.attempts('twice'))[0].id))!;
  assert.ok(await verifyFleetReceipt(kept.receipt, kept.publicKey, kept.signature));
  assert.equal(kept.receipt.nodeId, agent.identity!.nodeId);
});

test('network interruption: every kind of request failing once, before or after it arrives, still gives one result', async () => {
  for (const arrives of [false, true]) {
    fleet.intercept = null;
    const { agent } = await fleet.agent(), jobId = `network-${arrives}`, broken = new Set<string>();
    await admitCopy(jobId);
    fleet.intercept = async (p, send) => {
      const kind = p.split('/').at(-1)!;
      if (broken.has(kind) || kind === 'heartbeat') return send();
      broken.add(kind);
      if (arrives) await send();
      throw new Error('connection reset');
    };
    for (let i = 0; i < 5 && !agent.results.length; i++) await agent.run(1);
    assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
    assert.ok(['claim', 'source', 'copy', 'result', 'progress'].every(kind => broken.has(kind)), [...broken].join());
    assert.equal((await outcomes(jobId)).filter(o => o === 'succeeded').length, 1);
    assert.equal(await delivered(jobId), String(source));
  }
});

test('corrupted artifact: an output changed on the way is refused, and the retry delivers the right bytes', async () => {
  const { agent } = await fleet.agent();
  await admitCopy('corrupt');
  let changed = 0;
  fleet.intercept = async (p, send, init) => {
    if (!p.endsWith('/outputs/copy') || changed++) return send();
    const body = Buffer.from(init.body as Uint8Array); body[3] ^= 1;
    return send({ ...init, body });
  };
  await agent.run(2);
  assert.deepEqual(agent.results.map(r => r.status), ['failed', 'succeeded']);
  assert.equal(await delivered('corrupt'), String(source));
});

test('partial upload: a cut-off file is refused, and a result that names a missing file releases nothing', async () => {
  const { agent } = await fleet.agent();
  await admitCopy('partial');
  let cut = 0;
  fleet.intercept = async (p, send, init) => p.endsWith('/outputs/copy') && !cut++ ? send({ ...init, body: Buffer.from(init.body as Uint8Array).subarray(0, 5) }) : send();
  await agent.run(1);
  assert.equal(agent.results[0].status, 'failed');
  assert.equal(await delivered('partial'), null);
  // The next attempt claims success without uploading anything.
  const control = new HttpControlPlane(SERVICE, fleet.wire), held = (await control.claim(agent.identity!, agent.capabilities!))!;
  const claimed = { jobId: held.jobId, attemptId: held.attemptId, binding: held.binding, status: 'succeeded' as const, outputs: [{ name: 'copy', bytes: source.length, sha256: await sha256Hex(source) }] };
  await assert.rejects(control.complete(agent.identity!, claimed), /422/);
  assert.equal(await delivered('partial'), null);
  await control.upload(agent.identity!, held, 'copy', source);
  await control.complete(agent.identity!, claimed);
  assert.equal(await delivered('partial'), String(source));
});

test('revoked identity: a running node stops, publishes nothing and cannot return; the job moves on', async () => {
  await admitCopy('revoked', { stepMs: 1500 });
  const bad = await fleet.agent({ renewEveryMs: 100 }), running = whenRunning(), run = bad.agent.run(5);
  await running;
  assert.equal((await fleet.operate('node.revoke', bad.agent.identity!.nodeId)).status, 200);
  await run;
  assert.equal(bad.agent.stopped, 'identity revoked');
  assert.deepEqual(bad.agent.results, []);
  assert.equal((await fleet.operate('node.resume', bad.agent.identity!.nodeId)).status, 409);
  const again = await fleet.agent({}, bad.config);
  await again.agent.run(1);
  assert.equal(again.agent.stopped, 'identity revoked');
  const good = await fleet.agent();
  await good.agent.run(1);
  assert.deepEqual((await fleet.attempts('revoked')).map(a => [a.outcome, a.nodeId]), [['expired', bad.agent.identity!.nodeId], ['succeeded', good.agent.identity!.nodeId]]);
});

test('cancellation during execution: the recipe stops, nothing is released and nobody runs it again', async () => {
  await admitCopy('cancel', { stepMs: 10_000 });
  const { agent, config } = await fleet.agent({ renewEveryMs: 100 }), running = whenRunning(), began = Date.now(), run = agent.run(1);
  await running;
  assert.equal((await fleet.operate('job.cancel', 'cancel')).status, 200);
  await run;
  assert.ok(Date.now() - began < 9000);
  assert.equal(await scratchLeft(config.scratchRoot), 0);
  assert.equal(await delivered('cancel'), null);
  const next = await fleet.agent();
  await next.agent.run(1);
  assert.equal((await fleet.attempts('cancel')).length, 1);
  assert.equal((await fleet.attempts('cancel'))[0].status, 'cancelled');
});

test('budget violations: too much device time is refused at admission; time and disk limits stop the recipe and are recorded', async () => {
  // Each attempt reserves its own limit plus five minutes for transfers. This tenant has 400 s.
  assert.equal((await admitCopy('over-cap', {}, { tenant: 'tenant-small', maxAttempts: 2 })).status, 429);
  const { agent } = await fleet.agent();
  await admitCopy('slow', { stepMs: 10_000 }, { limits: { wallClockMs: 1500 }, maxAttempts: 1 });
  await admitCopy('large', { steps: 20, stepMs: 200, bloatBytes: 40 * 1024 * 1024 }, { limits: { scratchBytes: 4 * 1024 * 1024 }, maxAttempts: 1 });
  await agent.run(2);
  assert.deepEqual(agent.results.map(r => [r.jobId, r.failure]).sort(), [['large', 'scratch'], ['slow', 'timeout']]);
  const dead = Object.fromEntries((await fleet.deadLetters()).map(d => [d.jobId, d.attempts]));
  assert.deepEqual([dead.slow[0].failure, dead.large[0].failure], ['timeout', 'scratch']);
  const receipt = (await fleet.receipt((await fleet.attempts('slow'))[0].id))!;
  assert.ok(receipt.receipt.result.status === 'failed' && await verifyFleetReceipt(receipt.receipt, receipt.publicKey, receipt.signature));
});

test('invalid capabilities: an unapproved install cannot enrol, a simulated GPU gets no GPU job, and a claimed GPU cannot run a CPU recipe as one', async () => {
  await assert.rejects(fleet.agent({ probes: { ...fakeProbes, digest: async () => ({ state: 'available', value: `sha256:${'a'.repeat(64)}` }) } }), /refused|rejected/i);
  const gpuJob = fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: 'gpu', recipe: { id: 'fixture.copy', version: '1' }, params: {},
    inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256: await sha256Hex(source) }], outputs: [{ name: 'copy', maxBytes: 1024, mediaType: 'application/json' }],
    limits: { wallClockMs: 15_000, scratchBytes: 32 * 1024 * 1024, inputBytes: 1024 } });
  assert.equal((await fleet.admit('gpu-only', gpuJob, { source }, { maxAttempts: 1 })).status, 200);
  // The harness GPU is named "Synthetic GPU".
  const simulated = await fleet.agent();
  await simulated.agent.run(1);
  assert.deepEqual(await fleet.attempts('gpu-only'), []);
  const runtime = simulated.agent.capabilities!.runtimeDigest;
  const named: Partial<AgentOptions> = { probes: { ...fakeProbes, digest: async () => runtime, gpus: async () => ({ state: 'available', value: [{ model: 'NVIDIA L4', driver: '550.1', memoryBytes: 1024 ** 3 }] }) } };
  // Let in as a simulated node, so the name it now gives its device changes nothing.
  const renamed = await fleet.agent(named);
  await renamed.agent.run(1);
  assert.deepEqual(await fleet.attempts('gpu-only'), []);
  const claims = await fleet.agent(named, undefined, 'gpu');
  await claims.agent.run(1);
  assert.deepEqual((await fleet.attempts('gpu-only')).map(a => [a.outcome, a.failure]), [['failed', 'refused']]);
  assert.equal(await delivered('gpu-only'), null);
});

test('a saved result the service refuses is dropped, so the node can start again', async () => {
  const first = await fleet.agent();
  await admitCopy('unsigned');
  fleet.intercept = async (p, send) => { if (p.endsWith('/result')) throw new Error('offline'); return send(); };
  await first.agent.run(1);
  fleet.intercept = null;
  // The node lost its receipt key, so its saved result can no longer be signed.
  const { receiptKey: _, ...identity } = JSON.parse(await readFile(first.config.identityFile, 'utf8'));
  await writeFile(first.config.identityFile, JSON.stringify(identity));
  const second = await fleet.agent({}, first.config);
  assert.ok(second.lines.some(l => l.includes('result refused by the service')));
  assert.equal(await delivered('unsigned'), null);
  await expire('unsigned');
  const other = await fleet.agent();
  await other.agent.run(1);
  assert.deepEqual(await outcomes('unsigned'), ['expired', 'succeeded']);
});

test('attempt logs: a request ID finds every attempt, its node, files and log, and no log repeats what a recipe printed', async () => {
  const secrets = ['ghp_' + 'A'.repeat(36), 'https://files.example.test/x?X-Amz-Signature=' + 'a'.repeat(64), 'Client opening night.pdf'];
  const { agent } = await fleet.agent();
  await admitCopy('logged-fail', { fail: secrets.join(' ') }, { maxAttempts: 1 });
  await agent.run(1);
  await admitCopy('logged-good');
  await agent.run(1);
  const [failed] = await fleet.trace('request-logged-fail'), [good, ...more] = await fleet.trace('request-logged-good');
  assert.match(agent.results[0].reason!, /Client opening night/, 'the node itself saw the text');
  for (const secret of secrets) assert.ok(!JSON.stringify([failed, good]).includes(secret));
  assert.deepEqual([failed.outcome, failed.log.received, failed.log.entries.at(-1)?.failure], ['failed', true, 'recipe']);
  assert.deepEqual([good.outcome, good.log.requestId, good.log.attemptId, good.log.nodeId, more.length], ['succeeded', 'request-logged-good', good.attemptId, agent.identity!.nodeId, 0]);
  assert.deepEqual(good.log.entries.map(e => e.step), ['accepted', 'inputs-verified', 'running', 'outputs-written', 'uploaded']);
  assert.ok(good.log.peak!.memoryBytes > 0);
  assert.deepEqual(good.transfers.map(t => t.name).sort(), ['copy', 'result']);
});
