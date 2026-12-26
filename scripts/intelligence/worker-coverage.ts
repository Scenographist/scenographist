/**
 * Counters for worker tests (SCENO-INT-26, #606). workerd gives no access to
 * V8's counters, so each function body and statement gets a counter call
 * before Vite compiles the file. source-coverage.ts reads them and writes the
 * report; the sites, and so the denominators, are the ones it already uses.
 *
 * Insertions never add a line, so error positions keep their line numbers.
 */
import { createHash } from "node:crypto";
import { sourceSites } from "./source-sites";
import { COUNTERS } from "./worker-coverage.name";


export const textDigest = (text: string) => createHash("sha256").update(text).digest("hex");

/** `text` with one counter per site: the functions first, then the statements, in sourceSites order. */
export function instrument(file: string, text: string): string {
  if (/\b__sc\b/.test(text)) throw new Error(`${file} already uses the counter's name`);
  const { functions, statements } = sourceSites(file, text);
  const edits: { at: number; close: boolean; from: number; order: number; code: string }[] = [];
  const add = (at: number, close: boolean, from: number, code: string) => edits.push({ at, close, from, order: edits.length, code });
  functions.forEach((f, i) => {
    if (text[f.start] === "{") add(f.start + 1, false, f.start, `__sc(${i});`);
    else { add(f.start, false, f.start, `(__sc(${i}), `); add(f.end, true, f.start, ")"); }
  });
  statements.forEach((s, i) => {
    add(s.at, false, s.at, `${s.bare ? "{" : ""}__sc(${functions.length + i});`);
    if (s.bare) add(s.end, true, s.at, "}");
  });
  // At one position: close what is open first, innermost first; then open in source order.
  edits.sort((a, b) => a.at - b.at || Number(b.close) - Number(a.close) || (a.close ? b.from - a.from || b.order - a.order : a.order - b.order));
  let out = "", from = 0;
  for (const e of edits) { out += text.slice(from, e.at) + e.code; from = e.at; }
  // The last call records that the file was loaded, even when it holds only functions.
  // __sc is a function declaration, so it also exists while modules that import each other are still loading.
  return `${out}${text.slice(from)}\nfunction __sc(i?: number) { const all = ((globalThis as any).${COUNTERS} ??= {}); (all[${JSON.stringify(file)}] ??= { text: "${textDigest(text)}", hits: new Set() }); if (i !== undefined) all[${JSON.stringify(file)}].hits.add(i); }\n__sc();\n`;
}
