/**
 * #392 vertical slice: frame jobs through the #388 agent, separate from the
 * parent shot. Frame 12's first attempt is interrupted; only frame 12 is
 * requeued; the parent assembles, publishes once and settles once when all
 * 24 frames validate. Mock F2/F7; fixture only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { ProtocolError } from '../agent/protocol';
import { MockControlPlane } from '../agent/testing/mock-control-plane';
import { enrolledAgent } from '../agent/testing/harness';
import { engineDigest } from './engine';
import { readExr } from './exr';
import { renderFrame, type FrameMeta } from './frame';
import { manifestDigestOf, sequenceManifest } from './sequence';
import { LocalShotPublications, MockSettlement, settleOnce } from './settlement';
import { readTake } from './take-manifest';
import { h2Plan } from './testing/shot-plan';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('#392 frame jobs through the #388 agent', () => {
  it('24 frame jobs; frame 12 interrupted and requeued alone; 23 accepted hashes unchanged; one publication and one charge', async () => {
    const engine = await engineDigest();
    const { take, plan } = await h2Plan(engine);
    const mock = new MockControlPlane(); mock.leaseMs = 30_000;
    const accepted = new Map<string, Map<string, Uint8Array>>(); // attemptId → outputs
    const upload = mock.upload.bind(mock);
    let dropped = false;
    mock.upload = async (identity, a, name, bytes) => {
      if (a.jobId === 'h2-crossing-12' && name === 'frame' && !dropped) { dropped = true; throw new ProtocolError('rejected', 'frame worker lost mid-upload'); }
      await upload(identity, a, name, bytes);
      const m = accepted.get(a.attemptId) ?? new Map(); m.set(name, Uint8Array.from(bytes)); accepted.set(a.attemptId, m);
    };
    const { agent } = await enrolledAgent({ mock, agent: { sleep: async () => {} } });
    const takeRef = mock.addBlob('take', take.bundle), planRef = mock.addBlob('plan', Buffer.from(JSON.stringify(plan)));
    const job = (i: number) => ({
      jobId: `h2-crossing-${i}`, recipe: { id: 'render.frame', version: '1' }, inputs: [{ ...takeRef, name: 'take' }, { ...planRef, name: 'plan' }], params: { frameIndex: i },
      outputs: [{ name: 'frame', maxBytes: 1024 * 1024, mediaType: 'image/x-exr' }, { name: 'frame-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
      limits: { wallClockMs: 20_000, scratchBytes: 32 * 1024 * 1024, inputBytes: 2 * 1024 * 1024 },
    });
    for (let i = 0; i < 24; i++) mock.enqueue(job(i));
    await agent.run(24);
    const finalOf = (i: number) => mock.finals.filter(f => f.jobId === `h2-crossing-${i}`);
    assert.deepEqual(finalOf(12).map(f => f.status), ['failed']);
    const firstPass = new Map(Array.from({ length: 24 }, (_, i) => i).filter(i => i !== 12).map(i => [i, finalOf(i)[0].outputs.find(o => o.name === 'frame')!.sha256]));
    assert.equal(firstPass.size, 23);
    // Requeue only the missing frame (what the scheduler would do with a failed frame job).
    const j12 = mock.jobs.get('h2-crossing-12')!;
    j12.state = 'queued'; j12.final = null; j12.owner = null; j12.attemptId = null;
    const claimsBefore = mock.calls.filter(c => c.op === 'claim').length;
    await agent.run(1);
    assert.equal(mock.calls.filter(c => c.op === 'claim').length - claimsBefore, 1, 'one more claim, for frame 12 only');
    const retry = finalOf(12).at(-1)!;
    assert.equal(retry.status, 'succeeded');
    assert.equal(retry.attemptId, 'h2-crossing-12-a2');
    for (const [i, h] of Array.from(firstPass)) assert.equal(finalOf(i).length, 1, `frame ${i} ran once`), assert.equal(finalOf(i)[0].outputs[0].sha256, h);
    // Node output equals an in-process render of the same frame: the frame is a function of take, plan and renderer build.
    const t = readTake(take.bundle, take.digest);
    assert.equal(retry.outputs[0].sha256, sha(renderFrame(t, plan, 12, engine).exr));
    // Parent shot: assemble only from accepted, validated frames.
    const metas: FrameMeta[] = [];
    for (let i = 0; i < 24; i++) {
      const f = finalOf(i).find(x => x.status === 'succeeded')!, out = accepted.get(f.attemptId)!;
      const exr = out.get('frame')!, meta = JSON.parse(Buffer.from(out.get('frame-meta')!).toString('utf8')) as FrameMeta;
      assert.equal(sha(exr), f.outputs[0].sha256);
      assert.equal(meta.output.sha256, sha(exr));
      assert.equal(readExr(exr).width, 320);
      metas.push(meta);
    }
    const manifest = sequenceManifest(plan, metas), md = manifestDigestOf(manifest);
    assert.equal(manifest.frames.count, 24);
    const pubs = new LocalShotPublications(), ledger = new MockSettlement();
    ledger.lostReplies = 1;
    pubs.publish({ shotId: plan.shotId, planDigest: manifest.planDigest, manifestDigest: md });
    pubs.publish({ shotId: plan.shotId, planDigest: manifest.planDigest, manifestDigest: md });
    await settleOnce(ledger, { idempotencyKey: `settle:${md}`, quoteId: 'quote-h2-agent', shotId: plan.shotId, planDigest: manifest.planDigest, manifestDigest: md, frames: 24, reviewSha256: 'none' });
    assert.equal(pubs.list().length, 1);
    assert.equal(ledger.charges.length, 1);
  });
});
