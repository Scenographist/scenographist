export const PROVIDER_OUTCOME_UNKNOWN = "provider-outcome-unknown";

export const SUBMISSION_INTERRUPTED = "Submission interrupted; inspect the provider before retrying";
export const PROCESSING_INTERRUPTED = "Processing interrupted; inspect the provider before retrying";
export const SUBMISSION_UNKNOWN = "Submission outcome is unknown; inspect the provider before retrying.";

const historicalErrors = new Set([
  SUBMISSION_INTERRUPTED,
  PROCESSING_INTERRUPTED,
  SUBMISSION_UNKNOWN,
  "Layout submission outcome is unknown; inspect the host before retrying.",
]);

/** Older rows recorded the ambiguity only in the error text. Keep those rows
 * readable and apply the same retry rule without rewriting billing history. */
export function requiresReconciliation(row: {
  status: string;
  status_reason?: string | null;
  error: string | null;
}) {
  return (row.status === "failed" || row.status === "interrupted") &&
    (row.status_reason === PROVIDER_OUTCOME_UNKNOWN || (row.error !== null && historicalErrors.has(row.error)));
}
