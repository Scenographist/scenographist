import { describe, expect, it } from "vitest";
import { parseExact, eq, parseDecimal, toExactString, mul, fromInteger } from "../../shared/pricing/exact";
import { createCatalog } from "../../shared/pricing/rate-catalog";
import { CLOUDFLARE_WORKERS_AI_2026_12_11 as CF } from "../../shared/pricing/cloudflare-rates";
import { quote } from "../../shared/pricing/quote";
import { SettlementBook, authorize, describeHistoricalReceipt, settle, type Attempt, type Authorization } from "../../shared/pricing/settlement";
import { reconcile } from "../../shared/pricing/reconcile";
import { FIXTURE_MISTRAL_LATER } from "./fixtures/rate-cards";

// Synthetic IDs only. Nothing here touches balances, D1 or a provider.
const MISTRAL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const LLAMA = "@cf/meta/llama-3.1-8b-instruct";
const catalog = createCatalog([CF, FIXTURE_MISTRAL_LATER]);
const ids = (n: number) => ({ accountingEventId: `evt-synthetic-${n}`, logicalJobId: `job-synthetic-${n}` });

const mistralQuote = (output: "metered" | "estimated" = "metered") =>
  quote(catalog, {
    rateVersion: CF.version,
    lines: [
      { model: MISTRAL, unit: "input-token", quantity: 1000, basis: "metered" },
      { model: MISTRAL, unit: "output-token", quantity: 500, basis: output },
    ],
  });

function auth(n = 1, cap?: string, basis: "metered" | "estimated" = "metered"): Authorization {
  const a = authorize(mistralQuote(basis), ids(n), cap);
  if (!a.ok) throw new Error(a.reason);
  return a.authorization;
}

const done = (attemptId: string, input: number, output: number, model = MISTRAL): Attempt => ({
  attemptId, model, outcome: "completed",
  usage: [{ unit: "input-token", quantity: input, source: "metered" }, { unit: "output-token", quantity: output, source: "metered" }],
});
const failed = (attemptId: string, input: number, output: number): Attempt => ({ ...done(attemptId, input, output), outcome: "failed" });

describe("preauthorization (#361)", () => {
  it("carries the quote's rate version, models and cap", () => {
    expect(auth()).toEqual({
      ...ids(1), rateVersion: CF.version, models: [MISTRAL], quotedRetailUsd: "0.000838", capRetailUsd: "0.000838", estimate: false,
      scope: [`${MISTRAL} input-token`, `${MISTRAL} output-token`],
    });
  });

  it("an estimated quote needs a cap at or above the estimate", () => {
    expect(authorize(mistralQuote("estimated"), ids(2))).toEqual({ ok: false, reason: "cap-required-for-estimate" });
    expect(authorize(mistralQuote("estimated"), ids(2), "0.0008")).toEqual({ ok: false, reason: "cap-below-quote" });
    expect(auth(2, "0.001", "estimated").capRetailUsd).toBe("0.001");
    expect(authorize(quote(catalog, { rateVersion: CF.version, lines: [{ model: "@cf/x", unit: "input-token", quantity: 1, basis: "metered" }] }), ids(3)))
      .toEqual({ ok: false, reason: "quote-unavailable" });
  });
});

describe("settlement (#361)", () => {
  it("settles at the quoted version even after a later price is published", () => {
    const r = settle(catalog, auth(), [done("a1", 1000, 500)]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt.rateVersion).toBe(CF.version);
    expect(r.receipt.chargedRetailUsd).toBe("0.000838"); // not the later fixture's $0.4/$0.6 rates
    expect(r.receipt.status).toBe("settled");
    expect(r.receipt.lines).toEqual([
      { attemptId: "a1", model: MISTRAL, unit: "input-token", usageSource: "metered", billedQuantity: 1000, retailUsd: "0.000468", payer: "customer" },
      { attemptId: "a1", model: MISTRAL, unit: "output-token", usageSource: "metered", billedQuantity: 500, retailUsd: "0.00037", payer: "customer" },
    ]);
  });

  it("bounds retries by the cap: failed attempts are absorbed and overage is not charged", () => {
    const r = settle(catalog, auth(4, "0.001", "estimated"), [failed("a1", 1000, 300), failed("a2", 1000, 300), done("a3", 1000, 900)]);
    if (!r.ok) throw new Error(r.reason);
    // a3 alone is 1000·0.468e-6 + 900·0.74e-6 = 0.001134, above the $0.001 cap.
    expect(r.receipt.chargedRetailUsd).toBe("0.001");
    const failedRetail = mul(fromInteger(2), parseDecimal("0.000690")); // each failed: 0.000468 + 0.000222
    expect(eq(parseExact(r.receipt.absorbedRetailUsd), parseDecimal("0.001514"))).toBe(true); // 2·0.00069 + 0.000134 over cap
    expect(toExactString(failedRetail)).toBe("0.00138");
    expect(r.receipt.lines.filter((l) => l.payer === "operator")).toHaveLength(4);
    expect(r.receipt.releasedRetailUsd).toBe("0");
  });

  it("refuses a substituted model", () => {
    expect(settle(catalog, auth(), [done("a1", 1000, 500, LLAMA)])).toMatchObject({ ok: false, reason: "model-substituted" });
  });

  it("refuses negative, fractional and malformed usage instead of billing it", () => {
    for (const quantity of [-1, 1.5, Number.NaN]) {
      const r = settle(catalog, auth(), [{ attemptId: "a1", model: MISTRAL, outcome: "completed", usage: [{ unit: "input-token", quantity, source: "metered" }] }]);
      expect(r).toMatchObject({ ok: false, reason: "invalid-usage" });
    }
    expect(settle(catalog, auth(), [done("a1", 1, 1), done("a2", 1, 1)])).toMatchObject({ ok: false, reason: "invalid-usage" });
  });

  it("zero usage releases the whole cap with no residual charge", () => {
    const r = settle(catalog, auth(5), [done("a1", 0, 0)]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt).toMatchObject({ status: "released", chargedRetailUsd: "0", releasedRetailUsd: "0.000838", absorbedRetailUsd: "0" });
  });

  it("a cancelled or failed job with no usable result charges nothing and releases the cap", () => {
    const r = settle(catalog, auth(6), [failed("a1", 1000, 0), { attemptId: "a2", model: MISTRAL, outcome: "cancelled", usage: [] }]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt).toMatchObject({ status: "released", chargedRetailUsd: "0", releasedRetailUsd: "0.000838", absorbedRetailUsd: "0.000468" });
  });

  it("a missing meter leaves the receipt unresolved, never priced at zero", () => {
    const r = settle(catalog, auth(7), [{ attemptId: "a1", model: MISTRAL, outcome: "completed", usage: [{ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", source: "missing" }] }]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt.status).toBe("unresolved");
    expect(r.receipt.lines[1]).toMatchObject({ usageSource: "missing", billedQuantity: null, retailUsd: null });
    expect(r.receipt.chargedRetailUsd).toBe("0");
    expect(r.receipt.releasedRetailUsd).toBe("0"); // nothing released until it is resolved
  });

  it("holds an authorization when a quoted meter or the whole report is omitted", () => {
    const partial = done("a1", 1000, 500);
    partial.usage.pop();
    const r = settle(catalog, auth(), [partial]);
    expect(r).toMatchObject({ ok: true, receipt: { status: "unresolved", chargedRetailUsd: "0", releasedRetailUsd: "0" } });
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt.lines[1]).toMatchObject({ unit: "output-token", usageSource: "missing", billedQuantity: null, retailUsd: null });
    expect(settle(catalog, auth(), [])).toMatchObject({ ok: true, receipt: { status: "unresolved", releasedRetailUsd: "0" } });
    expect(settle(catalog, auth(), [{ ...partial, usage: [{ unit: "neuron", quantity: 57, source: "metered" }] }]))
      .toMatchObject({ ok: true, receipt: { status: "unresolved", chargedRetailUsd: "0", neuronTelemetry: 57 } });
    const { scope: _scope, ...legacy } = auth();
    expect(settle(catalog, legacy, [{ ...partial, usage: [] }])).toMatchObject({ ok: true, receipt: { status: "unresolved" } });
  });

  it("refuses duplicate provider attempts and duplicate observations of a meter", () => {
    const original = failed("same-attempt", 1000, 300);
    expect(settle(catalog, auth(), [original, { ...original }, done("accepted", 1000, 500)]))
      .toMatchObject({ ok: false, reason: "invalid-usage" });
    const duplicate = done("accepted", 1000, 500);
    duplicate.usage.push(duplicate.usage[0]);
    expect(settle(catalog, auth(), [duplicate])).toMatchObject({ ok: false, reason: "invalid-usage" });
  });

  it("bills tokens once when Cloudflare also reports the equivalent neurons", () => {
    const r = settle(catalog, auth(8), [{ ...done("a1", 1000, 500), usage: [...done("a1", 1000, 500).usage, { unit: "neuron", quantity: 57, source: "metered" }] }]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt.chargedRetailUsd).toBe("0.000838");
    expect(r.receipt.neuronTelemetry).toBe(57);
    expect(r.receipt.lines.map((l) => l.unit)).toEqual(["input-token", "output-token"]);
  });
});

describe("idempotent completion and refunds (#361)", () => {
  it("a duplicate completion returns the first receipt and charges once", () => {
    const book = new SettlementBook();
    const first = settle(catalog, auth(9), [done("a1", 1000, 500)]);
    const replay = settle(catalog, auth(9), [done("a1", 2000, 500)]); // a late, different report for the same event
    if (!first.ok || !replay.ok) throw new Error("settle");
    expect(book.complete(first.receipt)).toEqual({ receipt: first.receipt, duplicate: false });
    expect(book.complete(replay.receipt)).toEqual({ receipt: first.receipt, duplicate: true });
    expect(book.all()).toHaveLength(1);
  });

  it("applies one refund once, even when delivered twice, and never above the charge", () => {
    const book = new SettlementBook();
    const r = settle(catalog, auth(10), [done("a1", 1000, 500)]);
    if (!r.ok) throw new Error(r.reason);
    book.complete(r.receipt);
    expect(book.refund("evt-synthetic-10", "refund-1", "0.0005")).toEqual({ ok: true, duplicate: false, refundedUsd: "0.0005" });
    expect(book.refund("evt-synthetic-10", "refund-1", "0.0005")).toEqual({ ok: true, duplicate: true, refundedUsd: "0.0005" });
    expect(book.refund("evt-synthetic-10", "refund-1", "0.0001")).toEqual({ ok: false, reason: "refund-id-reused" });
    expect(book.refund("evt-synthetic-10", "refund-2", "0.0004")).toEqual({ ok: false, reason: "exceeds-charge" });
    expect(book.refund("evt-unknown", "refund-3", "0.0001")).toEqual({ ok: false, reason: "unknown-event" });
  });

  it("finalizes a pending receipt only under the same quote, event and logical job", () => {
    const book = new SettlementBook();
    const authorization = auth(11);
    const pending = settle(catalog, authorization, []);
    const accepted = done("accepted", 1000, 500);
    const narrower = settle(catalog, { ...authorization, scope: [`${MISTRAL} input-token`] }, [
      { ...accepted, usage: [accepted.usage[0]] },
    ]);
    const anotherEvent = settle(catalog, { ...authorization, accountingEventId: "replacement-event" }, [accepted]);
    const final = settle(catalog, authorization, [accepted]);
    if (!pending.ok || !narrower.ok || !anotherEvent.ok || !final.ok) throw new Error("settle");
    const restored = JSON.parse(JSON.stringify(pending.receipt)) as typeof pending.receipt;
    restored.quoteBasis = { estimate: authorization.estimate, quotedRetailUsd: authorization.quotedRetailUsd,
      scope: authorization.scope, models: authorization.models };
    expect(book.complete(restored)).toEqual({ receipt: restored, duplicate: false });
    expect(book.complete(narrower.receipt)).toEqual({ receipt: restored, duplicate: true });
    expect(book.complete(anotherEvent.receipt)).toEqual({ receipt: restored, duplicate: true });
    expect(book.complete(final.receipt)).toEqual({ receipt: final.receipt, duplicate: false });
    expect(book.complete(restored)).toEqual({ receipt: final.receipt, duplicate: true });
    expect(book.complete(anotherEvent.receipt)).toEqual({ receipt: final.receipt, duplicate: true });
    expect(book.all()).toEqual([final.receipt]);
  });

  it("a legacy receipt with no rate version is described, not re-priced", () => {
    expect(describeHistoricalReceipt({ credits: 2 })).toEqual({ kind: "legacy-unversioned", credits: 2 });
    expect(describeHistoricalReceipt({ rateVersion: CF.version })).toEqual({ kind: "catalog", rateVersion: CF.version });
  });
});

describe("reconciliation (#361)", () => {
  function receipts(count: number) {
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const a = authorize(quote(catalog, { rateVersion: CF.version, lines: [{ model: MISTRAL, unit: "input-token", quantity: 1, basis: "metered" }] }), ids(1000 + i));
      if (!a.ok) throw new Error(a.reason);
      const r = settle(catalog, a.authorization, [{ attemptId: `t${i}`, model: MISTRAL, outcome: "completed", usage: [{ unit: "input-token", quantity: 1, source: "metered" }] }]);
      if (!r.ok) throw new Error(r.reason);
      out.push(r.receipt);
    }
    return out;
  }

  it("totals a thousand tiny completions exactly, in any order", () => {
    const all = receipts(1000);
    const a = reconcile({ card: CF, receipts: all });
    const b = reconcile({ card: CF, receipts: [...all].reverse() });
    expect(a).toEqual(b);
    expect(a.listRetailUsd).toBe("0.000468"); // 1,000 × $0.000000468
    expect(a.providerListCostUsd).toBe("0.000351");
    expect(a.expectedGrossProfitUsd).toBe("0.000117"); // 25% of retail
  });

  it("reports discounts, refunds, absorbed retries and free allocation separately", () => {
    const capped = settle(catalog, auth(20, "0.001", "estimated"), [failed("a1", 1000, 300), done("a2", 1000, 500)]);
    if (!capped.ok) throw new Error(capped.reason);
    const report = reconcile({
      card: CF,
      receipts: [capped.receipt],
      discounts: [{ accountingEventId: "evt-synthetic-20", amountUsd: "0.0001", reason: "synthetic goodwill" }],
      refunds: [{ accountingEventId: "evt-synthetic-20", amountUsd: "0.0002" }],
      neuronsByDay: { "2026-12-11": 120, "2026-12-12": 25000 },
    });
    expect(report).toMatchObject({
      listRetailUsd: "0.000838",
      discountsUsd: "0.0001",
      refundsUsd: "0.0002",
      netRetailUsd: "0.000538",
      absorbedRetailUsd: "0.00069",
      providerListCostUsd: "0.001146", // (0.000838 + 0.00069) × 0.75
    });
    // Free allocation: 120 + 10,000 neurons at $0.011 per 1,000.
    expect(report.freeAllocationCreditUsd).toBe("0.11132");
    expect(report.expectedGrossProfitUsd).toBe("0.0002095");
    // Realized: net retail less provider cost after free allocation (floored at zero).
    expect(report.realizedGrossProfitUsd).toBe("0.000538");
  });

  it("refuses malformed neuron counts", () => {
    expect(() => reconcile({ card: CF, receipts: [], neuronsByDay: { d: -1 } })).toThrow();
  });
});
