/**
 * What the owner has approved about credits (#1130, #1241, #1243, #1244).
 *
 * Null means nobody has decided. Code that needs a value and finds null does
 * nothing: no grant is made, nothing is sold. No value here is a suggestion.
 */

/** How long credits last: a number of days, or "period" for the paid month, or "never". */
export type CreditLifetime = { days: number } | "period" | "never";

/** One amount of credits for sale. An id is never reused for another price or amount. */
export interface CreditPack {
  id: string;
  credits: number;
  /** Before tax, in the currency's smallest unit. */
  amount: number;
  /** Three lower-case letters. */
  currency: string;
  /** The Stripe price that charges exactly this. */
  priceId: string;
  /** No longer sold. It stays here so that a payment already started still counts. */
  retired?: boolean;
}

export interface CreditPolicy {
  /** The most one admin can add to or take from an account at once, in credits. */
  adjustmentLimitCredits: number | null;
  /** How long the monthly credits of a plan last. How many it brings is `credits.monthly` in shared/plans.ts. */
  monthly: { lifetime: CreditLifetime } | null;
  topUps: {
    packs: CreditPack[];
    lifetime: Exclude<CreditLifetime, "period">;
    /** Top-ups one account can buy in 24 hours. */
    perDay: number;
    /** A top-up that would leave more available than this is refused. */
    maxBalanceCredits: number;
  } | null;
}

export const creditPolicy: CreditPolicy = {
  adjustmentLimitCredits: null,
  monthly: null,
  topUps: null,
};

const DAY = 86_400;

/** Unix seconds, or null for never. `period` needs the period's end; without one there is no answer. */
export function expiryOf(lifetime: CreditLifetime, from: number, periodEnd?: number | null): number | null | undefined {
  if (lifetime === "never") return null;
  if (lifetime === "period") return Number.isSafeInteger(periodEnd) && periodEnd! > 0 ? periodEnd! : undefined;
  return Number.isSafeInteger(lifetime.days) && lifetime.days > 0 ? from + lifetime.days * DAY : undefined;
}

export const wholeCredits = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 1_000_000;
