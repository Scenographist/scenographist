/**
 * Pinned repository graph (SCENO-INT-23, #603).
 *
 * Indexes client, worker, native, gpu, shared and migrations from git objects
 * at one exact commit: symbols, local imports, Hono route registrations, SQL
 * tables and indexes, and which tests cover which sources with the command
 * that runs them. `invalidate` compares two graphs and returns the changed
 * files, everything that transitively imports them, and the tests to rerun.
 *
 * Offline only: it reads the git object store, never the working tree, and
 * makes no network calls. Anything it cannot index is listed in `unknowns`
 * rather than guessed.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import ts from "typescript";

export const CONTRACT = "scenographist.repo-graph/v1";
export const ROOTS = ["client", "worker", "native", "gpu", "shared", "migrations"] as const;
export const ENGINEERING_ROOTS = [...ROOTS, "scripts", "intelligence-worker", "tests"] as const;
/** Files outside the roots whose change makes every result stale. */
export const GLOBAL_INPUTS = [
  /^package(-lock)?\.json$/,
  /^tsconfig[^/]*\.json$/,
  /^vitest[^/]*\.config\.ts$/,
  /^vite\.config\.ts$/,
  /^playwright\.config\.ts$/,
  /^deployment\/intelligence\/.*\.toml$/,
  /^wrangler\.toml$/,
  /^\.github\/workflows\/[^/]+\.ya?ml$/,
];
/** Import aliases from tsconfig.json and vite/vitest configs. */
const ALIASES: [string, string][] = [
  ["@/", "client/src/"],
  ["@shared/", "shared/"],
  ["@assets/", "attached_assets/"],
];
export const DEFAULT_LIMITS = { maxFileBytes: 1_048_576 };

export type Language = "ts" | "python" | "sql" | "other";
export interface FileEntry { path: string; blob: string; bytes: number; language: Language; test: boolean }
export interface SymbolEntry { file: string; name: string; kind: string; exported: boolean; line: number }
export interface ImportEdge { from: string; to: string; indexed: boolean }
export interface PackageUse { file: string; name: string }
export interface RouteEntry { file: string; receiver: string; method: string; path: string; line: number }
export interface TestEntry { file: string; command: string; inCi: boolean; covers: string[] }
export interface Unknown { path: string; reason: string; detail: string }
export interface RepoGraph {
  contract: typeof CONTRACT;
  commit: string;
  tree: string;
  generator: { typescript: string; python: string | null };
  limits: { maxFileBytes: number };
  roots: { name: string; tree: string | null }[];
  inputs: { path: string; blob: string }[];
  files: FileEntry[];
  symbols: SymbolEntry[];
  imports: ImportEdge[];
  packages: PackageUse[];
  routes: RouteEntry[];
  tests: TestEntry[];
  unknowns: Unknown[];
  digest: string;
}

export class GraphError extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
  }
}

const SHA = /^[0-9a-f]{40}$/;

export function git(repo: string, args: string[], input?: Buffer): Buffer {
  return execFileSync("git", ["-C", repo, "-c", "core.quotepath=off", "-c", "protocol.allow=never", ...args], {
    input,
    maxBuffer: 1 << 30,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" },
  });
}

/** A full 40-hex commit id that names a commit object; refs and short ids are refused. */
export function resolvePinned(repo: string, commit: string): string {
  if (!SHA.test(commit)) throw new GraphError("unpinned-revision", `expected a full 40-hex commit id, got ${JSON.stringify(commit)}`);
  try {
    const type = git(repo, ["cat-file", "-t", commit]).toString().trim();
    if (type !== "commit") throw new GraphError("not-a-commit", `${commit} is a ${type}`);
  } catch (e) {
    if (e instanceof GraphError) throw e;
    throw new GraphError("unknown-commit", `${commit} is not in this repository`);
  }
  return commit;
}

interface TreeEntry { mode: string; type: string; sha: string; path: string }
export function lsTree(repo: string, rev: string): TreeEntry[] {
  const out = git(repo, ["ls-tree", "-r", "-z", "--full-tree", rev]).toString("utf8");
  return out.split("\0").filter(Boolean).map((line) => {
    const tab = line.indexOf("\t");
    const [mode, type, sha] = line.slice(0, tab).split(" ");
    return { mode, type, sha, path: line.slice(tab + 1) };
  });
}

/** Reads blobs through one `git cat-file --batch`; sizes first so large blobs are never loaded. */
export function readBlobs(repo: string, shas: string[]): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  const unique = [...new Set(shas)];
  if (!unique.length) return result;
  const out = git(repo, ["cat-file", "--batch"], Buffer.from(unique.join("\n") + "\n"));
  let at = 0;
  while (at < out.length) {
    const nl = out.indexOf(10, at);
    const [sha, , size] = out.subarray(at, nl).toString().split(" ");
    const n = Number(size);
    result.set(sha, out.subarray(nl + 1, nl + 1 + n));
    at = nl + 1 + n + 1;
  }
  return result;
}

export function blobSizes(repo: string, shas: string[]): Map<string, number> {
  const sizes = new Map<string, number>();
  const unique = [...new Set(shas)];
  if (!unique.length) return sizes;
  const out = git(repo, ["cat-file", "--batch-check"], Buffer.from(unique.join("\n") + "\n")).toString();
  for (const line of out.split("\n").filter(Boolean)) {
    const [sha, , size] = line.split(" ");
    sizes.set(sha, Number(size));
  }
  return sizes;
}

function languageOf(path: string): Language {
  if (/\.(ts|tsx|mts|cts)$/.test(path) && !path.endsWith(".d.ts")) return "ts";
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".sql")) return "sql";
  return "other";
}
const isTest = (path: string) =>
  /\.(test|spec)\.(ts|tsx|mts)$/.test(path) || /(^|\/)test_[^/]*\.py$/.test(path);

/**
 * How each test file runs, matched to the commands in package.json and
 * ci.yml at the baseline. `ciNeedle` is looked for in the workflow files at
 * the indexed commit, so a lane removed from CI reads as not in CI.
 */
const TEST_LANES: { match: RegExp; command: (f: string) => string; ciNeedle: string | null }[] = [
  { match: /^scripts\/intelligence\/[^/]+\.test\.ts$/, command: (f) => `node --import tsx --test ${f}`, ciNeedle: "npm run test:intelligence" },
  { match: /^scripts\/.+\.(test|suite)\.mjs$/, command: (f) => `node --test ${f}`, ciNeedle: null },
  { match: /^intelligence-worker\/test\/[^/]+\.test\.ts$/, command: (f) => `node --import tsx --test ${f}`, ciNeedle: "npm run test:intelligence-worker" },
  { match: /^tests\/e2e\/.*\.spec\.ts$/, command: (f) => `npx playwright test ${f}`, ciNeedle: "npm run test:e2e" },
  { match: /^worker\/.*\.test\.ts$/, command: (f) => `npx vitest run ${f}`, ciNeedle: "npm test" },
  { match: /^client\/.*\.test\.tsx?$/, command: (f) => `npx vitest run --config vitest.client.config.ts ${f}`, ciNeedle: "npm test" },
  { match: /^native\/cloud\/[^/]*\.test\.ts$/, command: (f) => `node --import tsx --test ${f}`, ciNeedle: "native/cloud/*.test.ts" },
  { match: /^native\/.*\.test\.ts$/, command: (f) => `node --import tsx --test ${f}`, ciNeedle: null },
  { match: /^gpu\/sam3d\/test_[^/]*\.py$/, command: (f) => `python -m unittest discover -s gpu/sam3d -p ${posix.basename(f)}`, ciNeedle: "unittest discover -s gpu/sam3d" },
];

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export function tsExtract(path: string, text: string, unknowns: Unknown[]) {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const diagnostics = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (diagnostics.length) {
    const first = diagnostics[0];
    unknowns.push({ path, reason: "parse-error", detail: `line ${sf.getLineAndCharacterOfPosition(first.start ?? 0).line + 1}: ${ts.flattenDiagnosticMessageText(first.messageText, " ")}` });
  }
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const exported = (n: ts.Node) =>
    ts.isExportAssignment(n) || !!(ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  const symbols: Omit<SymbolEntry, "file">[] = [];
  const declarations: { name: string; kind: string; line: number; start: number; end: number }[] = [];
  const specifiers: string[] = [];
  const routes: Omit<RouteEntry, "file">[] = [];
  for (const st of sf.statements) {
    const add = (name: string | undefined, kind: string, node: ts.Node) => {
      if (!name) return;
      const location = { name, kind, line: line(node) };
      symbols.push({ ...location, exported: exported(st) });
      declarations.push({ ...location, start: node.getStart(sf), end: node.getEnd() });
    };
    if (ts.isFunctionDeclaration(st)) add(st.name?.text ?? (exported(st) ? "default" : undefined), "function", st);
    else if (ts.isClassDeclaration(st)) add(st.name?.text ?? (exported(st) ? "default" : undefined), "class", st);
    else if (ts.isInterfaceDeclaration(st)) add(st.name.text, "interface", st);
    else if (ts.isTypeAliasDeclaration(st)) add(st.name.text, "type", st);
    else if (ts.isEnumDeclaration(st)) add(st.name.text, "enum", st);
    else if (ts.isModuleDeclaration(st)) add(st.name.text, "namespace", st);
    else if (ts.isExportAssignment(st) && !st.isExportEquals && !ts.isIdentifier(st.expression)) add("default", "default", st);
    else if (ts.isVariableStatement(st)) {
      const bind = (name: ts.BindingName, node: ts.Node) => {
        if (ts.isIdentifier(name)) add(name.text, "variable", node);
        else for (const e of name.elements) if (ts.isBindingElement(e)) bind(e.name, e.name);
      };
      for (const d of st.declarationList.declarations) bind(d.name, d);
    }
  }
  const visit = (n: ts.Node) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier))
      specifiers.push(n.moduleSpecifier.text);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression))
      specifiers.push(n.moduleReference.expression.text);
    else if (ts.isCallExpression(n)) {
      const [first] = n.arguments;
      if (n.expression.kind === ts.SyntaxKind.ImportKeyword && first && ts.isStringLiteralLike(first)) specifiers.push(first.text);
      else if (n.expression.kind === ts.SyntaxKind.ImportKeyword)
        unknowns.push({ path, reason: "dynamic-import", detail: `line ${line(n)}` });
      else if (ts.isIdentifier(n.expression) && n.expression.text === "require") {
        if (first && ts.isStringLiteralLike(first)) specifiers.push(first.text);
        else unknowns.push({ path, reason: "dynamic-import", detail: `line ${line(n)}` });
      } else if (
        (path.startsWith("intelligence-worker/") || path.startsWith("worker/")) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) &&
        /^(get|post|put|patch|delete|all|route|on)$/.test(n.expression.name.text) && first && ts.isStringLiteralLike(first) && first.text.startsWith("/")
      )
        routes.push({ receiver: n.expression.expression.text, method: n.expression.name.text, path: first.text, line: line(n) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { symbols, declarations, specifiers, routes };
}

const PY_SCRIPT = String.raw`
import ast, json, sys
out = []
for item in json.load(sys.stdin):
    try:
        tree = ast.parse(item["text"], filename=item["path"])
    except SyntaxError as e:
        out.append({"path": item["path"], "error": "line %s: %s" % (e.lineno, e.msg)}); continue
    symbols, imports = [], []
    def bind(target):
        if isinstance(target, ast.Name): symbols.append([target.id, "variable", target.lineno])
        elif isinstance(target, (ast.Tuple, ast.List)):
            for t in target.elts: bind(t)
        elif isinstance(target, ast.Starred): bind(target.value)
    # Module scope includes the bodies of if, for, while, with, try and match, but not of functions and classes.
    def scan(body):
        for st in body:
            if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)): symbols.append([st.name, "function", st.lineno]); continue
            if isinstance(st, ast.ClassDef): symbols.append([st.name, "class", st.lineno]); continue
            if isinstance(st, ast.Assign):
                for t in st.targets: bind(t)
            elif isinstance(st, (ast.AnnAssign, ast.For, ast.AsyncFor)): bind(st.target)
            elif isinstance(st, (ast.With, ast.AsyncWith)):
                for i in st.items: bind(i.optional_vars)
            for field in ("body", "orelse", "finalbody"): scan(getattr(st, field, []))
            for h in getattr(st, "handlers", []):
                if h.name: symbols.append([h.name, "variable", h.lineno])
                scan(h.body)
            for c in getattr(st, "cases", []): scan(c.body)
    scan(tree.body)
    for n in ast.walk(tree):
        if isinstance(n, ast.Import): imports += [[a.name, 0] for a in n.names]
        elif isinstance(n, ast.ImportFrom): imports.append([n.module or "", n.level])
    out.append({"path": item["path"], "symbols": symbols, "imports": imports})
print(json.dumps(out))
`;

function pythonVersion(): string | null {
  const r = spawnSync("python3", ["-I", "-c", "import platform;print(platform.python_version())"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Resolves a local specifier to a repo path; returns null for packages. */
function resolveTs(from: string, specifier: string, all: Set<string>): { path: string } | { unresolved: string } | null {
  // Vite import queries (`?raw`, `?url`) name the same file.
  const spec = specifier.replace(/\?[^/]*$/, "");
  let base: string | null = null;
  if (spec.startsWith(".")) base = posix.join(posix.dirname(from), spec);
  else for (const [alias, target] of ALIASES) if (spec.startsWith(alias)) base = target + spec.slice(alias.length);
  if (base === null) return null;
  base = posix.normalize(base);
  if (base.startsWith("../") || base === ".." || posix.isAbsolute(base)) return { unresolved: "import-escapes-repo" };
  const stem = base.replace(/\.(js|jsx|mjs)$/, "");
  const candidates = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.d.ts`, `${base}/index.ts`, `${base}/index.tsx`, `${base}.js`, `${base}.mjs`, `${base}.cjs`, `${base}/index.js`];
  const hit = candidates.find((c) => all.has(c));
  return hit ? { path: hit } : { unresolved: "unresolved-import" };
}

function resolvePy(from: string, module: string, level: number, all: Set<string>): string | null {
  let dir = posix.dirname(from);
  if (level > 0) for (let i = 1; i < level; i++) dir = posix.dirname(dir);
  const rel = module.replace(/\./g, "/");
  // Absolute modules resolve from the file's own directory: gpu/sam3d runs with -s gpu/sam3d.
  const base = rel ? posix.join(dir, rel) : dir;
  for (const c of [`${base}.py`, `${base}/__init__.py`]) if (all.has(c)) return c;
  return null;
}

const packageName = (spec: string) =>
  spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];

const SQL_PATTERNS: [RegExp, string][] = [
  [/create\s+table\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "table"],
  [/create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "index"],
  [/create\s+(?:temp(?:orary)?\s+)?trigger\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "trigger"],
  [/create\s+(?:temp(?:orary)?\s+)?view\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "view"],
  // A rebuilt table gets its final name here.
  [/alter\s+table\s+[`"[]?[\w.]+[`"\]]?\s+rename\s+to\s+[`"[]?([\w.]+)/gi, "table"],
  [/alter\s+table\s+[`"[]?([\w.]+)[`"\]]?\s+add\s+(?:column\s+)?[`"[]?(\w+)/gi, "column"],
];

function sqlExtract(text: string) {
  const clean = text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const symbols: Omit<SymbolEntry, "file">[] = [];
  for (const [re, kind] of SQL_PATTERNS)
    for (const m of clean.matchAll(re)) {
      const name = kind === "column" ? `${m[1]}.${m[2]}` : m[1];
      symbols.push({ name, kind, exported: true, line: clean.slice(0, m.index).split("\n").length });
    }
  return symbols;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byKeys = <T>(...keys: (keyof T)[]) => (a: T, b: T) => {
  for (const k of keys) {
    const x = a[k], y = b[k];
    const c = typeof x === "number" ? (x as number) - (y as number) : cmp(String(x), String(y));
    if (c) return c;
  }
  return 0;
};

/** Canonical JSON: object keys sorted at every level, no whitespace. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export const digestOf = (graph: object) => {
  const { digest: _omit, ...rest } = graph as { digest?: string };
  return createHash("sha256").update(canonical(rest)).digest("hex");
};

export function buildGraph(repo: string, commit: string, limits = DEFAULT_LIMITS, scope: readonly string[] = ROOTS): RepoGraph {
  const sha = resolvePinned(repo, commit);
  const tree = git(repo, ["rev-parse", `${sha}^{tree}`]).toString().trim();
  const entries = lsTree(repo, sha);
  const all = new Set(entries.map((e) => e.path));
  if (![ROOTS, ENGINEERING_ROOTS].some((known) => canonical(known) === canonical(scope)))
    throw new GraphError("scope", "unknown graph root set");
  const expanded = scope.length > ROOTS.length;
  const rootOf = (p: string) => scope.find((r) => p === r || p.startsWith(`${r}/`));
  const unknowns: Unknown[] = [];

  const roots = scope.map((name) => {
    try {
      return { name, tree: git(repo, ["rev-parse", `${sha}:${name}`]).toString().trim() };
    } catch {
      return { name, tree: null };
    }
  });
  const inputs = entries
    .filter((e) => e.type === "blob" && GLOBAL_INPUTS.some((re) => re.test(e.path)))
    .map((e) => ({ path: e.path, blob: e.sha }));
  const workflows = readBlobs(repo, inputs.filter((i) => i.path.startsWith(".github/workflows/")).map((i) => i.blob));
  const ciText = [...workflows.values()].map((b) => b.toString("utf8")).join("\n");
  const ciCommands = ciText.split(/\r?\n/).filter((line) => /^\s*(?:-\s*)?run:/.test(line)).join("\n");
  const hasLane = (needle: string) => (expanded ? ciCommands : ciText).includes(needle);

  const indexed = entries.filter((e) => rootOf(e.path));
  for (const e of indexed) {
    if (e.mode === "120000") unknowns.push({ path: e.path, reason: "symlink", detail: "not followed" });
    else if (e.type === "commit") unknowns.push({ path: e.path, reason: "submodule", detail: e.sha });
  }
  const blobs = indexed.filter((e) => e.type === "blob" && e.mode !== "120000");
  const sizes = blobSizes(repo, blobs.map((e) => e.sha));
  const files: FileEntry[] = blobs.map((e) => ({
    path: e.path, blob: e.sha, bytes: sizes.get(e.sha) ?? 0, language: expanded && /\.(mjs|cjs|jsx?)$/.test(e.path) ? "ts" : languageOf(e.path),
    test: isTest(e.path) || (expanded && /\.(test|spec|suite)\.(mjs|js)$/.test(e.path)),
  }));
  const parseable = files.filter((f) => f.language !== "other");
  for (const f of parseable)
    if (f.bytes > limits.maxFileBytes) unknowns.push({ path: f.path, reason: "too-large", detail: `${f.bytes} bytes > ${limits.maxFileBytes}` });
  const contents = readBlobs(repo, parseable.filter((f) => f.bytes <= limits.maxFileBytes).map((f) => f.blob));
  const texts = new Map<string, string>();
  for (const f of parseable) {
    const raw = contents.get(f.blob);
    if (!raw) continue;
    try {
      texts.set(f.path, decoder.decode(raw));
    } catch {
      unknowns.push({ path: f.path, reason: "not-utf8", detail: "skipped" });
    }
  }

  const symbols: SymbolEntry[] = [];
  const imports: ImportEdge[] = [];
  const packages: PackageUse[] = [];
  const routes: RouteEntry[] = [];
  const filePaths = new Set(files.map((f) => f.path));
  const edge = (from: string, to: string) => imports.push({ from, to, indexed: filePaths.has(to) });

  for (const f of parseable) {
    const text = texts.get(f.path);
    if (text === undefined) continue;
    if (f.language === "ts") {
      const r = tsExtract(f.path, text, unknowns);
      symbols.push(...r.symbols.map((s) => ({ ...s, file: f.path })));
      routes.push(...r.routes.map((x) => ({ ...x, file: f.path })));
      for (const spec of new Set(r.specifiers)) {
        const res = resolveTs(f.path, spec, all);
        if (res === null) packages.push({ file: f.path, name: packageName(spec) });
        else if ("path" in res) edge(f.path, res.path);
        else unknowns.push({ path: f.path, reason: res.unresolved, detail: spec });
      }
    } else if (f.language === "sql") symbols.push(...sqlExtract(text).map((s) => ({ ...s, file: f.path })));
  }

  const python = pythonVersion();
  const pyFiles = parseable.filter((f) => f.language === "python" && texts.has(f.path));
  if (pyFiles.length && !python) for (const f of pyFiles) unknowns.push({ path: f.path, reason: "python-unavailable", detail: "python3 not found" });
  else if (pyFiles.length) {
    const r = spawnSync("python3", ["-I", "-c", PY_SCRIPT], {
      input: JSON.stringify(pyFiles.map((f) => ({ path: f.path, text: texts.get(f.path) }))), encoding: "utf8", maxBuffer: 1 << 28,
    });
    if (r.status !== 0) throw new GraphError("python-failed", r.stderr.slice(0, 500));
    for (const item of JSON.parse(r.stdout) as { path: string; error?: string; symbols?: [string, string, number][]; imports?: [string, number][] }[]) {
      if (item.error) { unknowns.push({ path: item.path, reason: "parse-error", detail: item.error }); continue; }
      for (const [name, kind, ln] of item.symbols!) symbols.push({ file: item.path, name, kind, exported: !name.startsWith("_"), line: ln });
      for (const [module, level] of item.imports!) {
        const to = resolvePy(item.path, module, level, all);
        if (to) edge(item.path, to);
        else if (level > 0) unknowns.push({ path: item.path, reason: "unresolved-import", detail: `${".".repeat(level)}${module}` });
        else packages.push({ file: item.path, name: module.split(".")[0] });
      }
    }
  }

  // Test coverage: every indexed file a test reaches through local imports.
  const out = new Map<string, string[]>();
  for (const e of imports) if (e.indexed) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  const tests: TestEntry[] = [];
  for (const f of files.filter((x) => x.test)) {
    const lane = TEST_LANES.find((l) => l.match.test(f.path));
    if (!lane) { unknowns.push({ path: f.path, reason: "no-test-lane", detail: "no known command runs this test" }); continue; }
    const seen = new Set<string>();
    const stack = [...(out.get(f.path) ?? [])];
    while (stack.length) {
      const p = stack.pop()!;
      if (seen.has(p) || p === f.path) continue;
      seen.add(p);
      stack.push(...(out.get(p) ?? []));
    }
    tests.push({ file: f.path, command: lane.command(f.path), inCi: lane.ciNeedle !== null && (
      hasLane(lane.ciNeedle) || (expanded && lane.ciNeedle === "npm test" &&
        hasLane(f.path.startsWith("client/") ? "npm run test:client" : "npm run test:worker"))
    ), covers: [...seen].sort(cmp) });
  }

  if (expanded) {
    const externalPaths = new Set(imports.filter((e) => !e.indexed).map((e) => e.to));
    for (const e of entries) {
      if (externalPaths.has(e.path) && e.type === "blob" && !inputs.some((input) => input.path === e.path))
        inputs.push({ path: e.path, blob: e.sha });
    }
  }
  const dedupe = <T>(list: T[]) => [...new Map(list.map((x) => [canonical(x), x])).values()];
  const graph: Omit<RepoGraph, "digest"> = {
    contract: CONTRACT,
    commit: sha,
    tree,
    generator: { typescript: ts.version, python },
    limits: { maxFileBytes: limits.maxFileBytes },
    roots,
    inputs: inputs.sort(byKeys("path")),
    files: files.sort(byKeys("path")),
    symbols: dedupe(symbols).sort(byKeys("file", "line", "name", "kind")),
    imports: dedupe(imports).sort(byKeys("from", "to")),
    packages: dedupe(packages).sort(byKeys("file", "name")),
    routes: dedupe(routes).sort(byKeys("file", "line", "method", "path")),
    tests: tests.sort(byKeys("file")),
    unknowns: dedupe(unknowns).sort(byKeys("path", "reason", "detail")),
  };
  return { ...graph, digest: digestOf(graph) };
}

// ---------------------------------------------------------------- validation

const SHAPE: Record<string, Record<string, string>> = {
  graph: { contract: "string", commit: "sha", tree: "sha", generator: "object", limits: "object", roots: "array", inputs: "array", files: "array", symbols: "array", imports: "array", packages: "array", routes: "array", tests: "array", unknowns: "array", digest: "hex64" },
  generator: { typescript: "string", python: "string|null" },
  limits: { maxFileBytes: "int" },
  roots: { name: "string", tree: "sha|null" },
  inputs: { path: "path", blob: "sha" },
  files: { path: "path", blob: "sha", bytes: "int", language: "language", test: "boolean" },
  symbols: { file: "path", name: "string", kind: "string", exported: "boolean", line: "int" },
  imports: { from: "path", to: "path", indexed: "boolean" },
  packages: { file: "path", name: "string" },
  routes: { file: "path", receiver: "string", method: "string", path: "string", line: "int" },
  tests: { file: "path", command: "string", inCi: "boolean", covers: "paths" },
  unknowns: { path: "path", reason: "string", detail: "string" },
};
const SORT_KEYS: Record<string, string[]> = {
  roots: [], inputs: ["path"], files: ["path"], symbols: ["file", "line", "name", "kind"], imports: ["from", "to"],
  packages: ["file", "name"], routes: ["file", "line", "method", "path"], tests: ["file"], unknowns: ["path", "reason", "detail"],
};
const isPath = (v: unknown) =>
  typeof v === "string" && v.length > 0 && !v.startsWith("/") && !v.split("/").some((s) => s === ".." || s === "." || s === "") && !v.includes("\0");

function checkType(v: unknown, type: string): boolean {
  return type.split("|").some((t) => {
    switch (t) {
      case "string": return typeof v === "string";
      case "null": return v === null;
      case "sha": return typeof v === "string" && SHA.test(v);
      case "hex64": return typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
      case "int": return Number.isSafeInteger(v) && (v as number) >= 0;
      case "boolean": return typeof v === "boolean";
      case "object": return !!v && typeof v === "object" && !Array.isArray(v);
      case "array": return Array.isArray(v);
      case "path": return isPath(v);
      case "paths": return Array.isArray(v) && v.every(isPath);
      case "language": return v === "ts" || v === "python" || v === "sql" || v === "other";
      default: return false;
    }
  });
}

/** Closed validation: unknown or missing fields, bad types, unsorted lists, dangling references and a wrong digest are all refused. */
export function validateGraph(value: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const object = (v: unknown, shape: string, at: string) => {
    if (!checkType(v, "object")) return void errors.push(`${at}: not an object`);
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!(k in SHAPE[shape])) errors.push(`${at}.${k}: unknown field`);
    for (const [k, t] of Object.entries(SHAPE[shape])) {
      if (!(k in o)) errors.push(`${at}.${k}: missing`);
      else if (!checkType(o[k], t)) errors.push(`${at}.${k}: expected ${t}`);
    }
  };
  object(value, "graph", "graph");
  if (errors.length) return { ok: false, errors };
  const g = value as RepoGraph;
  if (g.contract !== CONTRACT) errors.push(`graph.contract: expected ${CONTRACT}`);
  object(g.generator, "generator", "generator");
  object(g.limits, "limits", "limits");
  for (const [list, keys] of Object.entries(SORT_KEYS)) {
    const items = (g as unknown as Record<string, unknown[]>)[list];
    items.forEach((item, i) => object(item, list, `${list}[${i}]`));
    if (errors.length) continue;
    if (keys.length) {
      const order = byKeys<Record<string, unknown>>(...keys);
      for (let i = 1; i < items.length; i++) {
        const c = order(items[i - 1] as Record<string, unknown>, items[i] as Record<string, unknown>);
        if (c > 0) errors.push(`${list}[${i}]: out of order`);
        else if (c === 0 && canonical(items[i - 1]) === canonical(items[i])) errors.push(`${list}[${i}]: duplicate`);
      }
    }
  }
  if (errors.length) return { ok: false, errors };
  const names = g.roots.map((r) => r.name);
  if (![ROOTS, ENGINEERING_ROOTS].some((known) => canonical(known) === canonical(names))) errors.push("roots: expected exactly one of the two supported root sets");
  const filePaths = new Set(g.files.map((f) => f.path));
  if (filePaths.size !== g.files.length) errors.push("files: duplicate path");
  for (const f of g.files) if (!names.some((r) => f.path.startsWith(`${r}/`))) errors.push(`files: ${f.path} outside the indexed roots`);
  for (const s of g.symbols) if (!filePaths.has(s.file)) errors.push(`symbols: ${s.file} is not an indexed file`);
  for (const e of g.imports) {
    if (!filePaths.has(e.from)) errors.push(`imports: ${e.from} is not an indexed file`);
    if (e.indexed !== filePaths.has(e.to)) errors.push(`imports: ${e.from} -> ${e.to} has the wrong indexed flag`);
  }
  for (const r of g.routes) if (!filePaths.has(r.file)) errors.push(`routes: ${r.file} is not an indexed file`);
  for (const t of g.tests) {
    if (!g.files.some((f) => f.path === t.file && f.test)) errors.push(`tests: ${t.file} is not an indexed test file`);
    for (const c of t.covers) if (!filePaths.has(c)) errors.push(`tests: ${t.file} covers unknown ${c}`);
  }
  if (!errors.length && digestOf(g) !== g.digest) errors.push("digest: does not match the content");
  return { ok: !errors.length, errors };
}

// ------------------------------------------------------------- invalidation

export interface Invalidation {
  from: string;
  to: string;
  full: boolean;
  reasons: string[];
  changed: string[];
  affected: string[];
  tests: { file: string; command: string; inCi: boolean }[];
}

/**
 * What a move from `before` to `after` makes stale. A changed global input
 * (package files, tsconfig, vitest/vite config, wrangler.toml, workflows)
 * invalidates everything; otherwise the changed files and their transitive
 * importers in either revision, and every test that covers one of them.
 */
export function invalidate(before: RepoGraph, after: RepoGraph): Invalidation {
  for (const [name, g] of [["before", before], ["after", after]] as const) {
    const v = validateGraph(g);
    if (!v.ok) throw new GraphError("invalid-graph", `${name}: ${v.errors.slice(0, 3).join("; ")}`);
  }
  const reasons: string[] = [];
  if (canonical(before.roots.map((r) => r.name)) !== canonical(after.roots.map((r) => r.name))) reasons.push("scope changed");
  if (canonical(before.generator) !== canonical(after.generator)) reasons.push("generator changed");
  if (canonical(before.limits) !== canonical(after.limits)) reasons.push("limits changed");
  const inputsA = new Map(before.inputs.map((i) => [i.path, i.blob]));
  const inputsB = new Map(after.inputs.map((i) => [i.path, i.blob]));
  for (const p of new Set([...inputsA.keys(), ...inputsB.keys()]))
    if (inputsA.get(p) !== inputsB.get(p)) reasons.push(`global input ${p} changed`);
  const a = new Map(before.files.map((f) => [f.path, f.blob]));
  const b = new Map(after.files.map((f) => [f.path, f.blob]));
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p) !== b.get(p)).sort(cmp);
  const importers = new Map<string, Set<string>>();
  for (const e of [...before.imports, ...after.imports]) {
    if (!importers.has(e.to)) importers.set(e.to, new Set());
    importers.get(e.to)!.add(e.from);
  }
  const affected = new Set<string>();
  const stack = [...changed];
  while (stack.length) {
    const p = stack.pop()!;
    if (affected.has(p)) continue;
    affected.add(p);
    stack.push(...(importers.get(p) ?? []));
  }
  const full = reasons.length > 0;
  const tests = after.tests
    .filter((t) => full || affected.has(t.file) || t.covers.some((c) => affected.has(c)))
    .map(({ file, command, inCi }) => ({ file, command, inCi }));
  return { from: before.commit, to: after.commit, full, reasons, changed, affected: [...affected].filter((p) => b.has(p) || a.has(p)).sort(cmp), tests };
}

// ---------------------------------------------------------------------- CLI

function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  const opt = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const repo = opt("repo") ?? process.cwd();
  const read = async (p: string) => JSON.parse((await import("node:fs")).readFileSync(p, "utf8"));
  const write = async (value: unknown) => {
    const text = JSON.stringify(value, null, 1) + "\n";
    const out = opt("out");
    if (out) (await import("node:fs")).writeFileSync(out, text);
    else process.stdout.write(text);
  };
  return (async () => {
    if (cmd === "index") {
      const commit = opt("commit");
      if (!commit) throw new GraphError("usage", "index --commit <40-hex sha> [--repo dir] [--out file]");
      const g = buildGraph(repo, commit);
      await write(g);
      process.stderr.write(`${g.commit} files=${g.files.length} symbols=${g.symbols.length} imports=${g.imports.length} routes=${g.routes.length} tests=${g.tests.length} unknowns=${g.unknowns.length} digest=${g.digest}\n`);
    } else if (cmd === "validate") {
      const v = validateGraph(await read(rest[0]));
      process.stdout.write(v.ok ? "valid\n" : v.errors.join("\n") + "\n");
      if (!v.ok) process.exitCode = 1;
    } else if (cmd === "invalidate") {
      const before = await read(opt("from") ?? "");
      const commit = opt("commit");
      if (!commit) throw new GraphError("usage", "invalidate --from graph.json --commit <sha> [--repo dir]");
      await write(invalidate(before, buildGraph(repo, commit, before.limits, before.roots.map((r: { name: string }) => r.name))));
    } else throw new GraphError("usage", "repo-graph.ts index|validate|invalidate");
  })().catch((e) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 2;
  });
}

if (import.meta.url === `file://${process.argv[1]}`) void main(process.argv.slice(2));
