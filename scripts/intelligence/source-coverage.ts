/**
 * Which source functions did the client Vitest suite, the worker Vitest suite,
 * or a page in Chromium execute? (SCENO-INT-26, #606)
 *
 * coverage.mjs answers this for `node --test` files. Here the same V8 counters
 * are read inside a Vitest worker (source-coverage.setup.mjs) or by Playwright
 * in Chromium, and mapped back through the source maps Vite writes. Worker
 * tests run in workerd, where worker-coverage.ts counts instead. No coverage
 * provider is installed.
 *
 * The denominator comes from the source, not from V8, which does not report a
 * function it never compiled: every function with a body, and every line on
 * which a statement starts, in every source file in scope. A file that no run
 * loaded counts as not executed.
 *
 * Coverage says which code ran, not that it is correct (claim
 * "execution-only").
 *
 * Usage (from a clean checkout of <sha>):
 *   node --import tsx scripts/intelligence/source-coverage.ts vitest --commit <sha> --out <file> <client test file>...
 *   node --import tsx scripts/intelligence/source-coverage.ts browser --commit <sha> --out <file> <route>...
 *   node --import tsx scripts/intelligence/source-coverage.ts worker --commit <sha> --out <file> <worker test file>...
 * Exit: 0 written; 1 written, a run failed; 2 refused, nothing written.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { canonical, digestOf, git, resolvePinned } from "./repo-graph";
import { inScope, notMeasured, SCOPES, type CollectorKind } from "./source-coverage-scope";
import { sourceSites, type Site } from "./source-sites";
import { textDigest } from "./worker-coverage";

export { sourceSites };

export const SOURCE_COVERAGE = "sceno.intelligence.source-coverage/v1";
type Range = { startOffset: number; endOffset: number; count: number };
export interface ScriptCoverage { url: string; source: string; functions: { ranges: Range[] }[] }
/** The counters of one file from worker-coverage.ts: the digest of the text they were put in, and the sites that ran. */
export interface FileCounters { file: string; text: string; hits: number[] }
export interface CapturedRun { id: string; passed: boolean; scripts: ScriptCoverage[]; counters?: FileCounters[] }
type Count = { found: number; hit: number };
export interface SourceCoverage {
  schema: typeof SOURCE_COVERAGE;
  claim: "execution-only";
  commit: string;
  collector: { kind: CollectorKind; version: string };
  scope: string[];
  runs: { id: string; passed: boolean; symbols: string[] }[];
  files: { file: string; blob: string; functions: Count; lines: Count; unmapped: number; unexecuted: string[] }[];
  notLoaded: { file: string; functions: number; lines: number }[];
  totals: { files: { found: number; loaded: number }; functions: Count; lines: Count; unmapped: number };
  notMeasured: { area: string; reason: string }[];
  digest: string;
}

export class CoverageError extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); }
}

// -------------------------------------------------------------- source map

const BASE64 = new Map([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].map((c, i) => [c, i]));
/** Source map mappings as [generated line, generated column, original line, original column], zero-based. */
export function decodeMappings(mappings: string): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  let source = 0, line = 0, column = 0;
  mappings.split(";").forEach((row, generatedLine) => {
    let generated = 0;
    for (const segment of row.split(",")) {
      if (!segment) continue;
      const fields: number[] = [];
      let value = 0, shift = 0;
      for (const c of segment) {
        const digit = BASE64.get(c);
        if (digit === undefined) throw new CoverageError("bad-source-map", "not base64 VLQ");
        value += (digit & 31) * 2 ** shift;
        if (digit & 32) shift += 5;
        else { fields.push(value % 2 ? -Math.floor(value / 2) : value / 2); value = shift = 0; }
      }
      generated += fields[0];
      if (fields.length < 4) continue;
      source += fields[1]; line += fields[2]; column += fields[3];
      if (source === 0) out.push([generatedLine, generated, line, column]);
    }
  });
  return out;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const starts = (text: string) => {
  const at = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) at.push(i + 1);
  return at;
};

interface Prepared { functions: Site[]; statements: Site[]; points: { at: number; offset: number }[] }
const prepared = new Map<string, Prepared>();
/** Where each source position went in one transformed script. Kept, because most runs load the same scripts. */
function prepare(file: string, text: string, script: Pick<ScriptCoverage, "source">): Prepared {
  const key = `${file}\0${sha256(text)}\0${sha256(script.source)}`;
  const known = prepared.get(key);
  if (known) return known;
  const inline = [...script.source.matchAll(/\/\/# sourceMappingURL=data:application\/json[^,\n]*;base64,([A-Za-z0-9+/=]+)/g)].at(-1);
  if (!inline) throw new CoverageError("no-source-map", file);
  const map = JSON.parse(Buffer.from(inline[1], "base64").toString("utf8"));
  if (map.sourcesContent?.[0] !== text) throw new CoverageError("source-mismatch", `${file} was transformed from other text`);
  // Vitest puts its wrapper in front of the first line; the map does not know about it.
  const wrapper = /^'use strict';async \([^)]*\)=>\{\{/.exec(script.source)?.[0].length ?? 0;
  const generated = starts(script.source);
  const { functions, statements, lineStarts } = sourceSites(file, text);
  // Vite hoists imports and may map one it added (the JSX runtime) onto the first JSX tag,
  // which would make the function that holds the tag look executed at load.
  const hoisted = script.source.split("\n").map((l, i) => /^(?:const __vite_ssr_import_\d+__ = |import\b(?!\s*[(.]))/.test(i ? l : l.slice(wrapper)));
  const points = decodeMappings(map.mappings)
    .filter(([line]) => !hoisted[line])
    .map(([gl, gc, ol, oc]) => ({ at: (lineStarts[ol] ?? Infinity) + oc, offset: generated[gl] + gc + (gl === 0 ? wrapper : 0) }))
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.offset))
    // A point can sit on the indentation, just before the counter range of a branch without braces.
    .map((p) => ({ at: p.at, offset: p.offset + /^\s*/.exec(script.source.slice(p.offset, p.offset + 200))![0].length }))
    .sort((a, b) => a.at - b.at || a.offset - b.offset);
  const result = { functions, statements, points };
  prepared.set(key, result);
  return result;
}

/** Which functions and lines of one source file one captured script executed. */
export function mapScript(file: string, text: string, script: ScriptCoverage) {
  const { functions, statements, points } = prepare(file, text, script);
  // V8 ranges nest: the smallest one around an offset has its count.
  const ranges = script.functions.flatMap((f) => f.ranges).sort((a, b) => (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset));
  const counted = (offset: number, before: number) => (ranges.find((r) => r.startOffset <= offset - before && offset < r.endOffset)?.count ?? 0) > 0;
  /**
   * Reads the counter at the first mapped point inside a site; null when the transform left nothing of it.
   * A function starts before its body, so `a => b => c` must not read the inner function's counter (before = 1).
   */
  const executed = (s: Site, before: 0 | 1): boolean | null => {
    let low = 0, high = points.length;
    while (low < high) { const mid = (low + high) >> 1; if (points[mid].at < s.start) low = mid + 1; else high = mid; }
    return low < points.length && points[low].at < s.end ? counted(points[low].offset, before) : null;
  };
  const symbols = new Map<string, boolean>(), lines = new Map<number, boolean>();
  let unmapped = 0;
  for (const f of functions) {
    const hit = executed(f, 1);
    if (hit === null) unmapped++;
    symbols.set(f.symbol, (symbols.get(f.symbol) ?? false) || hit === true);
  }
  for (const s of statements) {
    const hit = executed(s, 0);
    if (hit === null) unmapped++;
    lines.set(s.line, (lines.get(s.line) ?? false) || hit === true);
  }
  return { symbols, lines, unmapped };
}

// ------------------------------------------------------------------ report

/** Repository path of a script URL, or null when it is not product source in scope. */
export function sourcePath(url: string, root: string): string | null {
  let path: string;
  try {
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname);
    path = u.protocol === "file:" ? p : p.startsWith("/@fs/") ? p.slice(4) : p.startsWith("/src/") ? `${root}/client${p}` : "";
  } catch { return null; }
  if (!path.startsWith(`${root}/`)) return null;
  const file = path.slice(root.length + 1);
  return inScope("vitest", file) ? file : null;
}

/** Which functions and lines of one source file its counters saw. */
export function mapCounters(file: string, text: string, { text: digest, hits }: FileCounters) {
  if (digest !== textDigest(text)) throw new CoverageError("source-mismatch", `${file} was transformed from other text`);
  const { functions, statements } = sourceSites(file, text), hit = new Set(hits);
  if (hits.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= functions.length + statements.length)) throw new CoverageError("bad-counter", file);
  const symbols = new Map<string, boolean>(), lines = new Map<number, boolean>();
  functions.forEach((f, i) => symbols.set(f.symbol, symbols.get(f.symbol) || hit.has(i)));
  statements.forEach((x, i) => lines.set(x.line, lines.get(x.line) || hit.has(functions.length + i)));
  return { symbols, lines, unmapped: 0 };
}

/** Joins captured runs to the sources of `commit`. Everything is read from Git, so an edited checkout is refused, not measured. */
export function buildReport(root: string, commit: string, collector: SourceCoverage["collector"], captured: CapturedRun[]): SourceCoverage {
  const sha = resolvePinned(root, commit);
  const tree = git(root, ["ls-tree", "-r", "-z", "--full-tree", sha, "--", ...SCOPES[collector.kind]]).toString("utf8").split("\0").filter((l) => l.startsWith("100"))
    .map((l) => ({ blob: l.slice(12, 52), file: l.slice(l.indexOf("\t") + 1) })).filter((e) => inScope(collector.kind, e.file));
  if (!captured.length || !tree.length) throw new CoverageError("nothing-measured", "no run or no source in scope");
  const blobs = new Map(tree.map((e) => [e.file, e.blob]));
  const bulk = git(root, ["cat-file", "--batch"], Buffer.from(tree.map((e) => `${e.blob}\n`).join("")));
  const texts = new Map<string, string>();
  let at = 0;
  for (const { file } of tree) {
    const nl = bulk.indexOf(10, at);
    const size = Number(bulk.subarray(at, nl).toString().split(" ")[2]);
    texts.set(file, bulk.subarray(nl + 1, nl + 1 + size).toString("utf8"));
    at = nl + size + 2;
  }
  type State = { symbols: Map<string, boolean>; lines: Map<number, boolean>; unmapped: number };
  const loaded = new Map<string, State>();
  const runs = captured.map(({ id, passed, scripts, counters = [] }) => {
    const hit = new Set<string>();
    const ran = [
      ...scripts.map((script) => ({ file: sourcePath(script.url, root), read: (file: string, text: string) => mapScript(file, text, script) })),
      ...counters.map((c) => ({ file: c.file, read: (file: string, text: string) => mapCounters(file, text, c) })),
    ];
    for (const { file, read } of ran) {
      if (!file) continue;
      const text = texts.get(file);
      if (text === undefined) throw new CoverageError("untracked-source", file);
      const one = read(file, text);
      const all = loaded.get(file) ?? { symbols: new Map(), lines: new Map(), unmapped: one.unmapped };
      for (const [k, v] of one.symbols) { all.symbols.set(k, all.symbols.get(k) || v); if (v) hit.add(k); }
      for (const [k, v] of one.lines) all.lines.set(k, all.lines.get(k) || v);
      loaded.set(file, all);
    }
    return { id, passed, symbols: [...hit].sort() };
  }).sort((a, b) => (a.id < b.id ? -1 : 1));
  const count = (m: Map<unknown, boolean>): Count => ({ found: m.size, hit: [...m.values()].filter(Boolean).length });
  const files = [...loaded].map(([file, s]) => ({
    file, blob: blobs.get(file)!, functions: count(s.symbols), lines: count(s.lines), unmapped: s.unmapped,
    unexecuted: [...s.symbols].filter(([, v]) => !v).map(([k]) => k).sort(),
  })).sort((a, b) => (a.file < b.file ? -1 : 1));
  const notLoaded = tree.filter((e) => !loaded.has(e.file)).map(({ file }) => {
    const s = sourceSites(file, texts.get(file)!);
    return { file, functions: new Set(s.functions.map((f) => f.symbol)).size, lines: new Set(s.statements.map((x) => x.line)).size };
  }).sort((a, b) => (a.file < b.file ? -1 : 1));
  const body: Omit<SourceCoverage, "digest"> = {
    schema: SOURCE_COVERAGE, claim: "execution-only", commit: sha, collector, scope: [...SCOPES[collector.kind]], runs, files, notLoaded,
    totals: totalsOf(files, notLoaded), notMeasured: notMeasured(collector.kind),
  };
  return { ...body, digest: digestOf(body) };
}

function totalsOf(files: SourceCoverage["files"], notLoaded: SourceCoverage["notLoaded"]): SourceCoverage["totals"] {
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const of = (key: "functions" | "lines"): Count => ({ found: sum(files.map((f) => f[key].found)) + sum(notLoaded.map((f) => f[key])), hit: sum(files.map((f) => f[key].hit)) });
  return { files: { found: files.length + notLoaded.length, loaded: files.length }, functions: of("functions"), lines: of("lines"), unmapped: sum(files.map((f) => f.unmapped)) };
}

/** Problem codes; empty when the document agrees with itself. It does not show that the runs happened. */
export function validateSourceCoverage(value: unknown): string[] {
  const p = new Set<string>();
  const keys = (v: unknown, want: string[]) => !!v && typeof v === "object" && !Array.isArray(v) && canonical(Object.keys(v).sort()) === canonical([...want].sort());
  const whole = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
  const ratio = (v: any) => keys(v, ["found", "hit"]) && whole(v.found) && whole(v.hit) && v.hit <= v.found;
  const sorted = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string") && canonical(v) === canonical([...new Set(v)].sort());
  if (!keys(value, ["schema", "claim", "commit", "collector", "scope", "runs", "files", "notLoaded", "totals", "notMeasured", "digest"])) return ["fields"];
  const d = value as SourceCoverage;
  if (d.schema !== SOURCE_COVERAGE) p.add("schema");
  if (d.claim !== "execution-only") p.add("claim");
  if (!/^[0-9a-f]{40}$/.test(String(d.commit))) p.add("commit");
  if (!keys(d.collector, ["kind", "version"]) || !Object.hasOwn(SCOPES, d.collector.kind)) return [...p.add("collector")];
  const { kind } = d.collector;
  if (!/^\d+(\.\d+){1,3}$/.test(String(d.collector.version))) p.add("collector");
  if (canonical(d.scope) !== canonical(SCOPES[kind])) p.add("scope");
  if (canonical(d.notMeasured) !== canonical(notMeasured(kind))) p.add("not-measured");
  if (d.digest !== digestOf(d)) p.add("digest");
  if (![d.runs, d.files, d.notLoaded].every(Array.isArray)) return [...p.add("lists")];
  if (!d.files.every((f) => keys(f, ["file", "blob", "functions", "lines", "unmapped", "unexecuted"]) && typeof f.file === "string" && inScope(kind, f.file) && /^[0-9a-f]{40}$/.test(String(f.blob)) &&
    ratio(f.functions) && ratio(f.lines) && whole(f.unmapped) && sorted(f.unexecuted) && f.unexecuted.length === f.functions.found - f.functions.hit && f.unexecuted.every((s) => s.startsWith(`${f.file}#`)))) p.add("file");
  if (!d.notLoaded.every((f) => keys(f, ["file", "functions", "lines"]) && typeof f.file === "string" && inScope(kind, f.file) && whole(f.functions) && whole(f.lines))) p.add("not-loaded");
  if (!d.runs.length || !d.runs.every((r) => keys(r, ["id", "passed", "symbols"]) && typeof r.id === "string" && typeof r.passed === "boolean" && sorted(r.symbols)) || !sorted(d.runs.map((r) => r.id))) p.add("run");
  if (p.has("file") || p.has("not-loaded") || p.has("run")) return [...p];
  if (!sorted(d.files.map((f) => f.file)) || !sorted(d.notLoaded.map((f) => f.file)) || new Set([...d.files, ...d.notLoaded].map((f) => f.file)).size !== d.files.length + d.notLoaded.length) p.add("file-order");
  if (canonical(d.totals) !== canonical(totalsOf(d.files, d.notLoaded))) p.add("totals");
  // The functions the runs name are exactly the ones counted as executed.
  const executed = new Set(d.runs.flatMap((r) => r.symbols)), files = new Map(d.files.map((f) => [f.file, f]));
  const perFile = new Map<string, number>();
  for (const s of executed) {
    const f = files.get(s.slice(0, s.indexOf("#")));
    if (!f || f.unexecuted.includes(s)) p.add("symbol-inconsistent");
    else perFile.set(f.file, (perFile.get(f.file) ?? 0) + 1);
  }
  if (d.files.some((f) => (perFile.get(f.file) ?? 0) !== f.functions.hit)) p.add("symbol-inconsistent");
  return [...p];
}

// -------------------------------------------------------------- collectors

/** Runs each client test file alone, at most three at a time, with the profiler started inside the Vitest worker. */
export async function captureVitest(root: string, testFiles: string[], timeoutMs = 180_000): Promise<{ version: string; runs: CapturedRun[] }> {
  for (const id of testFiles) if (!/^client\/src\/[A-Za-z0-9_./-]+\.test\.tsx?$/.test(id) || id.includes("..")) throw new CoverageError("not-a-client-test", id);
  const version = createRequire(join(root, "package.json"))("vitest/package.json").version as string;
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|NODE_V8_COVERAGE|NODE_TEST_CONTEXT)/.test(k))) };
  const sources = new Map<string, string>(); // one copy of each transformed script, not one per run
  const one = async (id: string): Promise<CapturedRun> => {
    const out = mkdtempSync(join(tmpdir(), "source-coverage-"));
    try {
      const status = await new Promise<number | null>((done, fail) => {
        const child = spawn(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", "scripts/intelligence/source-coverage.vitest.ts", id],
          { cwd: root, stdio: "ignore", timeout: timeoutMs, env: { ...env, SOURCE_COVERAGE_OUT: out } });
        child.on("error", fail);
        child.on("close", done);
      });
      const names = readdirSync(out);
      const ran = names.includes("tests.json") ? (JSON.parse(readFileSync(join(out, "tests.json"), "utf8")) as { id: string; tests: number }[]) : [];
      if (!ran.find((r) => r.id === id)?.tests) throw new CoverageError("no-test-ran", `${id} (exit ${status})`);
      const parts = names.filter((f) => f !== "tests.json").map((f) => JSON.parse(readFileSync(join(out, f), "utf8")) as ScriptCoverage[]);
      if (!parts.length) throw new CoverageError("no-coverage", `${id} left no counters (exit ${status})`);
      const scripts = parts.flat().filter((s) => sourcePath(s.url, root)).map((s) => {
        if (!sources.has(s.source)) sources.set(s.source, s.source);
        return { ...s, source: sources.get(s.source)! };
      });
      return { id, passed: status === 0, scripts };
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  };
  const runs: CapturedRun[] = [], queue = [...testFiles];
  await Promise.all(Array.from({ length: 3 }, async () => { for (let id = queue.shift(); id; id = queue.shift()) runs.push(await one(id)); }));
  return { version, runs };
}

/** Runs worker test files in workerd, as the normal suite does, with counters in the source. Each file has its own isolate. */
export async function captureWorker(root: string, testFiles: string[], timeoutMs = 1_800_000): Promise<{ version: string; runs: CapturedRun[] }> {
  for (const id of testFiles) if (!/^worker\/[A-Za-z0-9_./-]+\.test\.ts$/.test(id) || id.includes("..")) throw new CoverageError("not-a-worker-test", id);
  const version = createRequire(join(root, "package.json"))("vitest/package.json").version as string;
  const out = mkdtempSync(join(tmpdir(), "source-coverage-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|NODE_V8_COVERAGE|NODE_TEST_CONTEXT)/.test(k)));
    const status = await new Promise<number | null>((done, fail) => {
      const child = spawn(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", "--maxWorkers=3", "--config", "scripts/intelligence/worker-coverage.vitest.ts", ...testFiles],
        { cwd: root, stdio: "ignore", timeout: timeoutMs, env: { ...env, SOURCE_COVERAGE_OUT: out } });
      child.on("error", fail);
      child.on("close", done);
    });
    if (!readdirSync(out).includes("runs.json")) throw new CoverageError("no-coverage", `the run wrote no report (exit ${status})`);
    const seen = JSON.parse(readFileSync(join(out, "runs.json"), "utf8")) as { id: string; passed: boolean; tests: number; counters: FileCounters[] | null }[];
    // Vitest treats a name as a filter, so it can also run files that were not asked for.
    const runs = testFiles.map((id) => {
      const run = seen.find((r) => r.id === id);
      if (run && !run.tests) throw new CoverageError("no-test-ran", `${id} (exit ${status})`);
      if (!run?.counters) throw new CoverageError("no-coverage", `${id} left no counters (exit ${status})`);
      return { id, passed: run.passed, scripts: [], counters: run.counters };
    });
    return { version, runs };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** Loads routes of the local Vite dev server in Chromium. Requests to any other host are refused. */
export async function captureBrowser(root: string, routes: string[], executablePath?: string): Promise<{ version: string; runs: CapturedRun[] }> {
  for (const r of routes) if (!/^\/[A-Za-z0-9_/-]*$/.test(r) || r.startsWith("//")) throw new CoverageError("not-a-route", r);
  const { createServer } = await import("vite");
  const { chromium } = await import("@playwright/test");
  // Its own dependency cache: a cache shared with a running dev server can be replaced during the measurement.
  const cacheDir = mkdtempSync(join(tmpdir(), "source-coverage-vite-"));
  const server = await createServer({ configFile: join(root, "vite.config.ts"), cacheDir, logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
  try {
    await server.listen();
    const address = server.httpServer!.address();
    const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const browser = await chromium.launch({ executablePath });
    try {
      const runs: CapturedRun[] = [];
      for (const id of routes) {
        const visit = async () => {
          const page = await browser.newPage();
          let failed = false;
          page.on("pageerror", () => { failed = true; });
          // The dev server has no API, so only the page and its modules must load.
          page.on("response", (r) => { if (r.status() >= 400 && ["document", "script"].includes(r.request().resourceType())) failed = true; });
          await page.route("**/*", (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
          await page.coverage.startJSCoverage({ resetOnNavigation: false });
          await page.goto(origin + id, { waitUntil: "networkidle", timeout: 60_000 });
          const rendered = await page.waitForFunction(() => ((globalThis as any).document.getElementById("root")?.innerText.trim().length ?? 0) > 0, null, { timeout: 10_000 }).then(() => true, () => false);
          const scripts = (await page.coverage.stopJSCoverage()).map((s) => ({ url: s.url, source: s.source ?? "", functions: s.functions }));
          await page.close();
          return { id, passed: rendered && !failed, scripts };
        };
        // The first visit makes Vite find and bundle the route's dependencies, which can interrupt that page. The second is measured.
        await visit();
        runs.push(await visit());
      }
      return { version: browser.version(), runs };
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

/** The tests that run are the files on disk, so the checkout must be the commit, before and after the run. */
export function requireCheckout(root: string, commit: string) {
  if (git(root, ["rev-parse", "HEAD"]).toString().trim() !== commit) throw new CoverageError("other-commit", `the checkout is not at ${commit}`);
  if (git(root, ["status", "--porcelain"]).toString().trim()) throw new CoverageError("checkout-changed", "the checkout has changes; commit them first and write reports outside it");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { values, positionals: [kind, ...ids] } = parseArgs({ allowPositionals: true, options: { commit: { type: "string" }, out: { type: "string" } } });
    if (!values.out || !ids.length || !["vitest", "browser", "worker"].includes(kind)) throw new CoverageError("usage", "vitest|browser|worker --commit <sha> --out <file> <test file or route>...");
    const root = resolve(import.meta.dirname, "../..");
    const commit = resolvePinned(root, values.commit ?? "");
    const unique = [...new Set(ids)];
    requireCheckout(root, commit);
    const { version, runs } = kind === "vitest" ? await captureVitest(root, unique) : kind === "worker" ? await captureWorker(root, unique) : await captureBrowser(root, unique, process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH);
    requireCheckout(root, commit);
    const report = buildReport(root, commit, { kind: kind === "vitest" ? "vitest" : kind === "worker" ? "workerd" : "chromium", version }, runs);
    const problems = validateSourceCoverage(report);
    if (problems.length) throw new CoverageError("invalid-report", problems.join(", "));
    writeFileSync(values.out, `${JSON.stringify(report, null, 1)}\n`);
    const { files, functions, lines, unmapped } = report.totals;
    console.log(`${runs.length} run(s), ${runs.filter((r) => !r.passed).length} failed; files loaded ${files.loaded}/${files.found}, functions ${functions.hit}/${functions.found}, statement lines ${lines.hit}/${lines.found}, unmapped ${unmapped} (execution only)`);
    process.exitCode = runs.every((r) => r.passed) ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "source coverage failed");
    process.exitCode = 2;
  }
}
