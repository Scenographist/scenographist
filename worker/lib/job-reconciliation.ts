import { HOSTED_OFF_RUNNING } from "../services/executionPolicy";

export const PROVIDER_OUTCOME_UNKNOWN = "provider-outcome-unknown";

export const SUBMISSION_INTERRUPTED = "Submission interrupted; inspect the provider before retrying";
export const PROCESSING_INTERRUPTED = "Processing interrupted; inspect the provider before retrying";
/** The provider had accepted the job, and these stopped it before a final answer (#159). */
export const PROCESSING_TIMED_OUT = "Generation timed out; inspect the provider before retrying";
export const ACCEPTED_NOT_CONFIGURED = "This provider is no longer configured; inspect it before retrying";
export const ACCEPTED_NOT_CLEARED = "Provider clearance or the recorded price changed while this job was running; inspect the provider before retrying";
export const SUBMISSION_UNKNOWN = "Submission outcome is unknown; inspect the provider before retrying.";

const historicalErrors = new Set([
  SUBMISSION_INTERRUPTED,
  PROCESSING_INTERRUPTED,
  SUBMISSION_UNKNOWN,
  HOSTED_OFF_RUNNING,
  "Generation timed out",
  "Generation is not configured for this provider",
  "Provider clearance or recorded price is unavailable",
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
