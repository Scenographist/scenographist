/**
 * Checks a provider's bill against our own record of one rental (#415), without
 * trusting either: which machines and disks existed, for how long, and what
 * that can cost at most at the approved rates. It reads two files and calls nobody.
 *
 * "agrees" needs a final bill with a line for every machine. A bill that is
 * lower than our bound agrees; one that is higher, or that names anything we do
 * not know, never does.
 */
import { estimateBound, type Transfer } from './budget';
import type { Money, Offer } from './offer';

export interface RentalRecord {
  offer: Offer;
  cap: Money;
  /** Just before the first create request, and when an independent inventory was first empty again. */
  startedAt: string; emptyAt: string;
  /** Everything the independent inventory ever listed under this run's tag. */
  resources: { id: string; kind: string }[];
  transfer: Transfer;
}
export interface BillLine { id: string; resourceId: string | null; item: 'compute' | 'disk' | 'ingress' | 'egress' | 'other'; startAt: string; endAt: string; charge: Money }
export interface Bill { final: boolean; lines: BillLine[] }
export interface SpendingReport { state: 'agrees' | 'differs' | 'waiting'; billedMicros: number; boundMicros: number | null; capMicros: number; currency: string; findings: string[]; waitingFor: string[] }

export function reconcileSpending(own: RentalRecord, bill: Bill): SpendingReport {
  const findings: string[] = [], waitingFor: string[] = [], start = Date.parse(own.startedAt), end = Date.parse(own.emptyAt), known = new Map(own.resources.map(r => [r.id, r.kind]));
  const bound = estimateBound(own.offer, { startAt: own.startedAt, shutdownAt: own.emptyAt }, own.transfer), currency = own.cap.currency;
  if (bound.state === 'unresolved') findings.push(...bound.missing.map(m => `our own bound is unknown: ${m}`));
  else if (bound.currency !== currency) findings.push(`the rates are in ${bound.currency}, the approved total in ${currency}`);
  const slack = (own.offer.billing.granularitySeconds ?? 0) * 1000, seen = new Set<string>(), sums = new Map<string, number>();
  let billed = 0;
  for (const line of bill.lines) {
    if (seen.has(line.id)) findings.push(`${line.id}: billed twice`);
    seen.add(line.id);
    if (!Number.isSafeInteger(line.charge.micros) || line.charge.micros < 0) { findings.push(`${line.id}: the amount is not valid`); continue; }
    if (line.charge.currency !== currency) { findings.push(`${line.id}: in ${line.charge.currency}, not ${currency}`); continue; }
    billed += line.charge.micros;
    sums.set(line.item, (sums.get(line.item) ?? 0) + line.charge.micros);
    if (line.item === 'other') findings.push(`${line.id}: a kind of charge that was not approved`);
    if (line.resourceId === null ? line.item === 'compute' || line.item === 'disk' : !known.has(line.resourceId)) findings.push(`${line.id}: for a resource we do not know`);
    const from = Date.parse(line.startAt), to = Date.parse(line.endAt);
    if (!(to >= from)) findings.push(`${line.id}: the times are not valid`);
    else if (from < start - slack || to > end + slack) findings.push(`${line.id}: outside the time the rental existed`);
  }
  if (bound.state === 'resolved') for (const { item, micros } of bound.lines) if ((sums.get(item) ?? 0) > micros) findings.push(`${item}: ${sums.get(item)} billed, at most ${micros} expected`);
  if (billed > own.cap.micros) findings.push(`the bill is over the approved total`);
  if (!bill.final) waitingFor.push('the final bill');
  for (const [id, kind] of known) if (kind === 'instance' && !bill.lines.some(l => l.resourceId === id && l.item === 'compute')) waitingFor.push(`a charge for ${id}`);
  if (!known.size) findings.push('our own record names no resource');
  return { state: findings.length ? 'differs' : waitingFor.length ? 'waiting' : 'agrees', billedMicros: billed, boundMicros: bound.state === 'resolved' ? bound.total.micros : null, capMicros: own.cap.micros, currency, findings, waitingFor };
}

export interface CleanUp { deleted: string[]; leftovers: { id: string; kind: string }[] | 'unknown' }
/**
 * Deletes everything under one tag from nothing but the tag, for when the run
 * that created it is gone. The inventory has its own credential. What it still
 * lists at the end is named, never assumed gone.
 */
export async function emptyTag(farmTag: string, site: { inventory(tag: string): Promise<{ id: string; kind: string }[]>; destroy(instanceId: string): boolean | Promise<boolean>; wait(ms: number): Promise<void> }, tries = 10): Promise<CleanUp> {
  if (!/^[a-z0-9-]{1,64}$/.test(farmTag)) throw new Error('An explicit tag is required');
  const machines = new Set<string>(), gone = new Set<string>();
  const look = async (): Promise<CleanUp['leftovers']> => {
    try { const list = (await site.inventory(farmTag)).map(({ id, kind }) => ({ id, kind })); for (const r of list) if (r.kind === 'instance') machines.add(r.id); return list; } catch { return 'unknown'; }
  };
  let left = await look();
  for (let i = 0; i < tries && (left === 'unknown' || left.length); i++) {
    for (const id of machines) if (!gone.has(id)) try { if (await site.destroy(id)) gone.add(id); } catch { /* asked again below */ }
    await site.wait(30_000);
    left = await look();
  }
  return { deleted: [...gone], leftovers: left };
}
