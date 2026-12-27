/**
 * #6: a deterministic local check of model sizes against dimensions the brief
 * states with an explicit unit. It runs only on model output, never on a
 * designer's edit, and makes no provider call.
 *
 * Checked: within the sentence that holds a row's verified source phrase, after
 * that phrase, exactly one "<number><unit> wide|deep|high|tall" statement per
 * axis, every number carrying m, cm, mm, ft or in (compounds such as
 * "4 ft 6 in" included), parsed by the existing `parseLength`.
 *
 * Not checked, because the text cannot establish the unit or the axis: bare
 * numbers ("3 wide"), "3 by 2 m", "long", approximations ("about", "roughly"),
 * ranges ("2-3 m", "2 to 3 m"), limits ("up to", "at least"), two statements
 * for one axis, statements before the phrase or in another sentence, and rows
 * whose source phrase is not verified (assumed). Those rows keep today's
 * behaviour, and only the designer's review or authored labels can catch them.
 */
import { AXES as SIZES, type AssumedSize } from "./assumed-sizes";
import { deterministicBreakdown } from "./deterministic-breakdown";
import { parseLength, METRES_PER_FOOT, METRES_PER_INCH } from "./units";

export type Axis = "width" | "depth" | "height";
export interface ExplicitDimension { axis: Axis; metres: number; text: string; start: number; end: number }
export interface UnitConflict {
  element: string;
  axis: Axis;
  stated: string;
  statedMetres: number;
  returnedMetres: number;
  /** A recognised factor between the two values, or null for a different number. */
  signature: string | null;
}

const NUMBER = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
const UNIT = String.raw`(?:mm|cm|metres|metre|meters|meter|m|feet|foot|ft|inches|inch|in|'|")`;
const TERM = String.raw`${NUMBER}\s*${UNIT}`;
const STATEMENT = new RegExp(String.raw`(?<![\w.\-–/])((?:${TERM}\s*)+)(wide|deep|high|tall|long)\b`, "gi");
const AXES: Record<string, Axis | null> = { wide: "width", deep: "depth", high: "height", tall: "height", long: null };
// A qualifier or a range just before the number leaves the axis unchecked.
const HEDGE = /(?:\babout|\bapprox(?:imately|\.)?|\broughly|\baround|\bnearly|\balmost|\bup to|\bat least|\bat most|\bunder|\bover|\bmax(?:imum)?|\bmin(?:imum)?|~|±|\bor|\bto|[-–])\s*(?:\d+(?:\.\d+)?\s*(?:mm|cm|m|ft|in)?\s*)?$/i;

/** The sentence around `offset`; a full stop inside a number does not end it. */
function sentence(brief: string, from: number, to: number) {
  const ends = /[.!?](?!\d)|\n/g;
  let start = 0, end = brief.length, m: RegExpExecArray | null;
  while ((m = ends.exec(brief))) {
    if (m.index < from) start = m.index + 1;
    else if (m.index >= to) { end = m.index; break; }
  }
  return { start, end };
}

/** The statements that begin in brief[from, to), one per axis, read in the text from `open` to `end`. */
function statements(brief: string, open: number, end: number, from: number, to: number): ExplicitDimension[] {
  const text = brief.slice(open, end);
  const found: ExplicitDimension[] = [];
  const seen = new Map<Axis, number>();
  for (const m of Array.from(text.matchAll(STATEMENT))) {
    const axis = AXES[m[2].toLowerCase()];
    const start = open + m.index!;
    if (!axis || start < from || start >= to) continue;
    seen.set(axis, (seen.get(axis) ?? 0) + 1);
    if (HEDGE.test(text.slice(Math.max(0, m.index! - 16), m.index!))) { seen.set(axis, 99); continue; }
    const metres = parseLength(m[1].trim(), "metric");
    if (metres === null || !(metres > 0)) { seen.set(axis, 99); continue; }
    found.push({ axis, metres, text: m[0].trim(), start, end: start + m[0].length });
  }
  return found.filter(d => seen.get(d.axis) === 1);
}

/** Explicit-unit dimensions stated after a verified source phrase, one per axis. */
export function explicitDimensions(brief: string, source: { start: number; end: number }): ExplicitDimension[] {
  const { end } = sentence(brief, source.start, source.end);
  return statements(brief, source.end, end, source.end, end);
}

/** The size in the listed line that holds `at`: Name | type | quantity | sizes | material. */
function listedSize(brief: string, at: number) {
  const line = brief.slice(brief.lastIndexOf("\n", at - 1) + 1).split("\n", 1)[0];
  if (!/\|.*\|/.test(line)) return undefined;
  try { return deterministicBreakdown(line).rows[0]?.size; } catch { return undefined; }
}

/** The axes whose value the brief gives: in the row's phrase, after it, or in its listed line.
 * Wider than the conflict check, which refuses a run and so reads only the words after the phrase. */
export function statedAxes(size: Record<Axis, number>, source: { start: number; end: number } | null, brief: string): Axis[] {
  if (!source) return [];
  const { start, end } = sentence(brief, source.start, source.end);
  const stated = [...statements(brief, start, end, source.start, source.end), ...explicitDimensions(brief, source)];
  const listed = listedSize(brief, source.start);
  return SIZES.filter((axis) =>
    (listed && close(size[axis], listed[axis])) || stated.some((one) => one.axis === axis && close(size[axis], one.metres)));
}

/** The sizes a model filled in: each axis its brief does not state for the row,
 * and all three without a phrase. */
export function unstatedSizes(size: Record<Axis, number>, source: { start: number; end: number } | null, brief: string): AssumedSize {
  const stated = statedAxes(size, source, brief);
  return Object.fromEntries(SIZES.filter((axis) => !stated.includes(axis)).map((axis) => [axis, size[axis]]));
}

const SIGNATURES: [number, string][] = [
  [100, "centimetres read as metres"], [1000, "millimetres read as metres"], [10, "off by a factor of ten"],
  [1 / METRES_PER_FOOT, "feet read as metres"], [1 / METRES_PER_INCH, "inches read as metres"],
  [0.01, "converted to centimetres twice"], [0.001, "converted to millimetres twice"], [0.1, "off by a factor of ten"],
  [METRES_PER_FOOT, "converted from feet twice"], [METRES_PER_INCH, "converted from inches twice"],
];
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.0005, Math.abs(b) * 1e-6);

/** Rows whose size contradicts a dimension the brief states with an explicit unit. */
export function explicitUnitConflicts(
  rows: { element: string; size: Record<Axis, number>; source: { start: number; end: number } | null }[],
  brief: string,
): UnitConflict[] {
  const conflicts: UnitConflict[] = [];
  for (const row of rows) {
    if (!row.source) continue;
    for (const d of explicitDimensions(brief, row.source)) {
      const returned = row.size[d.axis];
      if (close(returned, d.metres)) continue;
      const hit = SIGNATURES.find(([factor]) => close(returned, d.metres * factor));
      conflicts.push({ element: row.element, axis: d.axis, stated: d.text, statedMetres: d.metres, returnedMetres: returned, signature: hit?.[1] ?? null });
    }
  }
  return conflicts;
}

export function describeUnitConflict(c: UnitConflict) {
  return `${c.element} ${c.axis} is ${c.returnedMetres} m but the brief states "${c.stated}" (${Number(c.statedMetres.toFixed(6))} m)${c.signature ? `: ${c.signature}` : ""}`;
}
