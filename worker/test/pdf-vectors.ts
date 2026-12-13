/**
 * Independent reader of the vector linework in a PDF page (B110, #492), for
 * readback tests. pdf-lib is used only to open the file and inflate the page's
 * content streams; the content-stream operators are interpreted here, and no
 * drawing or plan code of the product is imported. `pdf-text.ts` reads what a
 * sheet says; this reads what it draws.
 *
 * Read: the graphics state (q, Q, cm), paths (m, l, re, h) with the painting
 * operator that ends them (S, s, f, F, f*, B, B*, b, b*, n), line width and
 * dash (w, d), and text shown with Tj/TJ at its text matrix (BT, Tf, Tm, Td).
 * Curves, inline images and form XObjects are refused, not skipped: a sheet
 * that uses them needs a reader that measures them.
 *
 * The mutators at the end rewrite a stored sheet's content stream, to build
 * altered copies of a baseline output for tests.
 */
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";

export interface Pt { x: number; y: number }
export interface VectorPath {
  /** Page points, origin bottom-left, after the current transformation matrix. */
  points: Pt[];
  closed: boolean;
  stroked: boolean;
  filled: boolean;
  /** Line width and dash array, in points (stroked paths). */
  width: number;
  dash: number[];
}
export interface VectorText { text: string; at: Pt; size: number }
export interface PageVectors { width: number; height: number; paths: VectorPath[]; texts: VectorText[] }

type Token = { t: "num"; v: number } | { t: "op" | "name" | "str"; v: string } | { t: "arr"; v: Token[] };
type Matrix = [number, number, number, number, number, number];

const SPACE = /[\x00\t\n\f\r ]/;
const DELIMITER = /[\x00\t\n\f\r ()<>[\]{}/%]/;

function tokens(src: string): Token[] {
  let i = 0;
  const read = (inArray: boolean): Token[] => {
    const out: Token[] = [];
    while (i < src.length) {
      const ch = src[i];
      if (SPACE.test(ch)) { i++; continue; }
      if (ch === "%") { while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++; continue; }
      if (ch === "[") { i++; out.push({ t: "arr", v: read(true) }); continue; }
      if (ch === "]") {
        if (!inArray) throw new Error("pdf-vectors: ] without [");
        i++;
        return out;
      }
      if (ch === "<" && src[i + 1] !== "<") {
        const end = src.indexOf(">", i);
        if (end < 0) throw new Error("pdf-vectors: unterminated hex string");
        const hex = src.slice(i + 1, end).replace(/\s+/g, "");
        out.push({ t: "str", v: (hex.length % 2 ? hex + "0" : hex).replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))) });
        i = end + 1;
        continue;
      }
      if (ch === "(") {
        let depth = 1, s = "";
        for (i++; i < src.length && depth > 0; i++) {
          const c = src[i];
          if (c === "\\") {
            const n = src[++i];
            const octal = /^[0-7]{1,3}/.exec(src.slice(i, i + 3));
            if (octal) { s += String.fromCharCode(parseInt(octal[0], 8)); i += octal[0].length - 1; }
            else if (n === "\n") { /* line continuation */ }
            else if (n === "\r") { if (src[i + 1] === "\n") i++; }
            else s += ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[n] ?? n;
          } else if (c === "(") { depth++; s += c; }
          else if (c === ")") { if (--depth > 0) s += c; }
          else s += c;
        }
        if (depth > 0) throw new Error("pdf-vectors: unterminated string");
        out.push({ t: "str", v: s });
        continue;
      }
      if (ch === "<" || ch === ">") throw new Error("pdf-vectors: dictionaries in a content stream are not read");
      let j = i + (ch === "/" ? 1 : 0);
      while (j < src.length && !DELIMITER.test(src[j])) j++;
      if (j === i) throw new Error(`pdf-vectors: unexpected "${ch}" at ${i}`);
      const word = src.slice(i, j);
      i = j;
      if (ch === "/") out.push({ t: "name", v: word.slice(1) });
      else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) out.push({ t: "num", v: Number(word) });
      else out.push({ t: "op", v: word });
    }
    if (inArray) throw new Error("pdf-vectors: unterminated array");
    return out;
  };
  return read(false);
}

/** a × b: the transform a applied first, then b (PDF row-vector convention). */
const multiply = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const apply = (m: Matrix, p: Pt): Pt => ({ x: p.x * m[0] + p.y * m[2] + m[4], y: p.x * m[1] + p.y * m[3] + m[5] });
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const PAINT: Record<string, { close: boolean; stroked: boolean; filled: boolean }> = {
  S: { close: false, stroked: true, filled: false }, s: { close: true, stroked: true, filled: false },
  f: { close: true, stroked: false, filled: true }, F: { close: true, stroked: false, filled: true }, "f*": { close: true, stroked: false, filled: true },
  B: { close: false, stroked: true, filled: true }, "B*": { close: false, stroked: true, filled: true },
  b: { close: true, stroked: true, filled: true }, "b*": { close: true, stroked: true, filled: true },
  n: { close: false, stroked: false, filled: false },
};
const REFUSED = new Set(["c", "v", "y", "BI", "Do", "sh"]);

/** The decoded content stream(s) of a page, in page order. */
function contentStreams(doc: PDFDocument, pageIndex: number): { ref: PDFRef; stream: PDFRawStream }[] {
  const raw = doc.getPage(pageIndex).node.get(PDFName.of("Contents"));
  const refs = raw instanceof PDFRef ? [raw] : raw instanceof PDFArray ? raw.asArray().filter((r): r is PDFRef => r instanceof PDFRef) : [];
  return refs.map((ref) => {
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) throw new Error("pdf-vectors: a page content stream is not a stored stream");
    return { ref, stream };
  });
}
const decode = (s: PDFRawStream) => new TextDecoder("latin1").decode(decodePDFRawStream(s).decode());

/** Every path and text of one page (default: the first), in drawing order. */
export async function pdfVectors(bytes: Uint8Array, pageIndex = 0): Promise<PageVectors> {
  const doc = await PDFDocument.load(bytes);
  const { width, height } = doc.getPage(pageIndex).getSize();
  const streams = contentStreams(doc, pageIndex);
  if (!streams.length) throw new Error("pdf-vectors: the page has no content stream");
  const paths: VectorPath[] = [], texts: VectorText[] = [];
  let state = { ctm: IDENTITY, width: 1, dash: [] as number[] };
  const saved: (typeof state)[] = [];
  let sub: { points: Pt[]; closed: boolean }[] = [];
  let tm = IDENTITY, fontSize = 0;
  const stack: Token[] = [];
  const nums = (n: number, op: string) => {
    const got = stack.splice(-n);
    if (got.length !== n || got.some((g) => g.t !== "num")) throw new Error(`pdf-vectors: ${op} needs ${n} numbers`);
    return got.map((g) => (g as { v: number }).v);
  };
  const show = (text: string) => texts.push({ text, at: apply(multiply(tm, state.ctm), { x: 0, y: 0 }), size: fontSize });

  for (const tok of tokens(streams.map((s) => decode(s.stream)).join("\n"))) {
    if (tok.t !== "op") { stack.push(tok); continue; }
    const op = tok.v;
    if (REFUSED.has(op)) throw new Error(`pdf-vectors: operator ${op} is not read (curves, images and forms are refused)`);
    if (op === "q") saved.push({ ...state });
    else if (op === "Q") {
      const s = saved.pop();
      if (!s) throw new Error("pdf-vectors: Q without q");
      state = s;
    } else if (op === "cm") state = { ...state, ctm: multiply(nums(6, op) as Matrix, state.ctm) };
    else if (op === "w") state = { ...state, width: nums(1, op)[0] };
    else if (op === "d") {
      stack.pop();
      const arr = stack.pop();
      if (arr?.t !== "arr") throw new Error("pdf-vectors: d needs an array");
      state = { ...state, dash: arr.v.map((x) => (x as { v: number }).v) };
    } else if (op === "m") { const [x, y] = nums(2, op); sub.push({ points: [{ x, y }], closed: false }); }
    else if (op === "l") {
      const [x, y] = nums(2, op);
      if (!sub.length) throw new Error("pdf-vectors: l without m");
      sub[sub.length - 1].points.push({ x, y });
    } else if (op === "re") {
      const [x, y, w, h] = nums(4, op);
      sub.push({ points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], closed: true });
    } else if (op === "h") { if (sub.length) sub[sub.length - 1].closed = true; }
    else if (op in PAINT) {
      const paint = PAINT[op];
      if (paint.stroked || paint.filled)
        for (const s of sub) {
          if (s.points.length < 2) continue; // pdf-lib writes a bare `m` before each line
          paths.push({ points: s.points.map((p) => apply(state.ctm, p)), closed: s.closed || paint.close, stroked: paint.stroked, filled: paint.filled, width: state.width, dash: state.dash });
        }
      sub = [];
    } else if (op === "BT") tm = IDENTITY;
    else if (op === "Tf") { fontSize = (stack.pop() as { v: number }).v; stack.pop(); }
    else if (op === "Tm") tm = nums(6, op) as Matrix;
    else if (op === "Td" || op === "TD") { const [x, y] = nums(2, op); tm = multiply([1, 0, 0, 1, x, y], tm); }
    else if (op === "Tj" || op === "'" || op === '"') show((stack.pop() as { v: string }).v);
    else if (op === "TJ") show(((stack.pop() as { v: Token[] }).v).filter((x) => x.t === "str").map((x) => (x as { v: string }).v).join(""));
    stack.length = 0; // operands of operators that carry no geometry (colour, gs, TL, ET…) are dropped
  }
  return { width, height, paths, texts };
}

/** Consecutive stroked two-point lines of one style joined end to start; closed when the last returns to the first. */
export function outlines(paths: VectorPath[], eps = 1e-6): VectorPath[] {
  const same = (a: Pt, b: Pt) => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
  const style = (p: VectorPath) => `${p.width}|${p.dash.join(",")}`;
  const out: VectorPath[] = [];
  let run: VectorPath | null = null;
  for (const p of paths) {
    const segment = p.stroked && !p.filled && !p.closed && p.points.length === 2;
    if (segment && run && !run.closed && style(run) === style(p) && same(run.points[run.points.length - 1], p.points[0])) {
      if (same(p.points[1], run.points[0])) run.closed = true;
      else run.points.push(p.points[1]);
      continue;
    }
    run = segment ? { ...p, points: [...p.points] } : null;
    out.push(run ?? p);
  }
  return out;
}

// ---- Altered copies of a stored sheet -------------------------------------

/** The same PDF with its first page's content stream rewritten. */
export async function rewriteContent(bytes: Uint8Array, rewrite: (content: string) => string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const streams = contentStreams(doc, 0);
  if (streams.length !== 1) throw new Error(`pdf-vectors: expected one content stream, found ${streams.length}`);
  const before = decode(streams[0].stream), after = rewrite(before);
  if (after === before) throw new Error("pdf-vectors: the rewrite changed nothing");
  doc.context.assign(streams[0].ref, doc.context.flateStream(Uint8Array.from(after, (c) => c.charCodeAt(0))));
  return doc.save();
}
/** Replace `from` with `to` in every shown text (hex strings, as pdf-lib writes them). */
export function relabel(bytes: Uint8Array, from: string, to: string) {
  const hex = (s: string) => Array.from(s, (c) => c.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()).join("");
  return rewriteContent(bytes, (content) =>
    content.replace(/<([0-9A-Fa-f]+)>(\s*Tj)/g, (_m, h: string, tj: string) => {
      const shown = h.replace(/../g, (x) => String.fromCharCode(parseInt(x, 16)));
      return `<${shown.includes(from) ? hex(shown.split(from).join(to)) : h}>${tj}`;
    }),
  );
}
/**
 * Move path vertices: `move` gets each `x y m|l` operand pair as written and
 * returns the new pair, or null to leave it. Operands are in the stream's own
 * space, so a path drawn under a flipped matrix has its y negated.
 */
export function moveVertices(bytes: Uint8Array, move: (p: Pt) => Pt | null) {
  return rewriteContent(bytes, (content) =>
    content.replace(/^(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) ([ml])$/gm, (line, x: string, y: string, op: string) => {
      const to = move({ x: Number(x), y: Number(y) });
      return to ? `${to.x} ${to.y} ${op}` : line;
    }),
  );
}

const number = (v: number) => String(Number(v.toFixed(6)));
/**
 * Content-stream operators for one more stroked outline through `points` (page
 * points), closed, at the given line width and dash; for `appendContent`.
 */
export function strokedOutline(points: Pt[], width: number, dash: number[] = []): string {
  const [first, ...rest] = points;
  return ["q", "0 0 0 RG", `${number(width)} w`, `[${dash.map(number).join(" ")}] 0 d`, `${number(first.x)} ${number(first.y)} m`, ...rest.map((p) => `${number(p.x)} ${number(p.y)} l`), "h", "S", "Q"].join("\n");
}
/** The same sheet with more operators drawn after everything else. */
export function appendContent(bytes: Uint8Array, operators: string) {
  return rewriteContent(bytes, (content) => `${content.replace(/\s+$/, "")}\n${operators}\n`);
}
/**
 * Remove stroked paths: each top-level `q … S Q` group whose vertices and dash
 * `drop` accepts is taken out of the stream. Returns the sheet and how many
 * groups were removed.
 */
export async function dropStrokes(bytes: Uint8Array, drop: (points: Pt[], dash: number[]) => boolean): Promise<{ bytes: Uint8Array; dropped: number }> {
  let dropped = 0;
  const out = await rewriteContent(bytes, (content) => {
    const kept: string[] = [];
    let group: string[] | null = null, depth = 0;
    for (const line of content.split("\n")) {
      if (line === "q" && depth++ === 0) { group = [line]; continue; }
      if (!group) { kept.push(line); continue; }
      group.push(line);
      if (line !== "Q" || --depth > 0) continue;
      const points = group.flatMap((l) => { const m = /^(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) [ml]$/.exec(l); return m ? [{ x: Number(m[1]), y: Number(m[2]) }] : []; });
      const dash = group.map((l) => /^\[([^\]]*)\] \S+ d$/.exec(l)).filter((m) => m).map((m) => m![1].trim().split(/\s+/).filter(Boolean).map(Number)).pop() ?? [];
      if (group.includes("S") && points.length && drop(points, dash)) dropped++;
      else kept.push(...group);
      group = null;
    }
    if (group) kept.push(...group);
    return kept.join("\n");
  });
  return { bytes: out, dropped };
}
