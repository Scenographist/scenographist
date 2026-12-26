/**
 * #448: recipes run with no network, no privileges and no sight of the agent.
 * Real Linux namespaces on this machine; no VM, provider metadata or proxy.
 * Where the kernel refuses user namespaces, the same tests show the agent
 * refusing to start.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { validateConfig } from './config';
import { probeIsolation } from './isolation';
import { networkExpectations } from './posture';
import { RECIPES, type RecipeEntry } from './recipes';
import { copyJob, enrolledAgent, kernelIsolates, tempConfig } from './testing/harness';
import { MockControlPlane } from './testing/mock-control-plane';

const intruder: RecipeEntry = { id: 'fixture.intruder', version: '1', entry: 'agent/fixtures/intruder-recipe.ts', runtime: 'node', device: 'cpu', inputs: ['source'], outputs: ['copy'] };
const registry = [...RECIPES, intruder];
const leftBehind = () => { try { return execFileSync('pgrep', ['-f', 'intruder-left-behind']).toString().trim().split('\n').length; } catch { return 0; } };
const server = createServer(s => s.destroy());
before(() => new Promise<void>(resolve => { process.env.INTRUDER_TARGET = 'yes'; server.listen(0, '127.0.0.1', resolve); }));
after(() => { server.close(); delete process.env.INTRUDER_TARGET; });
const available = kernelIsolates();

interface Seen { readsIdentity: boolean; seesAttempts: number; writesOutside: boolean; writesAgent: boolean; readsParentEnvironment: boolean; reachesHost: boolean }
async function intrude(isolated: boolean) {
  const config = await tempConfig({ slots: 1, ...(isolated ? { recipeIsolation: 'required' as const } : {}) }), mock = new MockControlPlane();
  await mkdir(path.join(config.scratchRoot, 'another-job'), { recursive: true });
  const { agent } = await enrolledAgent({ config, mock, agent: { registry } });
  let report = '';
  const upload = mock.upload.bind(mock);
  mock.upload = async (identity, assignment, name, bytes) => { report = Buffer.from(bytes).toString(); return upload(identity, assignment, name, bytes); };
  mock.enqueue({ ...copyJob(mock, 'intruder', Buffer.from('x'), { identity: config.identityFile, scratchRoot: config.scratchRoot, port: (server.address() as AddressInfo).port }), recipe: { id: intruder.id, version: '1' } });
  await agent.run(1);
  assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
  return { ...JSON.parse(report) as Seen, config };
}

test('an isolated recipe reads no agent file, sees no other attempt, reaches nothing and leaves nothing running', async context => {
  if (!available) return assert.rejects(intrude(true), /Recipe isolation failed/);
  const { config, ...seen } = await intrude(true);
  context.diagnostic('isolation works here');
  assert.deepEqual(seen, { readsIdentity: false, seesAttempts: 1, writesOutside: false, writesAgent: false, readsParentEnvironment: false, reachesHost: false });
  assert.equal(leftBehind(), 0);
  assert.ok(!existsSync(path.join(config.scratchRoot, 'left-behind')));
});

test('without isolation the same recipe reads the credential and reaches the host, so the test above measures something', async () => {
  const { config, ...seen } = await intrude(false);
  try {
    assert.ok(seen.readsIdentity && seen.writesOutside && seen.reachesHost && seen.seesAttempts === 2);
    assert.equal(await readFile(path.join(config.scratchRoot, 'left-behind'), 'utf8'), 'x');
  } finally {
    execFileSync('pkill', ['-f', 'intruder-left-behind']);
    execFileSync('rm', ['-f', path.join(import.meta.dirname, 'fixtures/left-behind')]);
  }
});

test('the probe reports a user without privileges, and still refuses a cloud node, which also needs the proxy', async () => {
  const { isolated, failures, posture } = await probeIsolation(await tempConfig({ recipeIsolation: 'required' }));
  assert.equal(isolated, available, failures.join());
  assert.equal(posture.state, 'refused');
  if (!available) return;
  assert.deepEqual([posture.sources, posture.uid, posture.effectiveCapabilities], ['recipe-namespace', 65534, '0'.repeat(16)]);
  assert.deepEqual(posture.failures, Object.keys(networkExpectations).filter(name => name.endsWith('ThroughProxy')));
});

test('each missing protection is found: a recipe started without isolation fails the probe', async () => {
  const { isolated, failures } = await probeIsolation(await tempConfig());
  assert.equal(isolated, false);
  for (const name of ['linux-capabilities', 'no-new-privileges', 'hostLoopback', 'hostSocket', 'readable:host-files', 'readable:agent-files', 'readable:other-attempts', 'writable-outside-attempt'])
    if (name !== 'linux-capabilities' || process.getuid?.() === 0) assert.ok(failures.includes(name), `${name} in ${failures}`);
});

test('an agent that cannot isolate recipes asks for no enrolment', async () => {
  const config = await tempConfig({ recipeIsolation: 'required' }), mock = new MockControlPlane();
  // The probe needs a folder where a file is in the way.
  await mkdir(path.dirname(config.scratchRoot), { recursive: true });
  await writeFile(config.scratchRoot, 'not a folder');
  await assert.rejects(enrolledAgent({ config, mock }), /Recipe isolation failed/);
  assert.equal(mock.calls.length, 0);
  const wrong = validateConfig({ ...config, recipeIsolation: 'none' });
  assert.ok(!wrong.ok && /recipeIsolation/.test(wrong.errors.join()));
});
