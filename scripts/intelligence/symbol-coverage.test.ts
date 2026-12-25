/** SCENO-INT-23 (#603). Synthetic Git repositories only; no project content. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ENGINEERING_ROOTS, GraphError, buildGraph, digestOf, type RepoGraph } from "./repo-graph";
import { assertCurrent, find, measure } from "./symbol-coverage";

const ENV = {
  ...process.env, GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_AUTHOR_DATE: "2026-12-23T00:00:00Z",
  GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid", GIT_COMMITTER_DATE: "2026-12-23T00:00:00Z", GIT_CONFIG_NOSYSTEM: "1", HOME: tmpdir(),
};
const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env: ENV }).toString().trim();
const made: string[] = [];
process.on("exit", () => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
function commit(files: Record<string, string>, repo = mkdtempSync(join(tmpdir(), "symbol-coverage-"))) {
  if (!made.includes(repo)) { made.push(repo); git(repo, "init", "-q", "-b", "main"); }
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "fixture");
  return { repo, sha: git(repo, "rev-parse", "HEAD") };
}
const graphOf = (r: { repo: string; sha: string }) => buildGraph(r.repo, r.sha, undefined, ENGINEERING_ROOTS);
const code = (c: string) => (e: unknown) => e instanceof GraphError && e.code === c;
const names = (g: RepoGraph, file: string) => g.symbols.filter((s) => s.file === file).map((s) => `${s.kind}:${s.name}:${s.line}`);

const FILES = {
  "shared/a.ts": 'export const { one, two: [renamed, ...rest], three = 3 } = source();\ndeclare global { interface Window { x: number } }\nexport function over(a: string): void;\nexport function over(a: number): void;\nexport function over(a: unknown) { function inner() { return a; } inner(); }\nclass Box { size = 1; grow() { this.size++; } }\nenum Mode { A }\nexport { Box };\n',
  "worker/index.ts": 'const app = 1;\nexport default { fetch() { return app; } };\n',
  "worker/named.ts": "const app = 1;\nexport default app;\n",
  "scripts/tool.mjs": "export const run = () => 1;\nexport default function () {}\n",
  "gpu/run.py": 'import json, os.path as where\nfrom sys import argv, path as search\ntry:\n    import fast\nexcept ImportError as problem:\n    fast = None\nA, (B, *C) = 1, (2, 3)\nlimit: int = 4\nif A:\n    def later():\n        def hidden(): return 1\n        return hidden\nfor item in [n for n in range(3)]:\n    pass\nwith open(__file__) as handle:\n    text = handle.read()\n',
  "migrations/0001_init.sql": "/* create table in_a_comment (x) */\nCREATE TABLE jobs (id TEXT, state TEXT);\nCREATE INDEX jobs_state ON jobs(state);\nCREATE TRIGGER jobs_keep BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT, 'kept'); END;\nCREATE VIEW open_jobs AS SELECT id FROM jobs;\n",
  "migrations/0002_rebuild.sql": "ALTER TABLE jobs ADD COLUMN note TEXT;\nDROP VIEW open_jobs;\nCREATE TABLE jobs_next (id TEXT, state TEXT, note TEXT, extra TEXT);\nDROP TABLE jobs;\nALTER TABLE jobs_next RENAME TO jobs;\n",
  "migrations/0003_note.sql": "ALTER TABLE jobs ADD COLUMN owner TEXT;\n",
};

test("declarations of every supported form are listed, and the share is counted by other parsers", () => {
  const r = commit(FILES), g = graphOf(r), report = measure(r.repo, r.sha, g);
  assert.deepEqual(names(g, "shared/a.ts"), ["variable:one:1", "variable:renamed:1", "variable:rest:1", "variable:three:1", "namespace:global:2", "function:over:3", "function:over:4", "function:over:5", "class:Box:6", "enum:Mode:7"]);
  assert.deepEqual(names(g, "worker/index.ts"), ["variable:app:1", "default:default:2"]);
  assert.deepEqual(names(g, "worker/named.ts"), ["variable:app:1"], "a default export of a name adds nothing");
  assert.deepEqual(names(g, "gpu/run.py").map((n) => n.split(":")[1]), ["problem", "fast", "A", "B", "C", "limit", "later", "item", "handle", "text"]);
  assert.deepEqual(names(g, "migrations/0001_init.sql"), ["table:jobs:2", "index:jobs_state:3", "trigger:jobs_keep:4", "view:open_jobs:5"]);
  assert.deepEqual([report.verdict, report.missing, report.unread], ["met", [], []]);
  assert.deepEqual(report.languages.sql, { declared: 6, indexed: 6, share: 1 });
  assert.deepEqual(report.unconfirmed.map((s) => s.name), ["jobs.note", "jobs_next"], "both are gone again by the end of their own migration");
  assert.deepEqual(report.outside, { classMembers: 2, nestedFunctions: 2, declarationFiles: 0 });
  assert.equal(report.digest, measure(r.repo, r.sha).digest, "deterministic");
});

test("Python: names the compiler adds are not declarations, the same names written in the source are", () => {
  const r = commit({
    "gpu/added.py": "limit: int = 4\nif limit:\n    other: int = 5\n",
    "gpu/written.py": '__version__ = "1"\ndef __annotate__(format): return {}\n',
  });
  const report = measure(r.repo, r.sha);
  assert.deepEqual([report.verdict, report.missing, report.languages.python.declared], ["met", [], 4]);
  const g = graphOf(r), cut = { ...g, symbols: g.symbols.filter((s) => s.name !== "__annotate__") };
  assert.deepEqual(measure(r.repo, r.sha, { ...cut, digest: digestOf(cut) }).missing.map((m) => m.name), ["__annotate__"]);
});

test("a graph that lost symbols falls below, language by language", () => {
  const r = commit(FILES), g = graphOf(r);
  const drop = (keep: (s: RepoGraph["symbols"][number]) => boolean) => {
    const cut = { ...g, symbols: g.symbols.filter(keep) };
    return measure(r.repo, r.sha, { ...cut, digest: digestOf(cut) });
  };
  const noTriggers = drop((s) => s.kind !== "trigger");
  assert.equal(noTriggers.verdict, "below");
  assert.deepEqual(noTriggers.missing.map((m) => [m.language, m.kind, m.name]), [["sql", "trigger", "jobs_keep"]]);
  assert.ok(noTriggers.overall.share! >= 0.9, "a good total does not hide one weak language");
  const moved = { ...g, symbols: g.symbols.map((s) => (s.name === "Mode" ? { ...s, line: 8 } : s)) };
  assert.deepEqual(measure(r.repo, r.sha, { ...moved, digest: digestOf(moved) }).missing.map((m) => m.name), ["Mode"], "the wrong line is a miss");
});

test("a file that cannot be read makes the result incomplete, not better", () => {
  const broken = commit({ ...FILES, "shared/broken.ts": "export const = ;\n", "gpu/broken.py": "def (:\n", "migrations/0004_bad.sql": "ALTER TABLE nowhere ADD COLUMN x TEXT;\n", "migrations/0005_after.sql": "CREATE TABLE after_it (id TEXT);\n" });
  const report = measure(broken.repo, broken.sha);
  assert.equal(report.verdict, "incomplete");
  assert.deepEqual(report.unread, [
    { file: "gpu/broken.py", reason: "parse-error" }, { file: "migrations/0004_bad.sql", reason: "sql-failed" },
    { file: "migrations/0005_after.sql", reason: "follows-a-failed-migration" }, { file: "shared/broken.ts", reason: "parse-error" },
  ]);
  const empty = commit({ "docs/x.md": "x\n" });
  assert.equal(measure(empty.repo, empty.sha).verdict, "incomplete", "nothing declared is not full coverage");
});

test("SQL outside a migrations directory runs on the nearest migrations", () => {
  const r = commit({
    "intelligence-worker/migrations/0001_a.sql": "CREATE TABLE a (id TEXT);\n", "intelligence-worker/migrations/0002_b.sql": "CREATE TABLE b (id TEXT);\n",
    "intelligence-worker/rollback/0001_a.down.sql": "DROP TABLE a;\n", "intelligence-worker/rollback/0002_b.down.sql": "DROP TABLE b;\nCREATE TABLE b_removed (at TEXT);\n",
  });
  const report = measure(r.repo, r.sha);
  assert.deepEqual([report.verdict, report.languages.sql.declared], ["met", 3]);
});

test("stale retrieval is refused, also when the graph is relabelled and resealed", () => {
  const first = commit(FILES), old = graphOf(first);
  const hit = find(first.repo, old, first.sha, "renamed");
  assert.deepEqual(hit.matches.map((m) => [m.file, m.line, m.blob]), [["shared/a.ts", 1, git(first.repo, "rev-parse", `${first.sha}:shared/a.ts`)]]);
  assert.deepEqual(find(first.repo, old, first.sha, "absent").matches, []);

  const second = commit({ "shared/a.ts": `// moved\n${FILES["shared/a.ts"]}` }, first.repo);
  assert.throws(() => find(first.repo, old, second.sha, "renamed"), code("stale-graph"));
  assert.throws(() => measure(first.repo, second.sha, old), code("stale-graph"));
  const reseal = (patch: Partial<RepoGraph>) => { const g = { ...old, ...patch }; return { ...g, digest: digestOf(g) }; };
  const tree = git(first.repo, "rev-parse", `${second.sha}^{tree}`);
  assert.throws(() => assertCurrent(first.repo, reseal({ commit: second.sha }), second.sha), /another tree/);
  assert.throws(() => assertCurrent(first.repo, reseal({ commit: second.sha, tree }), second.sha), /other file contents/);
  assert.throws(() => assertCurrent(first.repo, { ...old, commit: second.sha }, second.sha), code("invalid-graph"));
  assert.throws(() => find(first.repo, old, "HEAD", "renamed"), code("unpinned-revision"));
  assert.equal(find(first.repo, graphOf(second), second.sha, "renamed").matches[0].line, 2);
});

test("command line: 0 met, 1 below or incomplete, 2 refused with no answer", () => {
  const r = commit(FILES), graph = join(r.repo, "graph.json");
  writeFileSync(graph, JSON.stringify(graphOf(r)));
  const run = (...args: string[]) => spawnSync(process.execPath, ["--no-warnings", "--import", "tsx", "scripts/intelligence/symbol-coverage.ts", ...args, "--repo", r.repo], { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8" });
  assert.equal(run("measure", "--commit", r.sha).status, 0);
  assert.equal(JSON.parse(run("find", "--graph", graph, "--commit", r.sha, "--name", "Box").stdout).matches[0].kind, "class");
  const next = commit({ "shared/broken.ts": "export const = ;\n" }, r.repo);
  assert.equal(run("measure", "--commit", next.sha).status, 1);
  const stale = run("find", "--graph", graph, "--commit", next.sha, "--name", "Box");
  assert.deepEqual([stale.status, stale.stdout], [2, ""]);
  assert.match(stale.stderr, /^stale-graph/);
});
