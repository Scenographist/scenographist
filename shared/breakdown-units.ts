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

/** Explicit-unit dimensions stated after a verified source phrase, one per axis. */
export function explicitDimensions(brief: string, source: { start: number; end: number }): ExplicitDimension[] {
  const { end } = sentence(brief, source.start, source.end);
  const tail = brief.slice(source.end, end);
  const found: ExplicitDimension[] = [];
  const seen = new Map<Axis, number>();
  for (const m of Array.from(tail.matchAll(STATEMENT))) {
    const axis = AXES[m[2].toLowerCase()];
    if (!axis) continue;
    seen.set(axis, (seen.get(axis) ?? 0) + 1);
    if (HEDGE.test(tail.slice(Math.max(0, m.index! - 16), m.index!))) { seen.set(axis, 99); continue; }
    const metres = parseLength(m[1].trim(), "metric");
    if (metres === null || !(metres > 0)) { seen.set(axis, 99); continue; }
    const start = source.end + m.index!;
    found.push({ axis, metres, text: m[0].trim(), start, end: start + m[0].length });
  }
  return found.filter(d => seen.get(d.axis) === 1);
}

/** The sizes a model filled in: each axis its brief does not state after the row's phrase,
 * and all three without a phrase. */
export function unstatedSizes(size: Record<Axis, number>, source: { start: number; end: number } | null, brief: string): AssumedSize {
  const stated = source ? explicitDimensions(brief, source).map((d) => d.axis) : [];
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
