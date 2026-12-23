/**
 * #391/#388: the node agent, over its own HTTP client, against the real Worker
 * running in local emulation. The CPU reference renderer produces the still.
 * No GPU, rented machine or Cloudflare account is involved.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { stringify } from 'smol-toml';
import { unstable_dev, type Unstable_DevWorker } from 'wrangler';
import { fleetAssignmentSchema, sha256Hex, type FleetAssignment } from '../../shared/fleet';
import { inspectPng } from '../render/png';
import { LocalReleaseGate } from '../render/release';
import type { StillMetadata } from '../render/still';
import { fixtureTake } from '../render/testing/fixture';
import { Agent, type AgentOptions } from './agent';
import { installedDigest } from './capabilities';
import { HttpControlPlane } from './http-client';
import { createLogger } from './log';
import { fakeProbes, tempConfig } from './testing/harness';

const root = path.resolve(import.meta.dirname, '../..');
const service = 'https://control.example.test';
const runtime = await installedDigest();
assert.ok(runtime.state === 'available');
const runtimeSha256 = runtime.value.replace('sha256:', '');
const take = fixtureTake();
let worker: Unstable_DevWorker, directory: string, seen: string[] = [];
/** Runs before each request; may answer in place of the service or break the connection. */
let intercept: (path: string, send: () => Promise<Response>) => Promise<Response> = (_path, send) => send();

const fixture = async (step: string, args: unknown) => {
  const res = await worker.fetch(`/fixture/${step}`, { method: 'POST', body: JSON.stringify(args) });
  return new Response(await res.arrayBuffer(), { status: res.status });
};
/** The agent only speaks https to its configured origin; this carries those requests to the local Worker. */
const wire = async (url: string, init: RequestInit) => {
  const target = new URL(url);
  assert.equal(target.origin, service);
  seen.push(`${init.method} ${target.pathname}`);
  return intercept(target.pathname, async () => await fetch(`http://${worker.address}:${worker.port}${target.pathname}`, init));
};

before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'scn-fleet-service-'));
  const config = path.join(directory, 'wrangler.toml');
  await writeFile(config, stringify({
    name: 'scenographist-fleet-fixture', main: path.join(import.meta.dirname, '../../worker/test/fixtures/fleet-worker.ts'), send_metrics: false,
    compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], vars: { ENVIRONMENT: 'test', SESSION_SECRET: 'fixture-only' },
    alias: { '@shared': path.join(root, 'shared') },
    d1_databases: [{ binding: 'DB', database_name: 'fleet', database_id: '00000000-0000-0000-0000-000000000000' }],
    r2_buckets: [{ binding: 'BUCKET', bucket_name: 'fleet' }],
  }));
  worker = await unstable_dev(path.join(import.meta.dirname, '../../worker/test/fixtures/fleet-worker.ts'), {
    config, ip: '127.0.0.1', port: 0, inspectorPort: 0, local: true, persistTo: path.join(directory, 'state'), logLevel: 'error',
    experimental: { forceLocal: true, disableDevRegistry: true, disableExperimentalWarning: true },
  });
  // The two fleet migrations as shipped. A trigger body holds its own semicolons.
  const statements: string[] = [];
  for (const file of (await readdir(path.join(root, 'migrations'))).filter(f => /fleet/.test(f)).sort()) {
    const sql = (await readFile(path.join(root, 'migrations', file), 'utf8')).replace(/^--.*$/gm, '');
    statements.push(...(sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) ?? []).map(s => s.trim()).filter(Boolean));
  }
  statements.push(`INSERT INTO fleet_releases VALUES ('test','${runtimeSha256}','approved')`, "INSERT INTO fleet_pools VALUES ('test','local','studio',1)", "INSERT INTO fleet_fixture_quotas VALUES ('test','tenant-a',5,86400000),('test','tenant-b',5,86400000)");
  assert.equal((await fixture('setup', { statements })).status, 200);
});
after(async () => { await worker?.stop(); await rm(directory, { recursive: true, force: true }); });

async function agent(options: Partial<AgentOptions> = {}, existing?: Awaited<ReturnType<typeof tempConfig>>) {
  const config = existing ?? await tempConfig({ environment: 'test', pool: 'local', slots: 1, serviceUrl: service });
  const code = randomBytes(32).toString('base64url'), lines: string[] = [];
  if (!existing) await fixture('grant', { code });
  let made!: Agent;
  made = new Agent({ config, control: new HttpControlPlane(service, wire), probes: { ...fakeProbes, digest: async () => runtime }, sleep: async () => {}, retryMs: 5,
    log: createLogger(l => lines.push(l), () => made.secrets()), ...options });
  await made.start(existing ? undefined : code);
  return { agent: made, config, lines };
}
async function admit(jobId: string, profile: 'preview' | 'final', maxAttempts = 2) {
  const assignment: FleetAssignment = fleetAssignmentSchema.parse({
    schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'render.still', version: '1' },
    params: { takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 3, profile, seed: 7 },
    inputs: [{ name: 'take', kind: 'scene-package', bytes: take.bundle.length, sha256: await sha256Hex(take.bundle) }],
    outputs: [{ name: 'still', maxBytes: 8 * 1024 * 1024, mediaType: 'image/png' }, { name: 'still-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
    limits: { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 },
  });
  const res = await fixture('admit', { tenant: 'tenant-a', files: { take: Buffer.from(take.bundle).toString('base64') },
    job: { id: jobId, pool: 'local', requestId: `request-${jobId}`, runtimeSha256, minimumVram: 0, maxAttempts, assignment } });
  assert.equal(res.status, 200, await res.text());
}
const open = (jobId: string, name: string, tenant = 'tenant-a') => fixture('open', { tenant, jobId, name });
const attempts = async (jobId: string) => await (await fixture('attempts', { jobId })).json() as { number: number; outcome: string; nodeId: string; slotId: string; status: string; requestId: string }[];

describe('CPU still through the real fleet service', () => {
  it('renders preview and final from one frozen take, verifies them and opens them from that take', async () => {
    const { agent: a, lines } = await agent();
    const gate = new LocalReleaseGate();
    for (const [jobId, profile, size] of [['still-preview', 'preview', [320, 180]], ['still-final', 'final', [1280, 720]]] as const) {
      await admit(jobId, profile);
      await a.run(1);
      assert.equal(a.results.at(-1)?.status, 'succeeded', a.results.at(-1)?.reason);
      const image = new Uint8Array(await (await open(jobId, 'still')).arrayBuffer());
      const metadata = await (await open(jobId, 'still-meta')).json() as StillMetadata;
      assert.deepEqual([inspectPng(image).width, inspectPng(image).height], size);
      assert.equal(metadata.evidence, 'cpu-fixture');
      const released = await gate.release({ takeId: 'take-a', takeDigest: take.digest, image, metadata });
      assert.ok(released.ok, JSON.stringify(released));
      assert.equal((await open(jobId, 'still', 'tenant-b')).status, 404);
      const [row, ...more] = await attempts(jobId);
      assert.deepEqual([row.number, row.outcome, row.status, row.nodeId, row.slotId, row.requestId, more.length],
        [1, 'succeeded', 'succeeded', a.identity!.nodeId, 'slot-0', `request-${jobId}`, 0]);
    }
    assert.deepEqual((await gate.outputs('take-a')).map(o => o.kind).sort(), ['final', 'preview']);
    assert.ok(lines.every(line => !line.includes(a.identity!.credential)));
    assert.ok(seen.every(call => call.split(' ')[1].startsWith('/api/fleet/v1/')));
  });

  it('a lost completion reply leaves one accepted result and one attempt', async () => {
    const { agent: a } = await agent();
    await admit('still-lost', 'preview');
    let dropped = 0;
    intercept = async (p, send) => { const res = await send(); if (p.endsWith('/result') && !dropped++) throw new Error('connection reset'); return res; };
    try { await a.run(1); } finally { intercept = (_p, send) => send(); }
    assert.equal(dropped, 2);
    assert.equal(a.results[0].status, 'succeeded');
    assert.deepEqual((await attempts('still-lost')).map(r => r.outcome), ['succeeded']);
  });

  it('a restarted agent resends its saved result and does not render again', async () => {
    const first = await agent();
    await admit('still-restart', 'preview');
    intercept = async (p, send) => { if (p.endsWith('/result')) throw new Error('offline'); return send(); };
    try { await first.agent.run(1); } finally { intercept = (_p, send) => send(); }
    assert.equal((await attempts('still-restart'))[0].status, 'leased');
    seen = [];
    const second = await agent({}, first.config);
    assert.equal(second.agent.results[0].status, 'succeeded');
    assert.deepEqual(seen.map(s => s.split('/').at(-1)), ['result']);
    assert.deepEqual((await attempts('still-restart')).map(r => r.outcome), ['succeeded']);
  });

  it('input bytes changed on the way fail the attempt before rendering; the next attempt succeeds', async () => {
    const { agent: a } = await agent();
    await admit('still-altered', 'preview');
    let altered = 0;
    intercept = async (p, send) => {
      const res = await send();
      if (!p.endsWith('/inputs/take') || altered++) return res;
      const bytes = new Uint8Array(await res.arrayBuffer()); bytes[100] ^= 1;
      return new Response(bytes);
    };
    try { await a.run(2); } finally { intercept = (_p, send) => send(); }
    assert.deepEqual(a.results.map(r => r.status), ['failed', 'succeeded']);
    assert.match(a.results[0].reason!, /does not match its sha256 digest/);
    assert.deepEqual((await attempts('still-altered')).map(r => r.outcome), ['failed', 'succeeded']);
  });

  it('refuses an assignment that is not the one it was leased, and never runs one job twice at once', async () => {
    const { agent: a } = await agent();
    await admit('still-swapped', 'preview');
    const control = new HttpControlPlane(service, wire);
    intercept = async (p, send) => {
      const res = await send();
      return /attempts\/[^/]+\/[^/]+$/.test(p) ? new Response((await res.text()).replace('"seed":7', '"seed":8')) : res;
    };
    try { await assert.rejects(control.claim(a.identity!, a.capabilities!), /does not match the leased digest/); }
    finally { intercept = (_p, send) => send(); }
    const held = await control.claim(a.identity!, a.capabilities!);
    assert.equal(held?.jobId, 'still-swapped');
    assert.equal(await control.claim(a.identity!, a.capabilities!), null);
    assert.equal(await control.attemptStatus(a.identity!, held!.jobId, held!.attemptId), 'current');
  });
});
