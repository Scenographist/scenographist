/**
 * Versioned retail rate catalog for Cloudflare model usage (#361, P1).
 *
 * One catalog feeds model selection, estimates, preauthorization, receipts
 * and admin reconciliation. Each card is immutable: a new price is a new
 * version with its own effective interval, never an edit. Retail for a
 * published Cloudflare unit cost C is C ÷ 0.75 (25% model gross margin),
 * computed exactly. Owned-GPU tariffs, subscriptions and signup allowances are
 * separate decisions and cannot enter a card (hosting is fixed to Workers AI).
 */
import { type Exact, div, mul, parseDecimal } from "./exact";

export const MODEL_GROSS_MARGIN = "0.25";
/** Retail = cost ÷ (1 − margin) = cost ÷ 0.75 = cost × 4 ⁄ 3. */
export const RETAIL_DIVISOR = parseDecimal("0.75");

export const SUPPORTED_CURRENCIES = ["USD"] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

/** Units exactly as Cloudflare publishes them. */
export type RateUnit = "input-token" | "cached-input-token" | "output-token" | "tile-512" | "step" | "neuron";
export const RATE_UNITS: readonly RateUnit[] = ["input-token", "cached-input-token", "output-token", "tile-512", "step", "neuron"];

export interface RateEntry {
  /** Exact Workers AI model ID, e.g. "@cf/mistralai/mistral-small-3.1-24b-instruct". */
  model: string;
  hosting: "cloudflare-workers-ai";
  unit: RateUnit;
  /** The quantity the published cost applies to: 1,000,000 tokens, 1 tile, 1,000 neurons. */
  per: number;
  currency: Currency;
  /** Published cost for `per` units, as a decimal string (never a float). */
  cost: string;
  /** Cloudflare's published neuron equivalent for `per` units, telemetry only. */
  neuronsPer?: string;
}

export interface RateCard {
  version: string;
  /** "verified": read from Cloudflare's published source. "fixture": tests only, never quoted live. */
  kind: "verified" | "fixture";
  /** ISO-8601 instant from which the card applies (inclusive). */
  effectiveFrom: string;
  /** ISO-8601 instant at which a later card took over (exclusive), if any. */
  effectiveTo?: string;
  currency: Currency;
  source: { url: string; docsSource: string; retrievedAt: string; sha256: string };
  /** Cloudflare's daily free allocation. A provider-cost matter; never a retail line. */
  freeNeuronsPerDay: number;
  entries: readonly RateEntry[];
}

/** The dollar-to-credit conversion customers see. A separate, versioned approval. */
export interface CreditConversion {
  version: string;
  usdPerCredit: string;
  approved: boolean;
  note: string;
}

export type CatalogProblem =
  | "duplicate-entry"
  | "unsupported-currency"
  | "unsupported-hosting"
  | "unknown-unit"
  | "invalid-cost"
  | "invalid-per"
  | "invalid-interval"
  | "duplicate-version";

export class CatalogError extends Error {
  constructor(readonly problem: CatalogProblem, message: string) {
    super(message);
  }
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Rejects anything a quote could misprice. Returns a deep-frozen card. */
export function validateCard(card: RateCard): RateCard {
  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(card.currency))
    throw new CatalogError("unsupported-currency", `Unsupported currency ${card.currency} on ${card.version}`);
  if (!ISO.test(card.effectiveFrom) || (card.effectiveTo !== undefined && (!ISO.test(card.effectiveTo) || card.effectiveTo <= card.effectiveFrom)))
    throw new CatalogError("invalid-interval", `Invalid effective interval on ${card.version}`);
  const seen = new Set<string>();
  for (const e of card.entries) {
    if (e.hosting !== "cloudflare-workers-ai")
      throw new CatalogError("unsupported-hosting", `${e.model}: only Cloudflare Workers AI usage is priced here`);
    if (!RATE_UNITS.includes(e.unit)) throw new CatalogError("unknown-unit", `${e.model}: unknown unit ${e.unit}`);
    if (e.currency !== card.currency)
      throw new CatalogError("unsupported-currency", `${e.model} ${e.unit}: ${e.currency} on a ${card.currency} card`);
    if (!Number.isSafeInteger(e.per) || e.per <= 0) throw new CatalogError("invalid-per", `${e.model} ${e.unit}: per must be a positive integer`);
    let cost: Exact;
    try {
      cost = parseDecimal(e.cost);
    } catch {
      throw new CatalogError("invalid-cost", `${e.model} ${e.unit}: cost must be a decimal string`);
    }
    if (cost.n <= BigInt(0)) throw new CatalogError("invalid-cost", `${e.model} ${e.unit}: cost must be positive`);
    const key = `${e.model}\u0000${e.unit}`;
    if (seen.has(key)) throw new CatalogError("duplicate-entry", `${e.model} ${e.unit} appears twice in ${card.version}`);
    seen.add(key);
  }
  return deepFreeze(structuredClone(card));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

export interface Catalog {
  cards: readonly RateCard[];
  conversions: readonly CreditConversion[];
}

export function createCatalog(cards: RateCard[], conversions: CreditConversion[] = []): Catalog {
  const versions = new Set<string>();
  const frozen = cards.map((c) => {
    if (versions.has(c.version)) throw new CatalogError("duplicate-version", `Version ${c.version} appears twice`);
    versions.add(c.version);
    return validateCard(c);
  });
  return deepFreeze({ cards: frozen, conversions: conversions.map((c) => ({ ...c })) });
}

export type RateLookup =
  | { ok: true; card: RateCard; entry: RateEntry; costPerUnit: Exact; retailPerUnit: Exact }
  | { ok: false; reason: "unknown-version" | "fixture-not-allowed" | "unknown-model" | "unknown-unit" };

/** Retail per published unit: cost ÷ 0.75, exact. */
export function retailFor(cost: Exact): Exact {
  return div(cost, RETAIL_DIVISOR);
}

export function cardByVersion(catalog: Catalog, version: string): RateCard | undefined {
  return catalog.cards.find((c) => c.version === version);
}

/** The card in force at `at` (ISO instant), ignoring fixtures unless asked. */
export function cardAt(catalog: Catalog, at: string, opts: { allowFixtures?: boolean } = {}): RateCard | undefined {
  return catalog.cards.find(
    (c) => (opts.allowFixtures || c.kind === "verified") && c.effectiveFrom <= at && (c.effectiveTo === undefined || at < c.effectiveTo),
  );
}

/** The single lookup used by model selection, estimates and receipts. Unknown is unavailable, never free. */
export function lookupRate(
  catalog: Catalog,
  version: string,
  model: string,
  unit: string,
  opts: { allowFixtures?: boolean } = {},
): RateLookup {
  const card = cardByVersion(catalog, version);
  if (!card) return { ok: false, reason: "unknown-version" };
  if (card.kind === "fixture" && !opts.allowFixtures) return { ok: false, reason: "fixture-not-allowed" };
  const forModel = card.entries.filter((e) => e.model === model);
  if (forModel.length === 0) return { ok: false, reason: "unknown-model" };
  const entry = forModel.find((e) => e.unit === unit);
  if (!entry) return { ok: false, reason: "unknown-unit" };
  const costPerUnit = div(parseDecimal(entry.cost), parseDecimal(String(entry.per)));
  return { ok: true, card, entry, costPerUnit, retailPerUnit: retailFor(costPerUnit) };
}

/** Models a card can price, for model pickers: anything absent is shown as unavailable. */
export function pricedModels(card: RateCard): string[] {
  return Array.from(new Set(card.entries.map((e) => e.model))).sort();
}

export const costOf = (lookup: Extract<RateLookup, { ok: true }>, quantity: Exact) => mul(lookup.costPerUnit, quantity);
export const retailOf = (lookup: Extract<RateLookup, { ok: true }>, quantity: Exact) => mul(lookup.retailPerUnit, quantity);
