import { z } from "zod";
import { add, div, mul, parseDecimal, sub, sum, toFixed } from "./pricing/exact";

const decimal = z.string().regex(/^\d{1,10}(?:\.\d{1,6})?$/, "Enter a decimal without a currency symbol");
const currency = z.string().regex(/^[A-Z]{3}$/, "Enter a three-letter currency code");
const label = z.string().trim().min(1).max(100);
const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const opaqueId = z.string().regex(/^[0-9a-f]{64}$/);

const quote = z.object({
  unitCost: decimal,
  currency,
  basis: z.enum(["supplier-quote", "allowance"]),
  source: label,
  validUntil: z.iso.date().nullable(),
}).strict().refine(row => row.basis !== "supplier-quote" || row.validUntil !== null, "A supplier quote needs an expiry date");

export const estimateLineSchema = z.object({
  id: identifier,
  label,
  clientLabel: label.nullable(),
  quantity: decimal.refine(value => Number(value) > 0, "Quantity must be greater than zero"),
  unit: z.enum(["each", "m", "m²", "hour", "day", "lot"]),
  method: z.enum(["purchase", "hire", "reuse", "labour"]).optional(),
  wastePercent: decimal.refine(value => Number(value) <= 100, "Waste allowance must be between 0 and 100 percent").optional(),
  quote: quote.nullable(),
  leadDays: z.object({ minimum: z.number().int().min(0).max(3650), maximum: z.number().int().min(0).max(3650), basis: z.enum(["supplier", "assumed"]) })
    .strict().refine(range => range.maximum >= range.minimum).nullable(),
  internalNote: z.string().max(300),
  /** The object of `take` this line prices (#572). Object ids are opaque, so this is not `identifier`. */
  componentId: z.string().min(1).max(100).optional(),
}).strict();

export const MAX_ESTIMATE_LINES = 100;
export const estimateSchema = z.object({
  version: z.literal(1),
  label,
  asOf: z.iso.date(),
  currency,
  previousId: opaqueId.nullable(),
  /** The frozen take whose components some lines price (#572). */
  take: z.object({ sceneId: z.string().min(1).max(100), takeId: z.string().min(1).max(100) }).strict().optional(),
  lines: z.array(estimateLineSchema).min(1).max(MAX_ESTIMATE_LINES),
  exchangeRates: z.array(z.object({
    from: currency, rate: decimal.refine(value => Number(value) > 0), date: z.iso.date(), source: label,
  }).strict()).max(20),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.lines.map(line => line.id)).size !== value.lines.length)
    ctx.addIssue({ code: "custom", path: ["lines"], message: "Each estimate line needs a unique ID" });
  if (new Set(value.exchangeRates.map(rate => rate.from)).size !== value.exchangeRates.length)
    ctx.addIssue({ code: "custom", path: ["exchangeRates"], message: "Supply one rate per source currency" });
  const priced = value.lines.flatMap(line => line.componentId ?? []);
  if (new Set(priced).size !== priced.length)
    ctx.addIssue({ code: "custom", path: ["lines"], message: "Each component of a take has one line" });
  if (priced.length && !value.take)
    ctx.addIssue({ code: "custom", path: ["take"], message: "Choose the take these components come from" });
  value.exchangeRates.forEach((rate, index) => {
    if (rate.date > value.asOf || rate.from === value.currency)
      ctx.addIssue({ code: "custom", path: ["exchangeRates", index], message: "A rate must be dated on or before the estimate and convert another currency" });
  });
});
export type ProjectEstimate = z.infer<typeof estimateSchema>;
export type EstimateLine = z.infer<typeof estimateLineSchema>;
export interface EstimateVersion {
  id: string;
  createdAt: string;
  estimate: ProjectEstimate;
}

function calculate(estimate: ProjectEstimate, client: boolean) {
  const lines = estimate.lines.filter(line => !client || line.clientLabel !== null).map(line => {
    const quote = line.quote;
    const expired = !!quote?.validUntil && quote.validUntil < estimate.asOf;
    const fx = quote && quote.currency !== estimate.currency ? estimate.exchangeRates.find(rate => rate.from === quote.currency) : null;
    const status = !quote ? "unquoted" : expired ? "quote expired" : quote.currency !== estimate.currency && !fx ? "exchange rate missing" : "priced";
    const quantity = parseDecimal(line.quantity);
    const pricedQuantity = line.wastePercent === undefined ? quantity
      : mul(quantity, add(parseDecimal("1"), div(parseDecimal(line.wastePercent), parseDecimal("100"))));
    const amount = quote && status === "priced"
      ? mul(mul(parseDecimal(quote.unitCost), pricedQuantity), fx ? parseDecimal(fx.rate) : parseDecimal("1")) : null;
    // A supplier lead-time claim expires with its source. Authored assumptions remain explicit.
    const lead = line.leadDays?.basis === "supplier" && (!quote || expired) ? null : line.leadDays;
    return { line, status, amount, lead };
  });
  const subtotal = sum(lines.flatMap(row => row.amount === null ? [] : [row.amount]));
  const total = lines.length && lines.every(row => row.amount !== null) ? subtotal : null;
  const present = lines.flatMap(row => row.lead ? [row.lead] : []);
  const lead = lines.length && present.length === lines.length ? {
    minimum: Math.max(...present.map(value => value.minimum)),
    maximum: Math.max(...present.map(value => value.maximum)),
    assumed: present.some(value => value.basis === "assumed"),
  } : null;
  return { lines, subtotal, total, lead };
}

export function estimateSummary(estimate: ProjectEstimate, previous?: ProjectEstimate) {
  const current = calculate(estimate, false);
  const earlier = previous && calculate(previous, false);
  const prior = new Map(previous?.lines.map(line => [line.id, line]));
  const changes = current.lines.map(({ line }) => ({
    id: line.id,
    change: !prior.has(line.id) ? "added" : JSON.stringify(prior.get(line.id)) === JSON.stringify(line) ? "unchanged" : "changed",
  }));
  const currentIds = new Set(estimate.lines.map(line => line.id));
  return {
    rows: current.lines.map(({ line, amount, status, lead }) => ({ id: line.id, status, amount: amount && toFixed(amount, 2), lead })),
    subtotal: toFixed(current.subtotal, 2), total: current.total && toFixed(current.total, 2), lead: current.lead,
    delta: current.total && earlier?.total && previous?.currency === estimate.currency
      ? toFixed(sub(current.total, earlier.total), 2) : null,
    changes,
    removed: previous?.lines.filter(line => !currentIds.has(line.id)).map(line => line.id) ?? [],
  };
}

/** Share output is a closed projection. Internal quotes, FX, notes and identifiers stay in the owner snapshot. */
export function clientEstimate(estimate: ProjectEstimate) {
  const calculation = calculate(estimate, true);
  return {
    asOf: estimate.asOf, currency: estimate.currency,
    leadAssumption: "Work in parallel from ordering. Lead times are business days.",
    rows: calculation.lines.map(({ line, amount, lead }) => ({
      item: line.clientLabel!, quantity: line.quantity, unit: line.unit,
      amount: amount && toFixed(amount, 2), lead,
    })),
    subtotal: toFixed(calculation.subtotal, 2),
    total: calculation.total && toFixed(calculation.total, 2), lead: calculation.lead,
  };
}

/** A lead time in words, for the owner and the client alike. */
export const leadText = (lead: { minimum: number; maximum: number; assumed?: boolean } | null) => lead
  ? `${lead.minimum}–${lead.maximum} business days${lead.assumed ? " · assumed" : ""}` : "Unknown lead time";

export function clientEstimateCsv(estimate: ReturnType<typeof clientEstimate>) {
  const cell = (value: string) => `"${(/^[\s]*[=+\-@]/.test(value) ? "'" + value : value).replace(/"/g, '""')}"`;
  return [
    ["As of", estimate.asOf, "Currency", estimate.currency],
    ["Item", "Quantity", "Unit", "Estimated amount", "Lead time (business days)", "Lead basis"],
    ...estimate.rows.map(row => [row.item, row.quantity, row.unit, row.amount ?? "Unpriced",
      row.lead ? `${row.lead.minimum}–${row.lead.maximum}` : "Unknown", row.lead?.basis ?? ""]),
    ["Priced subtotal", estimate.subtotal], ["Estimate total", estimate.total ?? "Unpriced"],
    ["Lead time assumption", estimate.leadAssumption],
  ].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
