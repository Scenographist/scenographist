/**
 * Offline provisioner for #451: scales fake GPU nodes from zero to the queue
 * and back, inside the #449 fixture caps. It runs no network call and is not
 * wired to any route, schedule or provider account.
 *
 * Rules it holds:
 * - a create is recorded before it is sent, and a create whose answer was lost
 *   is repeated with the same instance id, never replaced by another one;
 * - every create carries the time at which the provider itself stops the node;
 * - a node's identity is revoked before its machine is destroyed;
 * - a machine that has served one tenant is destroyed, not offered to another;
 * - without an approval on file, no node is created and no grant is issued
 *   automatically. The limits are the owner's (D27, D28, period caps), so
 *   none has a default here.
 */
import type { FixturePeriodBudget } from './period-budget';

export interface CreateRequest { instanceId: string; farmTag: string; endsAtMs: number }
export interface ProvisionProvider {
  /** Must be idempotent on instanceId: a repeat returns the same machine. */
  createInstance(request: CreateRequest): void | Promise<void>;
  /** True once nothing billable remains for this instance. */
  destroyInstance(instanceId: string): boolean | Promise<boolean>;
  isRunning(instanceId: string): boolean | Promise<boolean>;
}
export interface NodeState { tenantId: string | null; leased: boolean; revoked: boolean }
/** The registry and scheduler, as the control plane sees them. */
export interface FleetView {
  /** Jobs waiting for a node, oldest first. */
  queued(): Promise<{ tenantId: string }[]>;
  /** Null until the instance has enrolled. */
  node(instanceId: string): Promise<NodeState | null>;
  /** Stops new leases and voids an unused grant. False, changing nothing, while a lease is active. */
  revokeIfIdle(instanceId: string): Promise<boolean>;
  revoke(instanceId: string): Promise<void>;
  /** Stores a single-use grant bound to this instance and returns its code. */
  storeGrant(instanceId: string, expiresMs: number): Promise<string>;
}
export interface FixtureEnrolment { approval: 'synthetic-fixture'; grantLifetimeMs: number; nodeCap: number }
export interface FixtureProvisioning {
  approval: 'synthetic-fixture';
  farmTag: string;
  lifetimeMs: number;
  /** Upper bound for one node through its whole lifetime, in the caps' currency. */
  currency: string;
  nodeMicros: number;
}
export interface ProvisionEvent {
  at: number;
  action: 'created' | 'create-unconfirmed' | 'create-refused' | 'destroyed' | 'destroy-failed' | 'expired' | 'grant-issued' | 'grant-refused' | 'revoked';
  instanceId: string | null;
  by: 'provisioner' | 'operator';
  reason: string;
}
interface Instance extends CreateRequest { state: 'creating' | 'running' | 'stopping'; granted: boolean }

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

export class FixtureProvisioner {
  private readonly instances = new Map<string, Instance>();
  private busy: Promise<void> = Promise.resolve();
  readonly events: ProvisionEvent[] = [];
  constructor(private readonly deps: {
    clock: { now(): number };
    provider: ProvisionProvider;
    fleet: FleetView;
    budget: Pick<FixturePeriodBudget, 'reserve' | 'closeCapacity'>;
    newId(): string;
    provisioning: FixtureProvisioning | null;
    enrolment: FixtureEnrolment | null;
  }) {}

  /** Instances that may still cost money, for the independent #449 sweep's holds. */
  held(): ReadonlySet<string> { return new Set(this.instances.keys()); }

  /** One pass. Passes never overlap, so two timers cannot both fill the same gap. */
  tick(): Promise<void> {
    const next = this.busy.then(() => this.pass());
    this.busy = next.catch(() => undefined);
    return next;
  }

  private async pass() {
    for (const instance of this.instances.values()) {
      if (instance.state === 'stopping') { await this.destroy(instance, 'retry'); continue; }
      const ended = this.deps.clock.now() >= instance.endsAtMs;
      if (!ended && instance.state === 'creating') { await this.create(instance); continue; }
      // No answer is not a stopped node: it keeps its identity until its lifetime ends.
      if (ended || !(await this.running(instance.instanceId))) {
        await this.deps.fleet.revoke(instance.instanceId);
        this.record('expired', instance.instanceId, ended ? 'maximum lifetime' : 'provider no longer runs it');
        await this.destroy(instance, 'ended');
      }
    }
    const queued = await this.deps.fleet.queued();
    const waiting = new Map<string, number>();
    for (const job of queued) waiting.set(job.tenantId, (waiting.get(job.tenantId) ?? 0) + 1);
    const take = (tenant: string) => {
      const left = waiting.get(tenant) ?? 0;
      if (left) waiting.set(tenant, left - 1);
      return left > 0;
    };
    // Match machines already tied to a tenant first, then the unused ones.
    const unused: Instance[] = [];
    for (const instance of this.instances.values()) {
      if (instance.state === 'stopping') continue;
      const node = instance.state === 'running' ? await this.deps.fleet.node(instance.instanceId) : null;
      if (node?.revoked) { await this.retire(instance, 'identity revoked', true); continue; }
      if (node?.leased) continue;
      if (node?.tenantId) { if (!take(node.tenantId)) await this.retire(instance, 'no work for its tenant'); }
      else unused.push(instance);
    }
    for (const instance of unused) {
      const tenant = [...waiting].find(([, count]) => count > 0)?.[0];
      if (tenant) take(tenant);
      // A create without an answer is settled first, then retired as running.
      else if (instance.state === 'running') await this.retire(instance, 'queue empty');
    }
    let missing = [...waiting.values()].reduce((sum, count) => sum + count, 0);
    while (missing-- > 0 && await this.add());
  }

  private async running(instanceId: string) {
    try { return await this.deps.provider.isRunning(instanceId); } catch { return true; }
  }
  private async add(): Promise<boolean> {
    const plan = this.deps.provisioning, now = this.deps.clock.now();
    if (plan?.approval !== 'synthetic-fixture' || !positive(plan.lifetimeMs)) {
      this.record('create-refused', null, 'no approved limits');
      return false;
    }
    const instance: Instance = { instanceId: this.deps.newId(), farmTag: plan.farmTag, endsAtMs: now + plan.lifetimeMs, state: 'creating', granted: false };
    const reserved = this.deps.budget.reserve({
      id: instance.instanceId, kind: 'node', currency: plan.currency, fromMs: now, untilMs: instance.endsAtMs,
      providerMicros: plan.nodeMicros, storageMicros: 0, operationsMicros: 0,
    });
    if (!reserved) { this.record('create-refused', null, 'spend, node or lifetime limit'); return false; }
    this.instances.set(instance.instanceId, instance);
    await this.create(instance);
    return true;
  }
  private async create(instance: Instance) {
    const { instanceId, farmTag, endsAtMs } = instance;
    try {
      await this.deps.provider.createInstance({ instanceId, farmTag, endsAtMs });
      instance.state = 'running';
      this.record('created', instanceId, 'queued work');
    } catch { this.record('create-unconfirmed', instanceId, 'no provider answer; the same request is repeated'); }
  }
  private async retire(instance: Instance, reason: string, revoked = false) {
    // The scheduler may have leased this node since it was read.
    if (!revoked && !(await this.deps.fleet.revokeIfIdle(instance.instanceId))) return;
    await this.destroy(instance, reason);
  }
  private async destroy(instance: Instance, reason: string) {
    instance.state = 'stopping';
    let gone = false;
    try { gone = await this.deps.provider.destroyInstance(instance.instanceId); } catch { /* recorded below, retried next pass */ }
    if (!gone) { this.record('destroy-failed', instance.instanceId, 'retried next pass'); return; }
    this.instances.delete(instance.instanceId);
    this.deps.budget.closeCapacity(instance.instanceId, this.deps.clock.now());
    this.record('destroyed', instance.instanceId, reason);
  }

  /** Null when refused. An operator names the lifetime; automatic issue needs the recorded approval. */
  async issueGrant(instanceId: string, by: { operator: true; lifetimeMs: number } | { operator: false }): Promise<string | null> {
    const who = by.operator ? 'operator' as const : 'provisioner' as const;
    const refuse = (reason: string) => { this.record('grant-refused', instanceId, reason, who); return null; };
    const enrolment = this.deps.enrolment;
    if (!by.operator && enrolment?.approval !== 'synthetic-fixture') return refuse('automatic enrolment is off');
    const lifetime = by.operator ? by.lifetimeMs : enrolment!.grantLifetimeMs;
    if (!positive(lifetime)) return refuse('no grant lifetime');
    const instance = this.instances.get(instanceId);
    if (!instance || instance.state !== 'running') return refuse('not a running instance of this provisioner');
    if (instance.granted) return refuse('grant already issued');
    if (enrolment && [...this.instances.values()].filter(i => i.granted).length >= enrolment.nodeCap) return refuse('enrolled node limit');
    instance.granted = true;
    const code = await this.deps.fleet.storeGrant(instanceId, Math.min(this.deps.clock.now() + lifetime, instance.endsAtMs));
    // Its machine may have been destroyed while the grant was being stored; revoking then found nothing yet.
    if (this.instances.get(instanceId)?.state !== 'running') { await this.deps.fleet.revoke(instanceId); return refuse('the machine ended meanwhile'); }
    this.record('grant-issued', instanceId, 'single use', who);
    return code;
  }
  async revokeNode(instanceId: string) {
    await this.deps.fleet.revoke(instanceId);
    this.record('revoked', instanceId, 'operator request', 'operator');
  }

  private record(action: ProvisionEvent['action'], instanceId: string | null, reason: string, by: ProvisionEvent['by'] = 'provisioner') {
    this.events.push({ at: this.deps.clock.now(), action, instanceId, by, reason });
  }
}
