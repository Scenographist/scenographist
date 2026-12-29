/**
 * #391 vertical slice: the #388 agent claims a `render.still@1` job, verifies the
 * frozen take input, runs the CPU reference recipe in private scratch and
 * uploads only `still` and `still-meta`. Mock F1/F2 control plane; fixture only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MockControlPlane, sha256 } from '../agent/testing/mock-control-plane';
import { enrolledAgent } from '../agent/testing/harness';
import { inspectPng } from './png';
import { frozenFixture } from './testing/frozen-fixture';
import { LocalReleaseGate } from './release';
import type { StillMetadata } from './still';

describe('#391 still through the #388 agent', () => {
  it('renders a final still from a frozen take; a lost completion reply still leaves one accepted artifact set', async () => {
    const mock = new MockControlPlane(); mock.leaseMs = 30_000;
    const captured = new Map<string, Uint8Array>();
    const upload = mock.upload.bind(mock);
    mock.upload = async (identity, a, name, bytes) => { await upload(identity, a, name, bytes); captured.set(name, Uint8Array.from(bytes)); };
    mock.faults.lostCompleteReplies = 1;
    const { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    const take = await frozenFixture();
    mock.enqueue({
      jobId: 'still-a', recipe: { id: 'render.still', version: '1' }, inputs: [mock.addBlob('take', take.bundle)],
      params: { takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 7, profile: 'final', seed: 7 },
      outputs: [{ name: 'still', maxBytes: 8 * 1024 * 1024, mediaType: 'image/png' }, { name: 'still-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
      limits: { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 },
    });
    await agent.run(1);
    assert.equal(mock.finals.length, 1);
    assert.equal(mock.duplicateFinals, 1);
    const final = mock.finals[0];
    assert.equal(final.status, 'succeeded', final.reason);
    assert.deepEqual(final.outputs.map(o => o.name), ['still', 'still-meta']);
    assert.deepEqual(mock.uploads.map(u => u.name).sort(), ['still', 'still-meta']);
    const png = captured.get('still')!, meta = JSON.parse(Buffer.from(captured.get('still-meta')!).toString('utf8')) as StillMetadata;
    assert.equal(sha256(png), final.outputs[0].sha256);
    assert.equal(meta.output.sha256, final.outputs[0].sha256);
    assert.deepEqual([inspectPng(png).width, inspectPng(png).height], [1280, 720]);
    assert.match(meta.renderer.engineDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual([meta.take.takeId, meta.take.takeDigest, meta.camera.id, meta.camera.revision], ['take-a', take.digest, 'cam-1', 7]);
    // The node's output passes the release gate and opens from its take.
    const gate = new LocalReleaseGate();
    const out = await gate.release({ takeId: 'take-a', takeDigest: take.digest, image: png, metadata: meta });
    assert.ok(out.ok);
    assert.equal((await gate.open('take-a', out.link.outputId)).metadata.binding, meta.binding);
  });
  it('a take whose bytes do not match the pinned digest fails before rendering', async () => {
    const mock = new MockControlPlane();
    const { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    const a = await frozenFixture(), b = await frozenFixture({ take: 'B' });
    mock.enqueue({
      jobId: 'still-wrong', recipe: { id: 'render.still', version: '1' }, inputs: [mock.addBlob('take', b.bundle)],
      params: { takeDigest: a.digest, cameraId: 'cam-1', profile: 'preview', seed: 7 },
      outputs: [{ name: 'still', maxBytes: 1024 * 1024, mediaType: 'image/png' }, { name: 'still-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
      limits: { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 },
    });
    await agent.run(1);
    assert.equal(mock.finals[0].status, 'failed');
    assert.match(mock.finals[0].reason!, /does not match the pinned/);
    assert.equal(mock.uploads.length, 0);
  });
});
