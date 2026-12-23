/**
 * SCENO-INT-23 (#603): who uses each API route at one exact commit.
 *
 * The repository graph lists Worker route registrations. This adds the other
 * side, the `/api` paths written in client code and in tests, and the registrations the graph misses. It reports the
 * tests and client files that name each route, routes no test names, and paths
 * that match no route. Naming a route is not proof that a test checks it. It reads Git objects only and runs nothing.
 *
 *   node --import tsx scripts/intelligence/api-map.ts --commit <40-hex sha> [--repo dir] [--out file]
 */
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { buildGraph, digestOf, readBlobs, ENGINEERING_ROOTS, GraphError, type RepoGraph } from "./repo-graph";

export const CONTRACT = "scenographist.api-map/v1";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/** One written path. `segments` holds literal text, or null where the code computes that segment. `listed`: written as one text, `"POST /api/a"`. */
export interface Reference { file: string; line: number; method: string | null; path: string; segments: (string | null)[]; open: boolean; listed: boolean }
/** `tests` name the route's method too. `pathOnlyTests` name its path in a call whose method could not be read. */
export interface ApiRoute { method: string; path: string; file: string; line: number; tests: string[]; pathOnlyTests: string[]; clients: string[] }
export interface Place { file: string; line: number; method: string | null; path: string }
export interface ApiMap {
  contract: string; commit: string; graphDigest: string;
  routes: ApiRoute[];
  unnamed: string[];
  methodUnconfirmed: string[];
  /** Routes that tests name with their method only as `"POST /api/a"` text: a list of routes, or a mock's reply table. */
  listedOnly: string[];
  /** Paths only the `/api/*` catch-all takes, and paths nothing takes. */
  catchAll: Place[];
  unmatched: Place[];
  counts: { references: number; open: number; matched: number; catchAll: number; unmatched: number };
  digest: string;
}

const HOLE = "\u0000";

const isPlus = (node: ts.Node): node is ts.BinaryExpression => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
const bare = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node;

/**
 * Reads the texts an expression can have, with HOLE for each part the file does
 * not state. It follows `+`, templates, a `const` in scope, a `for (const x of
 * ["a", "b"])` and a `const` arrow function that only returns a text.
 */
function reader(source: ts.SourceFile) {
  const declared = new Map<string, ts.VariableDeclaration[]>();
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) declared.set(node.name.text, [...(declared.get(node.name.text) ?? []), node]);
    ts.forEachChild(node, collect);
  };
  collect(source);
  /** The nearest declaration in scope; undefined for a parameter, a `let` or a name from elsewhere. */
  const lookup = (id: ts.Identifier): ts.VariableDeclaration | undefined => {
    for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
      if (ts.isFunctionLike(scope) && scope.parameters.some((p) => p.name.getText(source).split(/\W+/).includes(id.text))) return undefined;
      const found = declared.get(id.text)?.find((d) => {
        const owner = d.parent.parent;
        return (ts.isVariableStatement(owner) ? owner.parent : owner) === scope;
      });
      if (found) return found.parent.flags & ts.NodeFlags.Const ? found : undefined;
    }
    return undefined;
  };
  const join = (parts: string[][]): string[] =>
    parts.reduce<string[]>((all, next) => (all.length * next.length > 64 ? [HOLE] : all.flatMap((a) => next.map((b) => a + b))), [""]);
  const texts = (input: ts.Expression, depth = 0): string[] => {
    const node = bare(input);
    if (depth > 20) return [HOLE];
    const read = (n: ts.Expression) => texts(n, depth + 1);
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isTemplateExpression(node)) return join([[node.head.text], ...node.templateSpans.flatMap((s) => [read(s.expression), [s.literal.text]])]);
    if (isPlus(node)) return join([read(node.left), read(node.right)]);
    const call = ts.isCallExpression(node);
    const name = call ? node.expression : node;
    const declaration = ts.isIdentifier(name) ? lookup(name) : undefined;
    if (!declaration) return [HOLE];
    const loop = declaration.parent.parent;
    if (!call && ts.isForOfStatement(loop)) {
      const list = bare(loop.expression);
      return ts.isArrayLiteralExpression(list) && list.elements.length ? list.elements.flatMap(read) : [HOLE];
    }
    const start = declaration.initializer && bare(declaration.initializer);
    if (!start) return [HOLE];
    if (!call) return read(start);
    return ts.isArrowFunction(start) && !ts.isBlock(start.body) ? read(start.body) : [HOLE];
  };
  return { texts, join };
}

/**
 * The method of the call that receives the path: `apiRequest("POST", …)`,
 * `json("POST")` or `{ method: "POST" }`. A fetch-style call with no options,
 * or with options that plainly hold no method, is a GET. Otherwise null.
 */
function methodOf(node: ts.Node): string | null {
  let call: ts.Node | undefined = node.parent, received: ts.Node = node;
  while (call && (ts.isParenthesizedExpression(call) || ts.isAsExpression(call) || ts.isBinaryExpression(call))) [received, call] = [call, call.parent];
  // A table row such as `["DELETE", "/api/chats/1"]`.
  if (call && ts.isArrayLiteralExpression(call)) {
    const [first] = call.elements;
    return first && ts.isStringLiteralLike(first) && METHODS.includes(first.text) ? first.text : null;
  }
  if (!call || !(ts.isCallExpression(call) || ts.isNewExpression(call))) return null;
  const found = new Set<string>();
  const literal = (n: ts.Node | undefined) => { if (n && ts.isStringLiteralLike(n) && METHODS.includes(n.text.toUpperCase())) found.add(n.text.toUpperCase()); };
  for (const argument of call.arguments ?? []) {
    literal(argument);
    const parts = [argument, ...(ts.isObjectLiteralExpression(argument) ? argument.properties.map((p) => (ts.isSpreadAssignment(p) ? p.expression : p)) : [])];
    for (const part of parts) {
      if (ts.isCallExpression(part)) literal(part.arguments[0]);
      if (ts.isPropertyAssignment(part) && part.name.getText() === "method") literal(part.initializer);
    }
  }
  if (found.size) return found.size === 1 ? [...found][0] : null;
  const callee = ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText();
  if (!/^(fetch|request|requestAs|Request)$/.test(callee)) return null;
  const options = (call.arguments ?? []).slice((call.arguments ?? []).findIndex((a) => a === received) + 1);
  const plain = (o: ts.Expression) => ts.isObjectLiteralExpression(o) && o.properties.every((p) => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && p.name.getText() !== "method");
  return options.every(plain) ? "GET" : null;
}

/** Every `/api/…` path written in one TypeScript file. Text that only tests for a prefix (`"/api/"`) names no route. */
export function references(file: string, text: string): Reference[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const { texts, join } = reader(source);
  const out: Reference[] = [];
  const visit = (node: ts.Node) => {
    // A React Query key, `["/api/scenes", id]`: the shared fetcher joins it with "/" and sends a GET.
    const key = ts.isArrayLiteralExpression(node) && node.elements.length > 0 && ts.isStringLiteralLike(node.elements[0]) && node.elements[0].text.startsWith("/api/") &&
      ts.isPropertyAssignment(node.parent) && node.parent.name.getText() === "queryKey" ? node.elements : null;
    const values = key ? join(key.flatMap((e, i) => [i ? ["/"] : [""], texts(e)]))
      : ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || isPlus(node) ? texts(node) : [];
    let named = false;
    for (const value of new Set(values)) {
      // A path starts the text, or follows a method, an origin such as https://example.com or a computed base.
      const match = /^(?:([A-Z]+) (?=\S+$)|https?:\/\/[^/\u0000\s]+|\u0000)?(\/api\/[^\s?#"'<>]*)/.exec(value);
      if (!match || (match[1] && !METHODS.includes(match[1]))) continue;
      named = true;
      const listed = match[1] !== undefined, path = match[2];
      const parts = path.split("/").slice(1);
      const last = parts.at(-1)!;
      // `/x${query}`: the computed tail may be empty, a query or more segments.
      const open = last.includes(HOLE) && last !== HOLE;
      if (path === "/api/" || last === "") continue;
      // A listed route is written as registered: `:id` stands for any text.
      const segments = parts.map((part) => (part.includes(HOLE) || (listed && part.startsWith(":")) ? null : part));
      out.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        method: listed ? match[1] : key ? "GET" : methodOf(node), path: path.replaceAll(HOLE, "${}"), segments, open, listed });
    }
    if (key) key.slice(1).forEach(visit);
    // The literal pieces of a joined path are not paths of their own.
    else if (named && isPlus(node)) pieces(node);
    else ts.forEachChild(node, visit);
  };
  const pieces = (node: ts.Expression) => {
    if (isPlus(node)) { pieces(node.left); pieces(node.right); }
    else if (ts.isTemplateExpression(node)) node.templateSpans.forEach((s) => visit(s.expression));
    else if (!ts.isStringLiteralLike(node)) visit(node);
  };
  visit(source);
  return out;
}

/** Whether a written path can be a request to a route. Computed parts match anything a parameter or literal could hold. */
export function matches(reference: Pick<Reference, "path" | "segments" | "open">, route: string): boolean {
  const pattern = route.split("/").slice(1);
  const wild = pattern.at(-1) === "*";
  const fixed = wild ? pattern.slice(0, -1) : pattern;
  const segments = [...reference.segments];
  let tail: string | null = null;
  if (reference.open) {
    tail = reference.path.split("/").at(-1)!.split("${}")[0];
    segments.pop();
  }
  const enough = reference.open ? wild || fixed.length >= segments.length : wild ? segments.length >= fixed.length : segments.length === fixed.length;
  if (!enough) return false;
  const holds = (part: string, segment: string | null) => {
    if (segment === null) return true;
    if (!part.startsWith(":")) return part === segment;
    const expression = /\{(.*)\}$/.exec(part);
    return segment !== "" && (!expression || new RegExp(`^(?:${expression[1]})$`).test(segment));
  };
  if (!segments.every((segment, i) => (i < fixed.length ? holds(fixed[i], segment) : wild))) return false;
  if (tail === null) return true;
  const next = fixed[segments.length];
  return next === undefined ? wild : next.startsWith(":") || next.startsWith(tail);
}

/**
 * How loosely a path fits a route it matches: 1 for each segment that pairs
 * literal text with a parameter or a computed part with literal text, and more
 * than any of those for each segment left to a wildcard.
 */
function strain(segments: (string | null)[], route: string): number {
  const parts = route.split("/").slice(1);
  return segments.reduce((sum, s, i) => sum + ((parts[i] ?? "*") === "*" ? 100 : (s === null) !== parts[i].startsWith(":") ? 1 : 0), 0);
}

const isTest = (path: string) => path.startsWith("tests/") || /(^|\/)test\/|\.(test|spec)\.tsx?$/.test(path);
/**
 * Route registrations the repository graph does not index: `.on([methods], path)`,
 * `.options(path)`, and paths built from constants or a loop over texts in the same file.
 */
export function otherRoutes(file: string, text: string): { method: string; path: string; file: string; line: number }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const { texts } = reader(source);
  const out: ReturnType<typeof otherRoutes> = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text, [first, second] = node.arguments;
      const on = name === "on" && first && second;
      const methods = on ? (ts.isArrayLiteralExpression(first) ? [...first.elements] : [first]).flatMap((m) => texts(m))
        : /^(get|post|put|patch|delete|options|all)$/.test(name) && node.arguments.length > 1 ? [name.toUpperCase()] : [];
      if (methods.length)
        for (const path of texts(on ? second : first)) if (path.startsWith("/api/") && !path.includes(HOLE))
          for (const method of methods) if (!method.includes(HOLE)) out.push({ method, path, file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byPlace = (a: Place, b: Place) => byText(a.file, b.file) || a.line - b.line || byText(a.path, b.path);
const label = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

export function buildApiMap(repo: string, commit: string): ApiMap {
  const graph: RepoGraph = buildGraph(repo, commit, undefined, ENGINEERING_ROOTS);
  const workers = graph.files.filter((f) => /^worker\/.*\.ts$/.test(f.path) && !isTest(f.path));
  const code = readBlobs(repo, workers.map((f) => f.blob));
  const indexed = graph.routes
    .filter((r) => r.path.startsWith("/api/") && r.file.startsWith("worker/") && !isTest(r.file) && /^(get|post|put|patch|delete|all)$/.test(r.method))
    .map((r) => ({ method: r.method === "all" ? "ALL" : r.method.toUpperCase(), path: r.path, file: r.file, line: r.line }));
  const known = new Set(indexed.map((r) => `${label(r)} ${r.file}`));
  const more = workers.flatMap((f) => otherRoutes(f.path, code.get(f.blob)!.toString("utf8"))).filter((r) => !known.has(`${label(r)} ${r.file}`));
  const routes = [...indexed, ...more].map((r) => ({ ...r, tests: new Set<string>(), pathOnlyTests: new Set<string>(), clients: new Set<string>(), called: false }));
  const sources = graph.files.filter((f) => /\.tsx?$/.test(f.path) && /^(client|worker|tests)\//.test(f.path) && (isTest(f.path) || f.path.startsWith("client/src/")));
  const blobs = readBlobs(repo, sources.map((f) => f.blob));
  const found = sources.flatMap((f) => references(f.path, blobs.get(f.blob)!.toString("utf8")));
  const unmatched: Place[] = [], catchAll: Place[] = [];
  for (const reference of found) {
    const hits = routes.filter((r) => (reference.method === null || r.method === "ALL" || r.method === reference.method) && matches(reference, r.path));
    // `/scenes/price` means the literal route and `/scenes/${id}` the parameter route, when both exist.
    const nearest = Math.min(...hits.map((r) => strain(reference.segments, r.path)));
    for (const hit of hits.filter((r) => strain(reference.segments, r.path) === nearest)) {
      if (isTest(reference.file) && !reference.listed && reference.method !== null) hit.called = true;
      (!isTest(reference.file) ? hit.clients : reference.method === null && hit.method !== "ALL" ? hit.pathOnlyTests : hit.tests).add(reference.file);
    }
    const place = { file: reference.file, line: reference.line, method: reference.method, path: reference.path };
    if (!hits.length) unmatched.push(place);
    else if (hits.every((r) => r.path === "/api/*")) catchAll.push(place);
  }
  const list = routes
    .map(({ called: _, ...r }) => ({ ...r, tests: [...r.tests].sort(byText), pathOnlyTests: [...r.pathOnlyTests].filter((f) => !r.tests.has(f)).sort(byText), clients: [...r.clients].sort(byText) }))
    .sort((a, b) => byText(a.path, b.path) || byText(a.method, b.method) || byText(a.file, b.file) || a.line - b.line);
  const body = {
    contract: CONTRACT, commit: graph.commit, graphDigest: graph.digest, routes: list,
    unnamed: [...new Set(list.filter((r) => !r.tests.length && !r.pathOnlyTests.length).map(label))].sort(byText),
    methodUnconfirmed: [...new Set(list.filter((r) => !r.tests.length && r.pathOnlyTests.length).map(label))].sort(byText),
    listedOnly: [...new Set(routes.filter((r) => r.tests.size && !r.called).map(label))].sort(byText),
    catchAll: catchAll.sort(byPlace), unmatched: unmatched.sort(byPlace),
    counts: { references: found.length, open: found.filter((r) => r.open).length, matched: found.length - catchAll.length - unmatched.length, catchAll: catchAll.length, unmatched: unmatched.length },
  };
  return { ...body, digest: digestOf(body) };
}

export function main(argv: string[]): number {
  const option = (name: string) => { const i = argv.indexOf(`--${name}`); return i < 0 ? undefined : argv[i + 1]; };
  try {
    const commit = option("commit");
    if (!commit) throw new GraphError("usage", "api-map.ts --commit <40-hex sha> [--repo dir] [--out file]");
    const map = buildApiMap(option("repo") ?? process.cwd(), commit);
    const text = JSON.stringify(map, null, 1) + "\n";
    const out = option("out");
    if (out) writeFileSync(out, text); else process.stdout.write(text);
    process.stderr.write(`${map.commit} routes=${map.routes.length} unnamed=${map.unnamed.length} methodUnconfirmed=${map.methodUnconfirmed.length} listedOnly=${map.listedOnly.length} references=${map.counts.references} catchAll=${map.counts.catchAll} unmatched=${map.counts.unmatched} digest=${map.digest}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main(process.argv.slice(2));
