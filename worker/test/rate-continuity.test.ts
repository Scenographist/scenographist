/**
 * #361 quote continuity and settlement attestation (December 12 tasks 61–80).
 * Synthetic IDs only; no balances, D1 or provider calls.
 */
import { describe, expect, it } from "vitest";
import { createCatalog } from "../../shared/pricing/rate-catalog";
import { CLOUDFLARE_WORKERS_AI_2026_12_11 as CF } from "../../shared/pricing/cloudflare-rates";
import { quote, type Quote } from "../../shared/pricing/quote";
import { authorize, settle, type Attempt, type Authorization } from "../../shared/pricing/settlement";
import { FIXTURE_MISTRAL_LATER } from "./fixtures/rate-cards";

const MISTRAL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const FLUX = "@cf/black-forest-labs/flux-1-schnell";
const catalog = createCatalog([CF, FIXTURE_MISTRAL_LATER]);

const mistralQuote = () =>
  quote(catalog, {
    rateVersion: CF.version,
    lines: [
      { model: MISTRAL, unit: "input-token", quantity: 1000, basis: "metered" },
      { model: MISTRAL, unit: "output-token", quantity: 500, basis: "estimated" },
    ],
  });

function authOf(q: Quote, n: number, cap = "0.002"): Authorization {
  const a = authorize(q, { accountingEventId: `evt-cont-${n}`, logicalJobId: `job-cont-${n}` }, cap);
  if (!a.ok) throw new Error(a.reason);
  return a.authorization;
}
const usage = (input: Attempt["usage"][number], output: Attempt["usage"][number]): Attempt => ({ attemptId: "a1", model: MISTRAL, outcome: "completed", usage: [input, output] });

describe("quote continuity (#361 61–70)", () => {
  it("a stored quote re-opened from JSON authorizes and settles identically", () => {
    const q = mistralQuote();
    const reopened = JSON.parse(JSON.stringify(q)) as Quote;
    expect(reopened).toEqual(q);
    const a = authOf(q, 1), b = authOf(reopened, 1);
    expect(b).toEqual(a);
    const attempt = usage({ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", quantity: 400, source: "metered" });
    expect(settle(catalog, b, [attempt])).toEqual(settle(catalog, a, [attempt]));
  });

  it("the authorization binds the priced model and unit scope", () => {
    expect(authOf(mistralQuote(), 2).scope).toEqual([`${MISTRAL} input-token`, `${MISTRAL} output-token`]);
  });

  it("usage in a unit the quote never priced needs a fresh quote", () => {
    // An input-only quote cannot settle output tokens, even under a generous cap.
    const inputOnly = quote(catalog, { rateVersion: CF.version, lines: [{ model: MISTRAL, unit: "input-token", quantity: 1000, basis: "metered" }] });
    const a = authOf(inputOnly, 3, "1");
    const r = settle(catalog, a, [usage({ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", quantity: 10, source: "metered" })]);
    expect(r).toMatchObject({ ok: false, reason: "scope-changed" });
  });

  it("a changed model is still refused before scope", () => {
    const r = settle(catalog, authOf(mistralQuote(), 4), [{ attemptId: "a1", model: FLUX, outcome: "completed", usage: [{ unit: "step", quantity: 4, source: "metered" }] }]);
    expect(r).toMatchObject({ ok: false, reason: "model-substituted" });
  });

  it("an authorization stored before scope existed still settles", () => {
    const { scope: _scope, ...legacy } = authOf(mistralQuote(), 5);
    const r = settle(catalog, legacy, [usage({ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", quantity: 500, source: "metered" })]);
    expect(r.ok).toBe(true);
  });

  it("neuron telemetry alongside tokens is not a scope change", () => {
    const attempt: Attempt = { ...usage({ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", quantity: 500, source: "metered" }) };
    attempt.usage.push({ unit: "neuron", quantity: 57, source: "metered" });
    const r = settle(catalog, authOf(mistralQuote(), 6), [attempt]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt.neuronTelemetry).toBe(57);
  });
});

describe("settlement attestation (#361 71–80)", () => {
  it("an estimated quantity at settlement is unattested: unresolved, never charged", () => {
    const r = settle(catalog, authOf(mistralQuote(), 7), [usage({ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", quantity: 500, source: "estimated" })]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt.status).toBe("unresolved");
    expect(r.receipt.lines[1]).toMatchObject({ usageSource: "estimated", billedQuantity: null, retailUsd: null });
    expect(r.receipt.chargedRetailUsd).toBe("0");
    expect(r.receipt.releasedRetailUsd).toBe("0");
  });

  it("the quoted basis and the observed source stay distinguishable on the receipt", () => {
    // Quoted as an estimate, observed as metered: the receipt records the observed source.
    const r = settle(catalog, authOf(mistralQuote(), 8), [usage({ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", quantity: 450, source: "metered" })]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.receipt.status).toBe("settled");
    expect(r.receipt.lines.map((l) => l.usageSource)).toEqual(["metered", "metered"]);
    expect(mistralQuote().public).toMatchObject({ estimate: true });
  });

  it("a missing quantity under any source is unresolved, never zero", () => {
    for (const source of ["metered", "estimated", "missing"] as const) {
      const r = settle(catalog, authOf(mistralQuote(), 9), [usage({ unit: "input-token", quantity: 1000, source: "metered" }, { unit: "output-token", source })]);
      if (!r.ok) throw new Error(r.reason);
      expect(r.receipt).toMatchObject({ status: "unresolved", chargedRetailUsd: "0" });
      expect(r.receipt.lines[1]).toMatchObject({ usageSource: "missing", retailUsd: null });
    }
  });
});
