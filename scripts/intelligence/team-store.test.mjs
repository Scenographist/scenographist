import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { digest, TASK_SCHEMA } from './specialists.mjs';
import { APPROVAL_SCHEMA, decompose, HANDOFF_SCHEMA, requestDigest } from './team.mjs';
import { TeamStore } from './team-store.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/specialists/${name}`, import.meta.url), 'utf8'));
const roles = load('roles.json');
const evaluations = load('evaluations.json');
const BASE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const HEAD = '1'.repeat(40);
const T0 = 1_000_000;
const ROSTER = { 'agent-geometry-1': 'geometry', 'agent-audio-1': 'audio', 'agent-audio-2': 'audio' };
const GEO = 'agent-geometry-1';
const AUDIO = 'agent-audio-1';
const scope = { repository: 'Scenographist/scenographist', issue: 611, runId: digest('durable-run') };
const plan = decompose({ schema: TASK_SCHEMA, id: 'doorway', baseSha: BASE, taskClass: 'routine', domains: [],
  paths: ['shared/sound/portal.ts', 'shared/lens/experience/geometry.ts'], actions: ['read_repo', 'run_tests', 'propose_patch'] }, roles);
plan.subtasks[1].dependsOn = ['doorway-1'];
const registration = { scope, plan, roles, evaluations, humans: ['owner'] };
const push = { ...scope, planDigest: digest(plan), leaseEpoch: 1, payloadDigest: digest('bytes'), agentId: GEO, action: 'push', subtaskId: 'doorway-1', target: plan.subtasks[0].branch };
const approval = { schema: APPROVAL_SCHEMA, approver: 'owner', requestDigest: requestDigest(push), expiresAt: T0 + 50_000 };
const handoff = { schema: HANDOFF_SCHEMA, runId: scope.runId, subtaskId: 'doorway-1', agentId: GEO, leaseEpoch: 1, branch: push.target, headSha: HEAD, patchDigest: digest('patch') };
const reviewOf = (runId, id) => runId === scope.runId && id === 'doorway-1' ? { accepted: true, baseSha: BASE, branch: push.target, headSha: HEAD, patchDigest: handoff.patchDigest,
  authorIdentity: GEO, leaseEpoch: 1, changedPaths: plan.subtasks[0].paths } : null;

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'team-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Every call is a new supervisor over the same directory.
  const restart = (over = {}) => new TeamStore(dir, { roster: ROSTER, reviewOf, isApproved: (d) => d === digest(approval), ...over });
  restart().create();
  return { dir, file: join(dir, 'team.json'), restart };
}
const rejects = (fn, code) => assert.throws(fn, { code });

test('a restart keeps used approvals, run IDs, leases, fences and accepted work', (t) => {
  const { restart } = setup(t);
  const { key } = restart().register(registration);
  assert.equal(restart().claim(key, 'doorway-1', GEO, T0, 10_000).epoch, 1);
  assert.equal(restart().external(key, GEO, push, [approval], T0 + 1).reason, 'approved');
  assert.equal(restart().external(key, GEO, push, [approval], T0 + 2).reason, 'approval-used');
  assert.equal(restart().register(registration).reason, 'issue-held');
  assert.equal(restart().claim(key, 'doorway-1', GEO, T0 + 2, 100).reason, 'held');
  assert.equal(restart().renew(key, 'doorway-1', GEO, T0 + 1, 10_000, 1).reason, 'clock');
  assert.equal(restart().renew(key, 'doorway-1', GEO, T0 + 3, 20_000, 1).granted, true);

  assert.equal(restart().claim(key, 'doorway-2', AUDIO, T0 + 4, 100).reason, 'waiting');
  assert.equal(restart().complete(key, GEO, handoff, T0 + 5).accepted, true);
  assert.equal(restart().claim(key, 'doorway-1', GEO, T0 + 6, 100).reason, 'completed');
  assert.equal(restart().claim(key, 'doorway-2', AUDIO, T0 + 6, 100).epoch, 1);
  // Undoing the first subtask takes the second one's lease with it; the next claim is a new fence.
  assert.deepEqual(restart().invalidate(key, 'doorway-1'), ['doorway-1', 'doorway-2']);
  assert.equal(restart().claim(key, 'doorway-1', GEO, T0 + 7, 100).epoch, 2);
  assert.equal(restart().release(key, 'doorway-1', GEO, 1).reason, 'stale-lease');
  assert.equal(restart().release(key, 'doorway-1', GEO, 2).granted, true);

  assert.equal(restart().retire(key), true);
  assert.equal(restart().register(registration).reason, 'run-used');
});

test('an agent off the roster, or in another role, loses its lease at restart', (t) => {
  for (const roster of [{}, { [GEO]: 'audio' }]) {
    const { restart } = setup(t);
    const { key } = restart().register(registration);
    restart().claim(key, 'doorway-1', GEO, T0, 10_000);
    assert.equal(restart({ roster }).external(key, GEO, push, [approval], T0 + 1).reason, 'not-lease-holder');
    assert.equal(restart().claim(key, 'doorway-1', GEO, T0 + 2, 100).epoch, 2);
  }
});

test('approvals come from the store, not from a registration', (t) => {
  const { restart } = setup(t);
  const none = { isApproved: undefined };
  const { key } = restart(none).register({ ...registration, isApproved: () => true });
  restart(none).claim(key, 'doorway-1', GEO, T0, 10_000);
  assert.equal(restart(none).external(key, GEO, push, [approval], T0 + 1).reason, 'untrusted-approval');
});

test('a missing, damaged, linked or oversized state stops every operation', (t) => {
  const { dir, file, restart } = setup(t);
  const { key } = restart().register(registration);
  const good = readFileSync(file);
  rejects(() => restart().create(), 'state-exists');
  const refused = (code) => { rejects(() => restart().claim(key, 'doorway-1', GEO, T0, 100), code); assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.lock')), []); };
  const doc = JSON.parse(good);
  for (const bytes of ['', '{', '[]', 'null', JSON.stringify({ ...doc, schema: 'x' }), JSON.stringify({ ...doc, state: { ...doc.state, runs: [] } }), Buffer.from([0xff])]) {
    writeFileSync(file, bytes);
    refused('invalid-state');
  }
  writeFileSync(file, Buffer.concat([good, Buffer.alloc(8 * 1024 * 1024, 0x20)]));
  refused('invalid-state');
  rmSync(file);
  refused('no-state');
  writeFileSync(join(dir, 'elsewhere.json'), good);
  symlinkSync(join(dir, 'elsewhere.json'), file);
  refused('invalid-state');
  rmSync(file);
  writeFileSync(file, good);
  assert.equal(restart().claim(key, 'doorway-1', GEO, T0, 100).granted, true);
});

test('nothing is granted unless it was saved', (t) => {
  const { dir, file, restart } = setup(t);
  const { key } = restart().register(registration);
  restart().claim(key, 'doorway-1', GEO, T0, 10_000);
  const before = readFileSync(file);
  mkdirSync(join(dir, 'team.json.next')); // the save cannot replace a directory
  assert.throws(() => restart().external(key, GEO, push, [approval], T0 + 1));
  assert.deepEqual(readFileSync(file), before);
  rmdirSync(join(dir, 'team.json.next'));
  // A half-written file from a crash is replaced, not read.
  writeFileSync(join(dir, 'team.json.next'), '{"half');
  assert.equal(restart().external(key, GEO, push, [approval], T0 + 1).reason, 'approved');
  assert.equal(existsSync(join(dir, 'team.json.next')), false);
  mkdirSync(join(dir, 'team.lock'));
  rejects(() => restart().claim(key, 'doorway-1', GEO, T0 + 2, 100), 'store-busy');
  assert.equal(existsSync(join(dir, 'team.lock')), true, 'another supervisor keeps its lock');
});

test('separate supervisor processes racing for one subtask: exactly one gets it', async (t) => {
  const { dir, restart } = setup(t);
  const { key } = restart().register({ ...registration, plan: { ...plan, subtasks: plan.subtasks.map((s) => ({ ...s, dependsOn: [] })) } });
  const script = `
    const { TeamStore } = await import(${JSON.stringify(new URL('./team-store.mjs', import.meta.url).href)});
    const [dir, key, agent] = process.argv.slice(1);
    const store = new TeamStore(dir, { roster: ${JSON.stringify(ROSTER)}, reviewOf: () => null });
    for (;;) {
      try { process.stdout.write(JSON.stringify(store.claim(key, 'doorway-2', agent, ${T0}, 10_000))); break; }
      catch (error) { if (error.code !== 'store-busy') throw error; await new Promise((r) => setTimeout(r, 5)); }
    }`;
  const run = promisify(execFile);
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    run(process.execPath, ['--input-type=module', '-e', script, dir, key, i % 2 ? AUDIO : 'agent-audio-2'], { timeout: 30_000 })));
  const claims = results.map(({ stdout }) => JSON.parse(stdout));
  assert.equal(claims.filter((c) => c.granted).length, 1);
  assert.deepEqual(claims.filter((c) => !c.granted).map((c) => c.reason), Array(5).fill('held'));
});
