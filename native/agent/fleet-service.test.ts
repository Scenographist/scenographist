/**
 * #391/#388: the node agent, over its own HTTP client, against the real Worker
 * running in local emulation. The CPU reference renderer produces the still.
 * No GPU, rented machine or Cloudflare account is involved.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fleetAssignmentSchema, sha256Hex } from '../../shared/fleet';
import { inspectPng } from '../render/png';
import { LocalReleaseGate } from '../render/release';
import type { StillMetadata } from '../render/still';
import { frozenFixture } from '../render/testing/frozen-fixture';
import { HttpControlPlane } from './http-client';
import { startFleetService, SERVICE, type FleetService } from './testing/fleet-service';

const take = await frozenFixture();
let fleet: FleetService;
before(async () => { fleet = await startFleetService(); });
after(() => fleet?.stop());

async function admit(jobId: string, profile: 'preview' | 'final', maxAttempts = 2) {
  const res = await fleet.admit(jobId, fleetAssignmentSchema.parse({
    schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'render.still', version: '1' },
    params: { takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 7, profile, seed: 7 },
    inputs: [{ name: 'take', kind: 'scene-package', bytes: take.bundle.length, sha256: await sha256Hex(take.bundle) }],
    outputs: [{ name: 'still', maxBytes: 8 * 1024 * 1024, mediaType: 'image/png' }, { name: 'still-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
    limits: { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 },
  }), { take: take.bundle }, { maxAttempts });
  assert.equal(res.status, 200, await res.text());
}

describe('CPU still through the real fleet service', () => {
  it('renders preview and final from one frozen take, verifies them and opens them from that take', async () => {
    const { agent: a, lines } = await fleet.agent();
    const gate = new LocalReleaseGate();
    for (const [jobId, profile, size] of [['still-preview', 'preview', [320, 180]], ['still-final', 'final', [1280, 720]]] as const) {
      await admit(jobId, profile);
      await a.run(1);
      assert.equal(a.results.at(-1)?.status, 'succeeded', a.results.at(-1)?.reason);
      const image = new Uint8Array(await (await fleet.open(jobId, 'still')).arrayBuffer());
      const metadata = await (await fleet.open(jobId, 'still-meta')).json() as StillMetadata;
      assert.deepEqual([inspectPng(image).width, inspectPng(image).height], size);
      assert.equal(metadata.evidence, 'cpu-fixture');
      const released = await gate.release({ takeId: 'take-a', takeDigest: take.digest, image, metadata });
      assert.ok(released.ok, JSON.stringify(released));
      assert.equal((await fleet.open(jobId, 'still', 'tenant-b')).status, 404);
      const [row, ...more] = await fleet.attempts(jobId);
      assert.deepEqual([row.number, row.outcome, row.status, row.nodeId, row.slotId, row.requestId, more.length],
        [1, 'succeeded', 'succeeded', a.identity!.nodeId, 'slot-0', `request-${jobId}`, 0]);
    }
    assert.deepEqual((await gate.outputs('take-a')).map(o => o.kind).sort(), ['final', 'preview']);
    assert.ok(lines.every(line => !line.includes(a.identity!.credential)));
    assert.ok(fleet.seen.every(call => call.split(' ')[1].startsWith('/api/fleet/v1/')));
  });

  it('a lost completion reply leaves one accepted result and one attempt', async () => {
    const { agent: a } = await fleet.agent();
    await admit('still-lost', 'preview');
    let dropped = 0;
    fleet.intercept = async (p, send) => { const res = await send(); if (p.endsWith('/result') && !dropped++) throw new Error('connection reset'); return res; };
    try { await a.run(1); } finally { fleet.intercept = null; }
    assert.equal(dropped, 2);
    assert.equal(a.results[0].status, 'succeeded');
    assert.deepEqual((await fleet.attempts('still-lost')).map(r => r.outcome), ['succeeded']);
  });

  it('a restarted agent resends its saved result and does not render again', async () => {
    const first = await fleet.agent();
    await admit('still-restart', 'preview');
    fleet.intercept = async (p, send) => { if (p.endsWith('/result')) throw new Error('offline'); return send(); };
    try { await first.agent.run(1); } finally { fleet.intercept = null; }
    assert.equal((await fleet.attempts('still-restart'))[0].status, 'leased');
    fleet.seen = [];
    const second = await fleet.agent({}, first.config);
    assert.equal(second.agent.results[0].status, 'succeeded');
    assert.deepEqual(fleet.seen.map(s => s.split('/').at(-1)), ['result']);
    assert.deepEqual((await fleet.attempts('still-restart')).map(r => r.outcome), ['succeeded']);
  });

  it('input bytes changed on the way fail the attempt before rendering; the next attempt succeeds', async () => {
    const { agent: a } = await fleet.agent();
    await admit('still-altered', 'preview');
    let altered = 0;
    fleet.intercept = async (p, send) => {
      const res = await send();
      if (!p.endsWith('/inputs/take') || altered++) return res;
      const bytes = new Uint8Array(await res.arrayBuffer()); bytes[100] ^= 1;
      return new Response(bytes);
    };
    try { await a.run(2); } finally { fleet.intercept = null; }
    assert.deepEqual(a.results.map(r => r.status), ['failed', 'succeeded']);
    assert.match(a.results[0].reason!, /does not match its sha256 digest/);
    assert.deepEqual((await fleet.attempts('still-altered')).map(r => r.outcome), ['failed', 'succeeded']);
  });

  it('refuses an assignment that is not the one it was leased, and never runs one job twice at once', async () => {
    const { agent: a } = await fleet.agent();
    await admit('still-swapped', 'preview');
    const control = new HttpControlPlane(SERVICE, fleet.wire);
    fleet.intercept = async (p, send) => {
      const res = await send();
      return /attempts\/[^/]+\/[^/]+$/.test(p) ? new Response((await res.text()).replace('"seed":7', '"seed":8')) : res;
    };
    try { await assert.rejects(control.claim(a.identity!, a.capabilities!), /does not match the leased digest/); }
    finally { fleet.intercept = null; }
    const held = await control.claim(a.identity!, a.capabilities!);
    assert.equal(held?.jobId, 'still-swapped');
    assert.equal(await control.claim(a.identity!, a.capabilities!), null);
    assert.equal(await control.attemptStatus(a.identity!, held!.jobId, held!.attemptId), 'current');
  });
});
