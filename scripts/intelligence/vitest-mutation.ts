/**
 * Would the client or Worker tests notice if this TypeScript changed? (SCENO-INT-26, #606)
 *
 * mutation.mjs answers this for `node --test` files. This applies the same
 * replacements to a TypeScript module and runs Vitest, for the client (jsdom)
 * or the Worker (workerd) suite. A Vite plugin (vitest-mutation.vitest.ts)
 * serves the mutant in place of the module; no file in the checkout is written.
 *
 * Denominators, as in mutation.mjs:
 *   generated = excluded + tested      tested = killed + survived + timedOut
 * A mutant counts as killed only when a named test failed. When the test file
 * itself did not load, nothing was tested: excluded, "runner-error".
 *
 * A survivor is a change the tests did not notice, or one that changes nothing
 * observable. A high kill rate does not show that the code is correct (claim
 * "test-sensitivity-only").
 *
 * Usage (from a clean checkout of <sha>):
 *   node --import tsx scripts/intelligence/vitest-mutation.ts client|worker --commit <sha> --target <file.ts> --out <file> [--max N] <test file>...
 * Exit: 0 written, no survivors; 1 written, with survivors or a failing baseline; 2 refused, nothing written.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import { canonical, digestOf, git, resolvePinned } from "./repo-graph";

export const SCHEMA = "sceno.intelligence.vitest-mutation/v1";
export const SUITES = { client: /^client\/src\/[\w./-]+\.test\.tsx?$/, worker: /^worker\/[\w./-]+\.test\.ts$/ } as const;
export type Suite = keyof typeof SUITES;
/** The same replacements as mutation.mjs. */
export const REPLACEMENTS: Record<string, string> = {
  "===": "!==", "!==": "===", "==": "!=", "!=": "==", "<": "<=", "<=": "<", ">": ">=", ">=": ">", "&&": "||", "||": "&&", true: "false", false: "true",
};
export const EXCLUSIONS = ["budget", "not-loaded", "runner-error"] as const;
const TARGET = /^(client\/src|shared|worker)\/(?!.*\.(test|d)\.tsx?$)[\w./-]+\.tsx?$/;

export interface Site { offset: number; line: number; column: number; original: string }
export interface Mutant { id: string; line: number; column: number; original: string; replacement: string; outcome: "killed" | "survived" | "timeout" | "excluded"; exclusion: (typeof EXCLUSIONS)[number] | null }
type Counts = { generated: number; excluded: number; tested: number; killed: number; survived: number; timedOut: number };
export interface VitestMutation {
  schema: typeof SCHEMA; claim: "test-sensitivity-only"; commit: string; suite: Suite; vitest: string;
  target: { file: string; blob: string }; tests: string[]; baseline: "passed" | "failed"; counts: Counts | null; mutants: Mutant[]; digest: string;
}
export class MutationError extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); }
}

/** Every operator and boolean literal in code. Type positions are skipped: they do not exist at run time. */
export function sites(file: string, text: string): Site[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out: Site[] = [];
  const add = (node: ts.Node) => {
    const original = node.getText(sf), offset = node.getStart(sf);
    if (!Object.hasOwn(REPLACEMENTS, original)) return;
    const { line, character } = sf.getLineAndCharacterOfPosition(offset);
    out.push({ offset, line: line + 1, column: character + 1, original });
  };
  const visit = (node: ts.Node) => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isBinaryExpression(node)) add(node.operatorToken);
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) add(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out.sort((a, b) => a.offset - b.offset);
}
export const apply = (text: string, s: Site) => text.slice(0, s.offset) + REPLACEMENTS[s.original] + text.slice(s.offset + s.original.length);
const mutantId = (file: string, s: Site) => `m_${createHash("sha256").update([file, s.offset, s.original, REPLACEMENTS[s.original]].join("\0")).digest("hex").slice(0, 32)}`;

export type RunResult = "passed" | "failed" | "timeout" | "error";
/** Reads Vitest's JSON report. Only a named test that failed is a failure; a file that did not load is an error. */
export function readReport(report: unknown, tests: string[]): RunResult {
  const r = report as { testResults?: { name?: string; status?: string; assertionResults?: { status?: string }[] }[] } | null;
  if (!Array.isArray(r?.testResults) || r.testResults.length !== tests.length) return "error";
  let failed = 0, passed = 0;
  for (const f of r.testResults) {
    const each = Array.isArray(f.assertionResults) ? f.assertionResults : [];
    if (!tests.some((t) => f.name?.endsWith(`/${t}`)) || !each.length) return "error";
    const failures = each.filter((a) => a.status === "failed").length;
    if (f.status !== "passed" && !failures) return "error";
    failed += failures;
    passed += each.filter((a) => a.status === "passed").length;
  }
  return failed ? "failed" : passed ? "passed" : "error";
}

interface Job { root: string; suite: Suite; tests: string[]; target: string; timeoutMs: number }
async function runVitest(job: Job, mutant: string | null): Promise<{ result: RunResult; loaded: boolean }> {
  const dir = mkdtempSync(join(tmpdir(), "vitest-mutation-"));
  try {
    const out = join(dir, "report.json"), marker = join(dir, "loaded"), source = join(dir, "mutant.txt");
    if (mutant !== null) writeFileSync(source, mutant);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|MUTATION_|NODE_V8_COVERAGE|NODE_TEST_CONTEXT)/.test(k)));
    const code = await new Promise<number | null>((done, fail) => {
      const child = spawn(process.execPath, [join(job.root, "node_modules/vitest/vitest.mjs"), "run", "--config", "scripts/intelligence/vitest-mutation.vitest.ts", "--reporter=json", `--outputFile=${out}`, ...job.tests], {
        cwd: job.root, stdio: "ignore", detached: true,
        env: { ...env, MUTATION_SUITE: job.suite, MUTATION_TARGET: join(job.root, job.target), MUTATION_MARKER: marker, ...(mutant === null ? {} : { MUTATION_SOURCE: source }) },
      });
      // Its own process group, so that workerd and the worker threads end with it.
      const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ } }, job.timeoutMs);
      child.on("error", (e) => { clearTimeout(timer); fail(e); });
      child.on("close", (status, signal) => { clearTimeout(timer); done(signal === "SIGKILL" ? null : status); });
    });
    const loaded = existsSync(marker);
    if (code === null) return { result: "timeout", loaded };
    if (!existsSync(out)) return { result: "error", loaded };
    const result = readReport(JSON.parse(readFileSync(out, "utf8")), job.tests);
    // An exit code that disagrees with the report means something outside the tests went wrong.
    return { result: (result === "passed") === (code === 0) ? result : "error", loaded };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function mutateVitest(root: string, options: { commit: string; suite: Suite; target: string; tests: string[]; max?: number; jobs?: number; timeoutMs?: number }): Promise<VitestMutation> {
  const { suite, target, max = Infinity, jobs = 2, timeoutMs = 120_000 } = options;
  const commit = resolvePinned(root, options.commit), tests = [...new Set(options.tests)].sort();
  if (!Object.hasOwn(SUITES, suite)) throw new MutationError("usage", "the suite is client or worker");
  if (!TARGET.test(target) || target.includes("..")) throw new MutationError("not-a-target", target);
  if (!tests.length || !tests.every((t) => SUITES[suite].test(t) && !t.includes(".."))) throw new MutationError("not-a-test", `every test must belong to the ${suite} suite`);
  // The runs read the working tree, so it must be the commit.
  const clean = () => {
    if (git(root, ["rev-parse", "HEAD"]).toString().trim() !== commit || git(root, ["status", "--porcelain", "--untracked-files=no"]).length) throw new MutationError("not-the-commit", "check out the commit without changes first");
  };
  clean();
  const entry = git(root, ["ls-tree", commit, "--", target]).toString();
  if (!entry.startsWith("100")) throw new MutationError("not-a-target", target);
  const blob = entry.slice(12, 52), text = git(root, ["cat-file", "blob", blob]).toString("utf8");
  const job: Job = { root, suite, tests, target, timeoutMs };
  const base = await runVitest(job, null);
  if (base.result === "error" || base.result === "timeout") throw new MutationError("tests-not-run", "the test files did not run without a mutant");
  const passed = base.result === "passed";
  if (passed && !base.loaded) throw new MutationError("target-not-loaded", `${target} is not loaded by these tests`);
  const found = passed ? sites(target, text) : [], mutants: Mutant[] = [];
  const queue = found.map((site, index) => ({ site, index }));
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { site, index } = next;
      const m: Mutant = { id: mutantId(target, site), line: site.line, column: site.column, original: site.original, replacement: REPLACEMENTS[site.original], outcome: "excluded", exclusion: "budget" };
      if (index < max) {
        const { result, loaded } = await runVitest(job, apply(text, site));
        if (!loaded) m.exclusion = "not-loaded";
        else if (result === "error") m.exclusion = "runner-error";
        else { m.exclusion = null; m.outcome = result === "failed" ? "killed" : result === "passed" ? "survived" : "timeout"; }
      }
      mutants.push(m);
    }
  }));
  clean();
  mutants.sort((a, b) => a.line - b.line || a.column - b.column);
  const vitest = JSON.parse(readFileSync(join(root, "node_modules/vitest/package.json"), "utf8")).version as string;
  const body: Omit<VitestMutation, "digest"> = { schema: SCHEMA, claim: "test-sensitivity-only", commit, suite, vitest, target: { file: target, blob }, tests, baseline: passed ? "passed" : "failed", counts: passed ? countsOf(mutants) : null, mutants };
  return { ...body, digest: digestOf(body) };
}

function countsOf(mutants: Mutant[]): Counts {
  const n = (outcome: Mutant["outcome"]) => mutants.filter((m) => m.outcome === outcome).length;
  return { generated: mutants.length, excluded: n("excluded"), tested: mutants.length - n("excluded"), killed: n("killed"), survived: n("survived"), timedOut: n("timeout") };
}

/** Problem codes; empty when the document agrees with itself. It does not show that the runs happened. */
export function validateVitestMutation(value: unknown): string[] {
  const keys = (v: unknown, want: string[]) => !!v && typeof v === "object" && !Array.isArray(v) && canonical(Object.keys(v).sort()) === canonical([...want].sort());
  if (!keys(value, ["schema", "claim", "commit", "suite", "vitest", "target", "tests", "baseline", "counts", "mutants", "digest"])) return ["fields"];
  const d = value as VitestMutation, p: string[] = [];
  const need = (ok: boolean, code: string) => { if (!ok) p.push(code); };
  const text = (pattern: RegExp, v: unknown) => typeof v === "string" && pattern.test(v);
  need(d.schema === SCHEMA, "schema");
  need(d.claim === "test-sensitivity-only", "claim");
  need(text(/^[0-9a-f]{40}$/, d.commit), "commit");
  need(typeof d.suite === "string" && Object.hasOwn(SUITES, d.suite), "suite");
  need(text(/^\d+(\.\d+){2}$/, d.vitest), "vitest");
  need(keys(d.target, ["file", "blob"]) && text(TARGET, d.target.file) && text(/^[0-9a-f]{40}$/, d.target.blob), "target");
  need(!p.includes("suite") && Array.isArray(d.tests) && d.tests.length > 0 && d.tests.every((t) => text(SUITES[d.suite], t)) && canonical(d.tests) === canonical([...new Set(d.tests)].sort()), "tests");
  const list = Array.isArray(d.mutants) ? d.mutants : null;
  const ok = !!list && list.every((m) => keys(m, ["id", "line", "column", "original", "replacement", "outcome", "exclusion"]) && text(/^m_[0-9a-f]{32}$/, m.id) &&
    Number.isSafeInteger(m.line) && m.line > 0 && Number.isSafeInteger(m.column) && m.column > 0 && Object.hasOwn(REPLACEMENTS, m.original) && REPLACEMENTS[m.original] === m.replacement &&
    (m.outcome === "excluded" ? EXCLUSIONS.includes(m.exclusion as never) : ["killed", "survived", "timeout"].includes(m.outcome) && m.exclusion === null));
  need(ok && new Set(list!.map((m) => m.id)).size === list!.length, "mutants");
  if (ok) need(d.baseline === "passed" ? canonical(d.counts) === canonical(countsOf(list!)) : d.baseline === "failed" && d.counts === null && !list!.length, "counts");
  need(d.digest === digestOf(d), "digest");
  return p;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { values: v, positionals: [suite, ...tests] } = parseArgs({ allowPositionals: true, options: { commit: { type: "string" }, target: { type: "string" }, out: { type: "string" }, max: { type: "string" } } });
    if (!v.out || !v.target || (v.max !== undefined && !/^\d{1,6}$/.test(v.max))) throw new MutationError("usage", "client|worker --commit <sha> --target <file.ts> --out <file> [--max N] <test file>...");
    const doc = await mutateVitest(resolve(import.meta.dirname, "../.."), { commit: v.commit ?? "", suite: suite as Suite, target: v.target, tests, max: v.max === undefined ? undefined : Number(v.max) });
    const problems = validateVitestMutation(doc);
    if (problems.length) throw new MutationError("invalid-report", problems.join(", "));
    writeFileSync(v.out, `${JSON.stringify(doc, null, 1)}\n`);
    const c = doc.counts;
    console.log(c ? `generated ${c.generated} = excluded ${c.excluded} + tested ${c.tested}; killed ${c.killed}, survived ${c.survived}, timed out ${c.timedOut}` : "the tests fail without any change, so nothing was mutated");
    for (const m of doc.mutants) if (m.outcome === "survived") console.log(`  survived ${doc.target.file}:${m.line}:${m.column} ${m.original} -> ${m.replacement}`);
    process.exitCode = c && c.survived === 0 ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "mutation failed");
    process.exitCode = 2;
  }
}
