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
/** Not in the middle of a number or a word, nor a level below zero. The x of 800x1200 is no word, nor the W of W900. */
const START = String.raw`(?<![\d.,/]|(?![xø]|(?<!(?![xø])\p{L})[whdl])\p{L}|(?<![\d'"\p{L}])-)`;
/** An area, or a load on a length, is not a size. */
const AREA = String.raw`\s*[²³^]|\.?\s*(?:sq|cu)(?:uare|bic)?\b|\s+[23]\s*(?:$|[,;:)=])`;
const END = String.raw`(?![\p{L}\d]|${AREA}|\s*\/\s*\p{L})`;
const SIZE = new RegExp([
  String.raw`${START}(?<feet>${PARTED}\s*(?:'|(?:ft|feet|foot)\b\.?)\s*-?\s*${PARTED}\s*(?:"|(?:inches|inch|in)\b\.?))`,
  // "in" is a word too, so it counts only where a size would end.
  String.raw`${START}(?<number>${PARTED})(?:\s*|-)(?<unit>(?:millimet(?:er|re)s?|centimet(?:er|re)s?|met(?:er|re)s?|mm|cm|m|feet|foot|ft|inches|inch|in(?=\.|\s*(?:$|[,;:)=x]|${WIDE})))${END}|(?:'(?!-?\d|s\b)|")(?!${AREA}))`,
  String.raw`${START}(?<bare>${NUMBER})(?![.,/:'"]?\d|(?!x)\p{L}|\s*-\s*\d)`,
].join("|"), "giu");

const NOT_SIZES = [
  // Angles: 45°, 45°30'15", 45°-30'-15". After 45° a 6'-0" is a size.
  /\d+(?:[.,]\d+)?\s*(?:[°º˚⁰]|deg(?:rees?)?\b\.?)(?:\s*-\s*\d+(?:[.,]\d+)?\s*'(?:\s*-?\s*\d+(?:[.,]\d+)?\s*")?|\s*\d+(?:[.,]\d+)?\s*'(?!\s*-\s*\d)(?:\s*\d+(?:[.,]\d+)?\s*")?)?/gi,
  // Dates, and numbers of chapters: 12.03.2026, 2026-03-12, 3.2.1.
  /(?<!\d)\d+([./-])\d+(?:\1\d+)+/g,
  // Scales and times: 1:50, 1 : 50, 10:30.
  /\d+(?::| : )\d+(?:[.,:]\d+)*/g,
  // Sheets and codes: A-101, DR-A-0101, E1.02. An area such as 4.00 m2 is told apart below, and H2400mm and W900 x H2100 are sizes.
  new RegExp(String.raw`(?<![\p{L}\d])(?![xø]\d|(?:mm|cm|m|ft|in)[23]\b|[whdl]\d+(?:[.,]\d+)?\s*(?:mm|cm|m)\b|[whdl]\d{3,5}\s*x\s*[whdl]?\d|(?<=\d\s*x\s*)[whdl]\d{3,5}\b)\p{L}{1,4}(?:-\p{L}{1,4})*[-_]?\d[\w.-]*`, "giu"),
];
/** A number after one of these names something. */
const NAMED = /(?:\b(?:sheet|drawing|dwg|page|rev|revision|version|v|no|nr|item|detail|section|room|door|window|grid|fig|figure|date|scale|din|iso|en)\b[\s.:#]*|[€$£¥]\s*)$/i;
/** A number before one of these measures something else. */
const OTHER = new RegExp(String.raw`^\s*(?:[%‰°²³⁰¹⁴-⁹₀-₉€$£¥]|(?:mm|cm|m|ft|in|sq|sqm|km|dm|yd|ha|l|kg|g|t|kn|n|w|kw|v|kv|a|ma|hz|khz|k|lx|lux|lm|cd|db|[kmgh]?pa|m?bar|psi|psf|ksi|knm|nm|mn|mg|ml|kwh|mw|kva|va|lbs?|rpm|square|cubic|cu|s|sec|min|h|hrs?|hours|am|pm|usd|eur|gbp|pcs)(?![\p{L}])|(?:mm|cm|m|ft|in)\s*[\d²³^/])`, "iu");
const JOINED = new RegExp(String.raw`(?:(?:[xø]|\b(?:${WIDE}))\s*[:=]?|x\s*[whdl]|\b[whdl]\s*[:=])\s*$`, "i"), JOINS = new RegExp(String.raw`^\s*(?:x|(?:${WIDE})\b)`, "i");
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
type Placed = { str: string; /** Along the line, and across it. */ from: number; to: number; base: number; high: number; /** A fraction, or a digit above or below the line. */ part?: "fraction" | "raised" | "lowered"; low: number; top: number };

/** What a fraction may be drawn in: 1, /, 2, 1/2 or 2". */
const PIECE = /^(?:\d{1,2}|(?:\d{1,2})?\/(?:\d{1,2})?)"?$/;
const LETTER_LAST = new RegExp(String.raw`\p{L}\s*$`, "u");
const gap = (one: Placed, other: Placed) => Math.max(one.from, other.from) - Math.min(one.to, other.to);

/** The runs no further than this across the line, and along it. They are in the order of their base. */
function near(runs: Placed[], at: number, across: number, along = Infinity): Placed[] {
  const { base, from, to } = runs[at], found: Placed[] = [];
  let first = at;
  while (first > 0 && runs[first - 1].base - base <= across) first--;
  for (let n = first; n < runs.length && base - runs[n].base <= across; n++) if (runs[n].from - to < along && from - runs[n].to < along) found.push(runs[n]);
  return found;
}

/** Puts a fraction drawn in small pieces together, and a small raised or lowered digit on the line it belongs to. */
function joinParts(sorted: Placed[]): Placed[] {
  const used = new Set<Placed>(), joined: Placed[] = [];
  const pieces = new Map(sorted.map((run) => { const str = run.str.length < 9 ? plain(run.str).trim() : ""; return [run, PIECE.test(str) ? str : ""]; }));
  const pieceOf = (run: Placed) => pieces.get(run)!;
  sorted.forEach((run, at) => {
    const own = pieceOf(run);
    if (used.has(run) || !/^\d/.test(own)) return;
    const around = near(sorted, at, 2.3 * run.high, 6 * run.high).filter((other) => other !== run && !used.has(other));
    // The first number of another small line, such as "2 doors" beside a title.
    if (around.some((other) => !pieceOf(other) && !/^["”″]/.test(other.str.trim()) && other.high < 1.25 * run.high && Math.abs(other.base - run.base) < 0.15 * run.high && gap(run, other) < 1.2 * run.high)) return;
    const hosts = around.filter((host) => pieceOf(host) !== "/" && gap(run, host) < 0.3 * host.high && Math.abs(run.base - host.base) < 0.8 * host.high && run.high >= 0.35 * host.high
      // As large as the rest of the line, it is a fraction only with another number under it.
      && (run.high < 0.8 * host.high || (run.high < 1.05 * host.high && run.base - host.base > 0.25 * host.high && around.some((under) => /^\d/.test(pieceOf(under))
        && gap(run, under) < 0 && host.base - under.base > 0.25 * host.high && host.base - under.base < 0.8 * host.high))))
      .sort((one, other) => other.high - one.high);
    const left = hosts.find((host) => host.from < run.from), host = left ?? hosts[0];
    const high = host?.high ?? run.high / 0.6, base = host?.base ?? run.base - 0.4 * high;
    const parts = [run];
    // It grows while it is walked, so that each piece may touch the one before it.
    for (const part of parts) for (const other of around) {
      const piece = pieceOf(other), off = Math.abs(other.base - base);
      if (piece && other !== host && !parts.includes(other) && gap(part, other) < 0.2 * high && off < 0.8 * high && (piece === "/" || other.high < 0.8 * high || off > 0.25 * high)) parts.push(other);
    }
    // Written twice in the same place, to look bold.
    const once = parts.sort((one, other) => one.from - other.from).filter((part, n) => !parts.slice(0, n).some((same) => same.str === part.str && Math.abs(same.from - part.from) + Math.abs(same.base - part.base) < 0.3 * part.high));
    const numbers = once.filter((part) => pieceOf(part) !== "/"), bases = numbers.map((part) => part.base), low = Math.min(...bases), top = Math.max(...bases);
    const write = (some: Placed[]) => some.map(pieceOf).join("");
    const slash = write(once).includes("/");
    let str = write(once), part: Placed["part"] = "fraction";
    if (top - low > 0.3 * run.high) {
      const [over, under] = [true, false].map((above) => write(numbers.filter((one) => one.base > (top + low) / 2 === above)).replace("/", ""));
      str = `${over}/${under}`;
      // A tolerance stands above and below too.
      if (!slash && (!host || parseInt(over) >= parseInt(under))) return;
    } else if (!slash) {
      if (!left || Math.abs(run.base - base) < 0.15 * high) return;
      part = run.base > base ? "raised" : "lowered";
    } else if (!host) return;
    if (part === "fraction" && !/^\d+\/\d+"?$/.test(str)) return;
    parts.forEach((one) => used.add(one));
    joined.push({ str, part, from: Math.min(...parts.map((one) => one.from)), to: Math.max(...parts.map((one) => one.to)), base: host ? base : low, high, low: Math.min(...parts.map((one) => one.low)), top: Math.max(...parts.map((one) => one.top)) });
  });
  return [...sorted.filter((run) => !used.has(run)), ...joined];
}

/** The lines of a page as they are seen. A file may write one line in many pieces, in any order and direction. */
export function linesOf(items: Run[], viewport: Pick<PageViewport, "width" | "height" | "convertToViewportPoint">): { text: string; region: Region }[] {
  const turned = new Map<number, Placed[]>();
  for (const { str, transform: [a, b, c, d, x, y], width, height } of items) {
    const high = height || Math.hypot(c, d);
    if (!str.trim() || !high) continue;
    const angle = (Math.round(Math.atan2(b, a) * 180 / Math.PI) + 360) % 360, turn = angle * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    const from = x * cos + y * sin, base = y * cos - x * sin, run = { str, from, to: from + width, base, high, low: base, top: base + high };
    const runs = turned.get(angle);
    if (runs) runs.push(run); else turned.set(angle, [run]);
  }
  const lines: { text: string; region: Region }[] = [];
  const add = (runs: Placed[], angle: number) => {
    let text = "", end = 0;
    for (const { str, from, to, high, part } of runs) {
      if (!part || part === "fraction") text += (text && (from - end > 0.2 * high || (part && /\d$/.test(text))) ? " " : "") + str;
      // The 2 of m2 is written on. After a number it must not read as one more digit.
      else if (LETTER_LAST.test(text)) text = text.trimEnd() + str;
      else text += str.replace(/\d/g, (digit) => (part === "raised" ? "⁰¹²³⁴⁵⁶⁷⁸⁹" : "₀₁₂₃₄₅₆₇₈₉")[+digit]);
      end = to;
    }
    const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180), high = Math.max(...runs.map((run) => run.high));
    const low = Math.min(...runs.map((run) => run.low), Math.min(...runs.map((run) => run.base)) - high * 0.25), above = Math.max(...runs.map((run) => run.top));
    // Letters such as g and the comma reach below the line they stand on.
    const corners = [runs[0].from, end].flatMap((s) => [low, above].map((t) => viewport.convertToViewportPoint(s * cos - t * sin, s * sin + t * cos)));
    const part = (values: number[], whole: number) => values.map((value) => Math.min(1, Math.max(0, value / whole)));
    const xs = part(corners.map(([x]) => x), viewport.width), ys = part(corners.map(([, y]) => y), viewport.height);
    // Outwards to a tenth of a percent, as a dragged place is kept.
    const least = (values: number[]) => Math.floor(Math.min(...values) * 1000) / 1000, most = (values: number[]) => Math.ceil(Math.max(...values) * 1000) / 1000;
    const region = { left: least(xs), top: least(ys), right: most(xs), bottom: most(ys) };
    // Text outside the part of the page that is shown has no place on it.
    if (region.right > region.left && region.bottom > region.top) lines.push({ text: text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT), region });
  };
  turned.forEach((all, angle) => {
    const byBase = (runs: Placed[]) => runs.sort((one, other) => other.base - one.base);
    const runs = byBase(joinParts(byBase(all))), rows: Placed[][] = [], taken = new Set<Placed>();
    // The tallest first, and each takes what stands on its line: two small lines beside a title are not one.
    for (const [run, at] of runs.map((run, at) => [run, at] as const).sort(([one], [other]) => other.high - one.high)) {
      if (taken.has(run)) continue;
      const row = near(runs, at, run.high / 2).filter((other) => !taken.has(other) && Math.abs(other.base - run.base) < 0.5 * other.high);
      row.forEach((other) => taken.add(other));
      rows.push(row);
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
