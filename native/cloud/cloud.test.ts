/**
 * #415 offline cloud pilot: S07 December 12 tasks 11–50 and 81–90.
 * Run: node --import tsx --test native/cloud/*.test.ts native/agent/*.test.ts
 * Fixture results only: local fake control plane, fake provider, fake clock,
 * synthetic offer (currency XTS), unapplied plan. No provider, GPU or bill.
 */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Probes } from '../agent/capabilities';
import { probeCapabilities } from '../agent/capabilities';
import { claimableMs, validateConfig, type AgentConfig } from '../agent/config';
import { ProtocolError, type Assignment, type BackendInfo, type ControlPlane, type Probed } from '../agent/protocol';
import { RECIPES, type RecipeEntry } from '../agent/recipes';
import { MockControlPlane } from '../agent/testing/mock-control-plane';
import { copyJob, enrolledAgent, tempConfig, waitFor } from '../agent/testing/harness';
import { billedSeconds, CostGuard, estimateBound, InfraLedger, LocalCustomerSettlement, type CostEntry } from './budget';
import { manifestDigest, manifestProblems, parseManifest, provenanceOf, readinessFor, timingProblems, type BuildManifest } from './image';
import { FakeClock, FakeProvider, teardown } from './lifecycle';
import { ScheduledSweep, type SweepEvent } from './sweep';
import { decisionRecord, OWNER_GATES, pendingApprovals, provisioningPlan, unresolvedOffer, type Approvals, type Offer } from './offer';
import { billTransition, observationProblems, OPERATOR_ONLY, runTemplate, teardownReceiptTemplate } from './operator';
import { syntheticOffer } from './fixtures/offer';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest: BuildManifest = parseManifest(await readFile(path.join(here, 'fixtures', 'build-manifest.json'), 'utf8'));
const DIGEST = manifestDigest(manifest);
const bytes = (n: number, seed = 3) => Uint8Array.from({ length: n }, (_, i) => (i * 17 + seed) & 0xff);
const TWO_STAGE: RecipeEntry = { id: 'fixture.two-stage', version: '1', entry: 'cloud/fixtures/two-stage-recipe.ts', runtime: 'node', device: 'cpu', inputs: ['source'], outputs: ['preview', 'final'] };
const REGISTRY = [...RECIPES, TWO_STAGE];

const backend = (over: Partial<BackendInfo> = {}): Probed<BackendInfo> => ({ state: 'available', value: { name: manifest.backend.name, device: 'gpu:0', selfCheck: { passed: true, detail: 'synthetic self-check' }, ...over } });
const probes = (over: Partial<Probes> = {}): Probes => ({
  gpus: async () => ({ state: 'available', value: [{ model: 'Synthetic GPU', driver: manifest.gpu.driver, memoryBytes: 24 * 1024 ** 3 }] }),
  runtimes: async () => ({ state: 'available', value: [{ name: 'node', version: process.versions.node }] }),
  digest: async () => ({ state: 'available', value: manifest.agent.digest }),
  backend: async () => backend(),
  ...over,
});
const hostProfile = (over: Partial<NonNullable<AgentConfig['host']>> = {}): NonNullable<AgentConfig['host']> => ({
  class: 'cloud-ephemeral', displayName: 'pilot-gpu', region: 'synthetic-region-1', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), drainMs: 60_000,
  image: { revision: manifest.revision, manifestDigest: DIGEST }, ...over,
});
async function cloudAgent(o: { mock?: MockControlPlane; host?: Partial<NonNullable<AgentConfig['host']>>; probes?: Partial<Probes>; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}) {
  const config = await tempConfig({ slots: 1, host: hostProfile(o.host) });
  return enrolledAgent({ config, mock: o.mock, agent: { probes: probes(o.probes), registry: REGISTRY, readiness: readinessFor(manifest), ...(o.now ? { now: o.now } : {}), ...(o.sleep ? { sleep: o.sleep } : {}) } });
}
const twoStageJob = (mock: MockControlPlane, jobId: string, gapMs = 0): Omit<Assignment, 'attemptId' | 'leaseExpiresAt'> => {
  const job = copyJob(mock, jobId, bytes(4096), { gapMs });
  return { ...job, recipe: { id: TWO_STAGE.id, version: '1' }, outputs: [{ name: 'preview', maxBytes: 8192, mediaType: 'application/octet-stream' }, { name: 'final', maxBytes: 8192, mediaType: 'application/octet-stream' }] };
};
const approved = (offer: Offer, shutdownAt: string): Approvals => {
  const at = '2026-12-12T09:00:00Z';
  return {
    account: { state: 'approved', reference: 'isolated-pilot-account (private)', approvedAt: at },
    region: { state: 'approved', region: offer.region!, approvedAt: at },
    offer: { state: 'approved', offerDigest: 'sha256:' + '0'.repeat(64), datedSource: 'fixture:synthetic 2026-12-11', approvedAt: at },
    gpuDriver: { state: 'approved', gpu: offer.gpu.model, driver: manifest.gpu.driver, approvedAt: at },
    inputs: { state: 'approved', digests: ['sha256:' + '1'.repeat(64)], approvedAt: at },
    maxTotal: { state: 'approved', cap: { currency: 'XTS', micros: 5_000_000 }, approvedAt: at },
    shutdownAt: { state: 'approved', at: shutdownAt, approvedAt: at },
  };
};
const planFor = (offer = syntheticOffer(), approvals?: Approvals, shutdownAt = '2026-12-12T12:00:00.000Z') => provisioningPlan({
  offer, approvals: approvals ?? approved(offer, shutdownAt),
  egress: { controlPlane: 'https://control.example.test', artifactStorage: 'https://artifacts.example.test' },
  image: { revision: manifest.revision, manifestDigest: DIGEST }, teardownOwner: 'pilot-operator', planExpiresAt: '2026-12-12T10:00:00Z',
});

describe('#388/#415 host profile (tasks 1–2, 41)', () => {
  it('keeps workstation and dedicated configs valid and adds an optional, closed cloud-ephemeral profile', async () => {
    const base = await tempConfig();
    assert.equal(validateConfig(base).ok, true);
    assert.equal(validateConfig({ ...base, mode: 'workstation', slots: 1 }).ok, true);
    assert.equal(validateConfig({ ...base, host: hostProfile() }).ok, true);
    const bad = validateConfig({ ...base, mode: 'workstation', slots: 1, host: { ...hostProfile(), apiToken: 'x', region: 'US East' } });
    assert.equal(bad.ok, false);
    const errors = (bad as { errors: string[] }).errors.join('\n');
    assert.match(errors, /requires mode "dedicated"/);
    assert.match(errors, /host\.apiToken is not a recognised field/);
    assert.match(errors, /host\.region must be a lowercase identifier/);
    assert.match((validateConfig({ ...base, host: { ...hostProfile(), expiresAt: 'tomorrow' } }) as { errors: string[] }).errors.join(), /ISO-8601/);
    assert.equal(claimableMs(base, Date.now()), Infinity);
  });

  it('41: two ephemeral machines with the same display name enroll as distinct, separately revocable identities', async () => {
    const mock = new MockControlPlane();
    const a = await cloudAgent({ mock }), b = await cloudAgent({ mock });
    assert.notEqual(a.agent.identity!.nodeId, b.agent.identity!.nodeId);
    for (const n of [a, b]) {
      const caps = mock.nodes.get(n.agent.identity!.nodeId)!.capabilities;
      assert.deepEqual({ ...caps.host, expiresAt: undefined }, { class: 'cloud-ephemeral', displayName: 'pilot-gpu', region: 'synthetic-region-1', expiresAt: undefined, image: { revision: 'pilot-r1', manifestDigest: DIGEST } });
      assert.equal(caps.backend?.state, 'available');
      assert.equal(caps.mode, 'dedicated');
      assert.doesNotMatch(JSON.stringify(caps), /cred-|token|secret|account/i);
    }
    mock.revoke(a.agent.identity!.nodeId);
    mock.enqueue(copyJob(mock, 'job-41', bytes(2048)));
    await a.agent.run(1);
    assert.equal(a.agent.stopped, 'identity revoked');
    await b.agent.run(1);
    assert.equal(mock.finals.length, 1);
    assert.equal(mock.jobs.get('job-41')!.owner, b.agent.identity!.nodeId);
  });

  it('42: a node on an unsupported image revision is refused at enrollment without consuming the code', async () => {
    const mock = new MockControlPlane();
    mock.acceptedImageRevisions = new Set(['pilot-r2']);
    const config = await tempConfig({ slots: 1, host: hostProfile() });
    const code = mock.issueCode(config.environment, config.pool);
    const { Agent } = await import('../agent/agent');
    const agent = new Agent({ config, control: mock, probes: probes(), registry: REGISTRY, log: () => {} });
    await assert.rejects(agent.start(code), (e: unknown) => e instanceof ProtocolError && /Image revision pilot-r1 is not supported/.test(e.message));
    assert.equal(mock.nodes.size, 0);
    mock.acceptedImageRevisions.add('pilot-r1');
    await agent.start(code);
    assert.equal(mock.nodes.size, 1);
  });
});

describe('#415 image contract (tasks 11–20)', () => {
  it('11–14: the versioned fixture pins OS, packages, runtimes, engine and agent digests, and an expected driver/runtime pair', () => {
    assert.deepEqual(manifestProblems(manifest), []);
    assert.equal(manifest.schema, 'scenographist.cloud-build/1');
    assert.deepEqual(manifest.runtimes, { node: '22.23.5', tsx: '4.20.5' });
    assert.equal(manifest.gpu.status, 'expected-unverified');
    assert.match(DIGEST, /^sha256:[0-9a-f]{64}$/);
    assert.match(manifestProblems({ ...manifest, packages: [{ name: 'ffmpeg', version: '^6' }] }).join(), /needs an exact version/);
    assert.match(manifestProblems({ ...manifest, packages: [...manifest.packages].reverse() }).join(), /sorted/);
    assert.match(manifestProblems({ ...manifest, engine: { ...manifest.engine!, digest: 'abc' } }).join(), /engine/);
    assert.notEqual(manifestDigest({ ...manifest, engine: { ...manifest.engine!, digest: 'sha256:' + 'f'.repeat(64) } }), DIGEST);
    assert.notEqual(manifestDigest({ ...manifest, gpu: { ...manifest.gpu, driver: '001.00' } }), DIGEST);
  });

  const caps = (over: Partial<Probes> = {}, host = hostProfile()) => probeCapabilities({ mode: 'dedicated', slots: 1, host }, probes(over), REGISTRY);
  it('18: a matching node with a passing backend self-check is ready', async () => {
    assert.deepEqual(readinessFor(manifest)(await caps()), { ready: true });
  });
  it('15: an incompatible driver makes the node unavailable', async () => {
    const r = readinessFor(manifest)(await caps({ gpus: async () => ({ state: 'available', value: [{ model: 'Synthetic GPU', driver: '999.99', memoryBytes: null }] }) }));
    assert.deepEqual(r, { ready: false, reasons: ['GPU 0 driver 999.99 is incompatible: image expects 000.00'] });
  });
  it('16: missing GPU inventory makes the node unavailable', async () => {
    const r = readinessFor(manifest)(await caps({ gpus: async () => ({ state: 'unavailable', reason: 'nvidia-smi not usable: ENOENT' }) }));
    assert.equal(r.ready, false);
    assert.match((r as { reasons: string[] }).reasons.join(), /GPU inventory unavailable: nvidia-smi not usable: ENOENT/);
  });
  it('17: an advertised GPU with a CPU-selected backend, a failed self-check or no probe is not ready', async () => {
    const ready = readinessFor(manifest);
    assert.match(JSON.stringify(ready(await caps({ backend: async () => backend({ device: 'cpu' }) }))), /GPU advertised but backend selected device cpu/);
    assert.match(JSON.stringify(ready(await caps({ backend: async () => backend({ selfCheck: { passed: false, detail: 'kernel compile failed' } }) }))), /self-check failed: kernel compile failed/);
    assert.match(JSON.stringify(ready(await caps({ backend: undefined }))), /no backend probe installed/);
    assert.match(JSON.stringify(ready(await caps({}, hostProfile({ image: { revision: 'pilot-r0', manifestDigest: DIGEST } })))), /image revision pilot-r0/);
    assert.match(JSON.stringify(ready(await caps({ digest: async () => ({ state: 'available', value: 'sha256:' + 'e'.repeat(64) }) }))), /installed agent differs/);
  });
  it('18: a node that is not ready neither enrolls nor claims', async () => {
    const mock = new MockControlPlane();
    const config = await tempConfig({ slots: 1, host: hostProfile() });
    const code = mock.issueCode(config.environment, config.pool);
    const { Agent } = await import('../agent/agent');
    const lines: string[] = [];
    const agent = new Agent({ config, control: mock, probes: probes({ backend: async () => backend({ device: 'cpu' }) }), registry: REGISTRY, readiness: readinessFor(manifest), log: (_l, m, f) => lines.push(`${m} ${JSON.stringify(f)}`) });
    await assert.rejects(agent.start(code), /Node not ready: GPU advertised but backend selected device cpu/);
    assert.equal(mock.calls.filter(c => c.op === 'enroll' || c.op === 'claim').length, 0);
    assert.equal(mock.codes.get(code)!.used, false);
  });
  it('19: image build and node boot are timed separately and boot milestones must be monotonic', () => {
    const build = { manifestDigest: DIGEST, startedAt: '2026-12-11T10:00:00Z', finishedAt: '2026-12-11T10:12:00Z' };
    const boot = { manifestDigest: DIGEST, nodeId: null, milestones: { requested: 0 as const, running: 41_000, agentStarted: 63_000, ready: 64_200, enrolled: 64_900, firstClaim: null } };
    assert.deepEqual(timingProblems(build, boot), []);
    assert.match(timingProblems(build, { ...boot, milestones: { ...boot.milestones, ready: 1_000 } }).join(), /ready is not monotonic/);
    assert.match(timingProblems({ ...build, manifestDigest: 'sha256:x' }, boot).join(), /another manifest/);
  });
  it('20: provenance names the image, engine and recipe, so a replacement node yields the same provenance', async () => {
    const mock = new MockControlPlane();
    const first = await cloudAgent({ mock }), replacement = await cloudAgent({ mock, host: { displayName: 'pilot-gpu-replacement' } });
    assert.notEqual(first.agent.identity!.nodeId, replacement.agent.identity!.nodeId);
    const imageOf = (id: string) => mock.nodes.get(id)!.capabilities.host!.image;
    assert.deepEqual(imageOf(first.agent.identity!.nodeId), imageOf(replacement.agent.identity!.nodeId));
    const p = provenanceOf(manifest, { id: 'fixture.copy', version: '1' });
    assert.deepEqual(p.image, imageOf(replacement.agent.identity!.nodeId));
    assert.doesNotMatch(JSON.stringify(p), /node-/);
    assert.throws(() => provenanceOf(manifest, { id: 'render.still', version: '1' }), /not in image pilot-r1/);
  });
});

describe('#415 dry-run provisioning (tasks 21–30)', () => {
  it('21–22, 26: unresolved offer fields stay explicit; cold start is labelled an estimate', () => {
    const offer = syntheticOffer();
    assert.deepEqual(unresolvedOffer(offer), []);
    const blank: Offer = { ...offer, region: null, quota: { gpus: null, checkedAt: null }, billing: { granularitySeconds: null, minimumSeconds: 60 }, tariff: { ...offer.tariff, computeMicrosPerHour: null, source: null } };
    assert.deepEqual(unresolvedOffer(blank), ['region', 'quota', 'billing.granularitySeconds', 'tariff.computeMicrosPerHour', 'tariff.source (dated official page)']);
    assert.deepEqual(unresolvedOffer({ ...offer, quota: { gpus: 0, checkedAt: '2026-12-11T00:00:00Z' } }), ['quota: 0 GPUs < 1 required']);
    assert.equal(offer.coldStart.basis, 'estimate');
  });
  it('27: with approvals pending the plan is blocked, unapplied and names every owner gate', () => {
    const plan = planFor(syntheticOffer(), pendingApprovals());
    assert.equal(plan.applied, false);
    assert.equal(plan.status, 'blocked');
    assert.deepEqual(plan.blockers.slice(0, 7), OWNER_GATES.map(g => `owner approval pending: ${g}`));
    assert.match(plan.blockers.join(), /no shutdown time/);
    assert.equal(plan.node.providerSideStop, null);
  });
  it('23, 27–29: an approved plan has an explicit expiry, outbound-only network, disk teardown ownership and no credential values', () => {
    const plan = planFor();
    assert.equal(plan.status, 'ready-for-operator');
    assert.equal(plan.applied, false);
    assert.deepEqual(plan.node.providerSideStop, { at: '2026-12-12T12:00:00.000Z', action: 'terminate-and-delete-disks' });
    assert.equal(plan.node.agentConfig.host.expiresAt, '2026-12-12T12:00:00.000Z');
    assert.deepEqual(plan.node.network.ingress, []);
    assert.deepEqual(plan.node.network.egressOrigins, ['https://control.example.test', 'https://artifacts.example.test']);
    assert.deepEqual(plan.node.disks, [{ role: 'boot', gb: 50, deleteOnTerminate: true }, { role: 'scratch', gb: 20, deleteOnTerminate: true }]);
    assert.equal(plan.teardown.owner, 'pilot-operator');
    assert.match(plan.teardown.teardownId, /^td-[0-9a-f]{16}$/);
    assert.deepEqual(plan.credentialsNeededBy.jobProcess, []);
    assert.doesNotMatch(JSON.stringify(plan), /cred-|code-|password|BEGIN /);
    const leaky = provisioningPlan({ ...{ offer: syntheticOffer(), approvals: approved(syntheticOffer(), '2026-12-12T12:00:00Z'), image: plan.image, teardownOwner: 'x', planExpiresAt: 'x' }, egress: { controlPlane: 'https://user:pw@control.example.test', artifactStorage: 'https://artifacts.example.test/bucket' } });
    assert.equal(leaky.status, 'blocked');
    assert.equal(leaky.blockers.filter(b => /bare https origin/.test(b)).length, 2);
  });
  it('30: the decision record for one offer carries digest, dated source, billing, unresolved fields and gate states', () => {
    const offer = syntheticOffer();
    const pending = decisionRecord(offer, pendingApprovals());
    assert.equal(pending.decision, 'blocked');
    assert.equal(Object.values(pending.gates).every(s => s === 'pending'), true);
    const ready = decisionRecord(offer, approved(offer, '2026-12-12T12:00:00Z'));
    assert.equal(ready.decision, 'ready for owner sign-off');
    assert.deepEqual(ready.tariffSource, { url: 'fixture:synthetic', retrievedAt: '2026-12-11T00:00:00Z' });
  });
});

describe('#415 budget bound (tasks 31–40)', () => {
  const offer = syntheticOffer(), window = { startAt: '2026-12-12T10:00:00Z', shutdownAt: '2026-12-12T12:00:00Z' };
  it('25, 31–33: exact micro-unit bound through the shutdown deadline, with disk and transfer', () => {
    assert.equal(billedSeconds(5, 1, 60), 60);
    assert.equal(billedSeconds(61, 60, 60), 120);
    const e = estimateBound(offer, window, { inBytes: 9_498, outBytes: 10_361 + 1_774 + 44_018 + 1_778 });
    assert.equal(e.state, 'resolved');
    if (e.state !== 'resolved') return;
    assert.deepEqual(e.lines.map(l => [l.item, l.micros]), [['compute', 2_000_000], ['disk', 19_445], ['ingress', 0], ['egress', 6]]);
    assert.deepEqual(e.total, { currency: 'XTS', micros: 2_019_451 });
    // The bound follows the deadline, not the expected render time.
    const later = estimateBound(offer, { ...window, shutdownAt: '2026-12-12T13:00:00Z' }, { inBytes: 0, outBytes: 0 });
    assert.equal(later.state === 'resolved' && later.lines[0].micros, 3_000_000);
  });
  it('34: a missing tariff leaves the budget unresolved and the guard admits nothing', () => {
    const missing = { ...offer, tariff: { ...offer.tariff, egressMicrosPerGb: null } };
    assert.deepEqual(estimateBound(missing, window, { inBytes: 0, outBytes: 0 }), { state: 'unresolved', missing: ['tariff.egressMicrosPerGb'] });
    const guard = new CostGuard({ currency: 'XTS', micros: 10_000_000 }, missing, window);
    assert.match(JSON.stringify(guard.start()), /budget unresolved: tariff.egressMicrosPerGb/);
    assert.equal(guard.admit({ jobId: 'j1', transfer: { inBytes: 1, outBytes: 1 } }), false);
    assert.match(JSON.stringify(new CostGuard({ currency: 'EUR', micros: 10_000_000 }, offer, window).start()), /cap is in EUR, tariff in XTS/);
    assert.match(JSON.stringify(new CostGuard({ currency: 'XTS', micros: 2_000_000 }, offer, window).start()), /exceeds cap/);
  });
  it('36: the budget runs out between two job requests and the second is refused', () => {
    const out = 500_000_000; // 0.5 GB → 50_000 micros at the synthetic egress rate
    const guard = new CostGuard({ currency: 'XTS', micros: 2_019_445 + 50_000 + 49_999 }, offer, window);
    assert.deepEqual(guard.start(), { ok: true, committed: { currency: 'XTS', micros: 2_019_445 } });
    assert.equal(guard.admit({ jobId: 'still-1', transfer: { inBytes: 0, outBytes: out } }), true);
    assert.equal(guard.admit({ jobId: 'still-2', transfer: { inBytes: 0, outBytes: out } }), false);
    assert.deepEqual(guard.refused, [{ jobId: 'still-2', reason: 'needs 50000, 49999 XTS micros remain' }]);
  });
  const entry = (kind: CostEntry['kind'], attemptId: string | null, micros: number | null, seconds: number | null = null): CostEntry => ({
    environment: 'pilot', workload: 'render.still', nodeId: 'node-a', attemptId, kind, seconds,
    amount: micros === null ? { currency: 'XTS', micros: null, reason: 'invoice not yet issued' } : { currency: 'XTS', micros }, window: { from: window.startAt, to: window.shutdownAt }, rateSource: 'fixture:synthetic',
  });
  it('35, 37–38: cold boot, an interrupted attempt, a warm run and idle time all count in cost per accepted still', () => {
    const ledger = new InfraLedger()
      .add(entry('boot', null, 50_000, 180)).add(entry('render', 'job-1-a1', 10_000, 36))
      .add(entry('retry', 'job-2-a1', 4_000, 14)).add(entry('render', 'job-2-a2', 9_000, 32))
      .add(entry('warm', 'job-3-a1', 8_000, 29)).add(entry('idle', null, 30_000, 108)).add(entry('storage', null, 19_445));
    assert.deepEqual(ledger.costPerAccepted(3), { state: 'resolved', currency: 'XTS', totalMicros: 130_445, accepted: 3, perAcceptedMicros: 43_482 });
    assert.equal(ledger.totals(e => e.kind === 'retry').knownMicros, 4_000);
    assert.equal(ledger.totals(e => e.attemptId === 'job-3-a1' && e.kind === 'warm').knownMicros, 8_000);
    assert.deepEqual(ledger.costPerAccepted(0), { state: 'undefined', reason: 'no accepted deliverables' });
    ledger.add(entry('transfer', null, null));
    assert.deepEqual(ledger.costPerAccepted(3), { state: 'unresolved', knownMicros: 130_445, unknownEntries: 1 });
  });
  it('39–40: a duplicate completion is acknowledged once and cannot raise customer settlement; infrastructure stays separate', async () => {
    const { agent, mock } = await enrolledAgent();
    mock.faults.lostCompleteReplies = 1;
    mock.enqueue(copyJob(mock, 'job-40', bytes(2048)));
    await agent.run(1);
    assert.equal(mock.finals.length, 1);
    assert.equal(mock.duplicateFinals, 1);
    const settlement = new LocalCustomerSettlement(), price = { currency: 'XTS', micros: 1_000_000 };
    assert.equal(settlement.settle(mock.finals[0], price), true);
    assert.equal(settlement.settle({ ...mock.finals[0] }, price), false);
    assert.equal(settlement.settled.size, 1);
    const ledger = new InfraLedger().add(entry('render', mock.finals[0].attemptId, 10_000)).add(entry('render', mock.finals[0].attemptId, 0));
    assert.equal(ledger.entries.length, 2);
    assert.equal(settlement.settled.get('job-40')!.price.micros, 1_000_000);
  });
});

describe('#415 lifecycle (tasks 43–50)', () => {
  it('43: scratch is destroyed after a normal completion', async () => {
    const { agent, mock, config } = await cloudAgent();
    mock.enqueue(twoStageJob(mock, 'job-43'));
    await agent.run(1);
    assert.equal(mock.finals[0].status, 'succeeded');
    assert.deepEqual((await readdir(path.join(config.scratchRoot, 'job-43')).catch(() => [])), []);
  });

  it('44: interrupted after the preview and before the final, nothing is published; the next attempt publishes both once', async () => {
    const mock = new MockControlPlane();
    const first = await cloudAgent({ mock });
    mock.enqueue(twoStageJob(mock, 'job-44', 3_000));
    const run = first.agent.run(1);
    await waitFor(() => first.lines.some(l => l.includes('recipe checkpoint') && l.includes('preview')));
    mock.reclaim('job-44'); // the scheduler's view of a lost VM: the lease is handed on
    await run;
    assert.equal(first.agent.results.length, 0);
    assert.equal(mock.uploads.length, 0);
    assert.equal(mock.finals.length, 0);
    const second = await cloudAgent({ mock });
    mock.jobs.get('job-44')!.assignment.params = { gapMs: 0 };
    await second.agent.run(1);
    assert.equal(mock.finals.length, 1);
    assert.equal(mock.finals[0].attemptId, 'job-44-a2');
    assert.deepEqual(mock.uploads.map(u => `${u.attemptId}/${u.name}`), ['job-44-a2/preview', 'job-44-a2/final']);
  });

  it('45–46: interrupted during upload, the stale attempt cannot finalize and release uses only the winning attempt', async () => {
    const mock = new MockControlPlane();
    const interrupting: ControlPlane = new Proxy(mock, { get: (t, k) => k === 'upload'
      ? async (id: Parameters<ControlPlane['upload']>[0], a: Assignment, name: string, body: Uint8Array) => { if (name === 'final' && a.attemptId.endsWith('-a1')) mock.reclaim(a.jobId); return mock.upload(id, a, name, body); }
      : Reflect.get(t, k) as unknown });
    const config = await tempConfig({ slots: 1, host: hostProfile() });
    const { Agent } = await import('../agent/agent');
    const first = new Agent({ config, control: interrupting, probes: probes(), registry: REGISTRY, readiness: readinessFor(manifest), log: () => {}, renewEveryMs: 100, retryMs: 5 });
    await first.start(mock.issueCode(config.environment, config.pool));
    mock.enqueue(twoStageJob(mock, 'job-45'));
    await first.run(1);
    assert.equal(first.results.length, 0);
    assert.deepEqual(mock.uploads.map(u => `${u.attemptId}/${u.name}`), ['job-45-a1/preview']);
    assert.equal(mock.rejectedFinals.length, 1);
    assert.equal(mock.rejectedFinals[0].attemptId, 'job-45-a1');
    const second = await cloudAgent({ mock });
    await second.agent.run(1);
    assert.equal(mock.finals.length, 1);
    const winner = mock.finals[0].attemptId;
    assert.equal(winner, 'job-45-a2');
    const release = mock.uploads.filter(u => u.attemptId === winner).map(u => u.name);
    assert.deepEqual(release, ['preview', 'final']);
    // A late completion from the stale attempt is refused and changes nothing.
    await assert.rejects(mock.complete(first.identity!, { jobId: 'job-45', attemptId: 'job-45-a1', status: 'succeeded', outputs: [] }), /already accepted/);
    assert.equal(mock.finals.length, 1);
  });

  it('a revoked lease cannot publish', async () => {
    const mock = new MockControlPlane();
    const { agent } = await cloudAgent({ mock });
    mock.enqueue(twoStageJob(mock, 'job-rv', 2_000));
    const run = agent.run(1);
    await waitFor(() => mock.progressLog.some(p => p.checkpoint === 'running'));
    mock.revoke(agent.identity!.nodeId);
    await run;
    assert.equal(mock.finals.length, 0);
    assert.deepEqual(mock.uploads, []);
  });

  it('48: on a fake clock the agent refuses work that would outlive the host, then drains at the drain point', async () => {
    const clock = new FakeClock(Date.parse('2026-12-12T11:59:00Z'));
    const mock = new MockControlPlane();
    const { agent } = await cloudAgent({ mock, now: clock.now, sleep: async () => { clock.advance(30_000); }, host: { expiresAt: '2026-12-12T12:00:00.000Z', drainMs: 30_000 } });
    mock.enqueue(copyJob(mock, 'job-48', bytes(1024), {}, { wallClockMs: 45_000 }));
    await agent.run(5);
    assert.equal(mock.finals.length, 1);
    assert.match(mock.finals[0].reason!, /^refused: wall clock 45000 ms exceeds the host's remaining 30000 ms/);
    assert.equal(agent.stopped, 'host lifetime reached its drain point');
    const late = await tempConfig({ slots: 1, host: hostProfile({ expiresAt: '2026-12-12T12:00:00.000Z', drainMs: 30_000 }) });
    const { Agent } = await import('../agent/agent');
    await assert.rejects(new Agent({ config: late, control: mock, probes: probes(), log: () => {}, now: () => Date.parse('2026-12-12T11:59:45Z') }).start('code-unused'), /Host lifetime has ended/);
  });

  it('47–48: after controller loss the provider-side stop still terminates the node and deletes its disks', () => {
    const clock = new FakeClock(Date.parse('2026-12-12T10:00:00Z'));
    const provider = new FakeProvider(clock), plan = planFor();
    provider.createFrom(plan);
    assert.equal(provider.leftovers().length, 3);
    // The controller is gone: nobody calls teardown. Only the provider's timer runs.
    clock.advance(119 * 60_000); provider.tick();
    assert.equal(provider.leftovers().length, 3);
    clock.advance(60_000); provider.tick();
    assert.deepEqual(provider.leftovers(), []);
    assert.deepEqual(provider.calls.map(c => c.op), ['terminate:scheduled-stop']);
    assert.throws(() => provider.createFrom(planFor(syntheticOffer(), pendingApprovals())), /Plan is blocked/);
  });

  it('49: cleanup retries reuse one teardown id and finish the same teardown', async () => {
    const clock = new FakeClock(Date.parse('2026-12-12T10:00:00Z'));
    const provider = new FakeProvider(clock), plan = planFor();
    provider.createFrom(plan);
    provider.failDeletes = 2;
    let revoked = 0;
    const receipt = await teardown({ provider, clock, teardownId: plan.teardown.teardownId, revokeIdentity: async () => { revoked += 1; } });
    assert.equal(receipt.attempts, 3);
    assert.equal(revoked, 1);
    assert.deepEqual(new Set(provider.calls.map(c => c.teardownId)), new Set([plan.teardown.teardownId]));
    assert.deepEqual(provider.calls.map(c => c.ok), [false, false, true, true]);
    assert.equal(receipt.status, 'clean');
  });

  it('50, 88: leftover billable resources are reported, and identity revocation is recorded apart from disk removal', async () => {
    const clock = new FakeClock(Date.parse('2026-12-12T10:00:00Z'));
    const provider = new FakeProvider(clock), plan = planFor();
    provider.createFrom(plan, { leakScratch: true, staticAddress: true });
    const receipt = await teardown({ provider, clock, teardownId: plan.teardown.teardownId, revokeIdentity: async () => {} });
    assert.equal(receipt.status, 'leftovers');
    assert.deepEqual(receipt.leftovers.map(l => l.kind), ['disk', 'address']);
    assert.equal(receipt.identityRevokedAt, '2026-12-12T10:00:00.000Z');
    assert.notEqual(receipt.instanceTerminatedAt, null);
    assert.equal(receipt.disksRemovedAt, null);
  });
});

describe('#415 operator evidence templates (tasks 81–90)', () => {
  it('81–86: the private run template holds approved inputs by digest and starts with every observation pending', () => {
    const t = runTemplate({ approvedInputDigests: ['sha256:' + 'a'.repeat(64)], manifestDigest: DIGEST, planDigest: 'sha256:' + 'b'.repeat(64) });
    assert.equal(t.private, true);
    assert.deepEqual(t.inputs, [{ digest: 'sha256:' + 'a'.repeat(64) }]);
    for (const m of Object.values(t.cold.milestones)) assert.deepEqual(m, { state: 'pending' });
    assert.deepEqual(t.cold.preview.renderMs, { state: 'pending' });
    assert.deepEqual(t.cold.final.renderMs, { state: 'pending' });
    assert.deepEqual(t.warm.qualifies, { state: 'pending' });
    assert.equal(t.peakVramBytes.state, 'unavailable');
    assert.deepEqual(t.device.observedDriver, { state: 'pending' });
    assert.throws(() => runTemplate({ approvedInputDigests: ['take.json'], manifestDigest: DIGEST, planDigest: DIGEST }), /sha256/);
    assert.deepEqual(observationProblems(t), []);
    assert.deepEqual(observationProblems({ ...t, device: { ...t.device, observedGpu: { state: 'observed', value: 'GPU', source: '', at: '' } } }), ['$.device.observedGpu: observed without source and time']);
  });
  it('87–90: dated teardown receipt template, bill reconciliation states and operator-only follow-ups', () => {
    const r = teardownReceiptTemplate('td-0000000000000000');
    assert.equal(r.verifiedBy, 'pending-operator');
    assert.equal(r.dated, null);
    assert.deepEqual([r.identityRevokedAt, r.disksRemovedAt], [null, null]);
    assert.equal(billTransition('not-yet-invoiced', 'invoice-pending'), 'invoice-pending');
    assert.equal(billTransition('invoice-pending', 'disputed'), 'disputed');
    assert.throws(() => billTransition('not-yet-invoiced', 'reconciled'), /cannot move/);
    assert.equal(OPERATOR_ONLY.length, 8);
  });
});

describe('#449 independent fake account sweep', () => {
  const farmTag = 'fixture-farm';
  const start = Date.parse('2026-12-12T09:30:00.000Z');

  it('reclaims an orphan after stale restore while protecting a live lease, untargeted and standing resources', () => {
    const clock = new FakeClock(start);
    const provider = new FakeProvider(clock);
    const orphanPlan = planFor();
    const livePlan = planFor(syntheticOffer(), undefined, '2026-12-12T11:55:00.000Z');
    const untaggedPlan = planFor(syntheticOffer(), undefined, '2026-12-12T11:50:00.000Z');
    const orphan = provider.createFrom(orphanPlan, { farmTag, staticAddress: true, snapshot: true });
    const live = provider.createFrom(livePlan, { farmTag, snapshot: true });
    const untagged = provider.createFrom(untaggedPlan, { staticAddress: true });
    const standing = provider.listFarmResources(farmTag).find(r => r.kind === 'disk' && r.teardownId === orphanPlan.teardown.teardownId)!;
    const reports: SweepEvent[] = [];
    const tick = new ScheduledSweep({
      clock, provider, farmTag, standing: new Set([standing.id]), intervalMs: 500,
      // This is the restored lease read view. The orphan's controller row is absent.
      leases: () => ({ state: 'complete', activeTeardowns: new Set([livePlan.teardown.teardownId]) }),
      report: event => reports.push(event),
    });
    assert.equal(tick.tick(), false);
    clock.advance(500);
    assert.equal(tick.tick(), true);
    assert.equal(tick.tick(), false);
    assert.equal(provider.resources.get(orphan)?.state, 'terminated');
    assert.equal(provider.resources.get(live)?.state, 'running');
    assert.equal(provider.resources.get(untagged)?.state, 'running');
    assert.equal(provider.resources.get(standing.id)?.state, 'present');
    assert.deepEqual(reports.filter(r => r.action === 'destroyed').map(r => r.kind).sort(), ['address', 'disk', 'instance', 'snapshot']);
    assert.ok(reports.some(r => r.action === 'protected' && r.reason === 'standing resource'));
    assert.ok(reports.some(r => r.resourceId === live && r.reason === 'active lease or boot hold'));
  });

  it('fails closed on incomplete lease evidence, retries transient failure, and has a provider-side stop even with no sweep', () => {
    const clock = new FakeClock(start);
    const provider = new FakeProvider(clock);
    const plan = planFor();
    const id = provider.createFrom(plan, { farmTag });
    const reports: SweepEvent[] = [];
    const activeTeardowns = new Set<string>();
    let state: 'unavailable' | 'complete' = 'unavailable';
    const sweeper = new ScheduledSweep({ clock, provider, farmTag, standing: new Set(), intervalMs: 500,
      leases: () => ({ state, activeTeardowns }), report: event => reports.push(event) });
    clock.advance(500);
    sweeper.tick();
    assert.equal(reports[0].action, 'blocked');
    assert.equal(provider.resources.get(id)?.state, 'running');
    state = 'complete';
    provider.failDeletes = 1;
    clock.advance(500);
    sweeper.tick();
    assert.equal(reports.find(r => r.resourceId === id)?.action, 'failed');
    assert.equal(provider.resources.get(id)?.state, 'running');
    clock.advance(500);
    sweeper.tick();
    assert.equal(provider.resources.get(id)?.state, 'terminated');

    const deadlinePlan = planFor(syntheticOffer(), undefined, '2026-12-12T09:35:00.000Z');
    assert.throws(() => provider.createFrom({ ...deadlinePlan, node: { ...deadlinePlan.node, providerSideStop: null } }), /provider-side stop/);
    const disconnected = provider.createFrom(deadlinePlan, { farmTag });
    clock.advance(300_000);
    provider.tick();
    assert.equal(provider.resources.get(disconnected)?.state, 'terminated');
    assert.ok(provider.calls.some(call => call.teardownId === deadlinePlan.teardown.teardownId && call.op === 'terminate:scheduled-stop'));
  });
});

describe('#449 existing single-rental guard retry and transfer bounds', () => {
  const window = { startAt: '2026-12-12T09:30:00.000Z', shutdownAt: '2026-12-12T11:00:00.000Z' };
  it('retains spend holds across a repeated startup and treats an unchanged job retry as already reserved', () => {
    const offer = syntheticOffer(), transfer = { inBytes: 0, outBytes: 1_000_000_000 };
    const bound = estimateBound(offer, window, transfer);
    assert.equal(bound.state, 'resolved');
    if (bound.state !== 'resolved') return;
    const guard = new CostGuard(bound.total, offer, window);
    assert.equal(guard.start().ok, true);
    assert.equal(guard.admit({ jobId: 'first', transfer }), true);
    assert.equal(guard.remaining().micros, 0);
    assert.equal(guard.start().ok, true);
    assert.equal(guard.admit({ jobId: 'first', transfer }), true);
    assert.equal(guard.remaining().micros, 0);
    assert.deepEqual(guard.admitted, ['first']);
    assert.equal(guard.admit({ jobId: 'first', transfer: { ...transfer, outBytes: 1 } }), false);
    assert.equal(guard.admit({ jobId: 'second', transfer }), false);
    assert.equal(guard.admit({ jobId: 'negative', transfer: { ...transfer, outBytes: -1 } }), false);
    assert.equal(guard.remaining().micros, 0);
  });

  it('keeps the dated rate and cap snapshot fixed during admission', () => {
    const offer = syntheticOffer(), transfer = { inBytes: 0, outBytes: 1_000_000_000 };
    const bound = estimateBound(offer, window, transfer);
    assert.equal(bound.state, 'resolved');
    if (bound.state !== 'resolved') return;
    const cap = { ...bound.total };
    const guard = new CostGuard(cap, offer, window);
    assert.equal(guard.start().ok, true);
    Object.assign(offer.tariff, { computeMicrosPerHour: 0, diskMicrosPerGbMonth: 0, egressMicrosPerGb: 0 });
    cap.micros = Number.MAX_SAFE_INTEGER;
    assert.equal(guard.admit({ jobId: 'one', transfer }), true);
    assert.equal(guard.remaining().micros, 0);
    assert.equal(guard.admit({ jobId: 'two', transfer }), false);
  });

  it('distinguishes a started synthetic zero-cost fixture from an unstarted guard', () => {
    const offer = syntheticOffer();
    Object.assign(offer.tariff, { computeMicrosPerHour: 0, diskMicrosPerGbMonth: 0, ingressMicrosPerGb: 0, egressMicrosPerGb: 0 });
    const guard = new CostGuard({ currency: 'XTS', micros: 0 }, offer, window);
    const job = { jobId: 'zero-job', transfer: { inBytes: 0, outBytes: 0 } };
    assert.equal(guard.admit(job), false);
    assert.equal(guard.start().ok, true);
    assert.equal(guard.admit(job), true);
  });
});
