/**
 * Prices for work on Scenographist's own models and machines (#1192).
 *
 * A tariff is never edited: a new price is a new version. A reservation keeps
 * the version it was made at, and is settled at that version. The list is empty
 * because no price is approved (#1239, #1240), so metered work cannot be quoted.
 */
import { add, div, fromInteger, mul, parseDecimal, round, ZERO, type Exact } from "./exact";
import type { UsageUnit } from "../usage";

export interface TariffRow {
  model: string;
  unit: UsageUnit;
  /** How many units `credits` buys. */
  per: number;
  /** A decimal in text, never a float. */
  credits: string;
}

export interface Tariff {
  version: string;
  /** ISO time from which new quotes use it. */
  effectiveFrom: string;
  /** Who approved it, when, and where that is written. Without it nothing is quoted. */
  approval: { by: string; on: string; record: string } | null;
  /** Who pays for an attempt that gave no usable result. */
  failedAttempts: "operator" | "customer";
  rows: readonly TariffRow[];
}

export const tariffs: Tariff[] = [];

/** The newest approved tariff in force, or null. */
export function currentTariff(at = new Date().toISOString()): Tariff | null {
  return tariffs.filter((t) => t.approval && t.effectiveFrom <= at)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0] ?? null;
}

/** For settling: the version that was agreed, also when a newer one is in force. */
export const tariffByVersion = (version: string) => tariffs.find((t) => t.version === version) ?? null;

export interface UsageLine { model: string; unit: string; quantity: number }

/** The most one attempt may use, by "model unit". A quote is priced from it and use is held against it. */
export type UsageLimits = Record<string, number>;
export const usagePair = (line: Pick<UsageLine, "model" | "unit">) => `${line.model} ${line.unit}`;
export const limitsOf = (lines: UsageLine[]): UsageLimits =>
  Object.fromEntries(lines.map((l) => [usagePair(l), l.quantity] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
const linesOf = (limits: UsageLimits) => Object.entries(limits).map(([pair, quantity]) => {
  const at = pair.lastIndexOf(" ");
  return { model: pair.slice(0, at), unit: pair.slice(at + 1), quantity };
});

/**
 * Why a metered amount may not be reserved, or null. An attempt reports one
 * model, so a job of two models could never be settled.
 */
export function quoteProblem(version: string | undefined, limits: UsageLimits, capMicrocredits: number): string | null {
  const tariff = version === undefined ? null : tariffByVersion(version), lines = linesOf(limits);
  if (!tariff) return "Unknown price version";
  if (new Set(lines.map((l) => l.model)).size !== 1) return "A metered job has exactly one model";
  if (lines.some((l) => !Number.isSafeInteger(l.quantity) || l.quantity <= 0)) return "Every unit needs a limit";
  const price = priceUsage(tariff, lines);
  if (price === null) return "A unit has no price";
  return price > capMicrocredits ? "The limits cost more than the reserved amount" : null;
}

/** The price in microcredits, rounded up once at the end. Null when any line has no usable price. */
export function priceUsage(tariff: Tariff, lines: UsageLine[]): number | null {
  let total: Exact = ZERO;
  for (const line of lines) {
    const row = tariff.rows.find((r) => r.model === line.model && r.unit === line.unit);
    if (!row || !Number.isSafeInteger(row.per) || row.per <= 0) return null;
    const credits = parseDecimal(row.credits);
    // Zero is a price: that unit is free on purpose. A missing row is not.
    if (credits.n < BigInt(0)) return null;
    total = add(total, mul(div(credits, fromInteger(row.per)), fromInteger(line.quantity)));
  }
  const micro = Number(round(mul(total, fromInteger(1_000_000)), 0, "up").n);
  return Number.isSafeInteger(micro) ? micro : null;
}
