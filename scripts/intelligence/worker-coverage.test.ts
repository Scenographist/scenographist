// Counters for worker tests (SCENO-INT-26, #606). The expected sets below are written by hand.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import ts from "typescript";
import { buildReport, captureWorker, mapCounters, sourceSites, validateSourceCoverage, type FileCounters } from "./source-coverage";
import { inScope } from "./source-coverage-scope";
import { instrument, textDigest } from "./worker-coverage";
import { COUNTERS } from "./worker-coverage.name";

const ROOT = resolve(import.meta.dirname, "../.."), FILE = "worker/probe.ts";

/** Runs instrumented source and returns its result and the lines and functions that ran. */
function run(source: string) {
  const js = ts.transpileModule(instrument(FILE, source), { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS } }).outputText;
  const context: any = createContext({ exports: {}, log: [] as unknown[] });
  runInContext(js, context);
  const { text, hits } = context[COUNTERS][FILE];
  const { symbols, lines } = mapCounters(FILE, source, { file: FILE, text, hits: [...hits] });
  const pick = <K>(m: Map<K, boolean>) => [...m].filter(([, v]) => v).map(([k]) => k);
  return { log: context.log.join(","), functions: pick(symbols).map((s) => s.slice(FILE.length + 1)), lines: pick(lines), missed: [...lines].filter(([, v]) => !v).map(([k]) => k) };
}

test("branches without braces, nested arrows, labels and cases are counted where they run", () => {
  const source = `"use strict";
const pick = (a) => (b) => ({ sum: a + b });
function walk(n) {
  let total = 0
  outer: for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (j === 1) continue outer;
      total += i
    }
  if (total > 100)
    total = 0;
  else if (total > 1)
    total *= 2;
  else
    total = -1
  switch (n) {
    case 3: log.push("three"); break;
    default: log.push("other");
  }
  return total;
  log.push("after");
}
log.push(walk(3));
log.push(pick(1)(2).sum);
const never = () => walk(0);
class Base { constructor() { log.push("base"); } }
class Child extends Base { constructor() { super(); log.push("child"); } size() { return 1; } }
new Child();
`;
  assert.deepEqual(run(source), {
    log: "three,6,3,base,child", missed: [11, 15, 18, 21],
    functions: ["pick:2", "anonymous:2", "walk:3", "constructor:26", "constructor:27"],
    lines: [2, 4, 5, 6, 7, 8, 10, 12, 13, 16, 17, 20, 23, 24, 25, 26, 27, 28],
  });
});

test("a file that holds only functions counts as loaded, and its functions as not run", () => {
  assert.deepEqual(run("export function idle() { return 1; }\n"), { log: "", missed: [1], functions: [], lines: [] });
});

test("every source file still parses, and each original line stays on its line", () => {
  const files = execFileSync("git", ["-C", ROOT, "ls-files", "-z", "worker", "shared"], { encoding: "utf8" }).split("\0").filter((f) => inScope("workerd", f));
  assert.ok(files.length > 300);
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8"), out = instrument(file, text);
    assert.deepEqual((ts.createSourceFile(file, out, ts.ScriptTarget.Latest) as any).parseDiagnostics.map((d: any) => d.messageText), [], file);
    // The inserted code holds no text of its own besides counters and brackets, so taking them out restores each line.
    const bare = (s: string) => s.replace(/__sc\(\d+\)[;,]/g, "").replace(/[\s(){}]/g, "");
    assert.deepEqual(out.split("\n").slice(0, text.split("\n").length).map(bare), text.split("\n").map(bare), file);
  }
});

test("counters from other text, or for a site that does not exist, are refused", () => {
  const text = "export const a = () => 1;\n", { functions, statements } = sourceSites(FILE, text);
  const map = (c: Partial<FileCounters>) => mapCounters(FILE, text, { file: FILE, text: textDigest(text), hits: [], ...c });
  assert.equal(map({ hits: [functions.length + statements.length - 1] }).lines.get(1), true);
  assert.throws(() => map({ text: textDigest(`${text} `) }), /source-mismatch/);
  for (const hits of [[2], [-1], [0.5]]) assert.throws(() => map({ hits }), /bad-counter/);
  assert.throws(() => instrument(FILE, "const __sc = 1;"), /counter's name/);
});

test("only worker and shared product source is in scope", () => {
  for (const file of ["worker/index.ts", "worker/routes/scenes.ts", "shared/scene.ts"]) assert.equal(inScope("workerd", file), true, file);
  for (const file of ["worker/test/setup.ts", "worker/test/scenes.test.ts", "client/src/main.tsx", "worker/env.d.ts", "scripts/x.ts", ""]) assert.equal(inScope("workerd", file), false, file);
});

test("a real worker test file is measured in workerd", async () => {
  const id = "worker/test/experience-computation.test.ts";
  const { version, runs } = await captureWorker(ROOT, [id]);
  assert.equal(runs[0].passed, true);
  const commit = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const file = "shared/lens/experience/exhibition.ts", counters = runs[0].counters!.find((c) => c.file === file)!;
  const { symbols } = mapCounters(file, readFileSync(join(ROOT, file), "utf8"), counters);
  assert.ok([...symbols].some(([s, hit]) => hit && s.includes("#analyzeExhibition:")));
  // Only the one file, so that uncommitted edits elsewhere do not matter here.
  const report = buildReport(ROOT, commit, { kind: "workerd", version }, [{ ...runs[0], counters: [counters] }]);
  assert.deepEqual(validateSourceCoverage(report), []);
  assert.deepEqual([report.scope, report.totals.files.loaded, report.notMeasured[0].area], [["shared", "worker"], 1, "client"]);
  await assert.rejects(captureWorker(ROOT, ["client/src/lib/lod-core.test.ts"]), /not-a-worker-test/);
  await assert.rejects(captureWorker(ROOT, ["worker/test/../../x.test.ts"]), /not-a-worker-test/);
});
