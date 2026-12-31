/**
 * #448: recipes that try to take too much, against real kernel limits.
 *
 * Every overrun runs in this test's own control group and namespaces, with
 * small limits. Without root there is no such group: the tests then run again
 * under sudo where that needs no password, as on a hosted CI machine, and are
 * otherwise reported as skipped, never as passed.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { engineDigest } from '../render/engine';
import { renderStill } from '../render/still';
import { frozenFixture } from '../render/testing/fixture';
import { validateConfig, type AgentConfig } from './config';
import { preflight } from './execute';
import { limitedGroup, needsEnforcedLimits, probeLimits } from './limits';
import { inspectCloudBoot } from './posture';
import { RECIPES, type RecipeEntry } from './recipes';
import { cgroupVersion, testCgroup } from './testing/cgroup';
import { copyJob, enrolledAgent, ISOLATES, kernelIsolates, tempConfig } from './testing/harness';
import { MockControlPlane } from './testing/mock-control-plane';
import type { RecipeLimits } from './usage';

const MiB = 1024 ** 2;
const hog: RecipeEntry = { id: 'fixture.hog', version: '1', entry: 'agent/fixtures/hog-recipe.ts', runtime: 'node', device: 'cpu', enforcedLimits: true, inputs: ['source'], outputs: ['copy'] };
const registry = [...RECIPES, hog];
const LIMITS: Partial<RecipeLimits> = { memoryBytes: 400 * MiB, processes: 5000, tasks: 120, cpuMs: 60_000 };

describe('work that needs enforced limits, on a node without them', () => {
  it('is refused before any input is read, and never offered', async () => {
    const mock = new MockControlPlane(), { agent } = await enrolledAgent({ mock, config: await tempConfig({ slots: 1 }), agent: { registry } });
    assert.ok(!agent.capabilities!.recipes.some(r => r.id === hog.id));
    const plain = copyJob(mock, 'asks', Buffer.from('x'));
    mock.enqueue({ ...plain, limits: { ...plain.limits, enforced: true } });
    await agent.run(1);
    assert.deepEqual(mock.finals.map(f => [f.jobId, f.status, f.failure]), [['asks', 'failed', 'refused']]);
    assert.ok(!mock.calls.some(c => /download/.test(JSON.stringify(c))));
    // Even if a service sent the unoffered recipe.
    const sent = { ...copyJob(mock, 'sent', Buffer.from('x')), recipe: { id: hog.id, version: '1' }, attemptId: 'a', leaseExpiresAt: '' };
    assert.throws(() => preflight(sent, agent['o'].config, registry), /limits the kernel enforces/);
  });
  it('covers every GPU recipe, and stops a rented machine before it enrols', async () => {
    assert.ok(needsEnforcedLimits({ device: 'gpu' }));
    assert.ok(!needsEnforcedLimits({ device: 'cpu' }));
    const passed = async () => ({ posture: { state: 'ready' as const, sources: 'recipe-namespace' as const, uid: 65534, effectiveCapabilities: '0'.repeat(16), failures: [] } });
    assert.equal((await inspectCloudBoot(passed, async () => [])).state, 'ready');
    for (const limits of [undefined, async () => ['memory limit did not hold']]) assert.deepEqual((({ state, failures }) => [state, failures])(await inspectCloudBoot(passed, limits)), ['refused', ['enforced-limits']]);
  });
  it('has a configuration check', async () => {
    const config = await tempConfig(), errors = (c: object) => { const r = validateConfig({ ...config, ...c }); return r.ok ? 0 : r.errors.length; };
    assert.equal(errors({ recipeIsolation: 'required', recipeCgroup: '/sys/fs/cgroup/system.slice/agent.service' }), 0);
    assert.equal(errors({ recipeCgroup: '/sys/fs/cgroup/agent' }), 1);
    for (const recipeCgroup of ['/sys/fs/cgroup', '/sys/fs/cgroup/../../etc', '/sys/fs/cgroup/a/../b', '/tmp/x', 7]) assert.equal(errors({ recipeIsolation: 'required', recipeCgroup }), 1, String(recipeCgroup));
  });
  it('stops an agent whose group cannot be made: it asks for no enrolment', async () => {
    if (!kernelIsolates()) return;
    const mock = new MockControlPlane(), config = await tempConfig({ recipeIsolation: 'required', recipeCgroup: '/sys/fs/cgroup/cgroup.procs/below-a-file' });
    await assert.rejects(enrolledAgent({ config, mock }), /Recipe limits failed/);
    assert.equal(mock.calls.length, 0);
  });
  it('is caught by the probe when settings are accepted but not applied', { timeout: 30_000 }, async () => {
    if (!kernelIsolates()) return;
    // An ordinary folder takes every setting and enforces none.
    const folder = await mkdtemp(path.join(tmpdir(), 'scn-not-a-group-'));
    await writeFile(path.join(folder, 'cgroup.controllers'), 'memory pids cpu');
    const failures = await probeLimits(await tempConfig({ recipeIsolation: 'required', recipeCgroup: folder }));
    assert.deepEqual(failures.map(f => f.split(' ')[0]), ['memory', 'files', 'tasks', 'cpu', 'deadline'], failures.join());
    await rm(folder, { recursive: true });
  });
});

const group = kernelIsolates() ? await testCgroup() : null;
const sudo = !group && process.getuid?.() !== 0 && cgroupVersion !== null && spawnSync('sudo', ['-n', 'true']).status === 0;
if (sudo) it('passes again as root, with real control groups', { timeout: 300_000 }, () => {
  // This checkout may lie in its user's private folder, where root of a namespace has no rights: show it at an open path.
  const repo = path.join(import.meta.dirname, '../..'), at = mkdtempSync(path.join(tmpdir(), 'scn-checkout-'));
  chmodSync(at, 0o755);
  const run = spawnSync('sudo', ['-n', 'unshare', '--mount', 'sh', '-ec', 'mount --bind "$1" "$2"; cd "$2"; shift 2; exec "$@"', 'sh', repo, at,
    process.execPath, '--import', 'tsx', '--test', '--test-reporter=tap', path.relative(repo, import.meta.filename), 'native/agent/isolation.test.ts', 'native/agent/adversarial.test.ts'], { encoding: 'utf8' });
  rmdirSync(at);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /enforced by control groups, version/);
  // An ordinary user may not isolate anything on Ubuntu, so this is where CI sees isolation work and not only its refusal.
  assert.match(run.stdout, /isolation works here/);
  assert.doesNotMatch(run.stdout, /# SKIP/);
});

describe(`limits enforced by control groups, version ${cgroupVersion}`, { skip: !group && 'no control group can be made here' }, () => {
  after(() => group?.remove());
  const node = async (limits: Partial<RecipeLimits> = {}) => {
    const mock = new MockControlPlane(), config = await tempConfig({ slots: 1, recipeIsolation: 'required', recipeCgroup: group!.root });
    config.limits.recipe = { ...LIMITS, ...limits };
    const enrolled = await enrolledAgent({ mock, config, agent: { registry } }), bodies = new Map<string, string>(), upload = mock.upload.bind(mock);
    mock.upload = async (identity, a, name, bytes) => { bodies.set(a.jobId, Buffer.from(bytes).toString()); return upload(identity, a, name, bytes); };
    return { ...enrolled, bodies };
  };
  const job = (mock: MockControlPlane, mode: string, wallClockMs = 10_000) => ({ ...copyJob(mock, mode, Buffer.from('x'), { mode }, { wallClockMs }), recipe: { id: hog.id, version: '1' } });
  const clean = async (config: AgentConfig) => {
    assert.throws(() => execFileSync('pgrep', ['-f', config.scratchRoot]), 'a process is still running');
    const folder = cgroupVersion === 2 ? group!.root : path.join('/sys/fs/cgroup/memory', path.basename(group!.root));
    assert.deepEqual((await readdir(folder, { withFileTypes: true })).filter(e => e.isDirectory()), []);
  };

  const cases: [mode: string, failure: string, limits?: Partial<RecipeLimits>, wallClockMs?: number][] = [
    ['memory', 'memory'], ['shared-memory', 'memory'], ['processes', 'processes'], ['disk', 'scratch'], ['brief-disk', 'scratch'], ['files', 'scratch'],
    ['output', 'output'], ['link', 'output'], ['cpu', 'cpu', { cpuMs: 2000 }], ['many-cpu', 'cpu', { cpuMs: 3000 }], ['stuck', 'timeout', {}, 2000],
  ];
  for (const [mode, failure, limits, wallClockMs] of cases) it(`${mode}: stopped as "${failure}", nothing left, and the next job runs`, { timeout: 40_000 }, async () => {
    const { agent, mock, config } = await node(limits);
    mock.enqueue(job(mock, mode, wallClockMs));
    mock.enqueue(copyJob(mock, 'next', Buffer.from('fine')));
    await agent.run(2);
    assert.deepEqual(mock.finals.map(f => [f.jobId, f.status, f.failure]), [[mode, 'failed', failure], ['next', 'succeeded', undefined]], mock.finals[0]?.reason);
    await clean(config);
  });

  it('holds without any sampling: the agent looks only once an hour', { timeout: 60_000 }, async () => {
    const { runAttempt } = await import('./execute');
    for (const [mode, failure] of [['memory', 'memory'], ['disk', 'scratch'], ['processes', 'processes'], ['output', 'output']]) {
      const { agent, mock, config } = await node();
      mock.enqueue(job(mock, mode));
      const assignment = (await mock.claim(agent.identity!, agent.capabilities!))!;
      const result = await runAttempt(assignment, { control: mock, identity: () => agent.identity!, config, log: () => {}, signal: new AbortController().signal, registry, pollMs: 3_600_000 });
      assert.equal(result?.failure, failure, result?.reason);
      await clean(config);
    }
  });
  it('all processes together get no more processors than allowed', { timeout: 30_000 }, async () => {
    const { runAttempt } = await import('./execute');
    const { agent, mock, config } = await node({ cpus: 1 });
    mock.enqueue(job(mock, 'busy'));
    const logs: { peak?: { cpuMs: number } }[] = [];
    Object.assign(mock, { attemptLog: async (_i: unknown, _a: unknown, log: (typeof logs)[number]) => { logs.push(log); } });
    const began = performance.now();
    const result = await runAttempt((await mock.claim(agent.identity!, agent.capabilities!))!, { control: mock, identity: () => agent.identity!, config, log: () => {}, signal: new AbortController().signal, registry });
    assert.equal(result?.status, 'succeeded', result?.reason);
    // Two busy processes on this machine would use about twice the time that passed.
    assert.ok(logs[0].peak!.cpuMs > 1000 && logs[0].peak!.cpuMs < (performance.now() - began) * 1.15, JSON.stringify(logs[0].peak));
    await clean(config);
  });
  it('ends at the deadline although the agent is stopped and does nothing', { timeout: 40_000 }, async () => {
    const config = await tempConfig({ slots: 1, recipeIsolation: 'required', recipeCgroup: group!.root });
    const file = path.join(config.scratchRoot, 'frozen.json');
    await mkdir(config.scratchRoot, { recursive: true });
    await writeFile(file, JSON.stringify(config));
    const agent = spawn(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, 'fixtures/frozen-agent.ts'), file], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pid = await new Promise<number>(resolve => agent.stdout.once('data', d => resolve(Number(String(d)))));
    agent.kill('SIGSTOP');
    const inside = () => group!.folders.flatMap(f => { try { return readdirSync(f, { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(e => readFileSync(path.join(f, e.name, 'cgroup.procs'), 'utf8').split('\n').filter(Boolean)); } catch { return []; } });
    try {
      assert.ok(pid > 0 && inside().length > 0, 'the recipe did not start');
      const until = Date.now() + 10_000;
      while (inside().length && Date.now() < until) await new Promise(r => setTimeout(r, 100));
      assert.deepEqual(inside(), []);
    } finally { agent.kill('SIGKILL'); }
    // The next agent removes the empty group.
    await clean((await node()).config);
  });
  it('holds for an agent that is not root', { timeout: 60_000 }, async context => {
    const base = await mkdtemp(path.join(tmpdir(), 'scn-plain-')), uid = statSync(path.join(import.meta.dirname, '../..')).uid || 65533; // Someone who can read this checkout.
    const config = await tempConfig({ recipeIsolation: 'required', recipeCgroup: group!.root, scratchRoot: path.join(base, 'scratch'), stateFile: path.join(base, 'state/state.json'), identityFile: path.join(base, 'identity/identity.json') });
    const probe = `import(${JSON.stringify(path.join(import.meta.dirname, 'limits.ts'))}).then(async m => console.log(JSON.stringify(await m.probeLimits(${JSON.stringify(config)}))))`;
    // What systemd does for a service with a delegated group: the service owns it and starts in a group below it.
    const inside = group!.folders.map(f => path.join(f, 'agent'));
    const run = spawnSync('sh', ['-ec', 'uid=$1 base=$2; shift 2; chown -R $uid:$uid "$base"; while [ "$1" != -- ]; do mkdir -p "$1"; chown -R $uid:$uid "$(dirname "$1")"; echo $$ > "$1/cgroup.procs"; shift; done; shift; exec setpriv --reuid=$uid --regid=$uid --clear-groups --bounding-set=-all --inh-caps=-all -- "$@"',
      'sh', String(uid), base, ...inside, '--', process.execPath, '--import', 'tsx', '--input-type=module', '-e', probe], { cwd: path.join(import.meta.dirname, '../..'), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: base, TMPDIR: base, TSX_DISABLE_CACHE: '1' } });
    for (const f of inside) await rmdir(f).catch(() => {});
    await rm(base, { recursive: true, force: true });
    // Ubuntu's AppArmor setting lets root isolate a recipe and refuses an ordinary user. Then no limit may count as held.
    const allowed = spawnSync('setpriv', [`--reuid=${uid}`, `--regid=${uid}`, '--clear-groups', '--bounding-set=-all', '--inh-caps=-all', '--', ...ISOLATES]).status === 0;
    context.diagnostic(`an ordinary user ${allowed ? 'can' : 'cannot'} isolate here: ${run.stdout.trim()}`);
    const failures = JSON.parse(run.stdout) as string[];
    if (allowed) assert.deepEqual(failures, [], run.stderr);
    else assert.deepEqual(failures.map(f => f.split(' ')[0]), ['memory', 'files', 'tasks', 'disk', 'output', 'cpu', 'deadline'], failures.join());
  });
  it('a process left behind cannot change the output after the recipe ends', async () => {
    const { agent, mock, bodies } = await node();
    mock.enqueue(job(mock, 'lingering'));
    await agent.run(1);
    assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
    assert.match(bodies.get('lingering')!, /^(final|late\n)?$/);
  });
  it('a recipe cannot change its input or job, or reach the folder its outputs go to', async () => {
    const { agent, mock, bodies } = await node();
    mock.enqueue(job(mock, 'look'));
    await agent.run(1);
    assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
    assert.deepEqual(JSON.parse(bodies.get('look')!), { changesInput: false, changesJob: false, opensSupervisor: [], holdsOutputFolder: false, seesGroups: false, growsDisk: false });
  });
  it('endless text neither fills the agent log nor stops the job', async () => {
    const { agent, mock, lines } = await node();
    mock.enqueue(job(mock, 'chatter'));
    await agent.run(1);
    assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
    assert.ok(lines.length < 400, `${lines.length} log lines`);
  });
  it('a real render gives the same bytes under the limits', async () => {
    const take = await frozenFixture(), params = { takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 7, profile: 'preview', seed: 7 };
    const { agent, mock } = await node({ memoryBytes: 600 * MiB });
    mock.enqueue({ ...copyJob(mock, 'still', take.bundle, params, { scratchBytes: 48 * MiB }), recipe: { id: 'render.still', version: '1' }, inputs: [mock.addBlob('take', take.bundle)],
      outputs: [{ name: 'still', maxBytes: 8 * MiB, mediaType: 'image/png' }, { name: 'still-meta', maxBytes: 65_536, mediaType: 'application/json' }] });
    await agent.run(1);
    assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
    assert.equal(agent.results[0].outputs[0].sha256, renderStill(take.bundle, params as Parameters<typeof renderStill>[1], await engineDigest()).metadata.output.sha256);
  });
  it('refuses work whose files cannot fit in the memory allowed', async () => {
    const { agent, mock } = await node({ memoryBytes: 200 * MiB });
    mock.enqueue({ ...job(mock, 'look'), limits: { wallClockMs: 1000, scratchBytes: 1024 * MiB, inputBytes: MiB } });
    await agent.run(1);
    assert.equal(mock.finals[0].failure, 'refused');
  });
  it('a restarted agent ends what a killed one left in its group', async () => {
    const left = await limitedGroup(group!.root, { memoryBytes: 100 * MiB, processes: 5, tasks: 5, cpuMs: 1000, cpus: 1 }, 60_000);
    const { file, args } = left.wrap({ file: 'sh', args: ['-c', 'sleep 60 >/dev/null & echo $!'] }), pid = Number(execFileSync(file, args, { stdio: ['ignore', 'pipe', 'ignore'] , timeout: 5000 }).toString());
    const running = () => { try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
    assert.ok(running());
    const { config } = await node();
    assert.ok(!running());
    await clean(config);
  });
  it('the probe passes here, and never without a group', async () => {
    const config = await tempConfig({ recipeIsolation: 'required', recipeCgroup: group!.root });
    assert.deepEqual(await probeLimits(config), []);
    assert.deepEqual(await probeLimits({ ...config, recipeCgroup: undefined }), ['no control group configured']);
  });
});
