import { explicitDimensions } from "@shared/breakdown-units";
import type { BreakdownRow } from "@shared/breakdown";
import { deterministicBreakdown } from "@shared/deterministic-breakdown";
import { axes, type Axis } from "./new-scene-sheet";

/**
 * A row as a server that records assumed sizes gives it: the assumed value of each
 * size nobody gave. Missing means not recorded, `{}` means that every size was given.
 * It is sent back only on a row that came with it, so a draft from before it stays "not recorded".
 */
export type PartRow = BreakdownRow & { assumedSize?: Partial<Record<Axis, number>> };
export type SizeSource = "From your words" | "Set by you" | "Assumed" | "Not recorded";

const same = (a: number, b: number | undefined) => b !== undefined && Math.abs(a - b) <= 1e-6;
/** The sizes nobody gave. A mark ends with the size it was made for. */
export const assumedAxes = ({ size, assumedSize }: PartRow): Axis[] => axes.filter((axis) => same(size[axis], assumedSize?.[axis]));

/** The size in a phrase that is a listed line: Name | type | quantity | sizes | material. */
function listedSize(phrase: string) {
  if (!/\|.*\|/.test(phrase)) return undefined;
  try { return deterministicBreakdown(phrase).rows[0]?.size; } catch { return undefined; }
}
/** Where each size of a part comes from, only as far as the draft says. */
export function sizeSources(row: PartRow, brief: string): Record<Axis, SizeSource> {
  const assumed = assumedAxes(row), { source, size } = row;
  // The words are looked at only for a size the draft calls given: they do not say it was taken from them.
  const phrase = row.assumedSize && source ? brief.slice(source.start, source.end) : "";
  const listed = listedSize(phrase);
  const stated = phrase && source ? explicitDimensions(brief, source) : [];
  const of = (axis: Axis): SizeSource => !row.assumedSize ? "Not recorded"
    : assumed.includes(axis) ? "Assumed"
    : same(size[axis], listed?.[axis]) || stated.some((one) => one.axis === axis && same(size[axis], one.metres)) ? "From your words"
    : "Set by you";
  return { width: of("width"), depth: of("depth"), height: of("height") };
}

/** Parts, not sizes and not objects: "6 parts · 4 with assumed sizes". */
export function sizeCount(rows: PartRow[]): string {
  const assumed = rows.filter((row) => assumedAxes(row).length).length, unknown = rows.filter((row) => !row.assumedSize).length;
  return [
    `${rows.length} part${rows.length === 1 ? "" : "s"}`,
    ...(assumed ? [`${assumed} with assumed sizes`] : unknown ? [] : ["no assumed sizes"]),
    ...(unknown === rows.length ? ["where the sizes come from is not recorded"] : unknown ? [`${unknown} not recorded`] : []),
  ].join(" · ");
}
