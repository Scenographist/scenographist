/**
 * SCENO-INT-23 (#603) API map. The repository is synthetic, with fixed dates.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildApiMap, main, matches, otherRoutes, references } from "./api-map";

const DATE = "2026-12-22T00:00:00Z";
const ENV = { ...process.env, GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_AUTHOR_DATE: DATE,
  GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid", GIT_COMMITTER_DATE: DATE, GIT_CONFIG_NOSYSTEM: "1", HOME: tmpdir() };
const FILES: Record<string, string> = {
  "package.json": "{}\n",
  "worker/routes.ts": [
    'import { Hono } from "hono";', "export const r = new Hono();",
    'r.get("/api/scenes/:id", (c) => c.text(""));', 'r.put("/api/scenes/:id", (c) => c.text(""));', 'r.get("/api/scenes/price", (c) => c.text(""));',
    'r.post("/api/scenes/:id/ops", (c) => c.text(""));', 'r.get("/api/assets/*", (c) => c.text(""));', 'r.get("/api/scenes/:id/items/:item", (c) => c.text(""));', 'r.get("/api/unused", (c) => c.text(""));', 'r.get("/health", (c) => c.text(""));', 'r.all("/api/*", (c) => c.notFound());', ""].join("\n"),
  "worker/test/routes.test.ts": [
    "declare const request: any, json: any, id: string;",
    "request(`/api/scenes/${id}`);", 'request("/api/scenes/fixed-id/items/7");', 'request(`/api/scenes/${id}/ops`, json("POST", {}));', 'request("/api/gone");', ""].join("\n"),
  "worker/test/price.test.ts": 'declare const request: any;\nrequest("/api/scenes/price");\n',
  "tests/e2e/a.spec.ts": 'declare const page: any;\npage.route("https://app.example/api/assets/a/b.png", () => {});\n',
  "client/src/view.tsx": 'declare const apiRequest: any;\nexport const save = (id: string) => apiRequest("PUT", `/api/scenes/${id}`, {});\n// "/api/comment"\n',
  "scripts/other.ts": 'fetch("/api/not-scanned");\n',
};

function repository(t: { after(fn: () => void): void }) {
  const repo = mkdtempSync(join(tmpdir(), "api-map-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env: ENV }).toString().trim();
  git("init", "-q");
  const write = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  for (const [path, text] of Object.entries(FILES)) write(path, text);
  git("add", "-A"); git("commit", "-qm", "fixture");
  return { repo, commit: git("rev-parse", "HEAD"), write };
}

test("joins routes with the tests and client files that name them, from the commit alone", (t) => {
  const { repo, commit, write } = repository(t);
  const map = buildApiMap(repo, commit);
  const T = "worker/test/routes.test.ts";
  // The catch-all takes only what nothing else matches.
  assert.deepEqual(map.routes.map((r) => [r.method, r.path, r.tests, r.pathOnlyTests, r.clients]), [
    ["ALL", "/api/*", [T], [], []],
    ["GET", "/api/assets/*", [], ["tests/e2e/a.spec.ts"], []],
    ["GET", "/api/scenes/:id", [T], [], []],
    ["PUT", "/api/scenes/:id", [], [], ["client/src/view.tsx"]],
    ["GET", "/api/scenes/:id/items/:item", [T], [], []],
    ["POST", "/api/scenes/:id/ops", [T], [], []],
    ["GET", "/api/scenes/price", ["worker/test/price.test.ts"], [], []],
    ["GET", "/api/unused", [], [], []],
  ]);
  assert.deepEqual(map.unnamed, ["GET /api/unused", "PUT /api/scenes/:id"]);
  assert.deepEqual(map.methodUnconfirmed, ["GET /api/assets/*"]);
  assert.deepEqual(map.unmatched, []);
  assert.deepEqual(map.catchAll, [{ file: T, line: 5, method: "GET", path: "/api/gone" }]);
  assert.deepEqual(map.counts, { references: 7, open: 0, matched: 6, catchAll: 1, unmatched: 0 });
  // Working-tree edits do not reach the report.
  write(T, 'request("/api/unused");\n');
  assert.deepEqual(buildApiMap(repo, commit), map);
});

test("without a catch-all, a path no route takes is unmatched", (t) => {
  const { repo, write } = repository(t);
  write("worker/routes.ts", FILES["worker/routes.ts"].replace('r.all("/api/*", (c) => c.notFound());', ""));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env: ENV }).toString().trim();
  git("commit", "-qam", "no catch-all");
  const map = buildApiMap(repo, git("rev-parse", "HEAD"));
  assert.deepEqual([map.catchAll, map.unmatched.map((u) => u.path)], [[], ["/api/gone"]]);
});

test("reads the method only where the code states it", () => {
  const method = (code: string) => references("a.ts", code).map((r) => r.method);
  assert.deepEqual(method('fetch("/api/a")'), ["GET"]);
  assert.deepEqual(method('fetch("/api/a", { headers: {} })'), ["GET"]);
  assert.deepEqual(method('fetch("/api/a", { method: "delete" })'), ["DELETE"]);
  assert.deepEqual(method('fetch("/api/a", { ...json("POST", {}) })'), ["POST"]);
  assert.deepEqual(method('requestAs(user, "/api/a")'), ["GET"]);
  assert.deepEqual(method('new Request("https://example.com/api/a", { method: "PATCH" })'), ["PATCH"]);
  assert.deepEqual(method('const t = [["DELETE", "/api/a"], ["note", "/api/b"]]'), ["DELETE", null]);
  // Unknown options, computed methods, other callees and bare strings are not guessed.
  for (const code of ['fetch("/api/a", init)', 'fetch("/api/a", { ...init })', 'fetch("/api/a", { method })', 'post("/api/a", {})', 'const u = "/api/a"'])
    assert.deepEqual(method(code), [null], code);
});

test("finds paths after an origin, drops queries, and skips prefixes and prose", () => {
  const paths = (code: string) => references("a.ts", code).map((r) => [r.path, r.open]);
  assert.deepEqual(paths('x("https://h.example/api/a?b=1", `${base}/api/c/${id}`, "/api/d#e")'), [["/api/a", false], ["/api/c/${}", false], ["/api/d", false]]);
  assert.deepEqual(paths("x(`/api/a${query}`)"), [["/api/a${}", true]]);
  assert.deepEqual(paths('x("/api/", "/api", "see /api/a", "/apis/a")'), []);
  assert.deepEqual(paths("x(`/api/a/${f(`/api/b`)}`)"), [["/api/a/${}", false], ["/api/b", false]]);
});

test("a query key is one GET of its joined parts", () => {
  const found = references("a.ts", 'useQuery({ queryKey: ["/api/scenes", id, "materials"] }); const list = ["/api/a", "/api/b"];');
  assert.deepEqual(found.map((r) => [r.method, r.path]), [["GET", "/api/scenes/${}/materials"], [null, "/api/a"], [null, "/api/b"]]);
});

test("reads registrations by method list and by path constant", () => {
  const code = `const base = "/api/x/:id"; let loose = "/api/loose";
    app.on(["GET", "HEAD"], "/api/x/:id/archive", h); app.post(base, h); app.get(base + "/a", h); app.put(\`\${base}/b\`, h);
    app.get(loose, h); app.get(\`/api/\${other}\`, h); cache.get("/api/key"); app.use("/api/*", h);`;
  assert.deepEqual(otherRoutes("worker/a.ts", code).map((r) => `${r.method} ${r.path}`),
    ["GET /api/x/:id/archive", "HEAD /api/x/:id/archive", "POST /api/x/:id", "GET /api/x/:id/a", "PUT /api/x/:id/b"]);
});

test("reads registrations in a loop over texts, and OPTIONS", () => {
  const code = `const base = "/api/x/:id";
    for (const action of ["apply", "undo"] as const) app.post(\`\${base}/\${action}\`, h);
    for (const path of ["/api/t", "/api/r"]) app.options(path, h);
    for (const path of paths) app.options(path, h);
    app.post(\`\${base}/\${action}\`, h);`;
  assert.deepEqual(otherRoutes("worker/a.ts", code).map((r) => `${r.method} ${r.path}`),
    ["POST /api/x/:id/apply", "POST /api/x/:id/undo", "OPTIONS /api/t", "OPTIONS /api/r"]);
});

test("reads paths joined from constants in scope", () => {
  const found = (code: string) => references("a.ts", code).map((r) => [r.method, r.path, r.open]);
  assert.deepEqual(found('const send = (name) => request(prefix + "/" + name, { ...json("POST") }); const prefix = "/api/f/v1";'),
    [["POST", "/api/f/v1/${}", false], [null, "/api/f/v1", false]]);
  assert.deepEqual(found('const path = (t) => `/api/t/${t.id}/w`; request(path(a) + "/cells"); request(`${path(a)}/c`);'),
    [[null, "/api/t/${}/w", false], ["GET", "/api/t/${}/w/cells", false], ["GET", "/api/t/${}/w/c", false]]);
  // The nearest declaration counts; a parameter, a `let` or an outside name is not guessed.
  assert.deepEqual(found('const p = "/api/a"; { const p = "/api/b"; get(p + "/x"); } get(p + "/y");').map((f) => f[1]), ["/api/a", "/api/b", "/api/b/x", "/api/a/y"]);
  assert.deepEqual(found('const p = "/api/a"; const f = (p) => get(p + "/x"); let q = "/api/q"; get(q + "/x"); get(r + "/x");').map((f) => f[1]), ["/api/a", "/api/q"]);
  // The pieces of one path are not further paths, but a path inside a computed piece is.
  assert.deepEqual(found('get("/api/a/" + id); get("/api/b/" + f("/api/c"));').map((f) => f[1]), ["/api/a/${}", "/api/b/${}", "/api/c"]);
});

test("a listed route names its method, and is kept apart from a call", (t) => {
  assert.deepEqual(references("a.ts", 'const access = { "POST /api/a/:id{[0-9]+}/b": 1, "GET /api/a is described": 2, "SEND /api/a": 3 };').map((r) => [r.method, r.segments, r.listed]),
    [["POST", ["api", "a", null, "b"], true]]);
  const { repo, write } = repository(t);
  write("worker/test/access.test.ts", 'export const ACCESS = { "GET /api/unused": 1, "GET /api/scenes/:id": 1, "GET /api/scenes/price": 1 };\n');
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env: ENV }).toString().trim();
  git("add", "-A"); git("commit", "-qm", "list");
  const map = buildApiMap(repo, git("rev-parse", "HEAD"));
  assert.deepEqual([map.unnamed, map.listedOnly], [["PUT /api/scenes/:id"], ["GET /api/unused"]]);
});

test("matches parameters, patterns, wildcards and computed tails", () => {
  const match = (code: string, route: string) => matches(references("a.ts", `x(${code})`)[0], route);
  const yes: [string, string][] = [["`/api/a/${i}`", "/api/a/:id"], ['"/api/a/7"', "/api/a/:id{[0-9]+}"], ['"/api/f/x/y"', "/api/f/*"], ["`/api/a${q}`", "/api/a"],
    ["`/api/r/${t}${rest}`", "/api/r/:token/comments"], ["`/api/a/b${q}`", "/api/a/bcd"], ["`/api/f/x/y-${n}.txt`", "/api/f/*"]];
  // `/api/a${q}` with q = "?x=1" is /api/a, whose last segment starts with "a".
  for (const [code, route] of yes) assert.equal(match(code, route), true, `${code} ${route}`);
  const no: [string, string][] = [['"/api/a/x"', "/api/a/:id{[0-9]+}"], ['"/api/a"', "/api/a/:id"], ['"/api/a/1/2"', "/api/a/:id"], ["`/api/b${q}`", "/api/a"], ['"/api/g/x"', "/api/f/*"]];
  for (const [code, route] of no) assert.equal(match(code, route), false, `${code} ${route}`);
});

test("a branch name or an unknown commit is refused", (t) => {
  const { repo } = repository(t);
  assert.throws(() => buildApiMap(repo, "HEAD"), /unpinned-revision|40/);
  const { write } = process.stderr;
  process.stderr.write = (() => true) as typeof write;
  try {
    assert.equal(main([]), 2);
    assert.equal(main(["--repo", repo, "--commit", "0".repeat(40)]), 2);
  } finally { process.stderr.write = write; }
});
