/**
 * Credits and prices (#9). One credit is the product's unit of generation
 * spend. Each row prices one run of a job kind on a provider at a quality,
 * with a minutes estimate. Other issues add rows here (world in #12); there is
 * no second price table. Prices are derived from the provider costs recorded in
 * docs/providers.md and stay provisional while those rows are unconfirmed.
 */
import type { Quality } from "../../shared/dress";
import { badRequest, serviceUnavailable } from "../lib/errors";

/** One credit: the unit shown to designers. Roughly US$0.02 of provider cost. */
export const CREDIT = { name: "credits", usd: 0.02 } as const;

export interface PriceRow {
  kind: string;
  provider: string;
  quality: Quality;
  credits: number;
  minutes: number;
  /** Work that starts from a picture. It costs the provider more, so it never uses the price for text. */
  reference?: true;
}

/** Kept on every reservation. Change it whenever a row below changes. */
export const PRICE_LIST_VERSION = "2026-12-provisional-1";

export const priceTable: PriceRow[] = [
  // Meshy: draft = preview task (20 Meshy credits); final = preview + refine (30).
  { kind: "object", provider: "meshy", quality: "draft", credits: 20, minutes: 2 },
  { kind: "object", provider: "meshy", quality: "final", credits: 30, minutes: 5 },
  // Tripo v3: untextured / textured text-to-model.
  { kind: "object", provider: "tripo", quality: "draft", credits: 5, minutes: 1 },
  { kind: "object", provider: "tripo", quality: "final", credits: 10, minutes: 2 },
  // World API (#12), at $1 per 1,250 provider credits. Final is marble-1.1
  // (1,500 base = $1.20) priced at the reported maximum per world, $2.48;
  // Draft is the draft model (150 base = $0.12) scaled by the same headroom.
  // Provisional until the register row for worldlabs is confirmed (#8).
  { kind: "world", provider: "worldlabs", quality: "draft", credits: 13, minutes: 1 },
  { kind: "world", provider: "worldlabs", quality: "final", credits: 124, minutes: 5 },
  // Brief breakdown (#6): one Workers AI call. Llama 3.1 8B at $0.282 / M input
  // and $0.827 / M output tokens; the 4,096-token output budget plus a script
  // page is under $0.01, so one credit covers it. The vision model (Mistral
  // Small 3.1: $0.351 / $0.555 per M tokens) also reads up to six images; two
  // credits leave room for the image tokens. Quality is not a choice here; the
  // row uses "draft".
  { kind: "breakdown", provider: "workersai", quality: "draft", credits: 1, minutes: 1 },
  { kind: "breakdown", provider: "workersai-vision", quality: "draft", credits: 2, minutes: 1 },
  // Objects and worlds that start from a picture (`reference: true`) have no row:
  // the owner has approved no price for them (docs/platform-owner-decisions.md, P30).
  // Without one they are refused. Its credits are also what the spend limit counts.
  // SAM 3D image_layout has no production price until the owner records
  // measured GPU seconds and approves a row. No guessed price is offered.
];

/**
 * Whether Studio jobs priced above (objects and worlds) may be sent (#360).
 *
 * Those prices are provisional. Without this, setting a provider's key would
 * be enough for any account to spend without limit. It stays false until the
 * owner approves the prices.
 *
 * `charge` makes every job need an approved price and reserve its credits within
 * the approved spend ceiling (job-credits.ts). Only tests of what a job does turn it off.
 */
export const studioJobs = { approved: false, charge: true };

/** Whether a generation request, or its stored JSON, makes an object or world from a picture. */
export function startsFromPicture(request: unknown): boolean {
  const { kind, referenceKey } = ((typeof request === "string" ? JSON.parse(request) : request) ?? {}) as { kind?: string; referenceKey?: unknown };
  return (kind === "object" || kind === "world") && !!referenceKey;
}

export const findPrice = (kind: string, provider: string, quality: Quality, reference = false) =>
  priceTable.find((r) => r.kind === kind && r.provider === provider && r.quality === quality && !!r.reference === reference);

export function priceFor(
  kind: string,
  provider: string,
  quality: Quality,
  reference = false,
): PriceRow {
  const row = findPrice(kind, provider, quality, reference);
  if (!row)
    throw badRequest(`No price for ${kind} on ${provider} at ${quality}${reference ? " from a picture" : ""}`);
  if (
    !Number.isFinite(row.credits) ||
    row.credits <= 0 ||
    !Number.isFinite(row.minutes) ||
    row.minutes <= 0
  )
    throw serviceUnavailable("The recorded provider quote is invalid");
  return row;
}

/**
 * The most that may be spent in a rolling period, by one account and by
 * everyone together (#547). The owner has approved none, so work that needs a
 * confirmed price stays off. Both limits count reserved and unresolved credits.
 */
export interface SpendCeiling {
  accountCredits: number;
  totalCredits: number;
  days: number;
}
export const spendCeiling: { approved: SpendCeiling | null } = { approved: null };

/** The approved ceiling, or null when there is none or a value in it is not usable. */
export function approvedCeiling(): SpendCeiling | null {
  const ceiling = spendCeiling.approved;
  return ceiling && [ceiling.accountCredits, ceiling.totalCredits, ceiling.days].every((n) => Number.isSafeInteger(n) && n > 0)
    ? ceiling
    : null;
}

export interface EstimateItem {
  objectId: string;
  kind: string;
  provider: string;
  quality: Quality;
  reference?: boolean;
}
export function estimate(items: EstimateItem[]) {
  const objects = items.map((item) => {
    const row = priceFor(item.kind, item.provider, item.quality, item.reference);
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
