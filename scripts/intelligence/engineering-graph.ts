/** Local snapshot evidence for the pinned repository graph (#603, #606). */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  ENGINEERING_ROOTS, blobSizes, buildGraph, canonical, digestOf, git, invalidate, lsTree, readBlobs, resolvePinned,
  tsExtract, type RepoGraph,
} from "./repo-graph";
import { coverageDocument, runCovered, validateCoverage, type CoverageReport } from "./coverage.mjs";
import { SCHEMA as MUTATION_SCHEMA, mutantId, mutate, sites, validateMutation, type MutationReport } from "./mutation.mjs";

export const ENGINEERING_CONTRACT = "scenographist.engineering-graph/v1";
const REPOSITORY = "Scenographist/scenographist";
const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const MAX_REPORT_BYTES = 32 * 1024 * 1024;
const NODE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:mjs|js)$/;
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

type Mapping =
  | { symbolId: string; unresolved: null }
  | { symbolId: null; unresolved: "file-unindexed" | "symbol-unresolved" | "symbol-ambiguous" | "source-unparsed" };

export interface EngineeringGraph {
  contract: typeof ENGINEERING_CONTRACT;
  graph: RepoGraph;
  tool: { node: string; files: { name: string; sha256: string }[] };
  coverage: CoverageReport;
  mutation: MutationReport | null;
  symbols: { id: string; file: string; name: string; line: number; kind: string }[];
  execution: ({ testFile: string; exitCode: number | null; file: string; lcovSymbol: string } & Mapping)[];
  sensitivity: ({ file: string; mutantId: string } & Mapping)[];
  digest: string;
}

function withSnapshot<T>(repo: string, graph: RepoGraph, use: (root: string, environment: NodeJS.ProcessEnv, verifySnapshot: () => void) => T): T {
  const entries = lsTree(repo, graph.commit);
  const regular = entries.filter((e) => e.mode === "100644" || e.mode === "100755");
  const sizes = blobSizes(repo, regular.map((e) => e.sha));
  if (entries.length > 30_000 || regular.reduce((n, e) => n + (sizes.get(e.sha) ?? Infinity), 0) > MAX_SNAPSHOT_BYTES)
    throw new Error("Git snapshot exceeds the offline collection budget");
  // Do not use checkout filters, export substitutions or the live worktree.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sceno-graph-")));
  try {
    const project = join(root, "project");
    const privateHome = join(root, "home");
    mkdirSync(project);
    mkdirSync(privateHome);
    const directoryNames = new Map<string, string>();
    for (const e of regular) {
      const pieces = e.path.split("/");
      for (let i = 1; i <= pieces.length; i++) {
        const part = pieces[i - 1];
        if (!part || part === "." || part === ".." || part.toLowerCase() === ".git" || part.includes("\\"))
          throw new Error("Git snapshot contains an unsupported path");
        const path = pieces.slice(0, i).join("/");
        const folded = path.normalize("NFC").toLowerCase();
        const known = directoryNames.get(folded);
        if (known !== undefined && known !== path) throw new Error("Git snapshot contains a filesystem path collision");
        directoryNames.set(folded, path);
      }
    }
    for (let i = 0; i < regular.length; i += 128) {
      const batch = regular.slice(i, i + 128);
      const blobs = readBlobs(repo, batch.map((e) => e.sha));
      for (const e of batch) {
        const bytes = blobs.get(e.sha);
        if (!bytes || bytes.length !== sizes.get(e.sha)) throw new Error("missing snapshot blob");
        const path = join(project, e.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes, { flag: "wx", mode: e.mode === "100755" ? 0o700 : 0o600 });
      }
    }
    const expected = new Map(regular.map((e) => [e.path, e]));
    const verifySnapshot = () => {
      // Detect persistent changes before any later run can inherit them.
      let count = 0;
      const verifyDirectory = (dir: string) => {
        for (const entry of readdirSync(join(project, dir), { withFileTypes: true })) {
          const path = dir ? `${dir}/${entry.name}` : entry.name;
          if (entry.isDirectory() && !expected.has(path) && directoryNames.get(path.normalize("NFC").toLowerCase()) === path) {
            verifyDirectory(path);
            continue;
          }
          const pin = expected.get(path);
          if (!entry.isFile() || !pin) throw new Error("test changed the Git snapshot");
          const full = join(project, path);
          const stat = lstatSync(full);
          if (stat.size !== sizes.get(pin.sha)) throw new Error("test changed the Git snapshot");
          const bytes = readFileSync(full);
          const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
          if (blob !== pin.sha || Boolean(stat.mode & 0o100) !== (pin.mode === "100755"))
            throw new Error("test changed the Git snapshot");
          count++;
        }
      };
      verifyDirectory("");
      if (count !== expected.size) throw new Error("test changed the Git snapshot");
    };
    return use(project, { PATH: dirname(process.execPath), HOME: privateHome, TMPDIR: root, TZ: "UTC", LANG: "C" }, verifySnapshot);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function compose(repo: string, graph: RepoGraph, coverage: CoverageReport, mutation: MutationReport | null): EngineeringGraph {
  const checked = validateCoverage(coverage);
  if (checked.length || coverage.sha !== graph.commit || coverage.repository !== REPOSITORY)
    throw new Error(`invalid coverage or revision mismatch: ${checked.join(", ")}`);
  const files = new Map(graph.files.map((f) => [f.path, f]));
  const isRunnable = (path: string) => NODE_PATH.test(path) && files.get(path)?.test === true;
  if (!coverage.tests.length || coverage.tests.some((t) => !isRunnable(t.testFile))) throw new Error("coverage test is outside the pinned Node test scope");

  const symbols = graph.symbols.map(({ file, name, line, kind }) => ({
    id: `sym_${sha256(canonical([files.get(file)!.blob, file, name, line, kind]))}`, file, name, line, kind,
  }));
  const symbolIds = new Map<string, string[]>();
  for (const s of symbols) {
    const key = `${s.file}#${s.name}:${s.line}`;
    const ids = symbolIds.get(key) ?? [];
    ids.push(s.id);
    symbolIds.set(key, ids);
  }
  const parseErrors = new Set(graph.unknowns.filter((u) => ["parse-error", "too-large", "not-utf8"].includes(u.reason)).map((u) => u.path));
  const link = (file: string, ids: string[]): Mapping => {
    if (!files.has(file)) return { symbolId: null, unresolved: "file-unindexed" };
    if (parseErrors.has(file)) return { symbolId: null, unresolved: "source-unparsed" };
    if (ids.length === 1) return { symbolId: ids[0], unresolved: null };
    return { symbolId: null, unresolved: ids.length ? "symbol-ambiguous" : "symbol-unresolved" };
  };
  const execution = coverage.tests.flatMap(({ testFile, exitCode, symbols }) => symbols.map((lcovSymbol) => {
    const file = lcovSymbol.slice(0, lcovSymbol.indexOf("#"));
    return { testFile, exitCode, file, lcovSymbol, ...link(file, symbolIds.get(lcovSymbol) ?? []) };
  }));

  const sensitivity: EngineeringGraph["sensitivity"] = [];
  if (mutation) {
    const problems = validateMutation(mutation);
    if (problems.length || mutation.schema !== MUTATION_SCHEMA || mutation.sha !== graph.commit || mutation.repository !== REPOSITORY ||
      canonical(mutation.tests) !== canonical(coverage.tests.map((t) => t.testFile))) throw new Error("invalid mutation or revision/test mismatch");
    const file = mutation.target.file;
    const blob = files.get(file);
    if (!blob || blob.test || !NODE_PATH.test(file) || blob.bytes > graph.limits.maxFileBytes) throw new Error("mutation target is outside the pinned source scope");
    const raw = readBlobs(repo, [blob.blob]).get(blob.blob);
    const source = raw?.toString("utf8");
    if (source === undefined || sha256(source) !== mutation.target.sourceDigest) throw new Error("mutation source digest does not match the Git blob");
    const pinnedSites = sites(source);
    if (mutation.baseline === "passed" && mutation.mutants.length !== pinnedSites.length) throw new Error("mutation manifest does not enumerate the pinned sites");
    const declarations = tsExtract(file, source, []).declarations;
    for (const [i, m] of mutation.mutants.entries()) {
      const site = pinnedSites[i];
      if (m.line !== site.line || m.column !== site.column || m.original !== site.original || m.id !== mutantId(file, site))
        throw new Error("mutation site does not match the Git blob");
      const ids = declarations.filter((d) => d.start <= site.offset && site.offset < d.end)
        .flatMap((d) => symbolIds.get(`${file}#${d.name}:${d.line}`) ?? []);
      sensitivity.push({ file, mutantId: m.id, ...link(file, ids) });
    }
  }

  const tool = {
    node: process.version,
    files: ["coverage.mjs", "engineering-graph.ts", "mutation-loader.mjs", "mutation.mjs", "repo-graph.ts"].map((name) => ({
      name, sha256: sha256(readFileSync(new URL(name, import.meta.url))),
    })),
  };
  const body = { contract: ENGINEERING_CONTRACT, graph, tool, coverage, mutation, symbols, execution, sensitivity } as const;
  return { ...body, digest: digestOf(body) };
}

export function collectEngineeringGraph(
  repo: string,
  commit: string,
  testFiles: string[],
  options: { mutationTarget?: string; maxMutants?: number } = {},
): EngineeringGraph {
  const graph = buildGraph(repo, commit, undefined, ENGINEERING_ROOTS);
  const files = new Map(graph.files.map((f) => [f.path, f]));
  const tests = sorted(testFiles);
  if (!tests.length || tests.length > 32 || tests.some((p) => !NODE_PATH.test(p) || !files.get(p)?.test))
    throw new Error("select 1–32 tracked Node test files in the graph roots");
  const { mutationTarget, maxMutants = 50 } = options;
  if (!Number.isSafeInteger(maxMutants) || maxMutants < 0 || maxMutants > 100) throw new Error("mutation budget must be 0–100");
  if (mutationTarget) {
    const target = files.get(mutationTarget);
    if (!NODE_PATH.test(mutationTarget) || !target || target.test || target.bytes > graph.limits.maxFileBytes)
      throw new Error("select a tracked JavaScript source file in the graph roots");
  }
  return withSnapshot(repo, graph, (root, environment, verifySnapshot) => {
    const pins = { root, repository: REPOSITORY, sha: graph.commit };
    const runs = tests.map((testFile) => {
      const run = runCovered(testFile, root, { timeoutMs: 30_000, environment });
      verifySnapshot();
      return { testFile, ...run };
    });
    const coverage = coverageDocument(runs, pins);
    const mutation = mutationTarget
      ? mutate({ ...pins, target: mutationTarget, testFiles: tests, max: maxMutants, timeoutMs: 30_000, environment, verifySnapshot })
      : null;
    return compose(repo, graph, coverage, mutation);
  });
}

/** Validate reproducible structure and Git identity. This does not attest child-process execution. */
export function verifyEngineeringGraph(repo: string, value: unknown): EngineeringGraph {
  const report = value as EngineeringGraph | null;
  if (report?.contract !== ENGINEERING_CONTRACT || !report.graph || !report.coverage || !Object.hasOwn(report, "mutation"))
    throw new Error("invalid engineering graph");
  const graph = buildGraph(repo, report.graph.commit, undefined, ENGINEERING_ROOTS);
  const expected = compose(repo, graph, report.coverage, report.mutation);
  if (canonical(report) !== canonical(expected)) throw new Error("engineering graph differs from the pinned index or derived links");
  return expected;
}

export function traverse(graph: RepoGraph, path: string, direction: "imports" | "importers") {
  const edges = new Map<string, string[]>();
  for (const e of graph.imports) {
    const [from, to] = direction === "imports" ? [e.from, e.to] : [e.to, e.from];
    const next = edges.get(from) ?? [];
    next.push(to);
    edges.set(from, next);
  }
  const visited = new Set([path]);
  const queue = [path];
  for (const current of queue) {
    for (const next of edges.get(current) ?? []) {
      if (visited.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }
  const indexed = new Set(graph.files.map((f) => f.path));
  return {
    files: sorted(queue.slice(1)),
    unindexed: sorted(queue.filter((p) => !indexed.has(p))),
    unknowns: graph.unknowns.filter((u) => visited.has(u.path)),
  };
}

export function testImpact(repo: string, before: EngineeringGraph, commit: string) {
  const after = buildGraph(repo, commit, undefined, ENGINEERING_ROOTS);
  const result = invalidate(before.graph, after);
  const affected = new Set(result.affected);
  const changes = git(repo, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", before.graph.commit, after.commit, "--"]).toString().split("\0").filter(Boolean);
  const changedPaths = new Set(changes);
  const indexedChanges = new Set(result.changed);
  const unindexedChanges = sorted(changes.filter((p) => !indexedChanges.has(p) && !result.reasons.includes(`global input ${p} changed`)));
  const newFiles = new Set(after.files.map((f) => f.path));
  const observed = before.execution.filter((edge) => newFiles.has(edge.testFile) && (result.full || affected.has(edge.file) || changedPaths.has(edge.file) || changedPaths.has(edge.testFile)));
  return {
    ...result,
    staleEvidence: result.from !== result.to,
    unindexedChanges,
    observedTests: sorted(observed.map((edge) => edge.testFile)),
    // These suggestions never sanction skipping any existing CI lane.
    completeness: "partial" as const,
  };
}

function readReport(path: string | undefined): unknown {
  if (!path) throw new Error("--report is required");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > MAX_REPORT_BYTES) throw new Error("report must be a regular file within the size limit");
  return JSON.parse(readFileSync(path, "utf8"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { values, positionals: [command, ...extra] } = parseArgs({
      allowPositionals: true,
      options: {
        repo: { type: "string", default: "." }, commit: { type: "string" }, report: { type: "string" },
        test: { type: "string", multiple: true }, mutate: { type: "string" }, max: { type: "string" },
        path: { type: "string" }, direction: { type: "string", default: "imports" }, out: { type: "string" },
      },
    });
    if (extra.length) throw new Error("unexpected positional arguments");
    const repo = values.repo!;
    const revision = () => resolvePinned(repo, values.commit ?? "");
    let result: unknown;
    if (command === "collect")
      result = collectEngineeringGraph(repo, revision(), values.test ?? [], { mutationTarget: values.mutate, maxMutants: values.max === undefined ? undefined : Number(values.max) });
    else if (command === "validate") result = { valid: true, digest: verifyEngineeringGraph(repo, readReport(values.report)).digest };
    else if (command === "impact") result = testImpact(repo, verifyEngineeringGraph(repo, readReport(values.report)), revision());
    else if (command === "traverse" && values.path && (values.direction === "imports" || values.direction === "importers"))
      result = traverse(buildGraph(repo, revision(), undefined, ENGINEERING_ROOTS), values.path, values.direction);
    else throw new Error("expected collect, validate, impact or traverse");
    const output = JSON.stringify(result, null, 2) + "\n";
    if (values.out) writeFileSync(values.out, output, { flag: "wx" });
    else process.stdout.write(output);
  } catch (e) {
    console.error(e instanceof Error ? e.message : "graph operation failed");
    process.exitCode = 2;
  }
}
