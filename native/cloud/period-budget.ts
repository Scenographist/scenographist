/** Offline reservation ledger for #449. Values are synthetic and never become a production cap. */
const DAY_MS = 86_400_000;
const MAX_DATE_MS = Date.UTC(9999, 11, 31);
const MAX_FIXTURE_WINDOW_MS = 366 * DAY_MS;
const amount = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;
const withinClock = (n: number): boolean => Number.isSafeInteger(n) && n >= 0 && n <= MAX_DATE_MS;
export interface FixtureCaps {
  approval: 'synthetic-fixture';
  currency: string;
  dailyMicros: number;
  monthlyMicros: number;
  concurrentNodes: number;
  maximumLifetimeMs: number;
}
export interface FixtureReserve {
  id: string;
  kind: 'node' | 'control-plane';
  currency: string;
  fromMs: number;
  untilMs: number;
  providerMicros: number;
  storageMicros: number;
  operationsMicros: number;
}
export interface FixtureAlert {
  requestId: string;
  reason: 'missing fixture policy' | 'invalid reservation' | 'changed reservation' | 'maximum lifetime' | 'concurrent nodes' | 'daily limit' | 'monthly limit';
}

interface Entry extends FixtureReserve {
  total: bigint;
  releasedAt?: number;
}

function monthStart(ms: number) {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

function nextMonth(ms: number) {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

export class FixturePeriodBudget {
  private entries = new Map<string, Entry>();
  readonly alerts: FixtureAlert[] = [];
  private readonly caps: FixtureCaps | null;
  constructor(caps: FixtureCaps | null) { this.caps = caps ? { ...caps } : null; }

  reserve(candidate: FixtureReserve): boolean {
    const refuse = (reason: FixtureAlert['reason']) => {
      this.alerts.push({ requestId: candidate.id, reason });
      return false;
    };
    const cap = this.caps;
    if (cap?.approval !== 'synthetic-fixture' || !amount(cap.dailyMicros) || !amount(cap.monthlyMicros) ||
        !amount(cap.concurrentNodes) || !amount(cap.maximumLifetimeMs) || !cap.maximumLifetimeMs || cap.maximumLifetimeMs > MAX_FIXTURE_WINDOW_MS) return refuse('missing fixture policy');
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(candidate.id) || (candidate.kind !== 'node' && candidate.kind !== 'control-plane') || candidate.currency !== cap.currency || !withinClock(candidate.fromMs) || !withinClock(candidate.untilMs) ||
        candidate.fromMs >= candidate.untilMs || ![candidate.providerMicros, candidate.storageMicros, candidate.operationsMicros].every(amount))
      return refuse('invalid reservation');
    const previous = this.entries.get(candidate.id);
    if (previous) {
      const fields = ['kind', 'currency', 'fromMs', 'untilMs', 'providerMicros', 'storageMicros', 'operationsMicros'] as const;
      return fields.every(field => candidate[field] === previous[field]) || refuse('changed reservation');
    }
    if (candidate.untilMs - candidate.fromMs > cap.maximumLifetimeMs) return refuse('maximum lifetime');
    const total = BigInt(candidate.providerMicros) + BigInt(candidate.storageMicros) + BigInt(candidate.operationsMicros);
    const entries = [...this.entries.values()];

    if (candidate.kind === 'node') {
      const nodes = entries.filter(e => e.kind === 'node' && e.fromMs < candidate.untilMs
        && Math.min(e.untilMs, e.releasedAt ?? Infinity) > candidate.fromMs);
      // Check the start and every reservation start within the requested window.
      for (const at of [candidate.fromMs, ...nodes.map(node => Math.max(node.fromMs, candidate.fromMs))]) {
        const existing = nodes.filter(node => node.fromMs <= at && Math.min(node.untilMs, node.releasedAt ?? Infinity) > at).length;
        if (existing >= cap.concurrentNodes) return refuse('concurrent nodes');
      }
    }
    // Count the entire upper bound in each UTC period it intersects. Without
    // metering there is no basis for apportioning spend across a boundary.
    const used = (begin: number, end: number) => entries
      .filter(entry => entry.fromMs < end && entry.untilMs > begin)
      .reduce((sum, entry) => sum + entry.total, total);
    for (let day = Math.floor(candidate.fromMs / DAY_MS) * DAY_MS; day < candidate.untilMs; day += DAY_MS) {
      if (used(day, day + DAY_MS) > BigInt(cap.dailyMicros)) return refuse('daily limit');
    }
    for (let month = monthStart(candidate.fromMs); month < candidate.untilMs; month = nextMonth(month)) {
      if (used(month, nextMonth(month)) > BigInt(cap.monthlyMicros)) return refuse('monthly limit');
    }
    this.entries.set(candidate.id, { ...candidate, total });
    return true;
  }

  /** Verify termination externally before closing capacity. The full cost hold still remains until reconciliation. */
  closeCapacity(id: string, at: number): void {
    const row = this.entries.get(id);
    if (row?.kind === 'node' && withinClock(at) && at >= row.fromMs && at < row.untilMs)
      row.releasedAt = Math.min(row.releasedAt ?? Infinity, at);
  }
}
