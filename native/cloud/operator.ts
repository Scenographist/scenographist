/**
 * Operator evidence templates for the real #415 run. They start with every
 * observation pending; this repository never fills them with observed values.
 * The filled copy stays private (hardware terms, account and bill details).
 */
import type { TeardownReceipt } from './lifecycle';
import type { Money } from './offer';

export type Observed<T> = { state: 'pending' } | { state: 'unavailable'; reason: string } | { state: 'observed'; value: T; source: string; at: string };
const pending = <T>(): Observed<T> => ({ state: 'pending' });

export type BillState = 'not-yet-invoiced' | 'invoice-pending' | 'reconciled' | 'disputed';
const BILL_NEXT: Record<BillState, BillState[]> = {
  'not-yet-invoiced': ['invoice-pending'],
  'invoice-pending': ['reconciled', 'disputed'],
  disputed: ['reconciled'],
  reconciled: [],
};
export function billTransition(from: BillState, to: BillState): BillState {
  if (!BILL_NEXT[from].includes(to)) throw new Error(`Bill cannot move from ${from} to ${to}`);
  return to;
}

export function runTemplate(input: { approvedInputDigests: string[]; manifestDigest: string; planDigest: string }) {
  if (!input.approvedInputDigests.length || input.approvedInputDigests.some(d => !/^sha256:[0-9a-f]{64}$/.test(d))) throw new Error('Approved inputs must be sha256: digests');
  return {
    schema: 'scenographist.cloud-run/1' as const,
    private: true as const,
    inputs: input.approvedInputDigests.map(digest => ({ digest })),
    manifestDigest: input.manifestDigest,
    planDigest: input.planDigest,
    cold: {
      /** Monotonic milliseconds from the provision request (performance.now on the operator side, process.hrtime on the node). */
      milestones: { running: pending<number>(), agentStarted: pending<number>(), ready: pending<number>(), enrolled: pending<number>(), firstClaim: pending<number>() },
      preview: { renderMs: pending<number>(), transferMs: pending<number>(), outputDigest: pending<string>() },
      final: { renderMs: pending<number>(), transferMs: pending<number>(), outputDigest: pending<string>() },
    },
    warm: {
      /** Qualifies only on the same node and image, after the cold run completed, without a reboot. */
      qualifies: pending<boolean>(),
      preview: { renderMs: pending<number>(), outputDigest: pending<string>() },
      final: { renderMs: pending<number>(), outputDigest: pending<string>() },
    },
    device: { observedGpu: pending<string>(), observedDriver: pending<string>(), selectedBackend: pending<string>(), selectedDevice: pending<string>() },
    peakVramBytes: { state: 'unavailable', reason: 'no peak-memory API in the current probe: nvidia-smi reports memory.used samples only; record a sampled maximum with its interval or leave unavailable' } as Observed<number>,
    comparisonToCpu: pending<{ metric: string; value: number; tolerance: number; verdict: 'accepted' | 'rejected' }>(),
    bill: { state: 'not-yet-invoiced' as BillState, invoiced: pending<Money>(), reconciledAgainstBound: pending<boolean>() },
  };
}

export function teardownReceiptTemplate(teardownId: string): TeardownReceipt & { dated: string | null; billableAfterTeardown: Observed<string[]> } {
  return { teardownId, identityRevokedAt: null, instanceTerminatedAt: null, disksRemovedAt: null, attempts: 0, leftovers: [], status: 'failed', verifiedBy: 'pending-operator', dated: null, billableAfterTeardown: pending() };
}

/** Observations must say where they came from; a value with no source is rejected. */
export function observationProblems(record: unknown, at = '$'): string[] {
  if (!record || typeof record !== 'object') return [];
  const r = record as Record<string, unknown>;
  if (r.state === 'observed' && (typeof r.source !== 'string' || !r.source || typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at)))) return [`${at}: observed without source and time`];
  return Object.entries(r).flatMap(([k, v]) => observationProblems(v, `${at}.${k}`));
}

/** #415 follow-ups that only a real operator can close. */
export const OPERATOR_ONLY = [
  'owner approvals: account, region, dated offer, GPU/driver, inputs, max total cost, shutdown time',
  'apply the plan in the isolated account and schedule the provider-side stop',
  'observe cold-start milestones, device, driver and backend on the real node',
  'run the accelerated preview and final and compare with the CPU reference',
  'run a warm repeat within the cap, or record it outstanding',
  'interrupt a disposable fixture attempt on the real node',
  'verify termination, identity revocation, scratch removal and leftover billable resources in the provider console',
  'reconcile the dated bill and report cost per accepted still including idle',
] as const;
