/**
 * Measured use, tariffs and plan steps (#1192, #1193, #1194, #1215). The tariff
 * is made up for these tests; none is approved in the product.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentTariff, priceUsage, scopeOf, tariffs, type Tariff } from "../../shared/pricing/tariff";
import { usageReportSchema, type UsageReport } from "../../shared/usage";
import { reservePlanSteps, releasePlanStep, settlePlanStep, type PlanStepQuote } from "../services/plan-credits";
import { PRICE_LIST_VERSION, spendCeiling, studioJobs } from "../services/pricing";
import { recordUsage, settleUsage, type UsageSource } from "../services/usage";
import { reserveWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";
import { fundWallet, registerUser, request, resetDatabase, type TestUser } from "./helpers";

const M = 1_000_000, MODEL = "still-fixture";
const tariff = (version: string, credits = "0.5", patch: Partial<Tariff> = {}): Tariff => ({
  version, effectiveFrom: "2026-01-01T00:00:00.000Z", approval: { by: "test", on: "2026-01-01", record: "fixture" }, failedAttempts: "operator",
  rows: [{ model: MODEL, unit: "gpu-millisecond", per: 1000, credits }, { model: MODEL, unit: "output-token", per: 1000, credits: "1" }], ...patch,
});
const report = (ms: number, unit: "gpu-millisecond" | "output-token" = "gpu-millisecond", model = MODEL): UsageReport =>
  ({ model, modelVersion: "1", startedMs: 0, endedMs: ms, meters: [{ unit, quantity: ms }] });
let user: TestUser;
const balance = () => workspaceCreditBalance(env.DB, user.id);
const reserve = (jobId: string, credits: number, rateVersion = "t1", usageScope = scopeOf([{ model: MODEL, unit: "gpu-millisecond" }])) =>
  reserveWorkspaceCredits(env.DB, user.id, jobId, { id: "quote", version: "v", capMicrocredits: credits * M, rateVersion, usageScope });
const used = (jobId: string, attemptId: string, usage: UsageReport, outcome: UsageSource["outcome"] = "completed") =>
  recordUsage(env.DB, { userId: user.id, jobId, attemptId, outcome, reportedBy: "node:n1" }, usage);
const settle = (jobId: string, ended: UsageSource["outcome"] = "completed") => settleUsage(env.DB, user.id, jobId, ended);

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("usage@example.test");
  await fundWallet(user.id, 100 * M);
  tariffs.push(tariff("t1"));
});
afterEach(() => { tariffs.length = 0; studioJobs.approved = false; spendCeiling.approved = null; });

describe("tariff", () => {
  it("is empty in the product, and an unapproved one is never current", () => {
    tariffs.length = 0;
    expect(currentTariff()).toBeNull();
    tariffs.push(tariff("draft", "1", { approval: null }), tariff("later", "1", { effectiveFrom: "2999-01-01T00:00:00.000Z" }));
    expect(currentTariff()).toBeNull();
    tariffs.push(tariff("old"), tariff("new", "2", { effectiveFrom: "2026-02-01T00:00:00.000Z" }));
    expect(currentTariff()?.version).toBe("new");
  });

  it("prices exactly, rounds up once, and gives no price to an unknown unit", () => {
    const t = tariff("x", "0.1");
    expect(priceUsage(t, [1, 1, 1].map(() => ({ model: MODEL, unit: "gpu-millisecond", quantity: 1000 })))).toBe(300_000);
    expect(priceUsage(tariff("x", "0.0001"), [1, 1].map(() => ({ model: MODEL, unit: "gpu-millisecond", quantity: 5 })))).toBe(1);
    expect(priceUsage(t, [{ model: MODEL, unit: "output-millisecond", quantity: 1 }])).toBeNull();
    expect(priceUsage(t, [{ model: "other", unit: "gpu-millisecond", quantity: 1 }])).toBeNull();
  });

  it("is served to anyone, from the list the Worker charges by", async () => {
    tariffs.length = 0;
    const body = await (await request("/api/pricing")).json() as { fixed: { version: string; approved: boolean; prices: unknown[] }; metered: unknown };
    expect(body).toMatchObject({ unit: "credits", fixed: { version: PRICE_LIST_VERSION, approved: false }, metered: null });
    expect(body.fixed.prices.length).toBeGreaterThan(0);
  });
});

describe("usage", () => {
  it("stores one report once and refuses other numbers for the same attempt", async () => {
    await Promise.all([1, 2, 3].map(() => used("job", "a1", report(1000))));
    expect(await env.DB.prepare("SELECT count(*) AS n FROM usage_events WHERE user_id = ?").bind(user.id).first("n")).toBe(1);
    await expect(used("job", "a1", report(2000))).rejects.toMatchObject({ status: 409 });
    // A second meter added later is another report, not an addition.
    await expect(used("job", "a1", { ...report(1000), meters: [...report(1000).meters, { unit: "output-token", quantity: 1 }] })).rejects.toMatchObject({ status: 409 });
    await expect(env.DB.prepare("UPDATE usage_events SET quantity = 1 WHERE user_id = ?").bind(user.id).run()).rejects.toThrow("permanent");
  });

  it("takes whole, non-negative numbers only", () => {
    for (const quantity of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "5"])
      expect(usageReportSchema.safeParse({ ...report(1), meters: [{ unit: "output-token", quantity }] }).success).toBe(false);
    expect(usageReportSchema.safeParse({ ...report(1), endedMs: -1 }).success).toBe(false);
    expect(usageReportSchema.safeParse({ ...report(1), meters: [report(1).meters[0], report(1).meters[0]] }).success).toBe(false);
  });
});

describe("settling measured use", () => {
  it("charges half for half the use, once, also when two endings arrive together", async () => {
    await reserve("job", 10);
    await used("job", "a1", report(10_000));
    const results = await Promise.all([settle("job"), settle("job")]);
    expect(results.map((r) => r.status).sort()).toEqual(["settled", "unchanged"]);
    expect(await balance()).toEqual({ available: 95 * M, reserved: 0, spent: 5 * M });
  });

  it("never charges more than was reserved", async () => {
    await reserve("job", 10);
    await used("job", "a1", report(60_000));
    expect(await settle("job")).toEqual({ status: "settled", charged: 10 * M });
  });

  it("keeps the credits reserved while a reading is missing", async () => {
    await reserve("job", 10, "t1", scopeOf([{ model: MODEL, unit: "gpu-millisecond" }, { model: MODEL, unit: "output-token" }]));
    expect(await settle("job")).toEqual({ status: "held", reason: "usage_missing" });
    await used("job", "a1", report(1000));
    expect(await settle("job")).toEqual({ status: "held", reason: "usage_missing" });
    expect(await balance()).toEqual({ available: 90 * M, reserved: 10 * M, spent: 0 });
  });

  it("holds use of a model or unit that was not priced", async () => {
    await reserve("job", 10);
    await used("job", "a1", report(1000, "gpu-millisecond", "other-model"));
    expect(await settle("job")).toEqual({ status: "held", reason: "usage_out_of_scope" });
  });

  it("uses the price that was agreed, not a newer one", async () => {
    await reserve("job", 10);
    tariffs.push(tariff("t2", "5", { effectiveFrom: "2026-02-01T00:00:00.000Z" }));
    await used("job", "a1", report(4000));
    expect(await settle("job")).toEqual({ status: "settled", charged: 2 * M });
    await expect(env.DB.prepare("UPDATE workspace_credit_reservations SET rate_version = 't2' WHERE user_id = ?").bind(user.id).run()).rejects.toThrow();
  });

  it("charges a failed attempt by the recorded rule", async () => {
    tariffs.push(tariff("customer", "0.5", { failedAttempts: "customer" }));
    for (const [job, version, charged] of [["ours", "t1", 1], ["theirs", "customer", 3]] as const) {
      await reserve(job, 10, version);
      await used(job, "a1", report(4000), "failed");
      await used(job, "a2", report(2000));
      expect(await settle(job)).toEqual({ status: "settled", charged: charged * M });
      // Either way the ceiling counts all the work.
      expect(await env.DB.prepare("SELECT incurred_microcredits AS n FROM workspace_credit_reservations WHERE job_id = ?").bind(job).first("n")).toBe(3 * M);
    }
  });

  it("frees the credits of a job that failed for good, and leaves a fixed price alone", async () => {
    await reserve("job", 10);
    await used("job", "a1", report(4000), "failed");
    expect(await settle("job", "failed")).toEqual({ status: "settled", charged: 0 });
    await reserveWorkspaceCredits(env.DB, user.id, "fixed", { id: "q", version: "v", capMicrocredits: M, rateVersion: PRICE_LIST_VERSION });
    expect(await settle("fixed")).toEqual({ status: "fixed" });
    expect(await settle("nothing")).toEqual({ status: "missing" });
  });
});

describe("plan steps", () => {
  const step = (stepId: string, credits = 10, patch: Partial<PlanStepQuote> = {}): PlanStepQuote =>
    ({ planId: "plan1", stepId, attempt: 1, credits, planDigest: "digest", projectId: "p1", ...patch });
  const approve = () => { studioJobs.approved = true; spendCeiling.approved = { accountCredits: 60, totalCredits: 1000, days: 30 }; };

  it("refuses while no price or no spending limit is approved", async () => {
    await expect(reservePlanSteps(env, user.id, [step("a")])).rejects.toMatchObject({ status: 503, details: { reason: "price_missing" } });
    studioJobs.approved = true;
    await expect(reservePlanSteps(env, user.id, [step("a")])).rejects.toMatchObject({ details: { reason: "ceiling_missing" } });
    expect(await balance()).toEqual({ available: 100 * M, reserved: 0, spent: 0 });
  });

  it("charges finished steps and frees failed and unstarted ones, once each", async () => {
    approve();
    const steps = ["a", "b", "c"].map((id) => step(id));
    await reservePlanSteps(env, user.id, steps);
    await reservePlanSteps(env, user.id, steps);
    expect(await balance()).toEqual({ available: 70 * M, reserved: 30 * M, spent: 0 });
    await settlePlanStep(env, user.id, steps[0], 7);
    await settlePlanStep(env, user.id, steps[0], 7);
    await expect(settlePlanStep(env, user.id, steps[0], 8)).rejects.toMatchObject({ status: 409 });
    for (const s of [steps[1], steps[2], steps[2]]) await releasePlanStep(env, user.id, s);
    expect(await balance()).toEqual({ available: 93 * M, reserved: 0, spent: 7 * M });
    await expect(reservePlanSteps(env, user.id, [steps[1]])).rejects.toMatchObject({ details: { reason: "already_finished" } });
    await reservePlanSteps(env, user.id, [step("b", 10, { attempt: 2 })]);
  });

  it("reserves all steps or none, and refuses other values under the same id", async () => {
    approve();
    await reservePlanSteps(env, user.id, [step("a", 40)]);
    // The second step passes the account's limit of 60, so the first is freed again.
    await expect(reservePlanSteps(env, user.id, [step("b", 15), step("c", 15)])).rejects.toMatchObject({ status: 429, details: { reason: "spend_ceiling" } });
    expect(await balance()).toEqual({ available: 60 * M, reserved: 40 * M, spent: 0 });
    await expect(reservePlanSteps(env, user.id, [step("a", 41)])).rejects.toMatchObject({ details: { reason: "operation_reused" } });
    await expect(reservePlanSteps(env, user.id, [step("a", 40, { planDigest: "changed" })])).rejects.toMatchObject({ details: { reason: "operation_reused" } });
    await expect(releasePlanStep(env, user.id, step("never"))).rejects.toMatchObject({ status: 404 });
  });

  it("cannot reach another account's step", async () => {
    approve();
    await reservePlanSteps(env, user.id, [step("a")]);
    const other = await registerUser("usage-other@example.test");
    await expect(releasePlanStep(env, other.id, step("a"))).rejects.toMatchObject({ status: 404 });
  });
});
