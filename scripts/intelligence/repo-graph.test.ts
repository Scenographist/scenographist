/**
 * SCENO-INT-23 (#603). Every fixture is a synthetic git repository built in a
 * temporary directory with fixed author dates, so commit ids and digests are
 * the same on every machine. No fixture is real project content.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildGraph, invalidate, validateGraph, digestOf, GraphError, CONTRACT, type RepoGraph } from "./repo-graph";

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_AUTHOR_DATE: "2026-12-19T00:00:00Z",
  GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid", GIT_COMMITTER_DATE: "2026-12-19T00:00:00Z",
  GIT_CONFIG_NOSYSTEM: "1", HOME: tmpdir(),
};
const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env: ENV }).toString().trim();

const BASE: Record<string, string | Buffer> = {
  "package.json": '{"name":"fixture","scripts":{"test":"vitest run"}}\n',
  ".github/workflows/ci.yml": "jobs:\n  validate:\n    steps:\n      - run: npm test\n      - run: node --import tsx --test native/cloud/*.test.ts\n",
  "shared/units.ts": 'export const MM = 1;\nexport function toMm(m: number) { return m * 1000; }\nexport type Unit = "mm";\n',
  "shared/scene.ts": 'import { toMm } from "./units";\nexport interface Scene { id: string }\nexport const size = (m: number) => toMm(m);\n',
  "worker/routes.ts":
    'import { Hono } from "hono";\nimport { size } from "@shared/scene";\nexport const routes = new Hono();\nroutes.get("/api/size", (c) => c.json(size(1)));\nroutes.post("/api/scenes/:id/ops", (c) => c.text("ok"));\n',
  "worker/index.ts": 'import { routes } from "./routes";\nimport doc from "../docs/notes.md?raw";\nexport default { fetch() { return doc; } };\nconst app = routes;\napp.route("/", routes);\n',
  "worker/test/routes.test.ts": 'import { routes } from "../routes";\nimport { it } from "vitest";\nit("mounts", () => void routes);\n',
  "client/src/lib/format.ts": 'import type { Unit } from "@shared/units";\nexport function label(u: Unit) { return u; }\n',
  "client/src/lib/format.test.ts": 'import { label } from "@/lib/format";\nimport { it } from "vitest";\nit("labels", () => void label("mm"));\n',
  "client/src/view.tsx": 'import { label } from "./lib/format";\nexport default function View() { return <b>{label("mm")}</b>; }\n',
  "native/cloud/plan.ts": "export class Plan {}\n",
  "native/cloud/plan.test.ts": 'import { Plan } from "./plan.js";\nvoid new Plan();\n',
  "native/render/shot.test.ts": 'import { Plan } from "../cloud/plan";\nvoid Plan;\n',
  "gpu/sam3d/handler.py": "import json\nfrom pose import solve\n\nclass Handler:\n    pass\n\ndef run(x):\n    return solve(x)\n\n_PRIVATE = 1\n",
  "gpu/sam3d/pose.py": "def solve(x):\n    return x\n",
  "gpu/sam3d/test_handler.py": "import unittest\nfrom handler import run\n",
  "migrations/0001_init.sql": "-- create table commented_out (x int);\nCREATE TABLE IF NOT EXISTS users (id TEXT);\nCREATE UNIQUE INDEX users_id ON users(id);\nALTER TABLE users ADD COLUMN email TEXT;\n",
  "docs/notes.md": "# not indexed\n",
};

function makeRepo(files: Record<string, string | Buffer>, extra?: (repo: string) => void): { repo: string; commit: string } {
  const repo = mkdtempSync(join(tmpdir(), "repo-graph-"));
  git(repo, "init", "-q", "-b", "main");
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), body);
  }
  git(repo, "add", "-A");
  extra?.(repo);
  git(repo, "commit", "-q", "-m", "fixture");
  return { repo, commit: git(repo, "rev-parse", "HEAD") };
}
function commitChange(repo: string, files: Record<string, string | null>) {
  for (const [path, body] of Object.entries(files)) {
    if (body === null) git(repo, "rm", "-q", path);
    else {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), body);
      git(repo, "add", path);
    }
  }
  git(repo, "commit", "-q", "-m", "change");
  return git(repo, "rev-parse", "HEAD");
}
const cleanup: string[] = [];
process.on("exit", () => cleanup.forEach((d) => rmSync(d, { recursive: true, force: true })));
function fixture(files = BASE, extra?: (repo: string) => void) {
  const r = makeRepo(files, extra);
  cleanup.push(r.repo);
  return r;
}
const reasons = (g: RepoGraph, path: string) => g.unknowns.filter((u) => u.path === path).map((u) => u.reason);

test("indexes symbols, imports, routes, SQL and test coverage at the pinned commit", () => {
  const { repo, commit } = fixture();
  const g = buildGraph(repo, commit);
  assert.equal(g.contract, CONTRACT);
  assert.equal(g.commit, commit);
  assert.deepEqual(validateGraph(g), { ok: true, errors: [] });
  assert.ok(!g.files.some((f) => f.path.startsWith("docs/")), "only the six roots are indexed");

  const sym = (file: string) => g.symbols.filter((s) => s.file === file).map((s) => `${s.kind}:${s.name}:${s.exported ? "e" : "-"}`);
  assert.deepEqual(sym("shared/units.ts"), ["variable:MM:e", "function:toMm:e", "type:Unit:e"]);
  assert.deepEqual(sym("client/src/view.tsx"), ["function:View:e"]);
  assert.deepEqual(sym("gpu/sam3d/handler.py"), ["class:Handler:e", "function:run:e", "variable:_PRIVATE:-"]);
  assert.deepEqual(sym("migrations/0001_init.sql"), ["table:users:e", "index:users_id:e", "column:users.email:e"], "commented SQL is ignored");

  const edges = g.imports.map((e) => `${e.from} -> ${e.to}${e.indexed ? "" : " (outside)"}`);
  for (const e of [
    "shared/scene.ts -> shared/units.ts",
    "worker/routes.ts -> shared/scene.ts",
    "client/src/lib/format.ts -> shared/units.ts",
    "client/src/lib/format.test.ts -> client/src/lib/format.ts",
    "native/cloud/plan.test.ts -> native/cloud/plan.ts",
    "gpu/sam3d/handler.py -> gpu/sam3d/pose.py",
    "worker/index.ts -> docs/notes.md (outside)",
  ])
    assert.ok(edges.includes(e), `missing edge ${e}`);
  assert.deepEqual(g.packages.filter((p) => p.file === "worker/routes.ts").map((p) => p.name), ["hono"]);

  assert.deepEqual(g.routes.map((r) => `${r.receiver}.${r.method} ${r.path}`), ["app.route /", "routes.get /api/size", "routes.post /api/scenes/:id/ops"]);

  const t = Object.fromEntries(g.tests.map((x) => [x.file, x]));
  assert.deepEqual(t["worker/test/routes.test.ts"].covers, ["shared/scene.ts", "shared/units.ts", "worker/routes.ts"]);
  assert.equal(t["worker/test/routes.test.ts"].command, "npx vitest run worker/test/routes.test.ts");
  assert.equal(t["client/src/lib/format.test.ts"].command, "npx vitest run --config vitest.client.config.ts client/src/lib/format.test.ts");
  assert.equal(t["native/cloud/plan.test.ts"].inCi, true);
  assert.equal(t["native/render/shot.test.ts"].inCi, false, "a lane the workflows never run is reported as such");
  assert.equal(t["gpu/sam3d/test_handler.py"].inCi, false, "no unittest step in this fixture's workflow");
  assert.deepEqual(t["gpu/sam3d/test_handler.py"].covers, ["gpu/sam3d/handler.py", "gpu/sam3d/pose.py"]);
  assert.deepEqual(g.unknowns, []);
});

test("the same commit gives byte-identical output, and the working tree is never read", () => {
  const { repo, commit } = fixture();
  const first = JSON.stringify(buildGraph(repo, commit));
  writeFileSync(join(repo, "shared/units.ts"), "export const TAMPERED = 1;\n");
  writeFileSync(join(repo, "worker/untracked.ts"), "export const X = 1;\n");
  assert.equal(JSON.stringify(buildGraph(repo, commit)), first);
});

test("refuses refs, short ids, unknown commits and non-commit objects", () => {
  const { repo, commit } = fixture();
  const code = (rev: string) => {
    try {
      buildGraph(repo, rev);
      return "built";
    } catch (e) {
      return (e as GraphError).code;
    }
  };
  assert.equal(code("main"), "unpinned-revision");
  assert.equal(code("HEAD"), "unpinned-revision");
  assert.equal(code(commit.slice(0, 12)), "unpinned-revision");
  assert.equal(code("--output=/tmp/x"), "unpinned-revision");
  assert.equal(code("0".repeat(40)), "unknown-commit");
  assert.equal(code(git(repo, "rev-parse", "HEAD^{tree}")), "not-a-commit");
});

test("adversarial content is listed as unknown, never followed or guessed", () => {
  const { repo, commit } = fixture(
    {
      ...BASE,
      "worker/escape.ts": 'import x from "../../../../etc/passwd";\nimport y from "./missing";\nexport { x, y };\n',
      "worker/broken.ts": "export function ok() {}\nexport const = ;\n",
      "worker/latin1.ts": Buffer.from([0x65, 0x78, 0x70, 0x6f, 0x72, 0x74, 0x20, 0xff, 0xfe, 0x0a]),
      "worker/big.ts": `export const BIG = "${"x".repeat(5000)}";\n`,
      "gpu/sam3d/bad.py": "def broken(:\n",
      "worker/odd name ü.ts": "export const odd = 1;\n",
      "native/agent/orphan.test.mjs": "// no lane\n",
      "migrations/notes.md": "not sql\n",
    },
    (repo) => {
      // A symlink pointing outside the repo, and a submodule gitlink.
      writeFileSync(join(repo, ".link-target"), "/etc/passwd");
      git(repo, "update-index", "--add", "--cacheinfo", `120000,${git(repo, "hash-object", "-w", ".link-target")},worker/link.ts`);
      git(repo, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},native/vendor`);
    },
  );
  const g = buildGraph(repo, commit, { maxFileBytes: 4096 });
  assert.deepEqual(validateGraph(g).errors, []);
  assert.deepEqual(reasons(g, "worker/escape.ts").sort(), ["import-escapes-repo", "unresolved-import"]);
  assert.deepEqual(reasons(g, "worker/broken.ts"), ["parse-error"]);
  assert.ok(g.symbols.some((s) => s.file === "worker/broken.ts" && s.name === "ok"), "symbols before a syntax error survive");
  assert.deepEqual(reasons(g, "worker/latin1.ts"), ["not-utf8"]);
  assert.deepEqual(reasons(g, "worker/big.ts"), ["too-large"]);
  assert.ok(!g.symbols.some((s) => s.file === "worker/big.ts"), "an oversized file is never parsed");
  assert.deepEqual(reasons(g, "gpu/sam3d/bad.py"), ["parse-error"]);
  assert.deepEqual(reasons(g, "worker/link.ts"), ["symlink"]);
  assert.ok(!g.files.some((f) => f.path === "worker/link.ts"), "a symlink is not indexed as a file");
  assert.deepEqual(reasons(g, "native/vendor"), ["submodule"]);
  assert.ok(g.symbols.some((s) => s.file === "worker/odd name ü.ts" && s.name === "odd"), "unusual paths are kept exactly");
  assert.ok(!g.imports.some((e) => e.to.includes("etc/passwd")));
});

test("the validator is closed: unknown fields, wrong types, reordering, dangling references and digest tampering are refused", () => {
  const { repo, commit } = fixture();
  const good = buildGraph(repo, commit);
  const bad = (mutate: (g: any) => void, expect: RegExp) => {
    const g = structuredClone(good) as any;
    mutate(g);
    const v = validateGraph(g);
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => expect.test(e)), `${expect} not in ${v.errors.join(" | ")}`);
  };
  bad((g) => (g.extra = 1), /graph\.extra: unknown field/);
  bad((g) => (g.files[0].owner = "x"), /files\[0\]\.owner: unknown field/);
  bad((g) => delete g.tree, /graph\.tree: missing/);
  bad((g) => (g.contract = "scenographist.repo-graph/v2"), /contract/);
  bad((g) => (g.commit = "main"), /graph\.commit: expected sha/);
  bad((g) => (g.files[0].bytes = -1), /bytes: expected int/);
  bad((g) => (g.files[0].path = "../outside.ts"), /path: expected path/);
  bad((g) => g.files.reverse(), /out of order/);
  bad((g) => g.symbols.push(g.symbols.at(-1)), /duplicate/);
  bad((g) => (g.imports.at(-1).from = "worker/zzz-ghost.ts"), /not an indexed file/);
  bad((g) => (g.tests[0].covers = ["worker/ghost.ts"]), /covers unknown/);
  bad((g) => (g.roots = g.roots.slice(1)), /roots: expected exactly/);
  bad((g) => (g.symbols[0].name = "renamed"), /digest: does not match/);
  bad((g) => {
    g.symbols[0].name = "renamed";
    g.digest = "0".repeat(64);
  }, /digest/);
  const resealed = structuredClone(good);
  resealed.symbols[0].name = "renamed";
  resealed.digest = digestOf(resealed);
  assert.equal(validateGraph(resealed).ok, true, "the digest binds content, not authority; provenance comes from #583 admission");
});

test("invalidation follows importers and covering tests; global inputs invalidate everything", () => {
  const { repo, commit } = fixture();
  const before = buildGraph(repo, commit);

  const same = invalidate(before, buildGraph(repo, commit));
  assert.deepEqual([same.full, same.changed, same.affected, same.tests], [false, [], [], []]);

  const c1 = commitChange(repo, { "shared/units.ts": 'export const MM = 1;\nexport function toMm(m: number) { return m * 1000; }\nexport type Unit = "mm" | "m";\n' });
  const r1 = invalidate(before, buildGraph(repo, c1));
  assert.equal(r1.full, false);
  assert.deepEqual(r1.changed, ["shared/units.ts"]);
  assert.deepEqual(r1.affected, [
    "client/src/lib/format.test.ts", "client/src/lib/format.ts", "client/src/view.tsx",
    "shared/scene.ts", "shared/units.ts", "worker/index.ts", "worker/routes.ts", "worker/test/routes.test.ts",
  ]);
  assert.deepEqual(r1.tests.map((t) => t.file), ["client/src/lib/format.test.ts", "worker/test/routes.test.ts"]);

  // Deleting a file still invalidates its former importers.
  const after1 = buildGraph(repo, c1);
  const c2 = commitChange(repo, { "gpu/sam3d/pose.py": null });
  const r2 = invalidate(after1, buildGraph(repo, c2));
  assert.deepEqual(r2.changed, ["gpu/sam3d/pose.py"]);
  assert.deepEqual(r2.affected, ["gpu/sam3d/handler.py", "gpu/sam3d/pose.py", "gpu/sam3d/test_handler.py"]);
  assert.deepEqual(r2.tests.map((t) => t.file), ["gpu/sam3d/test_handler.py"]);

  const after2 = buildGraph(repo, c2);
  const c3 = commitChange(repo, { "package.json": '{"name":"fixture","scripts":{"test":"vitest run --bail"}}\n' });
  const r3 = invalidate(after2, buildGraph(repo, c3));
  assert.equal(r3.full, true);
  assert.deepEqual(r3.reasons, ["global input package.json changed"]);
  assert.equal(r3.tests.length, after2.tests.length);
});

test("a tampered or foreign graph cannot drive invalidation", () => {
  const { repo, commit } = fixture();
  const good = buildGraph(repo, commit);
  const tampered = structuredClone(good);
  tampered.files = tampered.files.filter((f) => f.path !== "shared/units.ts");
  assert.throws(() => invalidate(tampered, good), (e: GraphError) => e.code === "invalid-graph");
  assert.throws(() => invalidate({ ...good, contract: "other" } as unknown as RepoGraph, good), (e: GraphError) => e.code === "invalid-graph");
});

test("the CLI writes a graph that validates and refuses an unpinned revision", () => {
  const { repo, commit } = fixture();
  const out = join(repo, "graph.json");
  const cli = (...args: string[]) =>
    execFileSync(process.execPath, ["--import", "tsx", new URL("./repo-graph.ts", import.meta.url).pathname, ...args], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  cli("index", "--repo", repo, "--commit", commit, "--out", out);
  assert.equal(JSON.parse(readFileSync(out, "utf8")).commit, commit);
  assert.equal(cli("validate", out), "valid\n");
  assert.throws(() => cli("index", "--repo", repo, "--commit", "main"), /unpinned-revision/);
});
