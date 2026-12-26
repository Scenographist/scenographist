/**
 * The commissioning procedure for one disposable node (#415), and the same one
 * for a second provider (#456). It holds the order, the pass conditions and
 * the stop rules. A `Site` supplies the provider, the control plane and the
 * measurements; no real one exists here.
 *
 * - Nothing starts unless every owner approval is in the plan.
 * - The first failed step skips to teardown. Teardown runs after any create
 *   request, answered or not.
 * - A rehearsal can only end as "rehearsed", and a real run only as "needs
 *   owner review". No outcome approves anything.
 */
import { compareStills } from '../render/compare';
import type { StillMetadata } from '../render/still';
import type { BootPosture } from '../agent/posture';
import type { Estimate } from './budget';
import type { Approvals, ProvisioningPlan } from './offer';
import type { ProvisionProvider } from './provision';

export const STEPS = ['approval', 'launch', 'posture', 'enrolment', 'preview', 'final', 'accounting', 'cancellation', 'teardown', 'reconciliation'] as const;
export type Step = (typeof STEPS)[number];
/** `ok: null` is something this run could not measure. It is listed, never counted as passed. */
export interface Check { name: string; ok: boolean | null; seen: string }
export interface StepRecord { step: Step; state: 'passed' | 'failed' | 'not-run'; at: string | null; checks: Check[] }
export interface CommissionRecord {
  schema: 'scenographist.commissioning/1';
  provider: string;
  outcome: 'rehearsed' | 'needs-owner-review' | 'failed' | 'refused';
  steps: StepRecord[];
  notMeasured: string[];
  /** Anything that may still cost money. An operator removes it by hand, now. */
  leftovers: { id: string; kind: string }[] | 'unknown';
}

export interface Order {
  plan: ProvisioningPlan;
  approvals: Approvals;
  estimate: Estimate;
  farmTag: string;
  instanceId: string;
  /** Launches the rental approval still allows. */
  launchesLeft: number;
  bundleSha256: string;
  takeDigest: string;
  background: [number, number, number];
}
export interface Still { image: Uint8Array; metadata: StillMetadata; publishedSha256: string }
export interface RenderedStill extends Still { attempts: { outcome: string | null }[]; receiptValid: boolean; lostReplies: number; deviceExecution: boolean }
export interface Site {
  rehearsal: boolean;
  providerName: string;
  now(): number;
  wait(ms: number): Promise<void>;
  provider: ProvisionProvider;
  /** Read through its own credential and code path, never through `provider`. */
  inventory(farmTag: string): Promise<{ id: string; kind: string }[]>;
  posture(): Promise<BootPosture>;
  enrol(): Promise<{ bundleSha256: string; gpu: string | null; driver: string | null; otherBundleRefused: boolean; secondUseRefused: boolean }>;
  render(profile: 'preview' | 'final'): Promise<RenderedStill>;
  /** The CPU reference, made away from the node. */
  reference(profile: 'preview' | 'final'): Promise<Still>;
  accounting(): Promise<{ attemptMs: number; refusedOneMsShort: boolean; acceptedAtLimit: boolean }>;
  cancel(): Promise<{ attempts: { status: string }[]; published: boolean }>;
  /** Revokes the node, voids an unused enrolment code and cancels this run's waiting jobs. */
  revoke(): Promise<void>;
  nodeRefused(): Promise<boolean>;
  /** Errors go here, not into the record: they can hold links and codes. */
  report(step: Step, error: unknown): void;
}

const SIZE = { preview: [320, 180], final: [1280, 720] } as const;
const TRIES = 10, PAUSE_MS = 30_000;

export async function commission(order: Order, site: Site): Promise<CommissionRecord> {
  const steps: StepRecord[] = STEPS.map(step => ({ step, state: 'not-run', at: null, checks: [] }));
  let leftovers: CommissionRecord['leftovers'] = [];
  /** A check of real hardware. A rehearsal lists it as not measured. */
  const real = (name: string, ok: boolean, seen: string): Check => (site.rehearsal ? { name, ok: null, seen: 'not measured in a rehearsal' } : { name, ok, seen });
  const check = (name: string, ok: boolean, seen: unknown = ok): Check => ({ name, ok, seen: String(seen) });
  const run = async (step: Step, work: () => Promise<Check[]>) => {
    const record = steps.find(s => s.step === step)!;
    record.at = new Date(site.now()).toISOString();
    try { record.checks = await work(); }
    catch (e) { site.report(step, e); record.checks = [{ name: 'completed', ok: false, seen: 'error, see the private log' }]; }
    record.state = record.checks.length && record.checks.every(c => c.ok !== false) ? 'passed' : 'failed';
    return record.state === 'passed';
  };
  const { plan, approvals, estimate, instanceId, farmTag } = order;
  const endsAtMs = Date.parse(plan.node.providerSideStop?.at ?? '');
  const finish = (): CommissionRecord => ({
    schema: 'scenographist.commissioning/1', provider: site.providerName,
    outcome: steps[0].state !== 'passed' ? 'refused' : steps.some(s => s.state !== 'passed') || leftovers.length ? 'failed' : site.rehearsal ? 'rehearsed' : 'needs-owner-review',
    steps, notMeasured: steps.flatMap(s => s.checks.filter(c => c.ok === null).map(c => `${s.step}: ${c.name}`)), leftovers,
  });

  if (!await run('approval', async () => {
    const cap = approvals.maxTotal.state === 'approved' ? approvals.maxTotal.cap : null;
    return [
      check('every owner approval is recorded', plan.status === 'ready-for-operator', plan.blockers.join('; ') || plan.status),
      check('the plan is still valid', Date.parse(plan.planExpiresAt) > site.now(), plan.planExpiresAt),
      check('a shutdown time lies ahead', endsAtMs > site.now(), plan.node.shutdownAt),
      check('a launch is left', Number.isSafeInteger(order.launchesLeft) && order.launchesLeft > 0, order.launchesLeft),
      check('the worst-case cost fits the approved total', cap !== null && estimate.state === 'resolved' && estimate.total.currency === cap.currency && estimate.total.micros <= cap.micros,
        estimate.state === 'resolved' ? 'compared' : estimate.missing.join('; ')),
      check('nothing with this tag exists yet', (await site.inventory(farmTag)).length === 0),
    ];
  })) return finish();

  const render = (profile: 'preview' | 'final') => run(profile, async () => {
    const got = await site.render(profile), want = await site.reference(profile), m = got.metadata;
    const compared = compareStills({ reference: want.image, referenceMeta: want.metadata, candidate: got.image, candidateMeta: m,
      expectedTakeDigest: order.takeDigest, publishedCandidateSha256: got.publishedSha256, background: order.background });
    return [
      check('the released bytes have the published digest and match the CPU reference', compared.status === 'accepted', [compared.status, ...compared.blockers, ...compared.metrics.map(x => `${x.name} ${x.value}`)].join(', ')),
      check('size', m.width === SIZE[profile][0] && m.height === SIZE[profile][1], `${m.width} × ${m.height}`),
      check('one accepted result', got.attempts.filter(a => a.outcome === 'succeeded').length === 1, `${got.attempts.length} attempts, ${got.lostReplies} lost replies`),
      check('its receipt is valid', got.receiptValid),
      real('it ran on the GPU', got.deviceExecution, String(got.deviceExecution)),
    ];
  });

  const work = [
    () => run('launch', async () => {
      let answered = false;
      // The same request each time: a repeat returns the machine already made.
      for (let i = 0; i < 3 && !answered; i++) {
        try { await site.provider.createInstance({ instanceId, farmTag, endsAtMs }); answered = true; }
        catch (e) { site.report('launch', e); await site.wait(PAUSE_MS); }
      }
      let running = false;
      for (let i = 0; answered && i < TRIES && !running; i++) if (!(running = await site.provider.isRunning(instanceId))) await site.wait(PAUSE_MS);
      const seen = await site.inventory(farmTag);
      return [
        check('the provider confirmed the machine', answered),
        check('it is running', running),
        // An inventory that cannot see the machine now would also call the account clean later.
        check('the independent inventory lists exactly one machine', seen.filter(r => r.kind === 'instance').length === 1, `${seen.length} resources`),
      ];
    }),
    () => run('posture', async () => {
      const p = await site.posture(), failures = site.rehearsal ? p.failures.filter(f => f !== 'live-recipe-namespace') : p.failures;
      return [check('proxy, metadata, user and capability checks', failures.length === 0, failures.join(', ') || 'none failed'), real('measured on the node', p.state === 'ready' && p.sources === 'recipe-namespace', p.sources)];
    }),
    () => run('enrolment', async () => {
      const n = await site.enrol(), hw = approvals.gpuDriver;
      return [
        check('the node reports the approved bundle', n.bundleSha256 === order.bundleSha256, n.bundleSha256),
        check('another bundle is refused', n.otherBundleRefused),
        check('the enrolment code works once', n.secondUseRefused),
        real('the approved GPU and driver', hw.state === 'approved' && n.gpu === hw.gpu && n.driver === hw.driver, `${n.gpu}, ${n.driver}`),
      ];
    }),
    () => render('preview'),
    () => render('final'),
    () => run('accounting', async () => {
      const a = await site.accounting();
      return [
        check('device time equals the time of every attempt, to the millisecond', a.refusedOneMsShort && a.acceptedAtLimit, `${a.attemptMs} ms`),
        { name: 'peak GPU memory, cold and warm times', ok: null, seen: 'goes in the private run record' },
      ];
    }),
    () => run('cancellation', async () => {
      const c = await site.cancel();
      return [check('the running job stopped and nobody ran it again', c.attempts.length === 1 && c.attempts[0].status === 'cancelled', c.attempts.map(a => a.status).join(', ')), check('nothing was published', !c.published)];
    }),
  ];
  for (const step of work) if (!await step()) break;

  await run('teardown', async () => {
    // Each part is tried whatever happens to the other. A failed revoke must not leave a machine running.
    let revoked = true, gone = false;
    try { await site.revoke(); } catch (e) { revoked = false; site.report('teardown', e); }
    for (let i = 0; i < TRIES && !gone; i++) {
      try { gone = await site.provider.destroyInstance(instanceId); } catch (e) { site.report('teardown', e); }
      if (!gone) await site.wait(PAUSE_MS);
    }
    return [check('the node identity is revoked', revoked), check('the provider confirms the machine and its disks are gone', gone)];
  });
  await run('reconciliation', async () => {
    leftovers = 'unknown';
    leftovers = (await site.inventory(farmTag)).map(({ id, kind }) => ({ id, kind }));
    return [
      check('the independent inventory is empty', leftovers.length === 0, leftovers.map(l => `${l.kind} ${l.id}`).join(', ') || 'empty'),
      check('the old node identity is refused', await site.nodeRefused()),
      check('it ended before the approved shutdown time', site.now() < endsAtMs, new Date(site.now()).toISOString()),
      { name: 'the dated bill agrees with the approved total', ok: null, seen: 'waits for the invoice' },
    ];
  });
  return finish();
}
