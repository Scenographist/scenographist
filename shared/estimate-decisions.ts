/** What the owner decided on one saved estimate version (#572). A record for planning: it orders and pays for nothing. */
import { z } from "zod";
import { estimateSummary, type EstimateVersion, type ProjectEstimate } from "./project-estimates";

export const MAX_DECISIONS = 100;
const amount = z.string().regex(/^-?\d+\.\d{2}$/).nullable();
export const decisionInputSchema = z.object({
  /** One more than the last decision the owner saw, so two open tabs cannot both decide. */
  number: z.number().int().min(1).max(MAX_DECISIONS),
  decision: z.enum(["approved", "returned"]),
  note: z.string().trim().max(500),
}).strict().refine(value => value.decision === "approved" || value.note.length > 0, { path: ["note"], message: "Say what has to change" });
export type DecisionInput = z.infer<typeof decisionInputSchema>;
export const estimateDecisionSchema = z.object({
  version: z.literal(1), number: z.number().int().min(1), estimateId: z.string(), decision: z.enum(["approved", "returned"]), note: z.string(),
  decidedAt: z.string(), previousId: z.string().nullable(), currency: z.string(), total: amount, delta: amount,
}).strict();
export type EstimateDecision = z.infer<typeof estimateDecisionSchema>;

/** Why a version cannot be approved on this day, or null. A quote that has run out since it was saved counts. */
export function approvalProblem(estimate: ProjectEstimate, today: string): string | null {
  const asOf = estimate.asOf > today ? estimate.asOf : today;
  const open = estimateSummary({ ...estimate, asOf }).rows.flatMap((row, i) => (row.status === "priced" ? [] : [`${estimate.lines[i].label} (${row.status})`]));
  if (!open.length) return null;
  return `${open.length} ${open.length === 1 ? "line has" : "lines have"} no current price: ${open.slice(0, 3).join(", ")}${open.length > 3 ? ` and ${open.length - 3} more` : ""}.`;
}

export function decide(version: EstimateVersion, previous: EstimateVersion | undefined, input: DecisionInput, at: string): EstimateDecision {
  const { total, delta } = estimateSummary(version.estimate, previous?.estimate);
  return { version: 1, ...input, estimateId: version.id, decidedAt: at, previousId: version.estimate.previousId, currency: version.estimate.currency, total, delta };
}
