/**
 * A rehearsal of the commissioning procedure: a made-up provider and made-up
 * money, with the real Worker in local emulation, the real agent and the CPU
 * renderer. It proves the procedure. It is not evidence about a GPU, a rented
 * machine or a real network.
 *
 *   node --import tsx native/cloud/testing/rehearsal.ts first|second
 */
import { pathToFileURL } from 'node:url';
import { fleetAssignmentSchema, sha256Hex, verifyFleetReceipt } from '../../../shared/fleet';
import { evaluateBootPosture, networkExpectations } from '../../agent/posture';
import { waitFor, fakeProbes } from '../../agent/testing/harness';
import { startFleetService, type FleetService } from '../../agent/testing/fleet-service';
import { displayByte } from '../../render/color';
import { RENDER_DEFAULTS } from '../../render/raster';
import { renderStill } from '../../render/still';
import type { StillMetadata } from '../../render/still';
import { fixtureTake } from '../../render/testing/fixture';
import { estimateBound } from '../budget';
import { commission, type CommissionRecord, type Order, type Site, type Still } from '../commission';
import { syntheticOffer } from '../fixtures/offer';
import { FakeClock, FakeProvider } from '../lifecycle';
import { offerDigest, provisioningPlan, type Approvals } from '../offer';
import { SecondProviderService, secondInventory, secondProvider } from './second-provider';

const START = Date.UTC(2026, 11, 26, 8), HOUR = 3_600_000, TAG = 'commissioning';
export const take = fixtureTake();

export function syntheticOrder(change: (approvals: Approvals) => void = () => {}): Order {
  const offer = syntheticOffer(), approvedAt = new Date(START - HOUR).toISOString(), shutdownAt = new Date(START + 2 * HOUR).toISOString();
  const approvals: Approvals = {
    account: { state: 'approved', reference: 'synthetic', approvedAt }, region: { state: 'approved', region: offer.region!, approvedAt },
    offer: { state: 'approved', offerDigest: offerDigest(offer), datedSource: 'fixture:synthetic', approvedAt },
    gpuDriver: { state: 'approved', gpu: offer.gpu.model, driver: '000.00', approvedAt }, inputs: { state: 'approved', digests: [`sha256:${take.digest}`], approvedAt },
    maxTotal: { state: 'approved', cap: { currency: 'XTS', micros: 5_000_000 }, approvedAt }, shutdownAt: { state: 'approved', at: shutdownAt, approvedAt },
  };
  change(approvals);
  return {
    plan: provisioningPlan({ offer, approvals, egress: { controlPlane: 'https://control.example.test', artifactStorage: 'https://storage.example.test' },
      image: { revision: 'rehearsal', manifestDigest: `sha256:${'0'.repeat(64)}` }, teardownOwner: 'operator', planExpiresAt: new Date(START + HOUR).toISOString() }),
    approvals, estimate: estimateBound(offer, { startAt: new Date(START).toISOString(), shutdownAt }, { inBytes: 1e9, outBytes: 1e9 }),
    farmTag: TAG, instanceId: 'commissioning-1', launchesLeft: 1, bundleSha256: '', takeDigest: take.digest,
    background: RENDER_DEFAULTS.background.map(displayByte) as [number, number, number],
  };
}

/** The same every time, so each is rendered once. */
const references = new Map<string, Still>();

/** The part that differs between providers, and nothing else. */
export type Cloud = Pick<Site, 'providerName' | 'provider' | 'inventory'> & { loseAnswers(n: number): void };
export const CLOUDS = {
  first(clock: FakeClock): Cloud {
    const provider = new FakeProvider(clock);
    return { providerName: 'synthetic-provider', provider, loseAnswers: n => { provider.loseCreateAnswers = n; },
      inventory: async tag => provider.listFarmResources(tag).filter(r => r.state === 'running' || r.state === 'present').map(({ id, kind }) => ({ id, kind })) };
  },
  second(clock: FakeClock): Cloud {
    const service = new SecondProviderService(clock);
    return { providerName: 'second-synthetic-provider', provider: secondProvider(service, clock.now), inventory: secondInventory(service), loseAnswers: n => { service.loseAnswers = n; } };
  },
};

export async function rehearse(name: keyof typeof CLOUDS, { fleet, order = syntheticOrder(), change = s => s, loseAnswers = 0 }: { fleet: FleetService; order?: Order; change?: (site: Site) => Site; loseAnswers?: number }): Promise<CommissionRecord> {
  const clock = new FakeClock(START), cloud = CLOUDS[name](clock), run = `${name}-${Date.now().toString(36)}`, tenant = `tenant-${run}`;
  cloud.loseAnswers(loseAnswers);
  type Enrolled = Awaited<ReturnType<FleetService['agent']>>;
  let node: Enrolled | null = null;
  const done: string[] = [];
  const input = [{ name: 'take', kind: 'scene-package', bytes: take.bundle.length, sha256: await sha256Hex(take.bundle) }];
  const site: Site = {
    ...cloud, rehearsal: true, now: clock.now, wait: async ms => { clock.advance(ms); }, report: () => {},
    // Made-up readings. The live probe needs the proxy on the node, so a real one stays closed.
    posture: async () => evaluateBootPosture(['Uid:\t65534\t65534\t65534\t65534', ...['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].map(c => `Cap${c}:\t${'0'.repeat(16)}`), 'NoNewPrivs:\t1'].join('\n'), networkExpectations, 'simulated'),
    enrol: async () => {
      await fleet.sql(`INSERT INTO fleet_fixture_quotas (environment,tenant_id,pending_cap,compute_cap_ms) VALUES ('test','${tenant}',5,86400000)`);
      const refused = (work: Promise<unknown>) => work.then(() => false, () => true);
      const otherBundleRefused = await refused(fleet.agent({ probes: { ...fakeProbes, digest: async () => ({ state: 'available', value: `sha256:${'a'.repeat(64)}` }) } }));
      const code = await fleet.grant(), issue = fleet.grant;
      fleet.grant = async () => code;
      try {
        node = await fleet.agent({ renewEveryMs: 100 });
        const secondUseRefused = await refused(fleet.agent());
        const digest = node.agent.capabilities!.runtimeDigest;
        return { bundleSha256: digest.state === 'available' ? digest.value.replace('sha256:', '') : 'unavailable', gpu: null, driver: null, otherBundleRefused, secondUseRefused };
      } finally { fleet.grant = issue; }
    },
    render: async profile => {
      const jobId = `${run}-${profile}`;
      const admitted = await fleet.admit(jobId, fleetAssignmentSchema.parse({
        schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'render.still', version: '1' }, inputs: input,
        params: { takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 3, profile, seed: 7 },
        outputs: [{ name: 'still', maxBytes: 8 * 1024 * 1024, mediaType: 'image/png' }, { name: 'still-meta', maxBytes: 64 * 1024, mediaType: 'application/json' }],
        limits: { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 },
      }), { take: take.bundle }, { tenant });
      if (!admitted.ok) throw new Error(`Admission ${admitted.status}`);
      done.push(jobId);
      let lostReplies = 0;
      // The final's first completion reply is lost on the way back.
      if (profile === 'final') fleet.intercept = async (p, send) => { const res = await send(); if (p.endsWith('/result') && !lostReplies++) throw new Error('connection reset'); return res; };
      try { await node!.agent.run(1); } finally { fleet.intercept = null; }
      const attempts = await fleet.attempts(jobId), signed = await fleet.receipt(attempts.at(-1)!.id);
      const receiptValid = !!signed && await verifyFleetReceipt(signed.receipt, signed.publicKey, signed.signature);
      const image = new Uint8Array(await (await fleet.open(jobId, 'still', tenant)).arrayBuffer());
      const metadata = await (await fleet.open(jobId, 'still-meta', tenant)).json() as StillMetadata;
      const result = signed?.receipt.result;
      return { image, metadata, attempts, receiptValid, lostReplies: Math.min(lostReplies, 1), deviceExecution: false,
        publishedSha256: (result?.status === 'succeeded' && result.outputs.find(o => o.name === 'still')?.sha256) || '' };
    },
    reference: async profile => {
      const known = references.get(profile);
      if (known) return known;
      const { png, metadata } = renderStill(take.bundle, { takeDigest: take.digest, cameraId: 'cam-1', cameraRevision: 3, profile, seed: 7 }, 'take-a');
      const still = { image: png, metadata, publishedSha256: metadata.output.sha256 };
      references.set(profile, still);
      return still;
    },
    accounting: async () => {
      const attemptMs = (await Promise.all(done.map(fleet.attempts))).flat().reduce((n, a) => n + a.ms!, 0);
      // One more job reserves its own limit plus five minutes for transfers.
      const reserve = 20_000 + 300_000, source = Buffer.from('{}');
      const admit = async (cap: number) => {
        await fleet.sql(`UPDATE fleet_fixture_quotas SET compute_cap_ms=${cap} WHERE tenant_id='${tenant}'`);
        return (await fleet.admit(`${run}-cancel`, fleetAssignmentSchema.parse({
          schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'fixture.copy', version: '1' }, params: { stepMs: 10_000 },
          inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256: await sha256Hex(source) }],
          outputs: [{ name: 'copy', maxBytes: 1024, mediaType: 'application/json' }], limits: { wallClockMs: 20_000, scratchBytes: 32 * 1024 * 1024, inputBytes: 1024 },
        }), { source }, { tenant, maxAttempts: 1 })).status;
      };
      return { attemptMs, refusedOneMsShort: await admit(attemptMs + reserve - 1) === 429, acceptedAtLimit: await admit(attemptMs + reserve) === 200 };
    },
    cancel: async () => {
      const jobId = `${run}-cancel`;
      let started = false;
      fleet.intercept = async (p, send, init) => { const res = await send(); if (p.endsWith('/progress') && String(init.body).includes('"running"')) started = true; return res; };
      try {
        const working = node!.agent.run(1);
        await waitFor(() => started);
        await fleet.operate('job.cancel', jobId);
        await working;
      } finally { fleet.intercept = null; }
      await node!.agent.run(1);
      return { attempts: await fleet.attempts(jobId), published: (await fleet.open(jobId, 'copy', tenant)).status !== 404 };
    },
    revoke: async () => {
      // A job left waiting would go to the next node.
      for (const jobId of [...done, `${run}-cancel`]) await fleet.operate('job.cancel', jobId);
      if (node?.agent.identity) await fleet.operate('node.revoke', node.agent.identity.nodeId);
    },
    nodeRefused: async () => {
      if (!node) return true;
      const again = await fleet.agent({}, node.config);
      await again.agent.run(1);
      return again.agent.stopped === 'identity revoked';
    },
  };
  return commission({ ...order, bundleSha256: order.bundleSha256 || fleet.runtimeSha256 }, change(site));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2];
  if (name !== 'first' && name !== 'second') { console.error('usage: rehearsal.ts first|second'); process.exit(2); }
  const fleet = await startFleetService();
  const record = await rehearse(name, { fleet }).finally(() => fleet.stop());
  console.log(JSON.stringify(record, null, 1));
  process.exit(record.outcome === 'rehearsed' ? 0 : 1);
}
