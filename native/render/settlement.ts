/**
 * Shot publication and settlement ports (#392). Settlement (F7) and its
 * ledger are S06's; publication storage is S05's. Both are unpublished, so
 * these are local mocks with the behaviour H2 asks of the caller: one
 * publication per plan and one logical charge per quote, however many
 * times a reply is lost and the request repeated.
 */
import { canonicalJson } from './canonical';

export interface SettlementRequest { idempotencyKey: string; quoteId: string; shotId: string; planDigest: string; manifestDigest: string; frames: number; reviewSha256: string }
export interface SettlementReceipt { receiptId: string; quoteId: string; charges: 1 }
export class MockSettlement {
  readonly source = 'local mock: S06 F7 settlement unpublished' as const;
  private byKey = new Map<string, { body: string; receipt: SettlementReceipt }>();
  charges: SettlementRequest[] = [];
  lostReplies = 0;
  async settle(r: SettlementRequest): Promise<SettlementReceipt> {
    const body = canonicalJson(r), hit = this.byKey.get(r.idempotencyKey);
    if (hit) { if (hit.body !== body) throw new Error('Idempotency key reused with a different request'); return hit.receipt; }
    if (Array.from(this.byKey.values()).some(v => JSON.parse(v.body).quoteId === r.quoteId)) throw new Error(`Quote ${r.quoteId} is already settled`);
    const receipt: SettlementReceipt = { receiptId: `rcpt-${this.byKey.size + 1}`, quoteId: r.quoteId, charges: 1 };
    this.byKey.set(r.idempotencyKey, { body, receipt });
    this.charges.push(r);
    if (this.lostReplies > 0) { this.lostReplies--; throw Object.assign(new Error('Reply lost'), { transient: true }); }
    return receipt;
  }
}

export interface ShotPublication { publicationId: string; shotId: string; planDigest: string; manifestDigest: string }
export class LocalShotPublications {
  readonly source = 'local adapter: S05 publication storage unpublished' as const;
  private byPlan = new Map<string, ShotPublication>();
  publishes = 0;
  publish(p: Omit<ShotPublication, 'publicationId'>): ShotPublication {
    this.publishes++;
    const hit = this.byPlan.get(p.planDigest);
    if (hit) { if (hit.manifestDigest !== p.manifestDigest) throw new Error('Plan already published with a different sequence'); return hit; }
    const pub = { publicationId: `pub-${p.manifestDigest.slice(0, 16)}`, ...p };
    this.byPlan.set(p.planDigest, pub);
    return pub;
  }
  list() { return Array.from(this.byPlan.values()); }
}

/** Retries a request whose reply was lost, with the same body: the idempotency key makes it one charge. */
export async function settleOnce(s: MockSettlement, r: SettlementRequest, tries = 3): Promise<SettlementReceipt> {
  for (let i = 1; ; i++) {
    try { return await s.settle(r); }
    catch (e) { if (!(e as { transient?: boolean }).transient || i >= tries) throw e; }
  }
}
