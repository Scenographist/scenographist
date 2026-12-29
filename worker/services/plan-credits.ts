/**
 * Credits for a plan of several steps (#1215). Each step holds its own amount
 * under its own id, so one step can fail and free only its own credits.
 *
 * All calls may be repeated with the same values. A step whose provider
 * outcome is unknown must be neither settled nor released: it stays reserved
 * until an admin resolves it.
 */
import type { Env } from "../env";
import { ApiError, capabilityRefused } from "../lib/errors";
import { accountCeiling } from "./entitlements";
import { approvedCeiling, PRICE_LIST_VERSION, studioJobs } from "./pricing";
import { cannotPay, isCannotPay, reserveWorkspaceCredits, settleWorkspaceCredits, workspaceCreditBalance } from "./workspace-credits";

const MICRO = 1_000_000;
const CAPABILITY = "generation.plan";

export interface PlanStep {
  planId: string;
  stepId: string;
  /** A retry is a new attempt, with a reservation of its own. */
  attempt: number;
}
export interface PlanStepQuote extends PlanStep {
  /** Whole credits: the most this step can cost. */
  credits: number;
  planDigest: string;
  projectId: string;
}

const PART = /^[A-Za-z0-9_-]{1,100}$/;
export function planStepJob({ planId, stepId, attempt }: PlanStep) {
  if (!PART.test(planId) || !PART.test(stepId) || !Number.isSafeInteger(attempt) || attempt < 1) throw new RangeError("Invalid plan step");
  return `plan:${planId}:${stepId}:${attempt}`;
}

/** Refuses with one of the fixed codes in `details.reason`. Reserves every step, or none. */
export async function reservePlanSteps(env: Env, userId: string, steps: PlanStepQuote[]): Promise<void> {
  const ids = steps.map(planStepJob);
  if (!steps.length || new Set(ids).size !== ids.length || steps.some((s) => !Number.isSafeInteger(s.credits) || s.credits <= 0)) throw new RangeError("Invalid plan steps");
  const ceiling = approvedCeiling();
  const missing = !studioJobs.approved ? "price_missing" : !ceiling ? "ceiling_missing" : null;
  if (missing || !ceiling)
    throw capabilityRefused(`This has no approved ${missing === "price_missing" ? "price" : "spend limit"} yet. Nothing was sent or charged.`, CAPABILITY, missing!);
  const credits = steps.reduce((sum, s) => sum + s.credits, 0);
  const limit = {
    accountMicrocredits: await accountCeiling(env, userId, ceiling.accountCredits) * MICRO,
    totalMicrocredits: ceiling.totalCredits * MICRO,
    since: Math.floor(Date.now() / 1000) - ceiling.days * 86_400,
  };
  const known = new Set((await env.DB.prepare("SELECT job_id AS id FROM workspace_credit_reservations WHERE user_id = ? AND job_id IN (SELECT value FROM json_each(?))")
    .bind(userId, JSON.stringify(ids)).all<{ id: string }>()).results.map((row) => row.id));
  // The first new step is refused when all new steps do not fit, so a refusal uses up no step id.
  let left = steps.reduce((sum, s, i) => sum + (known.has(ids[i]) ? 0 : s.credits), 0);
  const fresh: string[] = [];
  let done = false;
  try {
    for (const [i, step] of steps.entries()) {
      const status = await reserveWorkspaceCredits(env.DB, userId, ids[i], {
        id: `${CAPABILITY}:${step.stepId}`,
        version: `${step.credits}:${step.planDigest}`,
        capMicrocredits: step.credits * MICRO,
        rateVersion: PRICE_LIST_VERSION,
        projectId: step.projectId,
      }, limit, Math.max(left, step.credits) * MICRO);
      if (!known.has(ids[i])) left -= step.credits;
      if (status === "reserved") fresh.push(ids[i]);
      else if (status === "ceiling") throw new ApiError(429, "The spending limit for this period is reached. Nothing was sent or charged.", { reason: "spend_ceiling", credits });
      else if (isCannotPay(status)) throw new ApiError(402, `${cannotPay(status)} Nothing was sent or charged.`, { reason: status, credits });
      else if (status === "conflict") throw new ApiError(409, "This plan step was already reserved with other values.", { reason: "operation_reused", credits });
      else if (status === "finalized") throw new ApiError(409, "This plan step has already ended. Start a new attempt.", { reason: "already_finished", credits });
    }
    done = true;
  } finally {
    // Only what this call reserved: another request may already be running the rest.
    if (!done) for (const id of fresh) {
      await settleWorkspaceCredits(env.DB, userId, id, `${id}:end`, 0).catch(() => console.error(`Credits of plan step ${id} are still reserved`));
    }
  }
}

async function end(env: Env, userId: string, step: PlanStep, credits: number, ran = false) {
  const id = planStepJob(step);
  const cap = await env.DB.prepare("SELECT cap_microcredits AS cap FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?").bind(userId, id).first<number>("cap");
  if (cap === null) throw new ApiError(404, "This plan step holds no credits", { reason: "not_reserved" });
  if (!Number.isSafeInteger(credits) || credits < 0 || credits * MICRO > cap) throw new RangeError("A step cannot cost more than it reserved");
  if (await settleWorkspaceCredits(env.DB, userId, id, `${id}:end`, credits * MICRO, ran ? cap : undefined) === "conflict")
    throw new ApiError(409, "This plan step already ended with another amount.", { reason: "already_finished" });
  return workspaceCreditBalance(env.DB, userId);
}

/** The step finished: charge `credits`, from 0 up to the reserved amount, and free the rest. */
export const settlePlanStep = (env: Env, userId: string, step: PlanStep, credits: number) => end(env, userId, step, credits);
/** The step ran and gave no result. Nothing is charged; what it cost counts towards the spending limit. */
export const failPlanStep = (env: Env, userId: string, step: PlanStep) => end(env, userId, step, 0, true);
/** The step provably never ran. */
export const releasePlanStep = (env: Env, userId: string, step: PlanStep) => end(env, userId, step, 0);
