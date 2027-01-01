/**
 * Decisions about accounts that only the owner can make. Null means undecided,
 * and then the thing it governs is not offered.
 */
export const accountPolicy: {
  /** Days between a request to delete an account and the deletion (#1116). */
  deletionGraceDays: number | null;
} = { deletionGraceDays: null };

/** The period in days, or null when there is none or it cannot be used. */
export const deletionGrace = () => {
  const days = accountPolicy.deletionGraceDays;
  return days !== null && Number.isSafeInteger(days) && days >= 1 && days <= 90 ? days : null;
};
