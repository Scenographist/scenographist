/**
 * In-memory fake provider and teardown for the #415 dry run, on a fake clock.
 *
 * It models only what teardown must prove: an instance with a provider-side
 * scheduled stop (independent of the controller), disks that may or may not
 * be deleted with it, addresses, and an idempotent teardown keyed by one
 * teardown id that every retry reuses. It is not a provider client and makes
 * no network call.
 */
import type { ProvisioningPlan } from './offer';

export class FakeClock {
  constructor(public ms: number) {}
  now = () => this.ms;
  iso = () => new Date(this.ms).toISOString();
  advance(ms: number) { this.ms += ms; return this; }
}

type State = 'running' | 'terminated';
export interface FakeResource { id: string; kind: 'instance' | 'disk' | 'address' | 'snapshot'; farmTag?: string; teardownId: string; state: State | 'present' | 'deleted'; deleteOnTerminate: boolean; /** Deletion protection or a reserved address: survives a teardown that does not name it. */ retained: boolean; createdAt: number; endedAt: number | null }

export class FakeProvider {
  readonly resources = new Map<string, FakeResource>();
  readonly calls: { op: string; teardownId: string; at: number; ok: boolean }[] = [];
  /** Next N delete calls fail as if the provider API timed out. */
  failDeletes = 0;
  /** Next N creates succeed at the provider but their answer is lost. */
  loseCreateAnswers = 0;
  private seq = 0;
  scheduledStops = new Map<string, number>();
  constructor(private readonly clock: FakeClock) {}

  /** Creates what an applied plan would create. Only for the dry-run fixture. */
  createFrom(plan: ProvisioningPlan, opts: { leakScratch?: boolean; staticAddress?: boolean; snapshot?: boolean; farmTag?: string } = {}) {
    if (plan.status !== 'ready-for-operator') throw new Error(`Plan is ${plan.status}: ${plan.blockers.join('; ')}`);
    if (!plan.node.providerSideStop) throw new Error('Plan has no provider-side stop');
    const td = plan.teardown.teardownId, at = this.clock.now();
    const deadline = Date.parse(plan.node.providerSideStop.at);
    if (!Number.isFinite(deadline) || deadline <= at) throw new Error('The provider-side lifetime must end after creation');
    const add = (kind: FakeResource['kind'], deleteOnTerminate: boolean, retained = false) => {
      const id = `${kind}-${++this.seq}`;
      this.resources.set(id, { id, kind, farmTag: opts.farmTag, teardownId: td, state: kind === 'instance' ? 'running' : 'present', deleteOnTerminate, retained, createdAt: at, endedAt: null });
      return id;
    };
    const instance = add('instance', false);
    for (const d of plan.node.disks) { const leak = !!opts.leakScratch && d.role === 'scratch'; add('disk', leak ? false : d.deleteOnTerminate, leak); }
    if (opts.staticAddress) add('address', false, true);
    if (opts.snapshot) add('snapshot', false);
    this.scheduledStops.set(instance, deadline);
    return instance;
  }

  /** #451 fixture create. Repeating an instance id returns the machine already made for it. */
  createInstance(request: { instanceId: string; farmTag: string; endsAtMs: number }) {
    const { instanceId, farmTag, endsAtMs } = request, at = this.clock.now();
    if (!Number.isFinite(endsAtMs) || endsAtMs <= at) throw new Error('A create request needs a maximum lifetime');
    if (!this.resources.has(instanceId)) {
      const common = { farmTag, teardownId: instanceId, retained: false, createdAt: at, endedAt: null };
      this.resources.set(instanceId, { ...common, id: instanceId, kind: 'instance', state: 'running', deleteOnTerminate: false });
      this.resources.set(`${instanceId}-disk`, { ...common, id: `${instanceId}-disk`, kind: 'disk', state: 'present', deleteOnTerminate: true });
      this.scheduledStops.set(instanceId, endsAtMs);
      this.calls.push({ op: 'create', teardownId: instanceId, at, ok: true });
    }
    if (this.loseCreateAnswers > 0) { this.loseCreateAnswers -= 1; throw new Error('provider timeout'); }
  }
  destroyInstance(instanceId: string) {
    this.deleteAll(instanceId);
    return this.leftovers(instanceId).length === 0;
  }
  isRunning(instanceId: string) { return this.resources.get(instanceId)?.state === 'running'; }

  /** The provider's own timer: runs whether or not any controller is alive. */
  tick() {
    for (const [id, at] of this.scheduledStops) if (this.clock.now() >= at && this.resources.get(id)?.state === 'running') this.terminate(id, 'scheduled-stop');
  }
  private terminate(id: string, why: string) {
    const r = this.resources.get(id)!;
    r.state = 'terminated'; r.endedAt = this.clock.now();
    for (const d of this.resources.values()) if (d.teardownId === r.teardownId && d.kind === 'disk' && d.deleteOnTerminate && d.state === 'present') { d.state = 'deleted'; d.endedAt = this.clock.now(); }
    this.calls.push({ op: `terminate:${why}`, teardownId: r.teardownId, at: this.clock.now(), ok: true });
  }
  deleteAll(teardownId: string) {
    if (this.failDeletes > 0) { this.failDeletes -= 1; this.calls.push({ op: 'delete', teardownId, at: this.clock.now(), ok: false }); throw new Error('provider timeout'); }
    for (const r of this.resources.values()) {
      if (r.teardownId !== teardownId) continue;
      if (r.kind === 'instance' && r.state === 'running') this.terminate(r.id, 'teardown');
      else if (r.kind !== 'instance' && r.state === 'present' && !r.retained) { r.state = 'deleted'; r.endedAt = this.clock.now(); }
    }
    this.calls.push({ op: 'delete', teardownId, at: this.clock.now(), ok: true });
  }
  /** Independently observed inventory, copied so a caller cannot modify provider state. */
  listFarmResources(farmTag: string) {
    return [...this.resources.values()].filter(resource => resource.farmTag === farmTag).map(resource => ({ ...resource }));
  }

  /** Individual fixture deletion. Re-check the resource, scope and explicit exemptions at the write. */
  destroyFarmResource(resource: Pick<FakeResource, 'id' | 'farmTag' | 'kind' | 'teardownId'>, standing: ReadonlySet<string>) {
    const current = this.resources.get(resource.id);
    if (!current || !resource.farmTag || current.farmTag !== resource.farmTag ||
        current.kind !== resource.kind || current.teardownId !== resource.teardownId || standing.has(current.id)) return false;
    if (current.state !== 'running' && current.state !== 'present') return false;
    if (this.failDeletes > 0) {
      this.failDeletes -= 1;
      throw new Error('provider timeout');
    }
    // Individual sweep actions never cascade. The sweeper reviews every disk,
    // address and snapshot against its own current tag and exemption.
    current.state = current.kind === 'instance' ? 'terminated' : 'deleted';
    current.endedAt = this.clock.now();
    this.calls.push({ op: 'sweep', teardownId: current.teardownId, at: this.clock.now(), ok: true });
    return true;
  }

  /** Billable resources still present for a teardown id (instances running, disks and addresses not deleted). */
  leftovers(teardownId?: string) {
    return [...this.resources.values()].filter(r => (!teardownId || r.teardownId === teardownId) && (r.state === 'running' || r.state === 'present'))
      .map(r => ({ id: r.id, kind: r.kind, since: new Date(r.createdAt).toISOString() }));
  }
}

export interface TeardownReceipt {
  teardownId: string;
  /** Distinct facts with their own times: revoking the identity does not remove disks, and the reverse. */
  identityRevokedAt: string | null;
  instanceTerminatedAt: string | null;
  disksRemovedAt: string | null;
  attempts: number;
  leftovers: { id: string; kind: string; since: string }[];
  status: 'clean' | 'leftovers' | 'failed';
  verifiedBy: 'fake-provider' | 'pending-operator';
}

/**
 * Teardown with retries. Every attempt uses the same teardown id, so a retry
 * after a timeout finishes the same teardown rather than starting another.
 */
export async function teardown(o: { provider: FakeProvider; clock: FakeClock; teardownId: string; revokeIdentity: () => Promise<void>; retries?: number; retryMs?: number }): Promise<TeardownReceipt> {
  const receipt: TeardownReceipt = { teardownId: o.teardownId, identityRevokedAt: null, instanceTerminatedAt: null, disksRemovedAt: null, attempts: 0, leftovers: [], status: 'failed', verifiedBy: 'fake-provider' };
  // Revoke first: a node that survives teardown can no longer claim or publish.
  await o.revokeIdentity();
  receipt.identityRevokedAt = o.clock.iso();
  for (let i = 0; i <= (o.retries ?? 3); i++) {
    receipt.attempts += 1;
    try { o.provider.deleteAll(o.teardownId); break; }
    catch { o.clock.advance(o.retryMs ?? 30_000); }
  }
  const mine = [...o.provider.resources.values()].filter(r => r.teardownId === o.teardownId);
  const instance = mine.find(r => r.kind === 'instance');
  if (instance?.state === 'terminated') receipt.instanceTerminatedAt = new Date(instance.endedAt!).toISOString();
  const disks = mine.filter(r => r.kind === 'disk');
  if (disks.length && disks.every(d => d.state === 'deleted')) receipt.disksRemovedAt = new Date(Math.max(...disks.map(d => d.endedAt!))).toISOString();
  receipt.leftovers = o.provider.leftovers(o.teardownId);
  receipt.status = receipt.instanceTerminatedAt === null ? 'failed' : receipt.leftovers.length ? 'leftovers' : 'clean';
  return receipt;
}
