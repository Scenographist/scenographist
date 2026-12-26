// Source coverage (SCENO-INT-26, #606). The expected sets below are written by hand.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { runInThisContext } from "node:vm";
import { Session } from "node:inspector";
import { transformWithEsbuild } from "vite";
import { buildReport, captureVitest, CoverageError, decodeMappings, mapScript, requireCheckout, sourcePath, sourceSites, validateSourceCoverage, type ScriptCoverage, type SourceCoverage } from "./source-coverage";
import { ranTests } from "./source-coverage-scope";
import { digestOf } from "./repo-graph";

const FILE = "shared/probe.ts";
const SOURCE = `"use client";
export function used(x: number) {
  if (x > 10)
    throw new Error("big");
  return x + 1;
}
export const curry = (a: number) => (b: number) => a + b;
export const inner = { never() { return 1; } };
interface Shape { size(): number }
declare function outside(): void;
class Box { constructor(readonly n: number) { used(n); } area() { return this.n; } }
const add = curry(1);
new Box(2);
`;

/** Runs `source` in V8 as the browser would, and returns its counters. */
async function run(source: string, url: string): Promise<ScriptCoverage> {
  const out = await transformWithEsbuild(source, FILE, { sourcemap: true, target: "esnext" });
  const map = Buffer.from(JSON.stringify(out.map)).toString("base64");
  // Padding keeps the columns of the source map.
  const code = `${out.code.replace(/^export /gm, "       ")}\n//# sourceMappingURL=data:application/json;base64,${map}\n`;
  const session = new Session();
  session.connect();
  try {
    session.post("Profiler.enable");
    session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
    runInThisContext(`{${code}}`, { filename: url, columnOffset: 0 });
    let functions: ScriptCoverage["functions"] = [];
    session.post("Profiler.takePreciseCoverage", (_e, r) => { functions = r.result.find((s) => s.url === url)!.functions; });
    const shift = (n: number) => Math.max(0, n - 1); // the block's opening brace
    return { url, source: code, functions: functions.map((f) => ({ ranges: f.ranges.map((g) => ({ ...g, startOffset: shift(g.startOffset), endOffset: shift(g.endOffset) })) })) };
  } finally {
    session.disconnect();
  }
}

function repository(t: TestContext, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "source-coverage-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "fixture");
  return { root, sha: git("rev-parse", "HEAD") };
}

test("the denominator is every function with a body and every statement line", () => {
  const { functions, statements } = sourceSites(FILE, SOURCE);
  assert.deepEqual(functions.map((f) => f.symbol.slice(FILE.length + 1)), ["used:2", "curry:7", "anonymous:7", "never:8", "constructor:11", "area:11"]);
  assert.deepEqual([...new Set(statements.map((s) => s.line))], [3, 4, 5, 7, 8, 11, 12, 13]);
});

test("counters map back to the functions and lines that ran", async () => {
  const { symbols, lines, unmapped } = mapScript(FILE, SOURCE, await run(SOURCE, "file:///fixture/a.js"));
  const pick = <K>(m: Map<K, boolean>, v: boolean) => [...m].filter(([, x]) => x === v).map(([k]) => (typeof k === "string" ? k.slice(FILE.length + 1) : k));
  assert.deepEqual(pick(symbols, true), ["used:2", "curry:7", "constructor:11"]);
  // curry(1) returned the inner function, which was never called.
  assert.deepEqual(pick(symbols, false), ["anonymous:7", "never:8", "area:11"]);
  // Line 4 is a branch without braces: its indentation belongs to the enclosing code.
  assert.deepEqual(pick(lines, false), [4]);
  assert.equal(unmapped, 0);
});

test("an import that the tool added does not make the function it maps to look executed", () => {
  const source = "const View = () => shown();\nfunction shown() { return 1; }\n";
  // First generated line -> shown() in View (0:19), from column 1. Second -> the source itself: 0:0 and 0:19.
  const map = Buffer.from(JSON.stringify({ sourcesContent: [source], mappings: "CAAmB;AAAnB,mBAAmB" })).toString("base64");
  assert.deepEqual(decodeMappings("CAAmB;AAAnB,mBAAmB"), [[0, 1, 0, 19], [1, 0, 0, 0], [1, 19, 0, 19]]);
  const shown = (first: string) => {
    const code = `${first}\n${source}//# sourceMappingURL=data:application/json;base64,${map}\n`;
    const view = code.indexOf("() => shown()");
    return mapScript(FILE, source, { url: "", source: code, functions: [
      { ranges: [{ startOffset: 0, endOffset: code.length, count: 1 }] },
      { ranges: [{ startOffset: view, endOffset: view + 13, count: 0 }] },
    ] }).symbols.get(`${FILE}#View:1`);
  };
  assert.equal(shown("import { jsx } from '/react.js';"), false);
  assert.equal(shown("const __vite_ssr_import_0__ = await __vite_ssr_import__('/react.js');"), false);
  // Control: the same point on an ordinary line is counted.
  assert.equal(shown("sideEffect();"), true);
});

test("source maps decode, and a script made from other text is refused", async () => {
  assert.deepEqual(decodeMappings("AAAA,IAAM;AACN,gBAAgB"), [[0, 0, 0, 0], [0, 4, 0, 6], [1, 0, 1, 0], [1, 16, 1, 16]]);
  assert.throws(() => decodeMappings("A*"), CoverageError);
  const script = await run(SOURCE, "file:///fixture/c.js");
  assert.throws(() => mapScript(FILE, `${SOURCE}// edited\n`, script), /source-mismatch/);
  assert.throws(() => mapScript(FILE, SOURCE, { ...script, source: "used(1)" }), /no-source-map/);
});

test("only product source of this checkout is in scope", () => {
  const at = (url: string) => sourcePath(url, "/repo");
  assert.equal(at("file:///repo/shared/scene.ts"), "shared/scene.ts");
  assert.equal(at("http://127.0.0.1:1/src/lib/units.ts?t=1"), "client/src/lib/units.ts");
  assert.equal(at("http://127.0.0.1:1/@fs/repo/shared/scene.ts"), "shared/scene.ts");
  for (const url of ["file:///repo/worker/index.ts", "file:///other/shared/scene.ts", "file:///repo/client/src/lib/units.test.ts", "file:///repo/client/src/test/setup.ts",
    "http://127.0.0.1:1/@fs/other/shared/x.ts", "http://127.0.0.1:1/src/index.css", "node:fs", ""]) assert.equal(at(url), null, url);
});

test("files that no run loaded stay in the denominator, and altered reports are refused", async (t) => {
  const { root, sha } = repository(t, { [FILE]: SOURCE, "shared/idle.ts": "export function idle() {\n  return 1;\n}\n", "shared/idle.test.ts": "x();\n", "worker/index.ts": "x();\n" });
  const script = await run(SOURCE, `file://${root}/${FILE}`);
  const collector = { kind: "vitest", version: "4.1.12" } as const;
  const report = buildReport(root, sha, collector, [{ id: "one", passed: true, scripts: [script] }]);
  assert.deepEqual(validateSourceCoverage(report), []);
  assert.deepEqual(report.totals, { files: { found: 2, loaded: 1 }, functions: { found: 7, hit: 3 }, lines: { found: 9, hit: 7 }, unmapped: 0 });
  assert.deepEqual(report.notLoaded, [{ file: "shared/idle.ts", functions: 1, lines: 1 }]);
  assert.deepEqual(buildReport(root, sha, collector, [{ id: "one", passed: true, scripts: [script] }]), report);

  const reseal = (patch: object) => { const d = { ...report, ...patch } as SourceCoverage; return { ...d, digest: digestOf(d) }; };
  const [file] = report.files, [only] = report.runs;
  const cases: [string, unknown, string][] = [
    ["claims correctness", reseal({ claim: "verified" }), "claim"],
    ["drops an unloaded file from the total", reseal({ notLoaded: [] }), "totals"],
    ["hides what is not measured", reseal({ notMeasured: [] }), "not-measured"],
    ["more hits than functions", reseal({ files: [{ ...file, functions: { found: 6, hit: 7 } }] }), "file"],
    ["hides an unexecuted function", reseal({ files: [{ ...file, unexecuted: file.unexecuted.slice(1) }] }), "file"],
    ["names a function that did not run", reseal({ runs: [{ ...only, symbols: [...only.symbols, `${FILE}#never:8`].sort() }] }), "symbol-inconsistent"],
    ["free text for a version", reseal({ collector: { kind: "vitest", version: "<b>4</b>" } }), "collector"],
    ["extra field", reseal({ verdict: "correct" }), "fields"],
    ["stale digest", { ...report, commit: "0".repeat(40) }, "digest"],
  ];
  for (const [name, doc, code] of cases) assert.ok(validateSourceCoverage(doc).includes(code), `${name}: ${validateSourceCoverage(doc)}`);

  // An edited or untracked file is refused, not measured.
  const other = (url: string) => buildReport(root, sha, collector, [{ id: "one", passed: true, scripts: [{ ...script, url }] }]);
  assert.throws(() => other(`file://${root}/shared/idle.ts`), /source-mismatch/);
  assert.throws(() => other(`file://${root}/shared/new.ts`), /untracked-source/);
  assert.throws(() => buildReport(root, "HEAD", collector, []), Error);
  assert.throws(() => buildReport(root, sha, collector, []), /nothing-measured/);
});

test("a real client test file is measured inside its Vitest worker", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const id = "client/src/lib/lod-core.test.ts";
  const { version, runs } = await captureVitest(root, [id]);
  assert.match(version, /^4\./);
  assert.equal(runs[0].passed, true);
  const file = "client/src/lib/lod-core.ts";
  const script = runs[0].scripts.find((s) => sourcePath(s.url, root) === file)!;
  const { symbols, lines } = mapScript(file, readFileSync(join(root, file), "utf8"), script);
  assert.ok([...symbols].some(([s, hit]) => hit && s.includes("#simplifyLod:")));
  // These tests never pass invalid input, so the refusals must show as not executed.
  assert.ok([...lines.values()].some((hit) => !hit) && [...lines.values()].some(Boolean));
  await assert.rejects(captureVitest(root, ["worker/test/scenes.test.ts"]), /not-a-client-test/);
  await assert.rejects(captureVitest(root, ["client/src/../../x.test.ts"]), /not-a-client-test/);
});

test("skipped and todo tests did not run", () => {
  const tests = (...states: string[]) => states.map((state) => ({ result: () => ({ state }) }));
  assert.equal(ranTests(tests("skipped", "pending")), 0);
  assert.equal(ranTests(tests("skipped", "failed", "passed")), 2);
});

test("a checkout at another commit, or with an edited or untracked file, is refused", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "coverage-checkout-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { encoding: "utf8" }).trim();
  run("init", "-q");
  const commit = () => { run("add", "-A"); run("commit", "-qm", "x"); return run("rev-parse", "HEAD"); };
  writeFileSync(join(repo, "a.test.ts"), "1");
  const first = commit();
  requireCheckout(repo, first);
  writeFileSync(join(repo, "a.test.ts"), "2");
  assert.throws(() => requireCheckout(repo, first), /checkout-changed/);
  const second = commit();
  requireCheckout(repo, second);
  assert.throws(() => requireCheckout(repo, first), /other-commit/);
  writeFileSync(join(repo, "b.test.ts"), "1");
  assert.throws(() => requireCheckout(repo, second), /checkout-changed/);
});
