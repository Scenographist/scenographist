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

export const scopeOf = (lines: Pick<UsageLine, "model" | "unit">[]) =>
  Array.from(new Set(lines.map((l) => `${l.model} ${l.unit}`))).sort();

/** The price in microcredits, rounded up once at the end. Null when any line has no usable price. */
export function priceUsage(tariff: Tariff, lines: UsageLine[]): number | null {
  let total: Exact = ZERO;
  for (const line of lines) {
    const row = tariff.rows.find((r) => r.model === line.model && r.unit === line.unit);
    if (!row || !Number.isSafeInteger(row.per) || row.per <= 0) return null;
    const credits = parseDecimal(row.credits);
    if (credits.n <= BigInt(0)) return null;
    total = add(total, mul(div(credits, fromInteger(row.per)), fromInteger(line.quantity)));
  }
  const micro = Number(round(mul(total, fromInteger(1_000_000)), 0, "up").n);
  return Number.isSafeInteger(micro) ? micro : null;
}
