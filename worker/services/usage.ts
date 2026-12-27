/**
 * Measured use, and what it costs (#1193, #1194).
 *
 * A reading is stored once per attempt and unit. The callers are a node's
 * signed result and the Worker's own model calls; no route takes a quantity
 * from a signed-in person. A metered job is charged from its readings at the
 * price version it was reserved at, up to the reserved amount. While a reading
 * is missing the credits stay reserved: a missing meter is never read as zero.
 */
import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { priceUsage, tariffByVersion, usagePair, type UsageLimits, type UsageLine } from "../../shared/pricing/tariff";
import type { UsageReport } from "../../shared/usage";
import { settleWorkspaceCredits, type SettlementStatus } from "./workspace-credits";

export interface UsageSource {
  userId: string;
  jobId: string;
  attemptId: string;
  outcome: "completed" | "failed" | "cancelled";
  reportedBy: "worker" | `node:${string}`;
}

/** Stores one attempt's readings. The same report again changes nothing; different numbers are refused. */
export async function recordUsage(db: D1Database, source: UsageSource, report: UsageReport) {
  const key = [source.userId, source.jobId, source.attemptId];
  const [, stored] = await db.batch<{ unit: string; quantity: number; model: string; model_version: string; outcome: string }>([
    // All of a report or none of it: an attempt that already has readings takes no more.
    db.prepare(
      `INSERT INTO usage_events (user_id, job_id, attempt_id, unit, quantity, model, model_version, outcome, reported_by, started_ms, ended_ms)
       SELECT ?1, ?2, ?3, json_extract(value, '$.unit'), json_extract(value, '$.quantity'), ?4, ?5, ?6, ?7, ?8, ?9 FROM json_each(?10)
        WHERE NOT EXISTS (SELECT 1 FROM usage_events WHERE user_id = ?1 AND job_id = ?2 AND attempt_id = ?3)`,
    ).bind(...key, report.model, report.modelVersion, source.outcome, source.reportedBy, report.startedMs, report.endedMs, JSON.stringify(report.meters)),
    db.prepare("SELECT unit, quantity, model, model_version, outcome FROM usage_events WHERE user_id = ? AND job_id = ? AND attempt_id = ?").bind(...key),
  ]);
  const same = stored.results.length === report.meters.length && stored.results.every((row) =>
    row.model === report.model && row.model_version === report.modelVersion && row.outcome === source.outcome
    && report.meters.some((m) => m.unit === row.unit && m.quantity === row.quantity));
  if (!same) throw new ApiError(409, "Usage for this attempt was already reported with other values");
}

/**
 * `held` keeps the credits reserved and says why; an operator sees it under held
 * credits. `fixed` is a job with a fixed price, which its own ending settles.
 */
export type UsageSettlement =
  | { status: SettlementStatus; charged: number }
  | { status: "held"; reason: "usage_missing" | "usage_unpriced" | "usage_out_of_scope" | "usage_over_limit" }
  | { status: "fixed" | "missing" };

/** Settles a metered job that has ended. Call it only once no attempt can still finish. */
export async function settleUsage(db: D1Database, userId: string, jobId: string, ended: UsageSource["outcome"]): Promise<UsageSettlement> {
  const [reserved, events] = await Promise.all([
    db.prepare("SELECT cap_microcredits AS cap, rate_version, usage_scope FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?")
      .bind(userId, jobId).first<{ cap: number; rate_version: string | null; usage_scope: string | null }>(),
    db.prepare("SELECT attempt_id, model, unit, quantity, outcome FROM usage_events WHERE user_id = ? AND job_id = ? ORDER BY attempt_id, unit")
      .bind(userId, jobId).all<UsageLine & { attempt_id: string; outcome: UsageSource["outcome"] }>(),
  ]);
  if (!reserved) return { status: "missing" };
  if (reserved.usage_scope === null || reserved.rate_version === null) return { status: "fixed" };
  const tariff = tariffByVersion(reserved.rate_version);
  if (!tariff) return { status: "held", reason: "usage_unpriced" };

  const limits: UsageLimits = JSON.parse(reserved.usage_scope);
  const used = events.results;
  if (used.some((line) => !Object.hasOwn(limits, usagePair(line)))) return { status: "held", reason: "usage_out_of_scope" };
  // A signature shows which node answered, not that it counted well. A person looks at an amount the job cannot have used.
  if (used.some((line) => line.quantity > limits[usagePair(line)])) return { status: "held", reason: "usage_over_limit" };
  const done = used.filter((line) => line.outcome === "completed");
  // A finished job needs exactly one accepted attempt, with every priced unit measured.
  if (ended === "completed" && (new Set(done.map((l) => l.attempt_id)).size !== 1 || done.length !== Object.keys(limits).length))
    return { status: "held", reason: "usage_missing" };
  const customerPaysFailures = tariff.failedAttempts === "customer";
  if (ended === "failed" && !used.length && customerPaysFailures) return { status: "held", reason: "usage_missing" };

  const charge = priceUsage(tariff, used.filter((l) => l.outcome === "completed" || (customerPaysFailures && l.outcome === "failed")));
  const total = priceUsage(tariff, used);
  if (charge === null || total === null) return { status: "held", reason: "usage_unpriced" };
  const charged = Math.min(charge, reserved.cap);
  // Work nobody is charged for still counts towards the spending ceiling. Unmeasured failed work counts in full.
  const incurred = ended === "failed" && !used.length ? reserved.cap : total;
  return { status: await settleWorkspaceCredits(db, userId, jobId, `${jobId}:end`, charged, incurred), charged };
}
