/**
 * What keeps a node working on its own (#376, #388): its credential is renewed
 * before it ends, and a full disk or a short outage costs one attempt at most.
 */
import assert from 'node:assert/strict';
import { symlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Agent } from './agent';
import { readIdentity } from './state';
import { ProtocolError } from './protocol';
import { copyJob, enrolledAgent, fakeProbes, tempConfig } from './testing/harness';
import { MockControlPlane } from './testing/mock-control-plane';

const HOUR = 3_600_000;

describe('a full disk', () => {
  it('fails the attempt with a reason and leaves the agent running', { timeout: 15_000 }, async () => {
    const mock = new MockControlPlane(), { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    // The input's file is a device that refuses every write, as a full disk does.
    const progress = mock.progress.bind(mock);
    mock.progress = async (identity, event) => {
      if (event.checkpoint === 'accepted' && event.jobId === 'full') await symlink('/dev/full', path.join(agent.scratchFor(event), 'in', 'source'));
      await progress(identity, event);
    };
    mock.enqueue(copyJob(mock, 'full', Buffer.alloc(200_000)));
    mock.enqueue(copyJob(mock, 'next', Buffer.alloc(100)));
    await agent.run(2);
    assert.deepEqual(mock.finals.map(f => [f.jobId, f.status, f.failure]).sort(), [['full', 'failed', 'scratch'], ['next', 'succeeded', undefined]]);
  });
});

describe('a short outage', () => {
  it('sends a finished result as soon as the service answers, without a restart', async () => {
    const mock = new MockControlPlane(), { agent } = await enrolledAgent({ mock, config: await tempConfig({ slots: 1 }), agent: { sleep: async () => {} } });
    mock.leaseMs = 60_000;
    const complete = mock.complete.bind(mock);
    let refused = 0;
    mock.complete = async (identity, result) => { if (refused++ < 6) throw new ProtocolError('transient', 'unreachable'); await complete(identity, result); };
    mock.enqueue(copyJob(mock, 'one', Buffer.alloc(100)));
    await agent.run(6);
    assert.deepEqual(mock.finals.map(f => f.status), ['succeeded']);
    assert.equal(mock.progressLog.filter(p => p.checkpoint === 'running').length, 1, 'the work is not done twice');
  });
});

describe('the node credential', () => {
  it('is renewed before it ends, and the new one is kept', async () => {
    const mock = new MockControlPlane();
    let now = Date.now();
    mock.now = () => now;
    const { agent, config } = await enrolledAgent({ mock, agent: { sleep: async () => { now += HOUR; }, now: () => now } });
    const first = agent.identity!;
    await agent.run(3);
    assert.equal(agent.identity!.credential, first.credential, 'not while most of its life is left');
    await agent.run(20);
    assert.notEqual(agent.identity!.credential, first.credential);
    assert.equal(agent.identity!.nodeId, first.nodeId);
    assert.equal((await readIdentity(config.identityFile))!.credential, agent.identity!.credential);
    assert.equal(agent.stopped, null);
  });
  it('survives a renewal whose reply was lost, in the same run and after a restart', async () => {
    for (const restart of [false, true]) {
      const mock = new MockControlPlane(), { agent, config } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
      const rotate = mock.rotate.bind(mock);
      mock.rotate = async (identity, next) => { mock.rotate = rotate; await rotate(identity, next); throw new ProtocolError('transient', 'reply lost'); };
      await assert.rejects(agent.rotate(), { code: 'transient' });
      let running = agent;
      if (restart) {
        running = new Agent({ config, control: mock, probes: fakeProbes, log: () => {}, retryMs: 5, sleep: async () => {} });
        await running.start();
      }
      mock.enqueue(copyJob(mock, `after-${restart}`, Buffer.alloc(10)));
      await running.run(2);
      assert.deepEqual([running.stopped, mock.finals.map(f => f.status)], [null, ['succeeded']]);
      assert.equal((await readIdentity(config.identityFile))!.nextCredential, undefined);
    }
  });
  it('never comes back once the node is revoked', async () => {
    const mock = new MockControlPlane(), { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    mock.revoke(agent.identity!.nodeId);
    await assert.rejects(agent.rotate(), { code: 'revoked' });
    await agent.run(3);
    assert.equal(agent.stopped, 'identity revoked');
  });
});
