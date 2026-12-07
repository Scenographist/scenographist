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
  // Image to layout on our SAM 3D worker (#31), priced at its upper bound:
  // 12 objects at about 30 s each plus a 60 s cold start is 420 GPU seconds,
  // at RunPod Serverless flex A100 $0.00076/s (search excerpt, not read at
  // source) that is $0.32 = 16 credits. Provisional until the owner picks the
  // host and GPU; the sam3d register row is unconfirmed until then.
  { kind: "image_layout", provider: "sam3d", quality: "draft", credits: 16, minutes: 5 },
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
