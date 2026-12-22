import type { FakeResource } from './lifecycle';

export interface SweepProvider {
  listFarmResources(farmTag: string): FakeResource[];
  destroyFarmResource(resource: FakeResource, standing: ReadonlySet<string>): boolean;
}

export interface LeaseInventory {
  /** Holds are provider-side teardown groups, including active boot/enrollment reservations. */
  activeTeardowns: ReadonlySet<string>;
  /** Explicit positive assertion by the fixture's independent lease reader. */
  state: 'complete' | 'unavailable';
}

export interface SweepEvent {
  at: number;
  action: 'destroyed' | 'protected' | 'failed' | 'refused' | 'blocked';
  resourceId?: string;
  kind?: FakeResource['kind'];
  reason: string;
}

/** Synthetic schedule, independent of node and provisioner. The real schedule and egress require owner decisions. */
export class ScheduledSweep {
  private next: number;
  constructor(
    private readonly deps: {
      clock: { now(): number };
      provider: SweepProvider;
      leases(): LeaseInventory;
      report(event: SweepEvent): void;
      farmTag: string;
      standing: ReadonlySet<string>;
      intervalMs: number;
    },
  ) {
    if (!/^[a-z0-9-]{1,64}$/.test(deps.farmTag) || !Number.isSafeInteger(deps.intervalMs) || deps.intervalMs < 1)
      throw new Error('Fixture sweep needs an explicit farm tag and positive interval');
    this.next = deps.clock.now() + deps.intervalMs;
  }

  tick(): boolean {
    const now = this.deps.clock.now();
    if (now < this.next) return false;
    this.next = now + this.deps.intervalMs;
    // Capture before reading inventory and re-check for each destructive action.
    if (!this.readLeases(now)) return true;
    let resources: FakeResource[];
    try {
      resources = this.deps.provider.listFarmResources(this.deps.farmTag);
    } catch {
      this.deps.report({ at: now, action: 'blocked', reason: 'provider inventory unavailable' });
      return true;
    }
    for (const resource of resources) {
      if (resource.farmTag !== this.deps.farmTag || !['present', 'running'].includes(resource.state)) continue;
      const lease = this.readLeases(now);
      if (!lease) break;
      const facts = { at: now, resourceId: resource.id, kind: resource.kind };
      if (this.deps.standing.has(resource.id) || lease.activeTeardowns.has(resource.teardownId)) {
        this.deps.report({ ...facts, action: 'protected', reason: this.deps.standing.has(resource.id) ? 'standing resource' : 'active lease or boot hold' });
        continue;
      }
      try {
        const destroyed = this.deps.provider.destroyFarmResource(resource, this.deps.standing);
        this.deps.report({ ...facts, action: destroyed ? 'destroyed' : 'refused', reason: destroyed ? 'no active lease or exemption' : 'provider resource changed' });
      } catch {
        this.deps.report({ ...facts, action: 'failed', reason: 'provider request failed' });
      }
    }
    return true;
  }

  private readLeases(at: number): LeaseInventory | null {
    try {
      const leases = this.deps.leases();
      if (leases.state === 'complete') return leases;
    } catch {
      // The receipt never includes provider errors, URLs or raw identifiers other than opaque fixture IDs.
    }
    this.deps.report({ at, action: 'blocked', reason: 'lease inventory unavailable' });
    return null;
  }
}
