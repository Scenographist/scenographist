import { z } from "zod";
import { add, div, fromInteger, mul, parseDecimal, sum, toExactString, type Exact } from "./exact";

export const workloadMetrics = [
  "browserFrameMs", "browserPeakMemoryMiB", "workerCpuMs", "elapsedMs", "subrequests",
  "d1Rows", "d1LatencyMs", "r2Bytes", "r2Operations", "queueAgeMs", "retries", "coordinatorBacklog", "egressBytes",
] as const;

const workloadMetric = z.enum(workloadMetrics);
const optionalQuantity = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
const workloadMeter = z.enum(["worker-cpu-ms", "worker-subrequest", "d1-row", "r2-byte-day", "r2-operation", "egress-byte",
  "repair-minute", "support-minute", "refund-cent"]);
const decimal = z.string().regex(/^\d{1,12}(?:\.\d{1,12})?$/);
const id = z.string().regex(/^[a-zA-Z0-9_.-]{1,120}$/);
const rateSchema = z.object({ unit: workloadMeter, usdPerUnit: decimal, source: id }).strict();
export const projectWorkloadSchema = z.object({
  environment: z.enum(["synthetic", "local", "staging", "production"]),
  fixture: id, projectRevision: z.number().int().min(0), objects: z.number().int().min(0),
  sampledOn: z.iso.date(), authority: z.enum(["synthetic", "observed"]),
  metrics: z.partialRecord(workloadMetric, z.number().finite().min(0).nullable()),
  tariff: z.object({ version: id, datedOn: z.iso.date(), kind: z.enum(["fixture", "dated-tariff"]),
    rates: z.array(rateSchema).max(50) }).strict(),
  attempts: z.array(z.object({
    id, scenario: z.enum(["normal", "burst", "backlog", "interrupted"]),
    outcome: z.enum(["accepted", "failed", "interrupted", "rejected"]),
    usage: z.array(z.object({ unit: workloadMeter, quantity: optionalQuantity }).strict()).max(50),
  }).strict().superRefine((item, ctx) => {
    if (new Set(item.usage.map(row => row.unit)).size !== item.usage.length)
      ctx.addIssue({ code: "custom", message: "Aggregate each meter once per attempt" });
  })).min(1).max(1000),
}).strict().superRefine((record, ctx) => {
  if (record.tariff.datedOn > record.sampledOn || new Set(record.tariff.rates.map(rate => rate.unit)).size !== record.tariff.rates.length
    || new Set(record.attempts.map(attempt => attempt.id)).size !== record.attempts.length)
    ctx.addIssue({ code: "custom", message: "Require dated terms, unique tariff units and distinct attempts" });
  if (record.environment === "synthetic" && record.authority !== "synthetic")
    ctx.addIssue({ code: "custom", message: "Synthetic activity cannot be recorded as observed" });
});
export type ProjectWorkload = z.infer<typeof projectWorkloadSchema>;

export function projectWorkloadCost(raw: ProjectWorkload) {
  const source = projectWorkloadSchema.parse(raw);
  const rates = new Map(source.tariff.rates.map(rate => [rate.unit, parseDecimal(rate.usdPerUnit)]));
  const known: Exact[] = [], refunded: Exact[] = [], failedCosts: Exact[] = [];
  const unpriced: { attempt: string; unit: string }[] = [];
  let accepted = 0, started = 0;
  for (const attempt of source.attempts) {
    if (attempt.outcome !== "rejected") started++;
    if (attempt.outcome === "accepted") accepted++;
    for (const unit of workloadMeter.options) {
      const quantity = attempt.usage.find(cell => cell.unit === unit)?.quantity;
      const rate = rates.get(unit);
      if (quantity === undefined || quantity === null || !rate) {
        unpriced.push({ attempt: attempt.id, unit });
        continue;
      }
      const amount = mul(fromInteger(quantity), rate);
      if (unit === "refund-cent") refunded.push(amount);
      else {
        known.push(amount);
        if (attempt.outcome !== "accepted") failedCosts.push(amount);
      }
    }
  }
  const operating = sum(known);
  const refunds = sum(refunded);
  const impact = add(operating, refunds);
  return {
    fixture: source.fixture, environment: source.environment, tariffVersion: source.tariff.version,
    tariffKind: source.tariff.kind, evidence: source.authority, requested: source.attempts.length, started, accepted,
    knownOperatingUsd: toExactString(operating), knownRefundsUsd: toExactString(refunds),
    knownUnsuccessfulUsd: toExactString(sum(failedCosts)), unpriced,
    cashImpactPerStartedUsd: unpriced.length || !started ? null : toExactString(div(impact, fromInteger(started))),
    cashImpactPerAcceptedUsd: unpriced.length || !accepted ? null : toExactString(div(impact, fromInteger(accepted))),
    unmeasured: workloadMetrics.filter(metric => source.metrics[metric] == null),
  };
}
