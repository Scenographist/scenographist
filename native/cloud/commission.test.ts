/**
 * The commissioning procedure (#415) on two made-up providers (#456), against the
 * real Worker in local emulation. CPU stills. Not evidence about a GPU or a rented machine.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startFleetService, type FleetService } from '../agent/testing/fleet-service';
import { STEPS, type CommissionRecord, type Site } from './commission';
import { CLOUDS, rehearse, syntheticOrder } from './testing/rehearsal';

let fleet: FleetService;
before(async () => { fleet = await startFleetService(); });
after(() => fleet?.stop());

const states = (r: CommissionRecord) => Object.fromEntries(r.steps.map(s => [s.step, s.state]));
const failed = (r: CommissionRecord) => r.steps.flatMap(s => s.checks.filter(c => c.ok === false).map(c => `${s.step}: ${c.name}`));
const untimed = (r: CommissionRecord) => r.steps.map(s => [s.step, s.state, s.checks.map(c => [c.name, c.ok])]);
/** Everything after the first failure is skipped, except the clean-up. */
const cleanedUpAfter = (r: CommissionRecord, step: string) => {
  assert.equal(r.outcome, 'failed');
  assert.deepEqual(r.leftovers, []);
  const at = STEPS.findIndex(s => s === step), s = states(r);
  for (const [i, name] of STEPS.entries()) assert.equal(s[name], i < at || i >= STEPS.indexOf('teardown') ? 'passed' : i === at ? 'failed' : 'not-run', name);
};

test('both providers pass the same procedure, and only the adapter differs', async () => {
  const first = await rehearse('first', { fleet }), second = await rehearse('second', { fleet });
  for (const r of [first, second]) {
    assert.deepEqual([r.outcome, failed(r), r.leftovers], ['rehearsed', [], []]);
    assert.deepEqual(r.notMeasured, ['posture: measured on the node', 'enrolment: the approved GPU and driver', 'preview: it ran on the GPU', 'final: it ran on the GPU',
      'accounting: peak GPU memory, cold and warm times', 'reconciliation: the dated bill agrees with the approved total']);
    assert.match(r.steps.find(s => s.step === 'final')!.checks.find(c => c.name === 'one accepted result')!.seen, /^1 attempts, 1 lost replies$/);
  }
  assert.deepEqual(untimed(first), untimed(second));
});

test('the same results from a "real" site do not pass: a CPU run is not GPU evidence', async () => {
  const r = await rehearse('first', { fleet, change: site => ({ ...site, rehearsal: false }) });
  assert.deepEqual(failed(r), ['posture: proxy, metadata, user and capability checks', 'posture: measured on the node']);
  const ready = async () => ({ state: 'ready', sources: 'recipe-namespace', uid: 65534, effectiveCapabilities: null, failures: [] }) as const;
  const enrolled = (site: Site): Site => ({ ...site, rehearsal: false, posture: async () => ({ ...await ready(), failures: [] }), enrol: async () => ({ ...await site.enrol(), gpu: 'Synthetic GPU', driver: '000.00' }) });
  const cpu = await rehearse('first', { fleet, change: enrolled });
  assert.deepEqual(failed(cpu), ['preview: it ran on the GPU']);
  cleanedUpAfter(cpu, 'preview');
});

test('a real run that passes everything still only asks for the owner’s review', async () => {
  const r = await rehearse('first', { fleet, change: site => ({ ...site, rehearsal: false,
    posture: async () => ({ state: 'ready', sources: 'recipe-namespace', uid: 65534, effectiveCapabilities: null, failures: [] }),
    enrol: async () => ({ ...await site.enrol(), gpu: 'Synthetic GPU', driver: '000.00' }), render: async p => ({ ...await site.render(p), deviceExecution: true }) }) });
  assert.deepEqual([r.outcome, failed(r)], ['needs-owner-review', []]);
});

for (const [name, order, reason] of [
  ['an approval is missing', () => syntheticOrder(a => { a.region = { state: 'pending' }; }), 'approval: every owner approval is recorded'],
  ['the worst case costs more than approved', () => syntheticOrder(a => { a.maxTotal = { ...a.maxTotal, cap: { currency: 'XTS', micros: 1_000 } } as never; }), 'approval: the worst-case cost fits the approved total'],
  ['the approved total is in another currency', () => syntheticOrder(a => { a.maxTotal = { ...a.maxTotal, cap: { currency: 'XXX', micros: 5_000_000 } } as never; }), 'approval: the worst-case cost fits the approved total'],
  ['no launch is left', () => ({ ...syntheticOrder(), launchesLeft: 0 }), 'approval: a launch is left'],
  ['the plan has expired', () => { const o = syntheticOrder(); return { ...o, plan: { ...o.plan, planExpiresAt: '2026-12-01T00:00:00Z' } }; }, 'approval: the plan is still valid'],
] as const) test(`nothing is created when ${name}`, async () => {
  let created = 0;
  const r = await rehearse('first', { fleet, order: order(), change: site => ({ ...site, provider: { ...site.provider, createInstance: () => { created++; } } }) });
  assert.deepEqual([r.outcome, created, failed(r)], ['refused', 0, [reason]]);
});

for (const cloud of Object.keys(CLOUDS) as (keyof typeof CLOUDS)[]) {
  test(`${cloud} provider: a lost create reply makes one machine, not two`, async () => {
    const r = await rehearse(cloud, { fleet, loseAnswers: 1 });
    assert.deepEqual([r.outcome, failed(r)], ['rehearsed', []]);
    assert.match(r.steps.find(s => s.step === 'launch')!.checks.at(-1)!.seen, /^2 resources$/);
  });
  test(`${cloud} provider: with no answer at all, the machine it may have made is still removed`, async () => {
    const r = await rehearse(cloud, { fleet, change: site => ({ ...site, provider: { ...bind(site), createInstance: async o => { await site.provider.createInstance(o); throw new Error('timeout'); } } }) });
    cleanedUpAfter(r, 'launch');
  });
}
const bind = (site: Site): Site['provider'] => ({ createInstance: o => site.provider.createInstance(o), destroyInstance: id => site.provider.destroyInstance(id), isRunning: id => site.provider.isRunning(id) });

for (const [name, step, change] of [
  ['a blocked address is reachable', 'posture', site => ({ ...site, posture: async () => { const p = await site.posture(); return { ...p, failures: [...p.failures, 'metadataIpv4'] }; } })],
  ['the node reports another bundle', 'enrolment', site => ({ ...site, enrol: async () => ({ ...await site.enrol(), bundleSha256: 'b'.repeat(64) }) })],
  ['the image is not the published one', 'preview', site => ({ ...site, render: async p => ({ ...await site.render(p), publishedSha256: 'c'.repeat(64) }) })],
  ['the image does not match the reference', 'preview', site => ({ ...site, reference: async () => site.reference('final') })],
  ['device time is miscounted', 'accounting', site => ({ ...site, accounting: async () => ({ ...await site.accounting(), refusedOneMsShort: false }) })],
  ['the inventory cannot see the machine', 'launch', site => ({ ...site, inventory: async () => [] })],
] as [string, string, (s: Site) => Site][]) test(`stops and cleans up when ${name}`, async () => cleanedUpAfter(await rehearse('first', { fleet, change }), step));

test('a failed revoke does not stop the machine from being deleted, and is reported', async () => {
  let real: Site;
  const r = await rehearse('second', { fleet, change: site => { real = site; return { ...site, revoke: async () => { throw new Error('offline'); } }; } });
  assert.deepEqual([r.outcome, r.leftovers, failed(r)], ['failed', [], ['teardown: the node identity is revoked', 'reconciliation: the old node identity is refused']]);
  await real!.revoke();
});

test('a machine that will not go is named, and an unreadable inventory is never called clean', async () => {
  const stuck = await rehearse('first', { fleet, change: site => ({ ...site, provider: { ...bind(site), destroyInstance: () => false } }) });
  assert.deepEqual([stuck.outcome, stuck.leftovers], ['failed', [{ id: 'commissioning-1', kind: 'instance' }, { id: 'commissioning-1-disk', kind: 'disk' }]]);
  let reads = 0;
  const blind = await rehearse('first', { fleet, change: site => ({ ...site, inventory: async tag => { if (++reads > 2) throw new Error('https://provider.example.test/?token=secret'); return site.inventory(tag); } }) });
  assert.deepEqual([blind.outcome, blind.leftovers], ['failed', 'unknown']);
  assert.ok(!JSON.stringify(blind).includes('secret'));
});
