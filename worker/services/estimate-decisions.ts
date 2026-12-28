import type { Env } from "../env";
import { approvalProblem, decide, estimateDecisionSchema, MAX_DECISIONS, type DecisionInput, type EstimateDecision } from "../../shared/estimate-decisions";
import type { EstimateVersion } from "../../shared/project-estimates";
import { ApiError } from "../lib/errors";
import { decisionPrefix } from "./project-estimate-files";

const keyOf = (user: string, project: string, estimate: string, number: number) =>
  `${decisionPrefix(user, project)}${estimate}/${String(number).padStart(4, "0")}`;

/** Oldest first. Decisions are only ever added. */
export async function listDecisions(env: Pick<Env, "BUCKET">, user: string, project: string, estimate: string): Promise<EstimateDecision[]> {
  const { objects } = await env.BUCKET.list({ prefix: `${decisionPrefix(user, project)}${estimate}/`, limit: MAX_DECISIONS });
  const read = await Promise.all(objects.map(async ({ key }) => (await env.BUCKET.get(key))?.json()));
  return read.flatMap(value => (value === undefined ? [] : [estimateDecisionSchema.parse(value)])).sort((a, b) => a.number - b.number);
}

export async function recordDecision(env: Pick<Env, "BUCKET">, user: string, project: string, version: EstimateVersion, previous: EstimateVersion | undefined, input: DecisionInput) {
  const at = new Date().toISOString();
  const problem = input.decision === "approved" ? approvalProblem(version.estimate, at.slice(0, 10)) : null;
  if (problem) throw new ApiError(409, problem);
  const stale = () => new ApiError(409, "Another decision was recorded first. Read it, then decide again.");
  if (input.number > 1 && !(await env.BUCKET.head(keyOf(user, project, version.id, input.number - 1)))) throw stale();
  const decision = decide(version, previous, input, at);
  // The number is the lock: of two requests with the same one, only the first is stored.
  const stored = await env.BUCKET.put(keyOf(user, project, version.id, input.number), JSON.stringify(decision), {
    onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" },
  });
  if (!stored) throw stale();
  return decision;
}
