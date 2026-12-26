/**
 * Which registered API routes the Worker tests execute (SCENO-INT-26, #606).
 *
 * api-map.ts shows which tests name a route. This runs the Worker suite and
 * notes when a request reaches a route's own handler, so a route that is only
 * listed, mocked, or stopped by a sign-in check is not counted as executed.
 *
 *   node --import tsx scripts/intelligence/route-execution.ts --out <file.json> [test file...]
 *   node --import tsx scripts/intelligence/route-execution.ts --verify <file.json>
 *
 * Exit 0: every test file ran and passed. 1: written, but the run is partial or a test failed. 2: refused.
 * Execution only: it does not say that a test checks what the route did.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SCHEMA = "scenographist.route-execution/v1";
const INVENTORY = "scripts/intelligence/route-execution.inventory.ts";
/** `requested`: a request matched the route. The others: its handler ran, and answered below 400, 4xx, or 5xx. */
const REACHED = ["requested", "succeeded", "refused", "failed"] as const;
type Reached = (typeof REACHED)[number];
export interface RouteEvent { test: string | null; route: string; reached: Reached }
export interface RawRun {
  unhandledErrors: number;
  files: { file: string; ok: boolean; tests: { id: string; state: string }[]; events: RouteEvent[] | null; inventory: string[] | null }[];
}
/** Test files, sorted, by what the route's handler did in a passing test. */
export type RouteRow = { route: string } & Record<Reached, string[]>;
export interface RouteExecution {
  schema: typeof SCHEMA;
  claim: "execution-only";
  testedSha: string;
  complete: boolean;
  problems: string[];
  run: { files: number; tests: number; passed: number; discardedEvents: number };
  summary: { routes: number; succeeded: number; onlyRefusedOrFailed: number; stoppedBeforeHandler: number; neverRequested: number };
  routes: RouteRow[];
  digest: string;
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const digestOf = (doc: Omit<RouteExecution, "digest">) => createHash("sha256").update(JSON.stringify(doc)).digest("hex");
const summarize = (routes: RouteRow[]): RouteExecution["summary"] => {
  const kind = (r: RouteRow) =>
    r.succeeded.length ? "succeeded" : r.refused.length || r.failed.length ? "onlyRefusedOrFailed" : r.requested.length ? "stoppedBeforeHandler" : "neverRequested";
  const count = (k: string) => routes.filter((r) => kind(r) === k).length;
  return {
    routes: routes.length, succeeded: count("succeeded"), onlyRefusedOrFailed: count("onlyRefusedOrFailed"),
    stoppedBeforeHandler: count("stoppedBeforeHandler"), neverRequested: count("neverRequested"),
  };
};

/** Join a raw run to the registered routes. Only what happened inside a passing test counts, once per test file. */
export function buildRouteExecution(raw: RawRun, expectedFiles: readonly string[], testedSha: string): RouteExecution {
  if (!/^[0-9a-f]{40}$/.test(testedSha)) throw new Error("testedSha must be 40 lowercase hex");
  const inventories = raw.files.filter((f) => f.file === INVENTORY);
  if (inventories.length !== 1 || !inventories[0].ok || !inventories[0].inventory?.length) throw new Error("the run has no route inventory");
  const inventory = sorted(inventories[0].inventory), files = raw.files.filter((f) => f.file !== INVENTORY);
  const names = files.map((f) => f.file), problems: string[] = [];
  if (!files.length) throw new Error("the run has no test file");
  if (new Set(names).size !== names.length) throw new Error("a test file is recorded twice");
  const rows = new Map(inventory.map((route) => [route, Object.fromEntries(REACHED.map((k) => [k, new Set<string>()])) as Record<Reached, Set<string>>]));
  let discardedEvents = 0, tests = 0, passed = 0;
  for (const f of files) {
    const states = new Map(f.tests.map((t) => [t.id, t.state]));
    if (states.size !== f.tests.length) throw new Error(`${f.file} records a test twice`);
    tests += states.size;
    passed += f.tests.filter((t) => t.state === "passed").length;
    // Vitest calls a file whose tests were all skipped ok, but nothing in it ran.
    if (!f.tests.some((t) => t.state === "passed" || t.state === "failed")) problems.push(`${f.file}: no test ran`);
    if (!f.ok) problems.push(`${f.file}: failed`);
    if (!f.events) { problems.push(`${f.file}: no record of its routes`); continue; }
    for (const e of f.events) {
      if (!REACHED.includes(e.reached)) throw new Error(`${f.file}: unknown event`);
      if (e.test !== null && !states.has(e.test)) throw new Error(`${f.file}: an event names a test that did not run`);
      const row = rows.get(e.route);
      // Outside a test (setup), after a failure, or in a small app that a test built itself: not evidence about this app.
      if (e.test === null || states.get(e.test) !== "passed" || !row) { discardedEvents++; continue; }
      row[e.reached].add(f.file);
    }
  }
  for (const f of expectedFiles) if (!names.includes(f)) problems.push(`${f}: not in this run`);
  for (const f of names) if (!expectedFiles.includes(f)) problems.push(`${f}: not a tracked Worker test`);
  if (raw.unhandledErrors) problems.push(`${raw.unhandledErrors} unhandled errors`);
  const routes = [...rows].map(([route, r]) => ({
    route, requested: sorted(r.requested), succeeded: sorted(r.succeeded), refused: sorted(r.refused), failed: sorted(r.failed),
  }));
  const doc = {
    schema: SCHEMA, claim: "execution-only", testedSha, complete: problems.length === 0, problems: problems.sort(),
    run: { files: files.length, tests, passed, discardedEvents }, summary: summarize(routes), routes,
  } as const;
  return { ...doc, digest: digestOf(doc) };
}

/** Problems in a stored report. It shows the report agrees with itself, not that the run took place. A report of any commit but `commit` is stale. */
export function validateRouteExecution(doc: any, commit: string | null = null): string[] {
  const keys = (o: unknown) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o).join() : "");
  if (keys(doc) !== "schema,claim,testedSha,complete,problems,run,summary,routes,digest") return ["fields"];
  const out: string[] = [];
  if (doc.schema !== SCHEMA || doc.claim !== "execution-only") out.push("schema or claim");
  if (!/^[0-9a-f]{40}$/.test(doc.testedSha)) out.push("testedSha");
  if (commit !== null && doc.testedSha !== commit) out.push("another commit");
  if (!Array.isArray(doc.problems) || doc.complete !== (doc.problems.length === 0)) out.push("complete");
  const list = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string" && x) && JSON.stringify(v) === JSON.stringify(sorted(v));
  if (keys(doc.run) !== "files,tests,passed,discardedEvents" || Object.values(doc.run).some((n) => !Number.isSafeInteger(n) || (n as number) < 0)
    || !doc.run.files || !doc.run.tests || doc.run.passed > doc.run.tests) out.push("run");
  if (!Array.isArray(doc.routes) || !doc.routes.length || !doc.routes.every((r: any) => keys(r) === `route,${REACHED.join()}` && REACHED.every((k) => list(r[k])))
    || !list(doc.routes.map((r: any) => r.route))) return [...out, "routes"];
  // A handler cannot run unless a request matched its route.
  if (doc.routes.some((r: RouteRow) => [...r.succeeded, ...r.refused, ...r.failed].some((f) => !r.requested.includes(f)))) out.push("executed but never requested");
  if (JSON.stringify(doc.summary) !== JSON.stringify(summarize(doc.routes))) out.push("summary");
  const { digest, ...rest } = doc;
  if (digest !== digestOf(rest)) out.push("digest");
  return out;
}

const root = resolve(import.meta.dirname, "../..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).trim();

function main(argv: string[]): number {
  const at = argv.indexOf("--verify");
  if (at !== -1) {
    const c = argv.indexOf("--commit"), doc = JSON.parse(readFileSync(argv[at + 1], "utf8"));
    const problems = validateRouteExecution(doc, c === -1 ? null : argv[c + 1] ?? "");
    console.log(problems.length ? `refused: ${problems.join(", ")}` : `valid, for ${doc.testedSha}${doc.complete ? "" : ", partial"}`);
    return problems.length ? 2 : 0;
  }
  const o = argv.indexOf("--out"), out = o === -1 ? "" : resolve(argv[o + 1] ?? "");
  const only = argv.filter((_, i) => o === -1 || (i !== o && i !== o + 1));
  if (!out || only.some((a) => a.startsWith("-"))) throw new Error("usage: route-execution.ts --out <file.json> [test file...]");
  if (existsSync(out)) throw new Error("the output file exists");
  // The report names a commit, so the tests must be that commit's.
  const clean = () => { if (git("status", "--porcelain")) throw new Error("the checkout has changes; commit them first"); return git("rev-parse", "HEAD"); };
  const sha = clean(), expected = git("ls-files", "worker/**/*.test.ts", "worker/*.test.ts").split("\n").filter(Boolean);
  const dir = mkdtempSync(join(tmpdir(), "route-execution-")), raw = join(dir, "run.json");
  try {
    spawnSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", "--config", "scripts/intelligence/route-execution.vitest.ts", ...(only.length ? [...only, INVENTORY] : [])],
      { cwd: root, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, ROUTE_EXECUTION_OUT: raw } });
    if (!existsSync(raw)) throw new Error("the test run wrote no record");
    if (clean() !== sha) throw new Error("the checkout moved during the run");
    const doc = buildRouteExecution(JSON.parse(readFileSync(raw, "utf8")), expected, sha);
    writeFileSync(out, `${JSON.stringify(doc, null, 1)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ complete: doc.complete, ...doc.run, ...doc.summary, problems: doc.problems.length }));
    return doc.complete ? 0 : 1;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(`route-execution refused: ${(error as Error).message}`); process.exitCode = 2; }
}
