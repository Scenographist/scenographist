import { describe, expect, it } from "vitest";
import { add, cmp, eq, exact, parseExact, fromInteger, mul, parseDecimal, round, sub, sum, toDecimal, toFixed } from "../../shared/pricing/exact";
import {
  CatalogError,
  cardAt,
  createCatalog,
  lookupRate,
  pricedModels,
  retailFor,
  validateCard,
  type RateCard,
} from "../../shared/pricing/rate-catalog";
import { CLOUDFLARE_WORKERS_AI_2026_12_11 as CF, PROVISIONAL_CREDIT_CONVERSION } from "../../shared/pricing/cloudflare-rates";
import { canSubmit, publicQuote, quote } from "../../shared/pricing/quote";
import { BREAKDOWN_MODEL, BREAKDOWN_VISION_MODEL } from "../services/breakdown";
import { COMMAND_MODEL } from "../services/sceneCommands";
import { FIXTURE_APPROVED_CONVERSION, FIXTURE_FLAT_CARD, FIXTURE_MISTRAL_LATER } from "./fixtures/rate-cards";

const MISTRAL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const catalog = createCatalog([CF, FIXTURE_FLAT_CARD, FIXTURE_MISTRAL_LATER], [PROVISIONAL_CREDIT_CONVERSION, FIXTURE_APPROVED_CONVERSION]);
const d = parseDecimal;

describe("exact arithmetic (#361)", () => {
  it("parses decimal strings exactly and never through floats", () => {
    expect(toDecimal(d("0.351"))).toBe("0.351");
    expect(toDecimal(add(d("0.1"), d("0.2")))).toBe("0.3"); // 0.1 + 0.2 !== 0.3 in floats
    expect(() => d("1e-3")).toThrow();
    expect(() => d("0.1.2")).toThrow();
    expect(() => fromInteger(1.5)).toThrow();
  });

  it("rounds once, at a declared scale", () => {
    expect(toFixed(d("0.000838"), 2, "up")).toBe("0.01");
    expect(toFixed(d("0.005"), 2, "half-up")).toBe("0.01");
    expect(toFixed(d("0.0049"), 2, "half-up")).toBe("0.00");
    expect(toFixed(d("-0.005"), 2, "half-up")).toBe("-0.01");
    expect(() => toDecimal(exact(BigInt(1), BigInt(3)))).toThrow(); // never shown truncated
    expect(toFixed(exact(BigInt(1), BigInt(3)), 4)).toBe("0.3333");
  });
});

describe("rate catalog (#361)", () => {
  it("prices every Workers AI model the worker calls today", () => {
    const priced = pricedModels(CF);
    for (const model of [BREAKDOWN_MODEL, BREAKDOWN_VISION_MODEL, COMMAND_MODEL, "@cf/black-forest-labs/flux-1-schnell"])
      expect(priced).toContain(model);
  });

  it("stores the published unit, currency and separate input and output rates", () => {
    const input = lookupRate(catalog, CF.version, MISTRAL, "input-token");
    const output = lookupRate(catalog, CF.version, MISTRAL, "output-token");
    expect(input.ok && output.ok).toBe(true);
    if (!input.ok || !output.ok) return;
    expect([input.entry.per, input.entry.currency, input.entry.cost]).toEqual([1_000_000, "USD", "0.351"]);
    expect(output.entry.cost).toBe("0.555");
    expect(CF.source.url).toBe("https://developers.cloudflare.com/workers-ai/platform/pricing/");
    expect(CF.kind).toBe("verified");
  });

  it("is immutable once created", () => {
    const card = catalog.cards[0];
    expect(Object.isFrozen(card)).toBe(true);
    expect(Object.isFrozen(card.entries[0])).toBe(true);
    expect(() => {
      (card.entries[0] as { cost: string }).cost = "0";
    }).toThrow();
    expect(CF.entries[0].cost).toBe("0.282"); // the source object was copied, not frozen in place
  });

  it("rejects duplicate model and unit entries, duplicate versions and bad intervals", () => {
    const dup: RateCard = { ...CF, version: "x", entries: [...CF.entries, CF.entries[0]] };
    expect(() => validateCard(dup)).toThrow(CatalogError);
    expect(() => createCatalog([CF, CF])).toThrow(/appears twice/);
    expect(() => validateCard({ ...CF, version: "y", effectiveTo: "2026-01-01T00:00:00Z" })).toThrow(/interval/);
  });

  it("rejects unsupported currencies instead of defaulting", () => {
    const eur = { ...CF, version: "eur", currency: "EUR" } as unknown as RateCard;
    expect(() => validateCard(eur)).toThrow(/Unsupported currency/);
    const mixed = { ...CF, version: "mixed", entries: [{ ...CF.entries[0], currency: "EUR" }] } as unknown as RateCard;
    expect(() => validateCard(mixed)).toThrow(/EUR on a USD card/);
  });

  it("keeps owned-GPU rates and non-positive costs out", () => {
    const gpu = { ...CF, version: "gpu", entries: [{ ...CF.entries[0], hosting: "owned-gpu" }] } as unknown as RateCard;
    expect(() => validateCard(gpu)).toThrow(/only Cloudflare Workers AI/);
    const free = { ...CF, version: "free", entries: [{ ...CF.entries[0], cost: "0" }] };
    expect(() => validateCard(free)).toThrow(/positive/);
  });

  it("returns unavailable, never a price, for an unknown version, model or unit", () => {
    expect(lookupRate(catalog, "nope", MISTRAL, "input-token")).toEqual({ ok: false, reason: "unknown-version" });
    expect(lookupRate(catalog, CF.version, "@cf/unknown/model", "input-token")).toEqual({ ok: false, reason: "unknown-model" });
    expect(lookupRate(catalog, CF.version, MISTRAL, "tile-512")).toEqual({ ok: false, reason: "unknown-unit" });
  });

  it("refuses test fixtures for live lookups", () => {
    expect(lookupRate(catalog, FIXTURE_FLAT_CARD.version, "@fixture/flat", "step")).toEqual({ ok: false, reason: "fixture-not-allowed" });
    expect(cardAt(catalog, "2027-06-01T00:00:00Z")?.version).toBe(CF.version); // the later fixture never takes over live
    expect(cardAt(catalog, "2027-06-01T00:00:00Z", { allowFixtures: true })?.version).toBe(CF.version); // CF has no end yet
  });
});

describe("retail = cost ÷ 0.75 (#361 acceptance)", () => {
  it("$0.75 cost is $1.00 retail and $0.25 gross profit", () => {
    const q = quote(catalog, { rateVersion: FIXTURE_FLAT_CARD.version, allowFixtures: true, lines: [{ model: "@fixture/flat", unit: "step", quantity: 1, basis: "metered" }] });
    expect(q.public.status).toBe("priced");
    expect(q.wholesale).toEqual({ rateVersion: "fixture/flat-0.75", costUsd: "0.75", retailUsd: "1", grossProfitUsd: "0.25" });
  });

  it("Mistral $0.351 and $0.555 per million become $0.468 and $0.740", () => {
    expect(toDecimal(retailFor(d("0.351")))).toBe("0.468");
    expect(toFixed(retailFor(d("0.555")), 3)).toBe("0.740");
    expect(eq(retailFor(d("0.555")), d("0.74"))).toBe(true);
  });

  it("1,000 input and 500 output tokens cost $0.0006285 and retail at $0.000838", () => {
    const q = quote(catalog, {
      rateVersion: CF.version,
      lines: [
        { model: MISTRAL, unit: "input-token", quantity: 1000, basis: "metered" },
        { model: MISTRAL, unit: "output-token", quantity: 500, basis: "metered" },
      ],
    });
    expect(q.wholesale?.costUsd).toBe("0.0006285");
    expect(q.wholesale?.retailUsd).toBe("0.000838");
    expect(q.wholesale?.grossProfitUsd).toBe("0.0002095");
    if (q.public.status !== "priced") throw new Error("expected priced");
    expect(q.public.lines.map((l) => l.retailUsd)).toEqual(["0.000468", "0.00037"]);
    expect(q.public.totalRetailUsd).toBe("0.000838");
    expect(q.public.invoiceUsd).toBe("0.01"); // rounded once, at the invoice
  });

  it("sums microcharges before rounding: 1,000 tiny lines are not 1,000 rounded cents", () => {
    const lines = Array.from({ length: 1000 }, () => ({ model: MISTRAL, unit: "input-token", quantity: 1, basis: "metered" as const }));
    const q = quote(catalog, { rateVersion: CF.version, lines });
    if (q.public.status !== "priced") throw new Error("expected priced");
    expect(q.public.totalRetailUsd).toBe("0.000468");
    expect(q.public.invoiceUsd).toBe("0.01");
  });

  it("keeps precision across mixed units and is independent of line order", () => {
    const lines = [
      { model: MISTRAL, unit: "input-token", quantity: 1234, basis: "metered" as const },
      { model: "@cf/black-forest-labs/flux-1-schnell", unit: "tile-512", quantity: 4, basis: "metered" as const },
      { model: "@cf/meta/llama-3.1-8b-instruct", unit: "output-token", quantity: 777, basis: "metered" as const },
      { model: "@cf/black-forest-labs/flux-1-schnell", unit: "step", quantity: 8, basis: "metered" as const },
    ];
    const a = quote(catalog, { rateVersion: CF.version, lines });
    const b = quote(catalog, { rateVersion: CF.version, lines: [...lines].reverse() });
    expect(a.wholesale?.retailUsd).toBe(b.wholesale?.retailUsd);
    // Hand check: (1234·0.351e-6 + 4·0.0000528 + 777·0.827e-6 + 8·0.0001056) ÷ 0.75
    const cost = sum([
      mul(d("0.000000351"), fromInteger(1234)),
      mul(d("0.0000528"), fromInteger(4)),
      mul(d("0.000000827"), fromInteger(777)),
      mul(d("0.0001056"), fromInteger(8)),
    ]);
    expect(a.wholesale?.costUsd).toBe(toDecimal(cost, 24));
    expect(cmp(sub(d(a.wholesale!.retailUsd), retailFor(cost)), d("0"))).toBe(0);
  });
});

describe("quotes (#361)", () => {
  const priced = { rateVersion: CF.version, lines: [{ model: MISTRAL, unit: "input-token", quantity: 1_000_000, basis: "metered" as const }] };

  it("binds the rate version and keeps wholesale out of the public quote", () => {
    const q = quote(catalog, priced);
    const pub = publicQuote(q);
    expect(pub.rateVersion).toBe(CF.version);
    const text = JSON.stringify(pub);
    expect(text).not.toMatch(/cost|grossProfit|wholesale/i);
    expect(q.wholesale?.costUsd).toBe("0.351");
  });

  it("shows credits as unavailable while the conversion is unapproved", () => {
    const q = quote(catalog, { ...priced, conversionVersion: PROVISIONAL_CREDIT_CONVERSION.version, balanceCredits: 1000 });
    if (q.public.status !== "priced") throw new Error("expected priced");
    expect(q.public.credits).toEqual({ status: "unavailable", reason: "conversion-unapproved" });
    expect(canSubmit(q.public)).toEqual({ ok: false, reason: "credits-unavailable" });
    expect(quote(catalog, priced).public).toMatchObject({ credits: { status: "unavailable", reason: "no-conversion" } });
  });

  it("labels uncertain usage as an estimate and totals a batch before confirmation", () => {
    const q = quote(catalog, {
      rateVersion: CF.version,
      conversionVersion: FIXTURE_APPROVED_CONVERSION.version,
      balanceCredits: 2,
      lines: [
        { model: MISTRAL, unit: "input-token", quantity: 1000, basis: "metered" },
        { model: MISTRAL, unit: "output-token", quantity: 500, basis: "estimated" },
      ],
    });
    if (q.public.status !== "priced") throw new Error("expected priced");
    expect(q.public.estimate).toBe(true);
    // $0.000838 at $0.001 per credit is 0.838 credits, charged as 1 whole credit.
    expect(q.public.credits).toEqual({ status: "priced", conversionVersion: FIXTURE_APPROVED_CONVERSION.version, credits: "1", balance: 2, remaining: "1", sufficient: true });
    expect(canSubmit(q.public)).toEqual({ ok: true });
  });

  it("refuses submission on insufficient credits, while free work stays available at zero", () => {
    const big = quote(catalog, { ...priced, conversionVersion: FIXTURE_APPROVED_CONVERSION.version, balanceCredits: 0 });
    expect(canSubmit(big.public)).toEqual({ ok: false, reason: "insufficient-credits" });
    if (big.public.status === "priced") expect(big.public.credits).toMatchObject({ credits: "468", remaining: "-468", sufficient: false });
    const free = quote(catalog, { rateVersion: CF.version, conversionVersion: FIXTURE_APPROVED_CONVERSION.version, balanceCredits: 0, lines: [] });
    expect(canSubmit(free.public)).toEqual({ ok: true });
  });

  it("is unavailable, not free, when a model, unit or quantity is not priceable", () => {
    expect(quote(catalog, { rateVersion: CF.version, lines: [{ model: "@cf/unknown", unit: "input-token", quantity: 1, basis: "metered" }] }).public).toEqual({
      status: "unavailable", rateVersion: CF.version, reason: "unknown-model", model: "@cf/unknown", unit: "input-token",
    });
    expect(quote(catalog, { rateVersion: CF.version, lines: [{ model: MISTRAL, unit: "input-token", quantity: -5, basis: "metered" }] }).public).toMatchObject({ status: "unavailable", reason: "invalid-quantity" });
    expect(quote(catalog, { rateVersion: CF.version, lines: [{ model: MISTRAL, unit: "input-token", quantity: 0.5, basis: "metered" }] }).public).toMatchObject({ status: "unavailable", reason: "invalid-quantity" });
  });

  it("a quote keeps its version when a later card is published", () => {
    const before = quote(catalog, priced);
    const later = quote(catalog, { ...priced, rateVersion: FIXTURE_MISTRAL_LATER.version, allowFixtures: true });
    expect(before.wholesale?.retailUsd).toBe("0.468");
    expect(later.wholesale?.retailUsd).toBe("8/15"); // $0.4 ÷ 0.75 repeats, so it travels as a fraction
    expect(eq(parseExact(later.wholesale!.retailUsd), retailFor(d("0.4")))).toBe(true);
    expect(quote(catalog, priced).wholesale?.retailUsd).toBe("0.468"); // re-pricing the old version is unchanged
  });

  it("rounds a huge batch exactly", () => {
    const q = quote(catalog, { rateVersion: CF.version, lines: [{ model: MISTRAL, unit: "output-token", quantity: 9_007_199_254_740_991, basis: "metered" }] });
    if (q.public.status !== "priced") throw new Error("expected priced");
    expect(q.public.totalRetailUsd).toBe(toDecimal(mul(d("0.00000074"), fromInteger(9_007_199_254_740_991)), 24));
    expect(toFixed(round(d(q.public.totalRetailUsd), 2, "up"), 2)).toBe(q.public.invoiceUsd);
  });
});

describe("version rollover (#361)", () => {
  // Two consecutive cards for the same models. Kind "fixture" keeps them out of live lookups.
  const first: RateCard = { ...CF, version: "fixture/rollover-1", kind: "fixture", effectiveTo: "2027-01-01T00:00:00Z" };
  const second: RateCard = { ...FIXTURE_MISTRAL_LATER, version: "fixture/rollover-2" };
  const rolled = createCatalog([first, second]);
  const line = [{ model: MISTRAL, unit: "input-token", quantity: 1_000_000, basis: "metered" as const }];

  it("selects the card in force at each instant, with no gap or overlap", () => {
    expect(cardAt(rolled, "2026-12-31T23:59:59Z", { allowFixtures: true })?.version).toBe("fixture/rollover-1");
    expect(cardAt(rolled, "2027-01-01T00:00:00Z", { allowFixtures: true })?.version).toBe("fixture/rollover-2");
  });

  it("historical quotes still resolve at their own version after rollover", () => {
    const old = quote(rolled, { rateVersion: "fixture/rollover-1", allowFixtures: true, lines: line });
    const now = quote(rolled, { rateVersion: "fixture/rollover-2", allowFixtures: true, lines: line });
    expect(old.wholesale?.retailUsd).toBe("0.468");
    expect(now.wholesale?.retailUsd).toBe("8/15");
  });

  it("a stale cached version that the catalog no longer has is unavailable, not repriced", () => {
    expect(quote(rolled, { rateVersion: CF.version, lines: line }).public).toMatchObject({ status: "unavailable", reason: "unknown-version" });
  });
});
