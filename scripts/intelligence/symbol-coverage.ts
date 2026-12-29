/**
 * How complete is the pinned repository graph, and is it the right revision? (SCENO-INT-23, #603)
 *
 * `measure` counts the declarations at one commit a second time, with parsers
 * the graph does not use, and reports the share that the graph lists:
 *
 *   ts      @babel/parser (the graph uses the TypeScript compiler)
 *   python  the compiled bytecode of the module (the graph walks the AST)
 *   sql     SQLite, by applying the migrations (the graph uses patterns)
 *
 * The denominator is every named module-level declaration. Class members and
 * nested functions, and `.d.ts` files, are outside the graph's contract; they
 * are counted apart, never left out silently. A file that the reference cannot read makes the
 * result incomplete, whatever the share.
 *
 * `find` answers from a stored graph only after `assertCurrent`: the graph
 * must describe exactly the commit asked about, blob for blob.
 *
 * Offline: Git objects only, no network and no working tree.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  ENGINEERING_ROOTS, GraphError, ROOTS, buildGraph, canonical, digestOf, git, resolvePinned, validateGraph,
  type RepoGraph, type SymbolEntry,
} from "./repo-graph";

export const SYMBOL_COVERAGE = "scenographist.symbol-coverage/v1";
/** The share #603 asks for, in every language and overall. */
export const REQUIRED_SHARE = 0.9;
const LANGUAGES = ["ts", "python", "sql"] as const;
type Lang = (typeof LANGUAGES)[number];
type Ref = { file: string; name: string; kind: string | null; line: number | null };
type Count = { declared: number; indexed: number; share: number | null };

export interface SymbolCoverage {
  contract: typeof SYMBOL_COVERAGE;
  commit: string;
  graphDigest: string;
  roots: string[];
  required: number;
  reference: { babel: string; python: string | null; sqlite: string };
  overall: Count;
  languages: Record<Lang, Count>;
  /** Declared, but not in the graph. */
  missing: (Ref & { language: Lang })[];
  /** In the graph, but not seen by the reference. */
  unconfirmed: { file: string; name: string; kind: string; line: number }[];
  /** Files the reference could not read. */
  unread: { file: string; reason: string }[];
  /** What the graph's contract does not list: named code below the module level, and `.d.ts` files. */
  outside: { classMembers: number; nestedFunctions: number; declarationFiles: number };
  verdict: "met" | "below" | "incomplete";
  digest: string;
}

// Babel comes with the Vite React plugin; it is resolved through its owners, not through a hoisted copy.
function loadBabel(): { parse: (text: string, options: object) => any; version: string } {
  let at = createRequire(import.meta.url);
  for (const owner of ["@vitejs/plugin-react", "@babel/core"]) at = createRequire(at.resolve(owner));
  return { parse: at("@babel/parser").parse, version: at("@babel/parser/package.json").version };
}

function boundNames(node: any): any[] {
  switch (node?.type) {
    case "Identifier": return [node];
    case "ObjectPattern": return node.properties.flatMap((p: any) => boundNames(p.type === "RestElement" ? p.argument : p.value));
    case "ArrayPattern": return node.elements.flatMap(boundNames);
    case "AssignmentPattern": return boundNames(node.left);
    case "RestElement": return boundNames(node.argument);
    default: return [];
  }
}

const KIND: Record<string, string> = {
  FunctionDeclaration: "function", TSDeclareFunction: "function", ClassDeclaration: "class", TSInterfaceDeclaration: "interface",
  TSTypeAliasDeclaration: "type", TSEnumDeclaration: "enum", TSModuleDeclaration: "namespace",
};

function babelSymbols(babel: ReturnType<typeof loadBabel>, file: string, text: string) {
  const jsx = !/\.(ts|mts|cts)$/.test(file);
  const typed = /\.(ts|tsx|mts|cts)$/.test(file);
  const ast = babel.parse(text, { sourceType: "module", allowReturnOutsideFunction: true, plugins: [...(typed ? [["typescript", { dts: /\.d\.[mc]ts$/.test(file) }]] : []), ...(jsx ? ["jsx"] : [])] });
  const refs: Ref[] = [];
  for (const statement of ast.program.body) {
    const isDefault = statement.type === "ExportDefaultDeclaration";
    const node = isDefault || (statement.type === "ExportNamedDeclaration" && statement.declaration) ? statement.declaration : statement;
    if (node.type === "VariableDeclaration") {
      for (const d of node.declarations)
        for (const id of boundNames(d.id)) refs.push({ file, name: id.name, kind: "variable", line: (d.id.type === "Identifier" ? d : id).loc.start.line });
    } else if (KIND[node.type]) refs.push({ file, name: node.id?.name ?? node.id?.value ?? "default", kind: KIND[node.type], line: statement.loc.start.line });
    // `export default <expression>`; a bare name only points at a declaration already counted.
    else if (isDefault && node.type !== "Identifier") refs.push({ file, name: "default", kind: null, line: statement.loc.start.line });
  }
  let classMembers = 0, nestedFunctions = 0;
  const top = new Set(ast.program.body.map((s: any) => s.declaration ?? s));
  const walk = (node: any) => {
    if (!node || typeof node.type !== "string") return;
    if (/^Class(Private)?(Method|Property)$/.test(node.type)) classMembers++;
    else if (node.type === "FunctionDeclaration" && !top.has(node)) nestedFunctions++;
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc" || key.endsWith("Comments")) continue;
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") walk(value);
    }
  };
  walk(ast.program);
  return { refs, classMembers, nestedFunctions };
}

const PY_TABLE = String.raw`
import dis, json, platform, symtable, sys
out = []
for item in json.load(sys.stdin):
    try:
        table = symtable.symtable(item["text"], item["path"], "exec")
        code = compile(item["text"], item["path"], "exec", dont_inherit=True)
    except SyntaxError:
        out.append({"path": item["path"], "error": True}); continue
    # What module code stores. The symbol table will not do: from 3.12 it also lists the variables of module-level comprehensions.
    # A store straight after an import instruction is the import itself (import a.b as c has two more in between).
    ops = [i for i in dis.get_instructions(code) if i.opname not in ("CACHE", "NOP", "EXTENDED_ARG")]
    names = []
    for n, i in enumerate(ops):
        if i.opname not in ("STORE_NAME", "STORE_GLOBAL") or i.argval == "__doc__" or i.argval in names: continue
        # The compiler stores names of its own: from 3.14, __annotate__ and __conditional_annotations__ in a module with annotations.
        if i.argval.startswith("__") and i.argval not in item["text"]: continue
        before = [o.opname for o in ops[max(0, n - 3):n]]
        if before[-1:] in (["IMPORT_NAME"], ["IMPORT_FROM"]) or (before[:1] == ["IMPORT_FROM"] and before[-1:] == ["POP_TOP"]): continue
        names.append(i.argval)
    members = nested = 0
    stack = [(c, False) for c in table.get_children()]
    while stack:
        t, inner = stack.pop()
        if t.get_type() == "class": members += len(t.get_methods())
        elif t.get_type() == "function" and inner == "function": nested += 1
        stack += [(c, t.get_type()) for c in t.get_children()]
    out.append({"path": item["path"], "names": names, "members": members, "nested": nested})
print(json.dumps({"python": platform.python_version(), "files": out}))
`;

type SqlFile = { path: string; text: string };
type SqlObject = { kind: string; name: string; id: number };

/**
 * What each SQL file declares, as SQLite reads it. The files of a `migrations`
 * directory run in name order. Any other file runs on a database that has the
 * nearest migrations, newest name first (the order of a rollback), and is
 * tried again after the others in case it needs one of them.
 */
function sqliteSymbols(all: SqlFile[], unread: SymbolCoverage["unread"]): Ref[] {
  const refs: Ref[] = [];
  const byName = (a: SqlFile, b: SqlFile) => (a.path < b.path ? -1 : 1);
  const inDirectory = (directory: string) => all.filter((f) => posix.dirname(f.path) === directory).sort(byName);
  const isMigrations = (directory: string) => posix.basename(directory) === "migrations";
  const state = (db: DatabaseSync) => {
    // A rebuilt object has the same name and a new row in sqlite_master.
    const rows = db.prepare("select rowid as id, type as kind, name from sqlite_master where type in ('table','index','view','trigger') and name not like 'sqlite_%'").all() as SqlObject[];
    const names = new Map(rows.map((o) => [`${o.kind} ${o.name}`, o]));
    for (const o of rows.filter((x) => x.kind === "table"))
      for (const c of db.prepare("select name from pragma_table_info(?)").all(o.name) as { name: string }[])
        names.set(`column ${o.name}.${c.name}`, { kind: "column", name: `${o.name}.${c.name}`, id: o.id });
    return names;
  };
  const run = (db: DatabaseSync, file: SqlFile, record: boolean): boolean => {
    const before = state(db);
    db.exec("savepoint file");
    try { db.exec(file.text); } catch {
      db.exec("rollback to file; release file");
      return false;
    }
    db.exec("release file");
    if (record)
      for (const [key, symbol] of state(db)) {
        if (before.get(key)?.id === symbol.id) continue;
        // Columns written inside CREATE TABLE belong to the table. Only a column added to a table that stays is declared alone.
        if (symbol.kind === "column" && before.get(`table ${symbol.name.split(".")[0]}`)?.id !== symbol.id) continue;
        refs.push({ file: file.path, name: symbol.name, kind: symbol.kind, line: null });
      }
    return true;
  };
  for (const directory of new Set(all.map((f) => posix.dirname(f.path)))) {
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    try {
      if (isMigrations(directory)) {
        const files = inDirectory(directory);
        const bad = files.findIndex((f) => !run(db, f, true));
        // Later files build on the failed one, so none of them can be judged either.
        if (bad >= 0) files.slice(bad).forEach((f, i) => unread.push({ file: f.path, reason: i ? "follows-a-failed-migration" : "sql-failed" }));
        continue;
      }
      for (const near of [posix.join(directory, "migrations"), posix.join(directory, "..", "migrations")].map(posix.normalize)) {
        const base = inDirectory(near);
        if (!base.length) continue;
        for (const f of base) if (!run(db, f, false)) break;
        break;
      }
      let left = inDirectory(directory).reverse();
      for (let previous = Infinity; left.length < previous;) {
        previous = left.length;
        left = left.filter((f) => !run(db, f, true));
      }
      unread.push(...left.map((f) => ({ file: f.path, reason: "sql-failed" })));
    } finally {
      db.close();
    }
  }
  return refs;
}

const languageOf = (path: string): Lang | null =>
  path.endsWith(".d.ts") ? null : /\.([mc]?ts|tsx|[mc]?js|jsx)$/.test(path) ? "ts" : path.endsWith(".py") ? "python" : path.endsWith(".sql") ? "sql" : null;

/** Measures a graph of `commit`. `graph` is a parameter so a test can pass a damaged one. */
export function measure(repo: string, commit: string, graph: RepoGraph = buildGraph(repo, commit, undefined, ENGINEERING_ROOTS)): SymbolCoverage {
  const sha = resolvePinned(repo, commit);
  assertCurrent(repo, graph, sha);
  const roots = graph.roots.map((r) => r.name);
  // The six-root profile does not read JavaScript, so it is not measured on it.
  const expanded = roots.length > ROOTS.length;
  const paths = git(repo, ["ls-tree", "-r", "-z", "--full-tree", sha, "--", ...roots]).toString("utf8").split("\0").filter(Boolean)
    .map((l) => ({ mode: l.slice(0, 6), path: l.slice(l.indexOf("\t") + 1) }))
    .filter((e) => e.mode.startsWith("100") && languageOf(e.path) && (expanded || !/\.([mc]?js|jsx)$/.test(e.path)));
  const unread: SymbolCoverage["unread"] = [];
  const texts = new Map<string, string>();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  // One read per file, straight from Git, so a file the graph skipped is still counted here.
  const bulk = git(repo, ["cat-file", "--batch"], Buffer.from(paths.map((p) => `${sha}:${p.path}\n`).join("")));
  let at = 0;
  for (const { path } of paths) {
    const nl = bulk.indexOf(10, at);
    const size = Number(bulk.subarray(at, nl).toString().split(" ").at(-1));
    if (!Number.isSafeInteger(size)) throw new GraphError("unreadable-blob", path);
    try { texts.set(path, decoder.decode(bulk.subarray(nl + 1, nl + 1 + size))); } catch { unread.push({ file: path, reason: "not-utf8" }); }
    at = nl + size + 2;
  }

  const refs: Record<Lang, Ref[]> = { ts: [], python: [], sql: [] };
  const outside = { classMembers: 0, nestedFunctions: 0, declarationFiles: graph.files.filter((f) => f.path.endsWith(".d.ts")).length };
  const babel = loadBabel();
  const of = (lang: Lang) => [...texts].filter(([p]) => languageOf(p) === lang).map(([path, text]) => ({ path, text }));
  for (const { path, text } of of("ts")) {
    try {
      const r = babelSymbols(babel, path, text);
      refs.ts.push(...r.refs);
      outside.classMembers += r.classMembers;
      outside.nestedFunctions += r.nestedFunctions;
    } catch { unread.push({ file: path, reason: "parse-error" }); }
  }
  let python: string | null = null;
  const py = of("python");
  if (py.length) {
    const run = spawnSync("python3", ["-I", "-c", PY_TABLE], { input: JSON.stringify(py), encoding: "utf8", maxBuffer: 1 << 28 });
    if (run.status !== 0) for (const f of py) unread.push({ file: f.path, reason: "python-unavailable" });
    else {
      const parsed = JSON.parse(run.stdout) as { python: string; files: { path: string; error?: true; names: string[]; members: number; nested: number }[] };
      python = parsed.python;
      for (const f of parsed.files) {
        if (f.error) { unread.push({ file: f.path, reason: "parse-error" }); continue; }
        refs.python.push(...f.names.map((name) => ({ file: f.path, name, kind: null, line: null })));
        outside.classMembers += f.members;
        outside.nestedFunctions += f.nested;
      }
    }
  }
  refs.sql.push(...sqliteSymbols(of("sql"), unread));

  // A name declared twice in one place (overloads on different lines aside) needs only one entry.
  const keys = (s: { file: string; name: string; kind: string | null; line: number | null }) => canonical([s.file, s.name, s.kind, s.line]);
  const listed = new Set<string>();
  for (const s of graph.symbols)
    for (const kind of [s.kind, null]) for (const line of [s.line, null]) listed.add(keys({ ...s, kind, line }));
  const seen = new Set(Object.values(refs).flat().map(keys));
  const missing: SymbolCoverage["missing"] = [];
  const count = (declared: number, indexed: number): Count => ({ declared, indexed, share: declared ? indexed / declared : null });
  const languages = Object.fromEntries(LANGUAGES.map((language) => {
    const unique = [...new Map(refs[language].map((r) => [keys(r), r])).values()];
    const absent = unique.filter((r) => !listed.has(keys(r)));
    missing.push(...absent.map((r) => ({ ...r, language })));
    return [language, count(unique.length, unique.length - absent.length)];
  })) as Record<Lang, Count>;
  const total = Object.values(languages);
  const overall = count(total.reduce((n, l) => n + l.declared, 0), total.reduce((n, l) => n + l.indexed, 0));
  const unreadFiles = new Set(unread.map((u) => u.file));
  const unconfirmed = graph.symbols
    .filter((s: SymbolEntry) => !unreadFiles.has(s.file) && ![s.kind, null].some((kind) => [s.line, null].some((line) => seen.has(keys({ ...s, kind, line })))))
    .map(({ file, name, kind, line }) => ({ file, name, kind, line }));
  const order = (a: { file: string; name?: string; line?: number | null }, b: typeof a) => {
    const [x, y] = [a, b].map((s) => canonical([s.file, String(s.line ?? 0).padStart(9, "0"), s.name ?? ""]));
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const low = [overall, ...total].some((l) => l.share !== null && l.share < REQUIRED_SHARE);
  const body: Omit<SymbolCoverage, "digest"> = {
    contract: SYMBOL_COVERAGE, commit: sha, graphDigest: graph.digest, roots, required: REQUIRED_SHARE,
    reference: { babel: babel.version, python, sqlite: process.versions.sqlite ?? "unknown" },
    overall, languages, missing: missing.sort(order), unconfirmed: unconfirmed.sort(order), unread: unread.sort(order), outside,
    verdict: unread.length || !overall.declared ? "incomplete" : low ? "below" : "met",
  };
  return { ...body, digest: digestOf(body) };
}

/**
 * Refuses a graph that is not of `commit`. The commit id alone could be
 * edited and the digest recomputed, so the tree and every blob are compared
 * with Git too.
 */
export function assertCurrent(repo: string, graph: RepoGraph, commit: string): void {
  const sha = resolvePinned(repo, commit);
  const checked = validateGraph(graph);
  if (!checked.ok) throw new GraphError("invalid-graph", checked.errors.slice(0, 3).join("; "));
  if (graph.commit !== sha) throw new GraphError("stale-graph", `the graph is of ${graph.commit}, not ${sha}`);
  if (graph.tree !== git(repo, ["rev-parse", `${sha}^{tree}`]).toString().trim()) throw new GraphError("stale-graph", "the graph names another tree");
  const actual = git(repo, ["ls-tree", "-r", "-z", "--full-tree", sha, "--", ...graph.roots.map((r) => r.name)]).toString("utf8").split("\0")
    .filter((l) => l.startsWith("100")).map((l) => `${l.slice(12, 52)} ${l.slice(l.indexOf("\t") + 1)}`).sort();
  const claimed = graph.files.map((f) => `${f.blob} ${f.path}`).sort();
  if (canonical(actual) !== canonical(claimed)) throw new GraphError("stale-graph", "the graph lists other file contents than the commit");
}

/** Where `name` is declared at `commit`, from a stored graph. Throws rather than answer from another revision. */
export function find(repo: string, graph: RepoGraph, commit: string, name: string) {
  assertCurrent(repo, graph, commit);
  const blobs = new Map(graph.files.map((f) => [f.path, f.blob]));
  const unindexed = [...new Set(graph.unknowns.filter((u) => ["parse-error", "too-large", "not-utf8", "python-unavailable"].includes(u.reason)).map((u) => u.path))].sort();
  return { commit: graph.commit, graphDigest: graph.digest, name, matches: graph.symbols.filter((s) => s.name === name).map((s) => ({ ...s, blob: blobs.get(s.file)! })), unindexed };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { values, positionals: [command] } = parseArgs({
      allowPositionals: true,
      options: { repo: { type: "string", default: "." }, commit: { type: "string" }, graph: { type: "string" }, name: { type: "string" }, out: { type: "string" } },
    });
    const commit = values.commit ?? "";
    let result: unknown;
    if (command === "measure") {
      const report = measure(values.repo!, commit);
      const show = (label: string, c: Count) => `${label} ${c.indexed}/${c.declared}`;
      console.error(`${report.verdict}: ${show("overall", report.overall)}; ${LANGUAGES.map((l) => show(l, report.languages[l])).join(", ")}; unread ${report.unread.length}, unconfirmed ${report.unconfirmed.length}`);
      if (report.verdict !== "met") process.exitCode = 1;
      result = report;
    } else if (command === "find" && values.graph && values.name) result = find(values.repo!, JSON.parse(readFileSync(values.graph, "utf8")), commit, values.name);
    else throw new GraphError("usage", "symbol-coverage.ts measure --commit <sha> [--out file] | find --graph file --commit <sha> --name symbol");
    const text = `${JSON.stringify(result, null, 1)}\n`;
    if (values.out) writeFileSync(values.out, text);
    else process.stdout.write(text);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "symbol coverage failed");
    process.exitCode = 2;
  }
}
