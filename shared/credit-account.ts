/** What the routes under /api/billing/credits answer. Amounts are whole microcredits, except a pack's: whole credits. */

/** The balance answer names at most this many amounts, in the order they are used. */
export const CREDIT_LOTS_LISTED = 100;

/** One amount received, and what is left of it. */
export interface CreditLot {
  origin: string;
  remaining: number;
  /** Null never expires. */
  expiresAt: string | null;
}

export interface FundedCredits {
  status: "funded";
  unit: "microcredits";
  available: number;
  reserved: number;
  spent: number;
  /** Already spent when their payment was taken back. A server from before the ledger does not send these three. */
  debt?: number;
  /** A payment is disputed. */
  frozen?: boolean;
  /** Everything left, reserved credits too. */
  lots?: CreditLot[];
  /** Requests whose outcome is unknown. Their credits stay reserved. */
  held?: { count: number };
}

export type CreditAccount = FundedCredits | { status: "unfunded"; unit: "microcredits"; available: null; reserved: null; spent: null };

export interface CreditChange {
  id: number;
  kind: string;
  /** Positive adds, negative takes. */
  microcredits: number;
  at: string;
  jobId: string | null;
  expiresAt: string | null;
}

export interface CreditHistoryPage {
  unit: "microcredits";
  /** Newest first. */
  items: CreditChange[];
  /** Asks for the page after this one. Null when nothing is older. */
  nextBefore: number | null;
}

/** GET /api/billing/credits/top-ups. An empty list means credits are not for sale. */
export interface CreditOffers {
  offered: boolean;
  reason: string;
  /** `amount` is in the currency's smallest unit. */
  packs: { id: string; credits: number; amount: number; currency: string }[];
  /** Null never expires. */
  expiresAfterDays: number | null;
}

/**
 * GET /api/billing/credits/purchases/:sessionId.
 * `added`: the ledger holds the credits. `confirming`: finished on Stripe's page, and the
 * credits are not recorded yet; `paid` says whether Stripe has the money. `failed`: a delayed payment did not go through.
 * `not_paid`: Stripe's page was never finished.
 */
export type TopUpPurchase = { state: "added"; microcredits: number } | { state: "confirming"; paid: boolean } | { state: "failed" | "not_paid" };
