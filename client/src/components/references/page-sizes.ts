import type { PageViewport, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { parseLength } from "@shared/units";
import type { Region } from "./sheet";
import type { DrawnUnit } from "./statement-words";

/** One size on a line. What the line leaves open stays empty, for the person to fill in. */
export interface FoundSize {
  written: string;
  /** With a point, as the form takes it. Empty when the digits can be read in two ways, such as 1,250. */
  size: string;
  unit: DrawnUnit | "";
}
export interface SizeLine { text: string; region: Region; sizes: FoundSize[] }

/** More lines than this are counted and not listed. */
export const MAX_LINES = 50;
/** The most a statement can hold. */
const MAX_TEXT = 2000;

const WIDE = "wide|high|deep|long|tall|thick|width|height|depth|length";
/** Digits with the separators of any country. */
const NUMBER = String.raw`(?:\d{1,3}(?:[.,' ]\d{3}(?!\d))+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)`;
const PARTED = String.raw`(?:\d+[ -]\d+\/\d+|\d+\/\d+|${NUMBER})`;
/** Not in the middle of a number or a word, nor a level below zero. The x of 800x1200 is no word. */
const START = String.raw`(?<![\d.,/]|(?![xø])\p{L}|(?<![\d'"\p{L}])-)`;
/** An area, or a load on a length, is not a size. */
const END = String.raw`(?![\p{L}\d]|\s*[²³^]|\s*\/\s*\p{L})`;
const SIZE = new RegExp([
  String.raw`${START}(?<feet>${PARTED}\s*(?:'|(?:ft|feet|foot)\b\.?)\s*-?\s*${PARTED}\s*(?:"|(?:inches|inch|in)\b\.?))`,
  // "in" is a word too, so it counts only where a size would end.
  String.raw`${START}(?<number>${PARTED})(?:\s*|-)(?<unit>(?:millimet(?:er|re)s?|centimet(?:er|re)s?|met(?:er|re)s?|mm|cm|m|feet|foot|ft|inches|inch|in(?=\.|\s*(?:$|[,;:)=x]|${WIDE})))${END}|'(?!-?\d|s\b)|")`,
  String.raw`${START}(?<bare>${NUMBER})(?![.,/:'"]?\d|(?!x)\p{L}|\s*-\s*\d)`,
].join("|"), "giu");

const NOT_SIZES = [
  // Dates, and numbers of chapters: 12.03.2026, 2026-03-12, 3.2.1.
  /(?<!\d)\d+([./-])\d+(?:\1\d+)+/g,
  // Scales and times: 1:50, 1 : 50, 10:30.
  /\d+(?::| : )\d+(?:[.,:]\d+)*/g,
  // Sheets and codes: A-101, DR-A-0101, E1.02. An area such as 4.00 m2 is told apart below.
  new RegExp(String.raw`(?<![\p{L}\d])(?![xø]\d|(?:mm|cm|m|ft|in)[23]\b)\p{L}{1,4}(?:-\p{L}{1,4})*[-_]?\d[\w.-]*`, "giu"),
];
/** A number after one of these names something. */
const NAMED = /(?:\b(?:sheet|drawing|dwg|page|rev|revision|version|v|no|nr|item|detail|section|room|door|window|grid|fig|figure|date|scale|din|iso|en)\b[\s.:#]*|[€$£¥]\s*)$/i;
/** A number before one of these measures something else. */
const OTHER = new RegExp(String.raw`^\s*(?:[%‰°²³€$£¥]|(?:mm|cm|m|ft|in|sq|sqm|km|dm|yd|ha|l|kg|g|t|kn|n|w|kw|v|kv|a|ma|hz|khz|k|lx|lux|lm|cd|db|pa|bar|s|sec|min|h|hrs?|hours|am|pm|usd|eur|gbp|pcs)(?![\p{L}])|(?:mm|cm|m|ft|in)\s*[\d²³^/])`, "iu");
const JOINED = new RegExp(String.raw`(?:[xø]|\b(?:${WIDE}))\s*[:=]?\s*$`, "i"), JOINS = new RegExp(String.raw`^\s*(?:x|(?:${WIDE})\b)`, "i");
const FRACTIONS: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8" };

/** One way to write what drawings write in several. */
const plain = (text: string) => text
  .replace(/“([^”“]*)”/g, " $1 ").replace(/(\d?)\s*([½¼¾⅛⅜⅝⅞])/g, (_: string, whole: string, part: string) => `${whole && `${whole} `}${FRACTIONS[part]}`)
  .replace(/⁄/g, "/").replace(/[′’‘´]/g, "'").replace(/[″”„]|''/g, '"').replace(/\s/g, " ").replace(/[−–—‐‑]/g, "-").replace(/[×✕]/g, "x").replace(/⌀/g, "Ø");

const unitNamed = (word: string): DrawnUnit =>
  /^(?:mm|milli)/i.test(word) ? "mm" : /^(?:cm|centi)/i.test(word) ? "cm" : /^m/i.test(word) ? "m" : /^(?:f|')/i.test(word) ? "ft" : "in";

/** The digits with a decimal point, or nothing when a separator may as well stand for thousands. */
function digits(number: string, unit: DrawnUnit | ""): string {
  if (number.includes("/")) return number.replace("-", " ");
  const signs = number.match(/[.,' ]/g) ?? [], last = signs.at(-1);
  if (!last) return number;
  if (/[' ]/.test(number)) return "";
  if (signs.length > 1) return last === signs[0] ? "" : number.replaceAll(signs[0]!, "").replace(",", ".");
  // 2.400 m is read as the form reads it: as thousands it would be longer than any size the form takes.
  const open = /^[1-9]\d{0,2}[.,]\d{3}$/.test(number) && !(last === "." && unit === "m");
  return open ? "" : number.replace(",", ".");
}

/** The sizes one line of text writes. Only the line itself is read: no unit is taken from elsewhere. */
export function sizesIn(text: string): FoundSize[] {
  const line = NOT_SIZES.reduce((now, not) => now.replace(not, (found) => "#".repeat(found.length)), plain(text));
  const found: (FoundSize & { from: number; to: number })[] = [];
  for (const match of Array.from(line.matchAll(SIZE))) {
    const { feet, number, unit: word, bare } = match.groups!, from = match.index, to = from + match[0].length;
    if (!/[1-9]/.test(match[0])) continue;
    if (bare) {
      const before = line.slice(0, from), after = line.slice(to);
      if (NAMED.test(before) || OTHER.test(after)) continue;
      const alone = !/[^\s()[\]~≈±+ø]/i.test(before + after) || JOINED.test(before) || JOINS.test(after);
      // Without a unit most numbers are something else: a size stands alone, beside an x or a word such as "wide", or has decimals.
      if (!(alone ? /^[1-9]\d{2,4}$|^\d+[.,]\d{1,3}$|^[1-9]\d{0,2}[ ']\d{3}$/ : /^\d+[.,]\d{2,3}$/).test(bare)) continue;
    }
    const unit = feet ? "ft" : word ? unitNamed(word) : "";
    found.push({ written: match[0], unit, from, to, size: feet ? feet.replace(/\b(ft|feet|foot|inches|inch|in)\./gi, "$1") : digits(number ?? bare, unit) });
  }
  // 1/4" = 1'-0" is a scale; 1.00 m = 3' 3 3/8" is one size written twice.
  const metres = ({ size, unit }: FoundSize) => (unit && size && parseLength(/['"a-z]/i.test(size) ? size : size + unit)) || 0;
  const scale = found.map((one, n) => {
    const next = found[n + 1], a = metres(one), b = next ? metres(next) : 0;
    return !!a && !!b && /^\s*=\s*$/.test(line.slice(one.to, next.from)) && Math.max(a / b, b / a) > 1.5;
  });
  return found.filter((one, n) => !scale[n] && !scale[n - 1] && found.findIndex((same) => same.written === one.written) === n)
    .map(({ written, size, unit }) => ({ written, size, unit }));
}

type Run = { str: string; transform: number[]; width: number; height: number };
type Placed = { str: string; /** Along the line, and across it. */ from: number; to: number; base: number; high: number };

/** The lines of a page as they are seen. A file may write one line in many pieces, in any order and direction. */
export function linesOf(items: Run[], viewport: Pick<PageViewport, "width" | "height" | "convertToViewportPoint">): { text: string; region: Region }[] {
  const turned = new Map<number, Placed[]>();
  for (const { str, transform: [a, b, c, d, x, y], width, height } of items) {
    const high = height || Math.hypot(c, d);
    if (!str.trim() || !high) continue;
    const angle = (Math.round(Math.atan2(b, a) * 180 / Math.PI) + 360) % 360, turn = angle * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    const from = x * cos + y * sin, run = { str, from, to: from + width, base: y * cos - x * sin, high };
    const runs = turned.get(angle);
    if (runs) runs.push(run); else turned.set(angle, [run]);
  }
  const lines: { text: string; region: Region }[] = [];
  const add = (runs: Placed[], angle: number) => {
    let text = "", end = 0;
    for (const { str, from, to, high } of runs) {
      text += (text && from - end > 0.2 * high ? " " : "") + str;
      end = to;
    }
    const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180), base = Math.min(...runs.map((run) => run.base)), high = Math.max(...runs.map((run) => run.high));
    // Letters such as g and the comma reach below the line they stand on.
    const corners = [runs[0].from, end].flatMap((s) => [base - high * 0.25, base + high].map((t) => viewport.convertToViewportPoint(s * cos - t * sin, s * sin + t * cos)));
    const part = (values: number[], whole: number) => values.map((value) => Math.min(1, Math.max(0, value / whole)));
    const xs = part(corners.map(([x]) => x), viewport.width), ys = part(corners.map(([, y]) => y), viewport.height);
    // Outwards to a tenth of a percent, as a dragged place is kept.
    const low = (values: number[]) => Math.floor(Math.min(...values) * 1000) / 1000, top = (values: number[]) => Math.ceil(Math.max(...values) * 1000) / 1000;
    const region = { left: low(xs), top: low(ys), right: top(xs), bottom: top(ys) };
    // Text outside the part of the page that is shown has no place on it.
    if (region.right > region.left && region.bottom > region.top) lines.push({ text: text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT), region });
  };
  turned.forEach((runs, angle) => {
    const rows: Placed[][] = [];
    for (const run of runs.sort((one, other) => other.base - one.base)) {
      const row = rows.at(-1);
      // A small raised 2 stands on the line of its m.
      if (row && row[0].base - run.base < 0.5 * Math.max(row[0].high, run.high)) row.push(run); else rows.push([run]);
    }
    for (const row of rows) {
      let line: Placed[] = [];
      for (const run of row.sort((one, other) => one.from - other.from)) {
        const last = line.at(-1);
        // Written twice in the same place, to look bold.
        if (last && last.str === run.str && Math.abs(last.from - run.from) < 0.3 * run.high) continue;
        // A wide gap is another note or column.
        if (last && (run.from - last.to > 1.2 * run.high || last.to - run.from > run.high)) { add(line, angle); line = []; }
        line.push(run);
      }
      add(line, angle);
    }
  });
  return lines.sort((one, other) => one.region.top - other.region.top || one.region.left - other.region.left);
}

/** Null when the page has no text of its own, as a scan. */
export async function readSizes(page: PDFPageProxy): Promise<SizeLine[] | null> {
  const lines = linesOf((await page.getTextContent()).items.filter((item) => "str" in item), page.getViewport({ scale: 1 }));
  return lines.length ? lines.map((line) => ({ ...line, sizes: sizesIn(line.text) })).filter((line) => line.sizes.length) : null;
}
