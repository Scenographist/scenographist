/**
 * Quotes against one rate-card version (#361). The public quote carries only
 * retail figures and the versions it was priced from; provider cost and gross
 * profit live in a separate wholesale record for admin reconciliation.
 * Unknown models, units or versions make the quote unavailable, never free.
 */
import { type Exact, cmp, div, fromInteger, mul, parseDecimal, round, sub, sum, toExactString, toFixed } from "./exact";
import { type Catalog, type RateUnit, lookupRate } from "./rate-catalog";

export type UsageBasis = "metered" | "estimated";

export interface QuoteLine {
  model: string;
  unit: RateUnit | string;
  quantity: number;
  /** "estimated" when usage is not known ahead of the run (e.g. output tokens). */
  basis: UsageBasis;
}

export interface QuoteRequest {
  rateVersion: string;
  /** Credit conversion to show credits with; credits stay unavailable unless it is approved. */
  conversionVersion?: string;
  lines: QuoteLine[];
  /** Synthetic or real balance in credits, when known. */
  balanceCredits?: number;
  allowFixtures?: boolean;
}

export interface PublicQuoteLine {
  model: string;
  unit: string;
  quantity: number;
  basis: UsageBasis;
  /** Exact retail for this line in USD, unrounded: a decimal, or "n/d" if it repeats. */
  retailUsd: string;
}

export type CreditView =
  | { status: "unavailable"; reason: "no-conversion" | "conversion-unapproved" | "unknown-conversion" }
  | { status: "priced"; conversionVersion: string; credits: string; balance?: number; remaining?: string; sufficient?: boolean };

export type PublicQuote =
  | {
      status: "priced";
      rateVersion: string;
      currency: "USD";
      /** True when any line's usage is an estimate: show as "about", not as a final price. */
      estimate: boolean;
      lines: PublicQuoteLine[];
      /** Exact total of the line items, before invoice-level rounding. */
      totalRetailUsd: string;
      /** The batch total a customer confirms: rounded up to the cent, once. */
      invoiceUsd: string;
      credits: CreditView;
    }
  | { status: "unavailable"; rateVersion: string; reason: string; model?: string; unit?: string };

export interface WholesaleRecord {
  rateVersion: string;
  costUsd: string;
  retailUsd: string;
  grossProfitUsd: string;
}

export interface Quote {
  public: PublicQuote;
  /** Admin-only. Never sent with the public quote. */
  wholesale?: WholesaleRecord;
}

const exactText = toExactString;

export function quote(catalog: Catalog, request: QuoteRequest): Quote {
  const costs: Exact[] = [];
  const retails: Exact[] = [];
  const lines: PublicQuoteLine[] = [];
  for (const line of request.lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 0)
      return { public: { status: "unavailable", rateVersion: request.rateVersion, reason: "invalid-quantity", model: line.model, unit: line.unit } };
    const rate = lookupRate(catalog, request.rateVersion, line.model, line.unit, { allowFixtures: request.allowFixtures });
    if (!rate.ok) return { public: { status: "unavailable", rateVersion: request.rateVersion, reason: rate.reason, model: line.model, unit: line.unit } };
    const q = fromInteger(line.quantity);
    const cost = mul(rate.costPerUnit, q), retail = mul(rate.retailPerUnit, q);
    costs.push(cost);
    retails.push(retail);
    lines.push({ model: line.model, unit: line.unit, quantity: line.quantity, basis: line.basis, retailUsd: exactText(retail) });
  }
  const totalCost = sum(costs), totalRetail = sum(retails);
  const invoice = round(totalRetail, 2, "up");
  return {
    public: {
      status: "priced",
      rateVersion: request.rateVersion,
      currency: "USD",
      estimate: request.lines.some((l) => l.basis === "estimated"),
      lines,
      totalRetailUsd: exactText(totalRetail),
      invoiceUsd: toFixed(invoice, 2),
      credits: creditView(catalog, request, totalRetail),
    },
    wholesale: {
      rateVersion: request.rateVersion,
      costUsd: exactText(totalCost),
      retailUsd: exactText(totalRetail),
      grossProfitUsd: exactText(sub(totalRetail, totalCost)),
    },
  };
}

function creditView(catalog: Catalog, request: QuoteRequest, retail: Exact): CreditView {
  if (!request.conversionVersion) return { status: "unavailable", reason: "no-conversion" };
  const conversion = catalog.conversions.find((c) => c.version === request.conversionVersion);
  if (!conversion) return { status: "unavailable", reason: "unknown-conversion" };
  if (!conversion.approved) return { status: "unavailable", reason: "conversion-unapproved" };
  // Credits are whole: a part credit rounds up, so the charge never falls below retail.
  const credits = round(div(retail, parseDecimal(conversion.usdPerCredit)), 0, "up");
  const view: CreditView = { status: "priced", conversionVersion: conversion.version, credits: toFixed(credits, 0) };
  if (request.balanceCredits !== undefined) {
    const balance = fromInteger(request.balanceCredits);
    view.balance = request.balanceCredits;
    view.remaining = toFixed(sub(balance, credits), 0);
    view.sufficient = cmp(balance, credits) >= 0;
  }
  return view;
}

/** What a client may receive: the public quote only. */
export function publicQuote(q: Quote): PublicQuote {
  return q.public;
}

/**
 * Decides whether a priced job may be submitted. Free work (no priced lines)
 * is always allowed, at any balance.
 */
export function canSubmit(q: PublicQuote): { ok: true } | { ok: false; reason: "unavailable" | "credits-unavailable" | "insufficient-credits" } {
  if (q.status !== "priced") return { ok: false, reason: "unavailable" };
  if (q.lines.length === 0 || q.totalRetailUsd === "0") return { ok: true };
  if (q.credits.status !== "priced") return { ok: false, reason: "credits-unavailable" };
  if (q.credits.sufficient === false) return { ok: false, reason: "insufficient-credits" };
  return { ok: true };
}

