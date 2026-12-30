/** What GET /api/billing/credits and GET /api/billing/credits/history answer. Amounts are whole microcredits. */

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
