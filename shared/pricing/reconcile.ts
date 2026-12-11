/**
 * Admin reconciliation for catalog-priced usage (#361). List retail,
 * discounts, refunds, absorbed retries and Cloudflare's daily free allocation
 * are reported as separate figures, so none of them hides inside another.
 * Expected gross profit (the 25% rule at list price) and realized gross profit
 * (after discounts, refunds, absorbed usage and free allocation) are kept apart.
 * Aggregation is order-independent: every figure is an exact sum.
 */
import { ZERO, cmp, div, fromInteger, mul, parseDecimal, parseExact, sub, sum, toExactString } from "./exact";
import { RETAIL_DIVISOR, type RateCard } from "./rate-catalog";
import type { Receipt } from "./settlement";

/** Workers AI bills neurons above the daily free allocation at $0.011 per 1,000. */
export const NEURON_COST_PER_THOUSAND = "0.011";

export interface ReconcileInput {
  card: RateCard;
  receipts: Receipt[];
  discounts?: { accountingEventId: string; amountUsd: string; reason: string }[];
  refunds?: { accountingEventId: string; amountUsd: string }[];
  /** Neurons Cloudflare reported per UTC day, for the free-allocation line. */
  neuronsByDay?: Record<string, number>;
}

export interface ReconcileReport {
  rateVersion: string;
  receipts: number;
  unresolvedReceipts: string[];
  listRetailUsd: string;
  discountsUsd: string;
  refundsUsd: string;
  netRetailUsd: string;
  absorbedRetailUsd: string;
  /** Provider cost of every billed line, customer and operator, at list rates. */
  providerListCostUsd: string;
  /** Cost Cloudflare does not charge because of its daily free allocation. Never a retail line. */
  freeAllocationCreditUsd: string;
  expectedGrossProfitUsd: string;
  realizedGrossProfitUsd: string;
}

export function reconcile(input: ReconcileInput): ReconcileReport {
  const ours = input.receipts.filter((r) => r.rateVersion === input.card.version);
  const charged = sum(ours.map((r) => parseExact(r.chargedRetailUsd)));
  const absorbed = sum(ours.map((r) => parseExact(r.absorbedRetailUsd)));
  const ids = new Set(ours.map((r) => r.accountingEventId));
  const discounts = sum((input.discounts ?? []).filter((x) => ids.has(x.accountingEventId)).map((x) => parseDecimal(x.amountUsd)));
  const refunds = sum((input.refunds ?? []).filter((x) => ids.has(x.accountingEventId)).map((x) => parseExact(x.amountUsd)));
  // Retail is cost ÷ 0.75, so the list cost of retail R is R × 0.75.
  const lineRetail = sum(ours.flatMap((r) => r.lines.filter((l) => l.retailUsd !== null).map((l) => parseExact(l.retailUsd!))));
  const listCost = mul(lineRetail, RETAIL_DIVISOR);
  const perNeuron = div(parseDecimal(NEURON_COST_PER_THOUSAND), fromInteger(1000));
  const freeNeurons = Object.keys(input.neuronsByDay ?? {}).map((day) => {
    const used = input.neuronsByDay![day];
    if (!Number.isSafeInteger(used) || used < 0) throw new RangeError(`Invalid neuron count for ${day}`);
    return fromInteger(Math.min(used, input.card.freeNeuronsPerDay));
  });
  const freeCredit = mul(sum(freeNeurons), perNeuron);
  const net = sub(sub(charged, discounts), refunds);
  const providerCost = cmp(sub(listCost, freeCredit), ZERO) < 0 ? ZERO : sub(listCost, freeCredit);
  return {
    rateVersion: input.card.version,
    receipts: ours.length,
    unresolvedReceipts: ours.filter((r) => r.status === "unresolved").map((r) => r.accountingEventId).sort(),
    listRetailUsd: toExactString(charged),
    discountsUsd: toExactString(discounts),
    refundsUsd: toExactString(refunds),
    netRetailUsd: toExactString(net),
    absorbedRetailUsd: toExactString(absorbed),
    providerListCostUsd: toExactString(listCost),
    freeAllocationCreditUsd: toExactString(freeCredit),
    expectedGrossProfitUsd: toExactString(sub(charged, mul(charged, RETAIL_DIVISOR))),
    realizedGrossProfitUsd: toExactString(sub(net, providerCost)),
  };
}

