/**
 * Credits and prices (#9). One credit is the product's unit of generation
 * spend. Each row prices one run of a job kind on a provider at a quality,
 * with a minutes estimate. Other issues add rows here (world in #12); there is
 * no second price table. Prices are derived from the provider costs recorded in
 * docs/providers.md and stay provisional while those rows are unconfirmed.
 */
import type { Quality } from "../../shared/dress";
import { badRequest } from "../lib/errors";

/** One credit: the unit shown to designers. Roughly US$0.02 of provider cost. */
export const CREDIT = { name: "credits", usd: 0.02 } as const;

export interface PriceRow {
  kind: string;
  provider: string;
  quality: Quality;
  credits: number;
  minutes: number;
}

export const priceTable: PriceRow[] = [
  // Meshy: draft = preview task (20 Meshy credits); final = preview + refine (30).
  { kind: "object", provider: "meshy", quality: "draft", credits: 20, minutes: 2 },
  { kind: "object", provider: "meshy", quality: "final", credits: 30, minutes: 5 },
  // Tripo v3: untextured / textured text-to-model.
  { kind: "object", provider: "tripo", quality: "draft", credits: 5, minutes: 1 },
  { kind: "object", provider: "tripo", quality: "final", credits: 10, minutes: 2 },
];

export function priceFor(kind: string, provider: string, quality: Quality): PriceRow {
  const row = priceTable.find(
    (r) => r.kind === kind && r.provider === provider && r.quality === quality,
  );
  if (!row) throw badRequest(`No price for ${kind} on ${provider} at ${quality}`);
  return row;
}

export interface EstimateItem {
  objectId: string;
  kind: string;
  provider: string;
  quality: Quality;
}
export function estimate(items: EstimateItem[]) {
  const objects = items.map((item) => {
    const row = priceFor(item.kind, item.provider, item.quality);
    return {
      objectId: item.objectId,
      provider: item.provider,
      quality: item.quality,
      credits: row.credits,
      minutes: row.minutes,
    };
  });
  return {
    objects,
    totalCredits: objects.reduce((sum, o) => sum + o.credits, 0),
    // Jobs run in parallel up to the per-user cap; the longest is a lower bound.
    totalMinutes: objects.reduce((max, o) => Math.max(max, o.minutes), 0),
    unit: CREDIT.name,
    usdPerCredit: CREDIT.usd,
  };
}
