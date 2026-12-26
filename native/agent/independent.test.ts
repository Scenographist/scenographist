/**
 * A second, independent check of how a node recovers, written from the agent's
 * code. Days pass on a clock the test moves. The other tests use the real
 * Worker in local emulation. No GPU and no Cloudflare account.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { fleetAssignmentSchema, sha256Hex } from '../../shared/fleet';
import { assemble, lockedPackages, packageFiles } from '../cloud/bundle-pack';
import { readBundle, reviewBundle } from '../cloud/bundle-review';
import { Agent, type AgentOptions } from './agent';
import { bundleDigest } from './capabilities';
import type { AgentConfig } from './config';
import { ProtocolError, type NodeIdentity } from './protocol';
import { startFleetService, type FleetService } from './testing/fleet-service';
import { copyJob, enrolledAgent, fakeProbes, tempConfig, waitFor } from './testing/harness';
import { MockControlPlane } from './testing/mock-control-plane';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const saved = async (config: AgentConfig) => JSON.parse(await readFile(config.identityFile, 'utf8')) as NodeIdentity;

describe('credential renewal over several days', () => {
  /** A service that refuses a credential 24 hours after it began, on a clock the test moves. */
  class DailyService extends MockControlPlane {
    offset = 0;
    now = () => Date.now() + this.offset;
    ends = new Map<string, number>();
    renewals = 0;
    private guard({ credential }: NodeIdentity) { if (this.now() >= this.ends.get(credential)!) throw new ProtocolError('revoked', 'Credential ended'); }
    async enroll(...args: Parameters<MockControlPlane['enroll']>) { const id = await super.enroll(...args); this.ends.set(id.credential, this.now() + DAY); return id; }
    async rotate(id: NodeIdentity, next: string) {
      this.guard(id);
      assert.ok(!this.ends.has(next), 'a renewal must use a new credential');
      const reply = await super.rotate(id, next);
      this.renewals += 1;
      this.ends.set(next, this.now() + DAY);
      return reply;
    }
    async claim(...args: Parameters<MockControlPlane['claim']>) { this.guard(args[0]); return super.claim(...args); }
    async renew(...args: Parameters<MockControlPlane['renew']>) { this.guard(args[0]); return super.renew(...args); }
    async upload(...args: Parameters<MockControlPlane['upload']>) { this.guard(args[0]); return super.upload(...args); }
    async complete(...args: Parameters<MockControlPlane['complete']>) { this.guard(args[0]); return super.complete(...args); }
  }

  it('a node works for six days on renewed credentials, but cannot return after more than a day off', async () => {
    const mock = new DailyService(), config = await tempConfig({ slots: 1 });
    let steps = 0;
    const sleep: AgentOptions['sleep'] = async () => {
      mock.offset += 5 * HOUR;
      if (++steps % 6 === 0) mock.enqueue(copyJob(mock, `job-${steps}`, Uint8Array.from([steps])));
      if (mock.offset > 6 * DAY) agent.shutdown();
    };
    const { agent, lines } = await enrolledAgent({ config, mock, agent: { sleep, now: mock.now } });
    await agent.run(200);
    assert.equal(agent.stopped, null);
    assert.ok(mock.offset > 6 * DAY);
    assert.deepEqual(agent.results.map(r => r.status), ['succeeded', 'succeeded', 'succeeded', 'succeeded']);
    // Half way through each day, and no more often.
    assert.ok(mock.renewals >= 6 && mock.renewals <= 12, `${mock.renewals} renewals`);
    const kept = await saved(config);
    assert.equal(kept.credential, agent.identity!.credential);
    assert.equal(kept.nextCredential, undefined);
    const text = lines.join('\n') + await readFile(config.stateFile, 'utf8');
    for (const secret of mock.ends.keys()) assert.ok(!text.includes(secret));

    mock.offset += 25 * HOUR;
    mock.enqueue(copyJob(mock, 'too-late', Uint8Array.from([1])));
    const back = new Agent({ config, control: mock, probes: fakeProbes, log: () => {}, now: mock.now, sleep: async () => {} });
    await back.start();
    await back.run(5);
    assert.equal(back.stopped, 'identity revoked');
    assert.equal(mock.jobs.get('too-late')!.state, 'queued');
  });

  it('a renewal that falls due during a job waits for the job to end, though the node keeps asking for work', async () => {
    const mock = new DailyService(), config = await tempConfig({ slots: 2 }), order: string[] = [];
    mock.leaseMs = 2 * DAY;
    mock.enqueue(copyJob(mock, 'long', Uint8Array.from([1])));
    const { upload, rotate, claim } = mock;
    mock.upload = async (...args) => {
      mock.offset += 13 * HOUR;
      const asked = claims;
      await waitFor(() => claims > asked + 2 || order.length > 0);
      await upload.apply(mock, args);
      order.push('uploaded');
    };
    mock.rotate = async (...args) => { order.push('renewed'); agent.shutdown(); return rotate.apply(mock, args); };
    let claims = 0;
    mock.claim = async (...args) => { claims += 1; return claim.apply(mock, args); };
    const { agent } = await enrolledAgent({ config, mock, agent: { now: mock.now, sleep: () => new Promise(r => setTimeout(r, 5)) } });
    await agent.run(5000);
    assert.deepEqual(agent.results.map(r => r.status), ['succeeded']);
    assert.deepEqual(order, ['uploaded', 'renewed']);
  });
});

describe('faults against the real fleet service', () => {
  let fleet: FleetService;
  before(async () => { fleet = await startFleetService(); });
  after(() => fleet?.stop());
  const source = Buffer.from('{"synthetic":true}');
  const admit = async (jobId: string) => assert.equal((await fleet.admit(jobId, fleetAssignmentSchema.parse({
    schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'fixture.copy', version: '1' }, params: {},
    inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256: await sha256Hex(source) }],
    outputs: [{ name: 'copy', maxBytes: 1024, mediaType: 'application/json' }], limits: { wallClockMs: 15_000, scratchBytes: 1024 * 1024, inputBytes: 1024 },
  }), { source })).status, 200);
  const outcomes = async (jobId: string) => (await fleet.attempts(jobId)).map(a => a.failure ?? a.outcome);
  const works = (credential: string) => fetch(`${fleet.address}/api/fleet/v1/claim`, { method: 'POST', headers: { authorization: `Bearer ${credential}` } }).then(r => r.status !== 401);

  it('renewal replies lost three times in a row, then a restart, do not lock the node out', async () => {
    let clock = 0;
    const { agent, config, lines } = await fleet.agent({ now: () => Date.now() + clock });
    const old = agent.identity!.credential;
    clock = 13 * HOUR;
    let lost = 0;
    fleet.intercept = async (p, send) => { const reply = await send(); if (p.endsWith('/rotate') && reply.ok) { lost += 1; throw new Error('connection reset'); } return reply; };
    try { await agent.run(3); } finally { fleet.intercept = null; }
    assert.equal(lost, 3);
    // The service has the new credential; the node saved it before it asked.
    const { credential, nextCredential } = await saved(config);
    assert.deepEqual([credential, await works(old), await works(nextCredential!)], [old, false, true]);
    await admit('after-renewal');
    const { agent: again } = await fleet.agent({ now: () => Date.now() + clock }, config);
    await again.run(1);
    assert.deepEqual(await outcomes('after-renewal'), ['succeeded']);
    assert.equal((await saved(config)).credential, nextCredential);
    assert.ok(lines.every(line => !line.includes(nextCredential!)));
  });

  it('a renewal request that never arrives leaves the old credential working', async () => {
    let clock = 0;
    const { agent } = await fleet.agent({ now: () => Date.now() + clock }), old = agent.identity!.credential;
    clock = 13 * HOUR;
    let dropped = 0;
    fleet.intercept = async (p, send) => { if (p.endsWith('/rotate') && dropped++ < 2) throw new Error('offline'); return send(); };
    await admit('after-drop');
    try { await agent.run(3); } finally { fleet.intercept = null; }
    assert.deepEqual(await outcomes('after-drop'), ['succeeded']);
    assert.deepEqual([await works(old), await works(agent.identity!.credential)], [false, true]);
  });

  it('a full disk ends only that attempt: the same node then finishes the job', async () => {
    const { agent } = await fleet.agent();
    // /dev/full answers every write as a full disk does.
    for (const [jobId, step, file, failure] of [['full-input', 'accepted', 'in/source', 'scratch'], ['full-output', 'running', 'out/copy', 'recipe']] as const) {
      await admit(jobId);
      let filled = 0;
      fleet.intercept = async (p, send, init) => {
        const [, attemptId] = p.match(/attempts\/[^/]+\/([^/]+)\/progress$/) ?? [];
        if (attemptId && String(init.body).includes(`"${step}"`) && !filled++) await symlink('/dev/full', path.join(agent.scratchFor({ jobId, attemptId }), file));
        return send();
      };
      try { await agent.run(2); } finally { fleet.intercept = null; }
      assert.equal(agent.stopped, null);
      assert.deepEqual(await outcomes(jobId), [failure, 'succeeded']);
    }
  });

  it('uploads refused six times are sent again without running the recipe twice', async () => {
    const { agent, lines } = await fleet.agent();
    await admit('upload-outage');
    let tries = 0;
    fleet.intercept = async (p, send, init) => {
      if (init.method === 'PUT' && ++tries <= 6) { if (tries % 2) throw new Error('offline'); return new Response('', { status: 503 }); }
      return send();
    };
    try { await agent.run(1); } finally { fleet.intercept = null; }
    assert.equal(tries, 7);
    assert.deepEqual(await outcomes('upload-outage'), ['succeeded']);
    assert.equal(lines.filter(line => line.includes('recipe checkpoint')).length, 1);
    assert.deepEqual(Buffer.from(await (await fleet.open('upload-outage', 'copy')).arrayBuffer()), source);
  });

  it('a finished result waits out a longer outage, and the node takes no new job before it is delivered', async () => {
    const { agent } = await fleet.agent();
    await admit('held-result');
    await admit('next-job');
    fleet.seen = [];
    let refused = 0;
    fleet.intercept = async (p, send) => { if (p.includes('held-result') && p.endsWith('/result') && refused < 10) { refused += 1; throw new Error('offline'); } return send(); };
    try { await agent.run(4); } finally { fleet.intercept = null; }
    assert.equal(refused, 10);
    assert.deepEqual([await outcomes('held-result'), await outcomes('next-job')], [['succeeded'], ['succeeded']]);
    assert.equal(fleet.seen.filter(call => call.startsWith('PUT') && call.includes('held-result')).length, 1);
    const delivered = fleet.seen.findLastIndex(call => call.includes('held-result'));
    assert.equal(fleet.seen.slice(0, delivered).filter(call => call.endsWith('/claim')).length, 1);
  });

  it('a result that arrives twice each time still counts once', async () => {
    const { agent } = await fleet.agent();
    await admit('sent-twice');
    const answers: number[] = [];
    fleet.intercept = async (p, send) => { const reply = await send(); if (!p.endsWith('/result')) return reply; const second = await send(); answers.push(reply.status, second.status); return second; };
    try { await agent.run(1); } finally { fleet.intercept = null; }
    assert.deepEqual(answers, [200, 200]);
    assert.deepEqual(await outcomes('sent-twice'), ['succeeded']);
    assert.equal(agent.results[0].status, 'succeeded');
  });
});

describe('the digest of an installed bundle', () => {
  const repo = path.resolve(import.meta.dirname, '../..'), run = promisify(execFile);
  let folder: string, root: string, config: string, digest: string, paths: string[];
  before(async () => {
    const lock = JSON.parse(await readFile(path.join(repo, 'package-lock.json'), 'utf8'));
    const packages = await Promise.all(lockedPackages(lock).map(async p => ({ ...p, files: await packageFiles(path.join(repo, 'node_modules', p.name)) })));
    const bundle = await assemble({ revision: 'test', node: Buffer.from('stand-in for node'), nodeLicense: Buffer.from('fixture'), packages });
    digest = (await reviewBundle(bundle.tar, null)).bundleSha256;
    folder = await mkdtemp(path.join(tmpdir(), 'scn-installed-'));
    root = path.join(folder, 'bundle');
    for (const [name, bytes] of readBundle(bundle.tar)) { await mkdir(path.dirname(path.join(root, name)), { recursive: true }); await writeFile(path.join(root, name), bytes); }
    for (const file of bundle.manifest.files) if (file.executable) await chmod(path.join(root, file.path), 0o755);
    paths = bundle.manifest.files.map(f => f.path);
    config = path.join(folder, 'agent.json');
    await writeFile(config, JSON.stringify(await tempConfig()));
  });
  after(() => rm(folder, { recursive: true, force: true }));
  /** What the installed agent itself reports, run from the bundle's own files. */
  const reported = async () => {
    const { stdout } = await run(process.execPath, ['--import', path.join(root, 'node_modules/tsx/dist/loader.mjs'), path.join(root, 'native/agent/main.ts'), '--config', config, '--probe'], { cwd: folder });
    return JSON.parse(stdout).runtimeDigest as { state: string; value?: string; reason?: string };
  };

  it('is the reviewed digest, and a changed package takes it away', async () => {
    assert.deepEqual(await reported(), { state: 'available', value: `sha256:${digest}` });
    const file = path.join(root, 'node_modules/zod/package.json'), text = await readFile(file);
    await writeFile(file, `${text}\n`);
    try { assert.match((await reported()).reason!, /zod\/package\.json was changed/); } finally { await writeFile(file, text); }
  });

  it('covers every kind of file: a changed, missing, linked or added one gives no digest', async () => {
    const kinds = new Map(paths.map(p => [`${p.split('/')[0]} ${path.extname(p)}`, p]));
    assert.ok(kinds.size > 10);
    const none = async (why: RegExp, what: string) => { const found = await bundleDigest(root); assert.ok(found.state === 'unavailable' && why.test(found.reason), `${what}: ${JSON.stringify(found)}`); };
    for (const name of [...kinds.values()]) {
      const file = path.join(root, name), bytes = await readFile(file), aside = path.join(folder, 'aside');
      await writeFile(file, Buffer.concat([bytes, Buffer.from(' ')]));
      await none(/was changed/, name);
      await writeFile(file, bytes);
      await rename(file, aside);
      await none(/is missing/, name);
      await symlink(aside, file);
      await none(/is not part of the bundle/, name);
      await rename(aside, file);
    }
    for (const added of ['extra.txt', 'node_modules/zod/extra.node', 'native/agent/extra.test.ts', '.hidden']) {
      await writeFile(path.join(root, added), '');
      await none(/is not part of the bundle/, added);
      await rm(path.join(root, added));
    }
    assert.deepEqual(await bundleDigest(root), { state: 'available', value: `sha256:${digest}` });
  });

  it('an edited list of files is a different bundle, and a node without a digest does not enrol', async () => {
    const file = path.join(root, 'bundle.json'), text = await readFile(file, 'utf8');
    try {
      await writeFile(file, text.replace('"revision":"test"', '"revision":"tesu"'));
      const other = await bundleDigest(root);
      assert.ok(other.state === 'available' && other.value !== `sha256:${digest}`);
      const manifest = JSON.parse(text);
      manifest.files.shift();
      await writeFile(file, JSON.stringify(manifest));
      const mock = new MockControlPlane();
      await assert.rejects(enrolledAgent({ mock, agent: { probes: { ...fakeProbes, digest: () => bundleDigest(root) } } }), /Not starting/);
      assert.deepEqual(mock.calls, []);
    } finally { await writeFile(file, text); }
  });
});

it('a state folder that cannot be written when a job is accepted ends that job only, and the credential is still renewed', async () => {
  const base = await tempConfig({ slots: 1 }), folder = path.join(path.dirname(base.identityFile), '..', 'job-state'), aside = `${folder}-aside`;
  let offset = 0, step = 0;
  const { agent, mock } = await enrolledAgent({ config: { ...base, stateFile: path.join(folder, 'restart.json') }, agent: { now: () => Date.now() + offset, sleep: async () => {
    if (++step === 1) { await rm(folder); await rename(aside, folder); mock.enqueue(copyJob(mock, 'second', Uint8Array.from([2]))); }
    offset += 5 * 3_600_000;
  } } });
  await mkdir(folder, { recursive: true });
  await rename(folder, aside);
  await writeFile(folder, 'a file where the folder was');
  mock.enqueue(copyJob(mock, 'first', Uint8Array.from([1])));
  await agent.run(8);
  assert.deepEqual(agent.results.map(r => [r.jobId, r.status, r.failure]), [['first', 'failed', 'scratch'], ['second', 'succeeded', undefined]]);
  assert.ok(mock.calls.some(c => c.op === 'rotate'), 'the credential was renewed');
});
