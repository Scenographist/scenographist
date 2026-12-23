/**
 * Budget bound and infrastructure cost record for the #415 pilot (#361 rules).
 *
 * - Money is integer micro-units of one currency; every rounding is a stated ceil.
 * - The bound charges compute through the shutdown deadline, not the expected
 *   finish, plus disk and transfer. Any missing tariff makes it unresolved.
 * - The guard stops admitting work when the remaining budget cannot cover a
 *   job's reserve.
 * - Infrastructure cost is kept per environment, workload, node and attempt,
 *   apart from customer settlement, which happens at most once per job.
 */
import type { FinalResult } from '../agent/protocol';
import type { Money, Offer } from './offer';
import { unresolvedOffer } from './offer';

const big = (n: number) => BigInt(n);
/** ceil(a / b) for non-negative integers. */
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const toNumber = (v: bigint) => { if (v > big(Number.MAX_SAFE_INTEGER)) throw new Error('Amount exceeds safe integer range'); return Number(v); };

export interface Window { startAt: string; shutdownAt: string }
export interface Transfer { inBytes: number; outBytes: number }
export type Line = { item: 'compute' | 'disk' | 'ingress' | 'egress'; micros: number; basis: string };
export type Estimate = { state: 'resolved'; currency: string; lines: Line[]; total: Money } | { state: 'unresolved'; missing: string[] };

/** Billed seconds: rounded up to the billing granularity, never below the minimum. */
export function billedSeconds(seconds: number, granularity: number, minimum: number) {
  if (!Number.isInteger(seconds) || seconds < 0) throw new Error('seconds must be a non-negative integer');
  return Math.max(minimum, toNumber(ceilDiv(big(seconds), big(granularity)) * big(granularity)));
}

export function transferMicros(bytes: number, microsPerGb: number, gbBytes: number) {
  return toNumber(ceilDiv(big(bytes) * big(microsPerGb), big(gbBytes)));
}

/** Upper bound for one node from start to the shutdown deadline. */
export function estimateBound(offer: Offer, window: Window, transfer: Transfer): Estimate {
  const missing = unresolvedOffer(offer).filter(m => !m.startsWith('quota') && m !== 'gpu.memoryBytes' && m !== 'region');
  const start = Date.parse(window.startAt), end = Date.parse(window.shutdownAt);
  if (!(end > start)) missing.push('window: shutdownAt must be after startAt');
  if (![transfer.inBytes, transfer.outBytes].every(n => Number.isSafeInteger(n) && n >= 0))
    missing.push('transfer: byte bounds must be non-negative safe integers');
  if (missing.length) return { state: 'unresolved', missing };
  const t = offer.tariff as { [K in keyof Offer['tariff']]: NonNullable<Offer['tariff'][K]> };
  const g = offer.billing.granularitySeconds!, min = offer.billing.minimumSeconds!;
  const seconds = billedSeconds(Math.ceil((end - start) / 1000), g, min);
  const diskGb = offer.disk.bootGb + (offer.disk.scratchKind === 'separate-volume' ? offer.disk.scratchGb : 0);
  const lines: Line[] = [
    { item: 'compute', micros: toNumber(ceilDiv(big(seconds) * big(t.computeMicrosPerHour), 3600n)), basis: `${seconds} s billed (granularity ${g} s, minimum ${min} s) through the shutdown deadline` },
    { item: 'disk', micros: toNumber(ceilDiv(big(diskGb) * big(t.diskMicrosPerGbMonth) * big(seconds), big(t.diskMonthSeconds))), basis: `${diskGb} GB for ${seconds} s of a ${t.diskMonthSeconds}-s month` },
    { item: 'ingress', micros: transferMicros(transfer.inBytes, t.ingressMicrosPerGb, t.transferGbBytes), basis: `${transfer.inBytes} B in` },
    { item: 'egress', micros: transferMicros(transfer.outBytes, t.egressMicrosPerGb, t.transferGbBytes), basis: `${transfer.outBytes} B out` },
  ];
  return { state: 'resolved', currency: t.currency, lines, total: { currency: t.currency, micros: toNumber(lines.reduce((n, l) => n + big(l.micros), 0n)) } };
}

export interface JobReserve { jobId: string; transfer: Transfer }

/**
 * Admission against an approved cap. The node's compute and disk through the
 * shutdown deadline are committed when it starts; each admitted job then
 * reserves its worst-case transfer. A job is refused when the remainder cannot
 * cover its reserve, or when the tariff is unresolved.
 */
export class CostGuard {
  private committed = 0;
  private baseMicros: number | null = null;
  private readonly transferByJob = new Map<string, Transfer>();
  readonly admitted: string[] = [];
  readonly refused: { jobId: string; reason: string }[] = [];
  private readonly cap: Money;
  private readonly offer: Offer;
  private readonly window: Window;
  constructor(cap: Money, offer: Offer, window: Window) {
    this.cap = { ...cap };
    this.offer = structuredClone(offer);
    this.window = { ...window };
  }

  /** Commits the node's base bound. False (and nothing committed) if it alone exceeds the cap. */
  start(): { ok: true; committed: Money } | { ok: false; reason: string } {
    if (this.baseMicros !== null) return { ok: true, committed: { currency: this.cap.currency, micros: this.baseMicros } };
    if (!Number.isSafeInteger(this.cap.micros) || this.cap.micros < 0) return { ok: false, reason: 'invalid cap' };
    const base = estimateBound(this.offer, this.window, { inBytes: 0, outBytes: 0 });
    if (base.state === 'unresolved') return { ok: false, reason: `budget unresolved: ${base.missing.join(', ')}` };
    if (base.currency !== this.cap.currency) return { ok: false, reason: `cap is in ${this.cap.currency}, tariff in ${base.currency}` };
    if (base.total.micros > this.cap.micros) return { ok: false, reason: `bound ${base.total.micros} exceeds cap ${this.cap.micros} ${this.cap.currency} micros` };
    this.committed = this.baseMicros = base.total.micros;
    return { ok: true, committed: base.total };
  }
  remaining(): Money { return { currency: this.cap.currency, micros: this.cap.micros - this.committed }; }
  admit(job: JobReserve): boolean {
    if (this.baseMicros === null) {
      this.refused.push({ jobId: job.jobId, reason: 'budget unresolved or node not started' });
      return false;
    }
    const previous = this.transferByJob.get(job.jobId);
    if (previous) {
      if (previous.inBytes === job.transfer.inBytes && previous.outBytes === job.transfer.outBytes) return true;
      this.refused.push({ jobId: job.jobId, reason: 'job reservation has different transfer bounds' });
      return false;
    }
    const reserve = estimateBound(this.offer, this.window, job.transfer);
    if (reserve.state === 'unresolved') {
      this.refused.push({ jobId: job.jobId, reason: 'budget unresolved or transfer bounds invalid' });
      return false;
    }
    const need = reserve.total.micros - this.baseMicros;
    if (need > this.cap.micros - this.committed) {
      this.refused.push({ jobId: job.jobId, reason: `needs ${need}, ${this.cap.micros - this.committed} ${this.cap.currency} micros remain` });
      return false;
    }
    this.committed += need;
    this.transferByJob.set(job.jobId, { ...job.transfer });
    this.admitted.push(job.jobId);
    return true;
  }
}

/** #361 attribution keys. Amount null: known to exist, not yet known. */
export interface CostEntry {
  environment: string;
  workload: string;
  nodeId: string;
  attemptId: string | null;
  kind: 'boot' | 'render' | 'warm' | 'idle' | 'retry' | 'storage' | 'transfer' | 'teardown';
  seconds: number | null;
  amount: Money | { currency: string; micros: null; reason: string };
  window: { from: string; to: string };
  rateSource: string;
}

export class InfraLedger {
  readonly entries: CostEntry[] = [];
  add(entry: CostEntry) { this.entries.push(entry); return this; }
  totals(filter: (e: CostEntry) => boolean = () => true) {
    const rows = this.entries.filter(filter), unknown = rows.filter(e => e.amount.micros === null);
    const currencies = new Set(rows.map(e => e.amount.currency));
    if (currencies.size > 1) throw new Error('Mixed currencies in one total');
    return { currency: [...currencies][0] ?? null, knownMicros: rows.reduce((n, e) => n + (e.amount.micros ?? 0), 0), unknown: unknown.length, complete: unknown.length === 0 };
  }
  /**
   * Unit cost = attributable total / accepted deliverables (#361), idle and
   * failed attempts included. Undefined at zero accepted; unresolved while any
   * amount is unknown. Rounded up to a whole micro-unit.
   */
  costPerAccepted(accepted: number, filter?: (e: CostEntry) => boolean) {
    const t = this.totals(filter);
    if (accepted === 0) return { state: 'undefined' as const, reason: 'no accepted deliverables' };
    if (!t.complete) return { state: 'unresolved' as const, knownMicros: t.knownMicros, unknownEntries: t.unknown };
    return { state: 'resolved' as const, currency: t.currency, totalMicros: t.knownMicros, accepted, perAcceptedMicros: toNumber(ceilDiv(big(t.knownMicros), big(accepted))) };
  }
}

/**
 * Local stand-in for the customer settlement adapter (S06 owns the ledger).
 * It settles a job at most once, from the accepted final result only, and
 * never reads the infrastructure ledger.
 */
export class LocalCustomerSettlement {
  readonly settled = new Map<string, { attemptId: string; price: Money }>();
  readonly ignored: { jobId: string; attemptId: string; reason: string }[] = [];
  settle(final: FinalResult, price: Money) {
    if (final.status !== 'succeeded') { this.ignored.push({ jobId: final.jobId, attemptId: final.attemptId, reason: final.status }); return false; }
    if (this.settled.has(final.jobId)) { this.ignored.push({ jobId: final.jobId, attemptId: final.attemptId, reason: 'already settled' }); return false; }
    this.settled.set(final.jobId, { attemptId: final.attemptId, price });
    return true;
  }
}
