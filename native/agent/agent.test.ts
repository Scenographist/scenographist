/**
 * #388 F3 agent: groups 1–4 of the S07 native-engine checklist.
 * Run: node --import tsx --test native/agent/*.test.ts
 * Fixture results only: no physical node, no real F1/F2 service, no GPU.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, stat, writeFile, mkdir } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Agent, nextDelay } from './agent';
import { installedDigest, nvidiaSmiProbe, parseNvidiaSmi, probeCapabilities, defaultProbes } from './capabilities';
import { AGENT_VERSION, validateConfig } from './config';
import { confinedOutput, preflight } from './execute';
import { HttpControlPlane } from './http-client';
import { createLogger, redact } from './log';
import { ProtocolError, type Assignment, type ControlPlane } from './protocol';
import { RECIPES, resolveRecipe } from './recipes';
import { readState } from './state';
import { MockControlPlane, sha256 } from './testing/mock-control-plane';
import { copyJob, enrolledAgent, fakeProbes, tempConfig, waitFor } from './testing/harness';

const here = path.dirname(fileURLToPath(import.meta.url));
const bytes = (n: number, seed = 7) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** A control plane that fails every call once `down` is set: the agent's view of a crash or network loss. */
function severable(inner: ControlPlane) {
  const state = { down: false };
  const proxy = new Proxy(inner, { get: (target, key) => {
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? (...args: unknown[]) => state.down ? Promise.reject(new ProtocolError('transient', 'severed')) : value.apply(target, args) : value;
  } });
  return { control: proxy as ControlPlane, state };
}

describe('1–10 Linux agent and capabilities', () => {
  it('3: the entry point reports its version and that F1/F2 exist in the test environment only', async () => {
    const out: string[] = [];
    const { main } = await import('./main');
    assert.equal(await main(['--version'], {}, l => out.push(l)), 0);
    const v = JSON.parse(out[0]);
    assert.equal(v.version, AGENT_VERSION);
    assert.match(v.protocol.f1.status, /test environment only/);
    assert.match(v.protocol.f2.status, /test environment only/);
  });
  it('4: validates workstation and dedicated-host configurations', async () => {
    const base = await tempConfig();
    assert.equal(validateConfig({ ...base, mode: 'workstation', slots: 1 }).ok, true);
    assert.equal(validateConfig({ ...base, mode: 'dedicated', slots: 4 }).ok, true);
    const bad = (patch: object) => { const r = validateConfig({ ...base, ...patch }); assert.equal(r.ok, false); return (r as { errors: string[] }).errors.join(' | '); };
    assert.match(bad({ mode: 'workstation', slots: 2 }), /workstation runs exactly one slot/);
    assert.match(bad({ serviceUrl: 'http://control.example.test' }), /https/);
    assert.match(bad({ serviceUrl: 'https://user:pw@control.example.test' }), /credentials/);
    assert.match(bad({ serviceUrl: 'https://control.example.test/api' }), /origin/);
    assert.match(bad({ identityFile: base.stateFile }), /never holds credentials/);
    assert.match(bad({ scratchRoot: '/tmp' }), /dedicated directory/);
    assert.match(bad({ environment: 'Prod!' }), /lowercase identifier/);
  });
  it('5, 9: reports GPU model and driver through an injectable probe, and unavailable without guessing', async () => {
    assert.deepEqual(parseNvidiaSmi('NVIDIA RTX 6000 Ada Generation, 550.54.15, 49140\n'), { state: 'available', value: [{ model: 'NVIDIA RTX 6000 Ada Generation', driver: '550.54.15', memoryBytes: 49140 * 1024 * 1024 }] });
    assert.deepEqual(parseNvidiaSmi('GPU X, 550.1, [N/A]\n'), { state: 'available', value: [{ model: 'GPU X', driver: '550.1', memoryBytes: null }] });
    assert.equal(parseNvidiaSmi('').state, 'unavailable');
    const missing = await nvidiaSmiProbe(async () => { throw Object.assign(new Error('spawn nvidia-smi ENOENT'), { code: 'ENOENT' }); })();
    assert.deepEqual(missing, { state: 'unavailable', reason: 'nvidia-smi not usable: ENOENT' });
    // This container has no GPU: the real default probe must say so rather than invent one.
    const real = await defaultProbes.gpus();
    assert.equal(real.state, 'unavailable');
  });
  it('6: reports per-slot memory in bytes, split when slots share a GPU', async () => {
    const two = { ...fakeProbes, gpus: async () => ({ state: 'available' as const, value: [{ model: 'A', driver: '1', memoryBytes: 24 * 1024 ** 3 }, { model: 'B', driver: '1', memoryBytes: null }] }) };
    const caps = await probeCapabilities({ mode: 'dedicated', slots: 4 }, two);
    assert.deepEqual(caps.slots.map(s => [s.slot, s.gpuIndex, s.memory.state === 'available' ? s.memory.value : s.memory.reason]), [
      [0, 0, { bytes: 12 * 1024 ** 3, unit: 'bytes' }], [1, 1, 'GPU 1 reported no memory total'], [2, 0, { bytes: 12 * 1024 ** 3, unit: 'bytes' }], [3, 1, 'GPU 1 reported no memory total']]);
    const none = await probeCapabilities({ mode: 'workstation', slots: 1 }, { ...fakeProbes, gpus: async () => ({ state: 'unavailable', reason: 'no driver' }) });
    assert.deepEqual(none.slots[0], { slot: 0, gpuIndex: null, memory: { state: 'unavailable', reason: 'No GPU data: no driver' } });
  });
  it('7: enumerates registered recipe and runtime versions', async () => {
    const caps = await probeCapabilities({ mode: 'dedicated', slots: 1 }, fakeProbes);
    assert.deepEqual(caps.recipes, RECIPES.map(r => ({ id: r.id, version: r.version, runtime: r.runtime })));
    assert.deepEqual(caps.runtimes, { state: 'available', value: [{ name: 'node', version: process.versions.node }] });
  });
  it('8: calculates the installed runtime digest over sorted files, excluding tests', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'scn-digest-'));
    await mkdir(path.join(root, 'agent'));
    await writeFile(path.join(root, 'agent', 'b.ts'), 'b'); await writeFile(path.join(root, 'agent', 'a.ts'), 'a');
    const first = await installedDigest(root);
    await writeFile(path.join(root, 'agent', 'a.test.ts'), 'tests do not count');
    assert.deepEqual(await installedDigest(root), first);
    await writeFile(path.join(root, 'agent', 'a.ts'), 'changed');
    assert.notDeepEqual(await installedDigest(root), first);
    assert.equal(first.state, 'available'); assert.match((first as { value: string }).value, /^sha256:[0-9a-f]{64}$/);
    assert.equal((await installedDigest(path.join(root, 'missing'))).state, 'unavailable');
    assert.match(((await installedDigest()) as { value: string }).value, /^sha256:/);
  });
  it('10: starts, checks and probes with no third-party compute credentials in its environment', async () => {
    const config = await tempConfig();
    const file = path.join(path.dirname(config.stateFile), 'agent.json');
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(config));
    for (const mode of ['--check', '--probe']) {
      const child = spawn(process.execPath, ['--import', 'tsx', path.join(here, 'main.ts'), '--config', file, mode], { cwd: path.resolve(here, '../..'), env: { PATH: process.env.PATH } });
      let out = ''; child.stdout.on('data', d => { out += d; });
      const code = await new Promise(r => child.on('exit', r));
      assert.equal(code, 0, `${mode}: ${out}`);
      const report = JSON.parse(out);
      if (mode === '--probe') { assert.equal(report.agentVersion, AGENT_VERSION); assert.equal(report.gpus.state, 'unavailable'); assert.equal(report.runtimeDigest.state, 'available'); }
    }
  });
});

describe('11–20 Outbound lifecycle', () => {
  it('11, 12: enrolls once, binds the identity to its environment and pool, and stores it apart from restart state', async () => {
    const { agent, config } = await enrolledAgent();
    assert.equal(agent.identity!.environment, 'staging'); assert.equal(agent.identity!.pool, 'owned-gpu');
    assert.equal((await stat(config.identityFile)).mode & 0o777, 0o600);
    assert.ok(!(await readFile(config.stateFile, 'utf8').catch(() => '')).includes(agent.identity!.credential));
    // The same identity file under another environment is refused, not reused.
    const other = new Agent({ config: { ...config, environment: 'production' }, control: new MockControlPlane(), probes: fakeProbes, log: () => {} });
    await assert.rejects(other.start('code'), /does not match the configured environment and pool/);
  });
  it('12: the HTTPS adapter refuses an enrollment or rotation answered for another environment, pool or node', async () => {
    const reply = (body: object) => async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const caps = await probeCapabilities({ mode: 'workstation', slots: 1 }, fakeProbes);
    await assert.rejects(new HttpControlPlane('https://control.example.test', reply({ nodeId: 'n', environment: 'production', pool: 'owned-gpu', credential: 'c-123456', credentialExpiresAt: '' }))
      .enroll({ code: 'x', environment: 'staging', pool: 'owned-gpu', agentVersion: AGENT_VERSION, capabilities: caps }), /another environment or pool/);
    await assert.rejects(new HttpControlPlane('https://control.example.test', reply({ nodeId: 'n', environment: 'staging', pool: 'other', credential: 'c-2', credentialExpiresAt: '' }))
      .rotate({ nodeId: 'n', environment: 'staging', pool: 'owned-gpu', credential: 'c-1', credentialExpiresAt: '' }, 'c-3'), /another node, environment or pool/);
  });
  it('13: rejects an expired or reused enrollment code', async () => {
    const config = await tempConfig(), mock = new MockControlPlane();
    const expired = mock.issueCode('staging', 'owned-gpu', -1);
    await assert.rejects(new Agent({ config, control: mock, probes: fakeProbes, log: () => {} }).start(expired), (e: ProtocolError) => e.code === 'expired');
    const code = mock.issueCode('staging', 'owned-gpu');
    await new Agent({ config, control: mock, probes: fakeProbes, log: () => {} }).start(code);
    const again = await tempConfig();
    await assert.rejects(new Agent({ config: again, control: mock, probes: fakeProbes, log: () => {} }).start(code), (e: ProtocolError) => e.code === 'reused');
    const wrongPool = mock.issueCode('staging', 'other-pool');
    await assert.rejects(new Agent({ config: await tempConfig(), control: mock, probes: fakeProbes, log: () => {} }).start(wrongPool), /another environment or pool/);
  });
  it('14: keeps the credential out of logs, progress events and restart state', async () => {
    const { agent, mock, config, lines } = await enrolledAgent();
    mock.enqueue(copyJob(mock, 'job-log', bytes(5000), { steps: 2, stepMs: 20 }));
    let snapshot = '';
    mock.progress = (orig => async (identity: Parameters<typeof orig>[0], event: Parameters<typeof orig>[1]) => { if (event.checkpoint === 'running') snapshot = await readFile(config.stateFile, 'utf8'); return orig(identity, event); })(mock.progress.bind(mock));
    await agent.run(1);
    const credential = agent.identity!.credential;
    agent.secrets(); createLogger(l => lines.push(l), () => agent.secrets())('info', 'echo', { credential, nested: { authorization: `Bearer ${credential}` }, note: `token=${credential}` });
    assert.ok(snapshot.includes('"job-log"') && !snapshot.includes(credential));
    for (const line of lines) assert.ok(!line.includes(credential), line);
    assert.ok(!JSON.stringify(mock.progressLog).includes(credential));
    assert.deepEqual(redact({ code: 'abc-123', fine: 'x' }, []), { code: '[redacted]', fine: 'x' });
  });
  it('15, 16: talks only to the configured HTTPS origin and refuses redirects that leave it before resending the credential', async () => {
    assert.throws(() => new HttpControlPlane('http://control.example.test'), /https/);
    const seen: { url: string; auth: string | null }[] = [];
    const fetcher = async (url: string, init: RequestInit) => {
      seen.push({ url, auth: new Headers(init.headers).get('authorization') });
      if (url.endsWith('/api/fleet/v1/claim')) return new Response(null, { status: 302, headers: { location: '/api/fleet/v1/claim-v2' } });
      if (url.endsWith('/claim-v2')) return new Response(null, { status: 307, headers: { location: 'https://elsewhere.example/steal' } });
      return new Response(null, { status: 204 });
    };
    const control = new HttpControlPlane('https://control.example.test', fetcher);
    const identity = { nodeId: 'n', environment: 'staging', pool: 'owned-gpu', credential: 'secret-credential', credentialExpiresAt: '' };
    await assert.rejects(control.claim(identity, await probeCapabilities({ mode: 'workstation', slots: 1 }, fakeProbes)), (e: ProtocolError) => e.code === 'boundary' && /elsewhere\.example/.test(e.message));
    assert.deepEqual(seen.map(s => s.url), ['https://control.example.test/api/fleet/v1/heartbeat', 'https://control.example.test/api/fleet/v1/claim', 'https://control.example.test/api/fleet/v1/claim-v2']);
    assert.ok(seen.every(s => s.auth === 'Bearer secret-credential'));
    assert.throws(() => control.inside('https://control.example.test.evil.example/x'), /outside the configured service boundary/);
    assert.throws(() => control.inside('//elsewhere.example/x'), /outside/);
    await assert.rejects(control.download(identity, { name: 'source', url: 'https://cdn.example/x', bytes: 1, sha256: '0'.repeat(64) }, new AbortController().signal), /outside the configured service boundary/);
  });
  it('17: backs off exponentially, with a cap, on empty queues and on transient disconnects', async () => {
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {}, random: () => 1 } });
    await agent.run(5);
    assert.deepEqual(agent.delays, [10, 20, 40, 80, 80]);
    assert.equal(nextDelay(0, 10, 80, () => 0), 10);
    let calls = 0;
    const flaky = Object.assign(Object.create(mock), { claim: async () => { calls += 1; throw new ProtocolError('transient', 'connection reset'); } });
    const again = await enrolledAgent({ mock, agent: { sleep: async () => {}, random: () => 1 } });
    (again.agent as unknown as { o: { control: ControlPlane } }).o.control = flaky;
    await again.agent.run(4);
    assert.equal(calls, 4); assert.deepEqual(again.agent.delays, [10, 20, 40, 80]);
  });
  it('18: stops claiming when the identity is revoked', async () => {
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
    mock.revoke(agent.identity!.nodeId);
    mock.enqueue(copyJob(mock, 'job-after-revoke', bytes(10)));
    await agent.run(10);
    assert.equal(agent.stopped, 'identity revoked');
    assert.equal(mock.calls.filter(c => c.op === 'claim').length, 1);
    assert.equal(mock.jobs.get('job-after-revoke')!.state, 'queued');
  });
  it('19: rotates the credential within the same node, environment and pool; the old one stops working', async () => {
    const { agent, mock, config } = await enrolledAgent({ agent: { sleep: async () => {} } });
    const before = agent.identity!;
    await agent.rotate();
    assert.equal(agent.identity!.nodeId, before.nodeId); assert.equal(agent.identity!.environment, 'staging'); assert.notEqual(agent.identity!.credential, before.credential);
    assert.equal(JSON.parse(await readFile(config.identityFile, 'utf8')).credential, agent.identity!.credential);
    await assert.rejects(mock.claim(before, agent.capabilities!), (e: ProtocolError) => e.code === 'revoked');
    assert.equal(await mock.claim(agent.identity!, agent.capabilities!), null);
    // A node of another environment cannot use this pool's jobs with its own identity.
    const other = await enrolledAgent({ mock, config: await tempConfig({ environment: 'production' }) });
    await assert.rejects(mock.claim({ ...other.agent.identity!, environment: 'staging' }, agent.capabilities!), (e: ProtocolError) => e.code === 'revoked');
  });
  it('20: enrolls, claims and completes a job without ever opening a listening socket', async () => {
    const listens: unknown[] = [], original = net.Server.prototype.listen;
    net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]) { listens.push(args); return original.apply(this, args as never); } as typeof original;
    try {
      const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
      mock.enqueue(copyJob(mock, 'job-nat', bytes(2048)));
      await agent.run(1);
      assert.equal(agent.results[0]?.status, 'succeeded');
    } finally { net.Server.prototype.listen = original; }
    assert.deepEqual(listens, []);
  });
});

describe('21–30 Bounded execution', () => {
  const assignment = (mock: MockControlPlane, patch: Partial<Assignment> = {}): Assignment => ({ ...copyJob(mock, 'job-x', bytes(100)), attemptId: 'a1', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), ...patch });
  it('21, 22: maps recipes to fixed entry points and refuses unregistered versions before fetching anything', async () => {
    assert.equal(resolveRecipe('fixture.copy', '1').entry, 'agent/fixtures/copy-recipe.ts');
    assert.throws(() => resolveRecipe('fixture.copy', '2'), /Unregistered recipe fixture.copy@2/);
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
    const job = copyJob(mock, 'job-v2', bytes(10));
    const direct = await agent.runOne({ ...job, recipe: { id: 'fixture.copy', version: '2' }, attemptId: 'job-v2-a1', leaseExpiresAt: new Date(Date.now() + 5000).toISOString() });
    assert.equal(direct, null, 'the control plane never leased this attempt, so the refusal is not published as its result');
    assert.equal(mock.calls.filter(c => c.op === 'download').length, 0);
    // A claimed assignment the node refuses is reported at once as a failed final, not left to lease expiry.
    mock.enqueue(copyJob(mock, 'job-too-long', bytes(10), {}, { wallClockMs: 999_999 }));
    await agent.run(1);
    assert.equal(mock.calls.filter(c => c.op === 'download').length, 0);
    assert.deepEqual(mock.finals.map(f => [f.jobId, f.status]), [['job-too-long', 'failed']]);
    assert.match(mock.finals[0].reason!, /^refused: limits.wallClockMs 999999 exceeds/);
  });
  it('23: validates input sizes, output limits and node limits before allocating scratch', async () => {
    const mock = new MockControlPlane(), config = await tempConfig();
    assert.throws(() => preflight(assignment(mock, { limits: { wallClockMs: 1000, scratchBytes: 1000, inputBytes: 50 } }), config), /over the 50-byte input limit/);
    assert.throws(() => preflight(assignment(mock, { limits: { wallClockMs: 999_999, scratchBytes: 1000, inputBytes: 1000 } }), config), /exceeds this node's/);
    assert.throws(() => preflight(assignment(mock, { outputs: [{ name: 'copy', maxBytes: 10_000_000, mediaType: 'x' }], limits: { wallClockMs: 1000, scratchBytes: 1_000_000, inputBytes: 1000 } }), config), /exceed the 1000000-byte scratch budget/);
    assert.throws(() => preflight(assignment(mock, { outputs: [{ name: 'other', maxBytes: 10, mediaType: 'x' }] }), config), /not one this recipe writes/);
    assert.throws(() => preflight(assignment(mock, { inputs: [] }), config), /Inputs must be exactly \[source\]/);
    assert.throws(() => preflight(assignment(mock, { inputs: [{ ...assignment(mock).inputs[0], url: '/blob?sig=secret' }] }), config), /must not carry a query/);
    assert.throws(() => preflight(assignment(mock, { jobId: '../escape' }), config), /short identifiers/);
    await assert.rejects(stat(config.scratchRoot));
  });
  it('24, 25, 29: runs each attempt in private scratch, confines outputs, and uploads only contract outputs', async () => {
    const { agent, mock, config } = await enrolledAgent({ agent: { sleep: async () => {} } });
    let mode = 0;
    mock.progress = (orig => async (id, e) => { if (e.checkpoint === 'running') mode = (await stat(agent.scratchFor(e))).mode & 0o777; return orig(id, e); })(mock.progress.bind(mock));
    mock.enqueue(copyJob(mock, 'job-extra', bytes(300), { extra: true }));
    await agent.run(1);
    assert.equal(mode, 0o700);
    assert.deepEqual(mock.uploads.map(u => u.name), ['copy']);
    assert.equal(agent.results[0].outputs[0].sha256, sha256(bytes(300)));
    mock.enqueue(copyJob(mock, 'job-escape', bytes(10), { escape: '/etc/hostname' }));
    await agent.run(1);
    assert.match(agent.results[1].reason!, /output: copy is not a regular file/);
    assert.equal(mock.uploads.length, 1);
    assert.deepEqual(await readdir(config.scratchRoot).then(d => Promise.all(d.map(j => readdir(path.join(config.scratchRoot, j))))), [[], []]);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'scn-conf-')); await mkdir(path.join(dir, 'out'));
    await assert.rejects(confinedOutput(dir, '../job.json'), /Invalid output name/);
  });
  it('26: verifies input length and digest before the recipe runs', async () => {
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
    const job = copyJob(mock, 'job-digest', bytes(100));
    mock.enqueue({ ...job, inputs: [{ ...job.inputs[0], sha256: sha256('something else') }] });
    await agent.run(1);
    assert.match(agent.results[0].reason!, /does not match its sha256 digest/);
    const short = copyJob(mock, 'job-length', bytes(100));
    mock.enqueue({ ...short, inputs: [{ ...short.inputs[0], bytes: 50 }] });
    await agent.run(1);
    assert.match(agent.results[1].reason!, /longer than its declared 50 bytes/);
    assert.ok(!mock.progressLog.some(p => p.jobId.startsWith('job-') && ['job-digest', 'job-length'].includes(p.jobId) && p.checkpoint === 'running'));
  });
  it('27: kills a recipe at its wall-clock limit', async () => {
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
    mock.enqueue(copyJob(mock, 'job-slow', bytes(10), { steps: 100, stepMs: 100 }, { wallClockMs: 600 }));
    const started = Date.now();
    await agent.run(1);
    assert.match(agent.results[0].reason!, /timeout: Recipe exceeded 600 ms/);
    assert.ok(Date.now() - started < 5000);
  });
  it('28: stops work when the scratch budget is exceeded', async () => {
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
    mock.enqueue(copyJob(mock, 'job-bloat', bytes(10), { steps: 20, stepMs: 50, bloatBytes: 8 * 1024 * 1024 }, { scratchBytes: 1024 * 1024 }));
    await agent.run(1);
    assert.match(agent.results[0].reason!, /scratch: Scratch use \d+ bytes exceeds 1048576/);
  });
  it('30: isolates two simultaneous synthetic jobs', async () => {
    const { agent, mock, config, lines } = await enrolledAgent({ agent: { sleep: async () => {} } });
    const dirs = new Set<string>();
    mock.progress = (orig => async (id, e) => { if (e.checkpoint === 'running') dirs.add(agent.scratchFor(e)); return orig(id, e); })(mock.progress.bind(mock));
    mock.enqueue(copyJob(mock, 'job-one', bytes(4000, 1), { steps: 3, stepMs: 60 }));
    mock.enqueue(copyJob(mock, 'job-two', bytes(4000, 2), { steps: 3, stepMs: 60 }));
    await agent.run(2);
    const byJob = Object.fromEntries(agent.results.map(r => [r.jobId, r.outputs[0]?.sha256]));
    assert.deepEqual(byJob, { 'job-one': sha256(bytes(4000, 1)), 'job-two': sha256(bytes(4000, 2)) });
    assert.equal(dirs.size, 2);
    const overlap = mock.progressLog.filter(p => p.checkpoint === 'running').length;
    assert.equal(overlap, 2);
    assert.deepEqual((await readState(config.stateFile)).active, []);
    assert.ok(!lines.some(l => /attempt crashed/.test(l)), 'concurrent slots share restart state without racing');
  });
});

describe('31–40 Recovery and cancellation', () => {
  it('31, 32: emits ordered, attempt-scoped checkpoints and renews the lease while work runs', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 10_000;
    const { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {}, renewEveryMs: 100 } });
    mock.enqueue(copyJob(mock, 'job-long', bytes(10), { steps: 6, stepMs: 200 }));
    await agent.run(1);
    assert.equal(agent.results[0].status, 'succeeded');
    const events = mock.progressLog.filter(p => p.jobId === 'job-long');
    assert.deepEqual(events.map(e => [e.sequence, e.checkpoint]), [[1, 'accepted'], [2, 'inputs-verified'], [3, 'running'], [4, 'outputs-written'], [5, 'uploaded']]);
    assert.ok(new Set(events.map(e => e.attemptId)).size === 1);
    assert.ok(mock.calls.filter(c => c.op === 'renew').length >= 6);
  });
  it('33, 40: an expired lease stops publication, and a late completion cannot submit a second final result', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 10_000;
    const slow = await enrolledAgent({ mock, agent: { sleep: async () => {}, renewEveryMs: 60_000 } });
    mock.enqueue(copyJob(mock, 'job-race', bytes(10), { steps: 8, stepMs: 100 }));
    const first = slow.agent.run(1);
    await waitFor(() => mock.progressLog.some(p => p.checkpoint === 'running'));
    mock.now = () => Date.now() + 2 * mock.leaseMs;
    const fast = await enrolledAgent({ mock, config: await tempConfig(), agent: { sleep: async () => {} } });
    await fast.agent.run(1); // reclaims the expired lease as attempt 2 and finishes
    await first;
    assert.deepEqual(mock.finals.map(f => [f.attemptId, f.status]), [['job-race-a2', 'succeeded']]);
    assert.equal(slow.agent.results.length, 0);
    assert.ok(!mock.uploads.some(u => u.attemptId === 'job-race-a1'));
    // A direct late completion is refused too.
    await assert.rejects(mock.complete(slow.agent.identity!, { jobId: 'job-race', attemptId: 'job-race-a1', status: 'succeeded', outputs: [] }), (e: ProtocolError) => e.code === 'not-current');
  });
  it('34, 35, 36: persists credential-free restart state; after a mid-run restart it resumes only a confirmed-current attempt', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 10_000;
    const config = await tempConfig();
    const severed = severable(mock);
    const a = await enrolledAgent({ mock, config, agent: { control: severed.control, sleep: async () => {} } });
    mock.enqueue(copyJob(mock, 'job-restart', bytes(4096), { steps: 6, stepMs: 150 }));
    const run = a.agent.run(1);
    await waitFor(() => mock.progressLog.some(p => p.jobId === 'job-restart' && p.checkpoint === 'running'));
    const saved = await readFile(config.stateFile, 'utf8');
    assert.ok(saved.includes('"job-restart-a1"') && saved.includes('"running"') && !saved.includes(a.agent.identity!.credential));
    severed.state.down = true; // the process and its network go away mid-render
    await run;
    await writeFile(config.stateFile, saved); // what was on disk at the moment of the crash
    const b = new Agent({ config, control: mock, probes: fakeProbes, log: () => {}, renewEveryMs: 100 });
    await b.start();
    await Promise.all(b.recovered);
    assert.deepEqual(mock.finals.map(f => [f.attemptId, f.status, f.outputs[0]?.sha256]), [['job-restart-a1', 'succeeded', sha256(bytes(4096))]]);
    const seq = mock.progressLog.filter(p => p.attemptId === 'job-restart-a1').map(p => p.sequence);
    assert.deepEqual(seq, [...seq].sort((x, y) => x - y));
    assert.deepEqual((await readState(config.stateFile)).active, []);
  });
  it('36: after a restart, a superseded attempt is dropped and its partial scratch removed, not resumed', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 10_000;
    const config = await tempConfig(), severed = severable(mock);
    const a = await enrolledAgent({ mock, config, agent: { control: severed.control, sleep: async () => {} } });
    mock.enqueue(copyJob(mock, 'job-gone', bytes(100), { steps: 6, stepMs: 150 }));
    const run = a.agent.run(1);
    await waitFor(() => mock.progressLog.some(p => p.jobId === 'job-gone' && p.checkpoint === 'running'));
    const saved = await readFile(config.stateFile, 'utf8');
    severed.state.down = true; await run;
    await writeFile(config.stateFile, saved);
    await mkdir(path.join(config.scratchRoot, 'job-gone', 'job-gone-a1', 'in'), { recursive: true });
    mock.reclaim('job-gone');
    const b = new Agent({ config, control: mock, probes: fakeProbes, log: () => {} });
    await b.start();
    assert.equal(b.recovered.length, 0);
    await assert.rejects(stat(path.join(config.scratchRoot, 'job-gone', 'job-gone-a1')));
    assert.deepEqual(mock.finals, []);
  });
  it('37: cancels during input transfer without starting the recipe', async () => {
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
    mock.chunkDelayMs = 20;
    mock.enqueue(copyJob(mock, 'job-cancel-in', bytes(200 * 1024)));
    const run = agent.run(1);
    await waitFor(() => mock.calls.some(c => c.op === 'download'));
    agent.cancel('job-cancel-in');
    await run;
    assert.equal(agent.results[0].status, 'cancelled');
    assert.ok(!mock.progressLog.some(p => p.jobId === 'job-cancel-in' && p.checkpoint === 'running'));
    await assert.rejects(stat(agent.scratchFor({ jobId: 'job-cancel-in', attemptId: 'job-cancel-in-a1' })));
  });
  it('38: cancelling a render kills the child process and frees the slot', async () => {
    const { agent, mock } = await enrolledAgent({ agent: { sleep: async () => {} } });
    mock.enqueue(copyJob(mock, 'job-cancel-run', bytes(10), { steps: 100, stepMs: 100, recordPid: true }));
    const scratch = agent.scratchFor({ jobId: 'job-cancel-run', attemptId: 'job-cancel-run-a1' });
    const run = agent.run(1);
    let pid = 0;
    await waitFor(() => {
      try { pid = Number(readFileSync(path.join(scratch, 'recipe.pid'), 'utf8')); }
      catch { return false; }
      return Number.isSafeInteger(pid) && pid > 1 && alive(pid);
    });
    agent.cancel('job-cancel-run');
    await run;
    assert.equal(agent.results[0].status, 'cancelled');
    await waitFor(() => !alive(pid), 3000);
    assert.equal((agent as unknown as { running: Map<string, unknown> }).running.size, 0);
  });
  it('39: an upload still interrupted after its retries removes partial scratch and publishes nothing', async () => {
    const mock = new MockControlPlane();
    const { agent, config } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    mock.upload = async () => { throw new ProtocolError('transient', 'connection reset during upload'); };
    mock.enqueue(copyJob(mock, 'job-upload', bytes(4096)));
    await agent.run(1);
    assert.equal(agent.results[0].status, 'failed');
    assert.match(agent.results[0].reason!, /connection reset during upload/);
    assert.deepEqual(await readdir(path.join(config.scratchRoot, 'job-upload')), []);
    assert.deepEqual(mock.finals.map(f => f.status), ['failed']);
  });
});

describe('#388 acceptance: network loss, lost replies and restart after upload', () => {
  it('network loss during download restarts that input from byte 0 and still verifies its digest', async () => {
    const mock = new MockControlPlane();
    const { agent, lines } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    mock.faults.downloadResets = 2; mock.faults.resetAtByte = 3072;
    mock.enqueue(copyJob(mock, 'job-netloss', bytes(8192)));
    await agent.run(1);
    assert.deepEqual(mock.finals.map(f => [f.status, f.outputs[0]?.sha256]), [['succeeded', sha256(bytes(8192))]]);
    assert.equal(lines.filter(l => /transient failure, retrying/.test(l) && /download source/.test(l)).length, 2);
  });
  it('a transient upload failure is retried as the same attempt-scoped artifact: one visible output', async () => {
    const mock = new MockControlPlane();
    const { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    mock.faults.uploadFailures = 1;
    mock.enqueue(copyJob(mock, 'job-upload-retry', bytes(2048)));
    await agent.run(1);
    assert.deepEqual(mock.uploads.map(u => [u.attemptId, u.name]), [['job-upload-retry-a1', 'copy']]);
    assert.deepEqual(mock.finals.map(f => f.status), ['succeeded']);
  });
  it('a lost completion reply is retried with the same body: one accepted final, the repeat acknowledged as a duplicate', async () => {
    const mock = new MockControlPlane();
    const { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    mock.faults.lostCompleteReplies = 1;
    mock.enqueue(copyJob(mock, 'job-lost-reply', bytes(2048)));
    await agent.run(1);
    assert.equal(mock.finals.length, 1);
    assert.equal(mock.duplicateFinals, 1);
    assert.equal(mock.rejectedFinals.length, 0);
    assert.deepEqual(agent.results.map(r => r.status), ['succeeded']);
  });
  it('retains an uploaded completion through retry exhaustion and an interrupted replay', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 60_000;
    const config = await tempConfig();
    const bodies: string[] = [];
    const offlineCompletion = new Proxy(mock, { get: (target, key) => key === 'complete'
      ? async (_identity: unknown, result: unknown) => {
        const [pending] = (await readState(config.stateFile)).active;
        assert.deepEqual(pending?.final, result, 'the final is on disk while the request is in flight');
        bodies.push(JSON.stringify(result));
        throw new ProtocolError('transient', 'completion service unavailable');
      }
      : Reflect.get(target, key) });
    const a = await enrolledAgent({ mock, config, agent: { control: offlineCompletion } });
    mock.enqueue(copyJob(mock, 'job-after-upload', bytes(4096)));
    await a.agent.run(1);
    assert.equal(bodies.length, 4);
    const [saved] = (await readState(config.stateFile)).active;
    assert.equal(saved.final?.status, 'succeeded');
    assert.ok(!(await readFile(config.stateFile, 'utf8')).includes(a.agent.identity!.credential));
    await assert.rejects(stat(a.agent.scratchFor(saved)), { code: 'ENOENT' });

    const restarted = new Agent({ config, control: offlineCompletion, probes: fakeProbes, log: () => {}, retryMs: 5 });
    await assert.rejects(restarted.start(), { code: 'transient' });
    assert.equal(bodies.length, 8);
    assert.deepEqual([...new Set(bodies)], [JSON.stringify(saved.final)]);
    assert.deepEqual((await readState(config.stateFile)).active, [saved]);
    assert.equal(mock.finals.length, 0);

    const recovered = new Agent({ config, control: mock, probes: fakeProbes, log: () => {}, retryMs: 5 });
    await recovered.start();
    assert.deepEqual(mock.finals.map(f => [f.attemptId, f.outputs[0]?.sha256]), [['job-after-upload-a1', sha256(bytes(4096))]]);
    assert.equal(mock.progressLog.filter(p => p.checkpoint === 'running').length, 1);
    assert.equal(mock.uploads.length, 1);
    assert.deepEqual((await readState(config.stateFile)).active, []);
  });
  it('replays an already accepted completion when every reply was lost', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 60_000;
    const { agent, config } = await enrolledAgent({ mock });
    mock.faults.lostCompleteReplies = 1;
    const complete = mock.complete.bind(mock);
    mock.complete = async (identity, result) => {
      await complete(identity, result);
      throw new ProtocolError('transient', 'reply lost');
    };
    mock.enqueue(copyJob(mock, 'job-accepted', bytes(2048)));
    await agent.run(1);
    assert.deepEqual((await readState(config.stateFile)).active[0]?.final, mock.finals[0]);
    assert.equal(mock.duplicateFinals, 3);

    mock.complete = complete;
    const restarted = new Agent({ config, control: mock, probes: fakeProbes, log: () => {}, retryMs: 5 });
    await restarted.start();
    assert.deepEqual(restarted.results, mock.finals);
    assert.equal(mock.finals.length, 1);
    assert.equal(mock.duplicateFinals, 4);
    assert.equal(mock.uploads.length, 1);
    assert.deepEqual((await readState(config.stateFile)).active, []);
  });
  it('drops a pending completion when its lease expires without publishing or rerunning the recipe', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 60_000;
    const { agent, config } = await enrolledAgent({ mock });
    const complete = mock.complete.bind(mock);
    mock.complete = async () => { throw new ProtocolError('transient', 'completion service unavailable'); };
    mock.enqueue(copyJob(mock, 'job-expired-final', bytes(2048)));
    await agent.run(1);
    assert.equal((await readState(config.stateFile)).active[0]?.final?.status, 'succeeded');

    mock.now = () => Date.now() + 2 * mock.leaseMs;
    mock.complete = complete;
    const restarted = new Agent({ config, control: mock, probes: fakeProbes, log: () => {}, retryMs: 5 });
    await restarted.start();
    assert.deepEqual(mock.rejectedFinals.map(f => f.attemptId), ['job-expired-final-a1']);
    assert.deepEqual(mock.finals, []);
    assert.equal(mock.progressLog.filter(p => p.checkpoint === 'running').length, 1);
    assert.deepEqual((await readState(config.stateFile)).active, []);
  });
});
