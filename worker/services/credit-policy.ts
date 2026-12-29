/**
 * What the owner has approved about credits (#1130, #1241, #1243, #1244).
 *
 * Null means nobody has decided. Code that needs a value and finds null does
 * nothing: no grant is made, nothing is sold. No value here is a suggestion.
 */
export interface CreditPolicy {
  /** The most one admin can add to or take from an account at once, in credits. */
  adjustmentLimitCredits: number | null;
}

export const creditPolicy: CreditPolicy = {
  adjustmentLimitCredits: null,
};
