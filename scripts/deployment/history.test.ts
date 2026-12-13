import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  renameSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { parse, stringify } from "smol-toml";
import { inspect, type Options } from "./preflight";
import {
  MANIFEST_PATH,
  readHistoryBase,
  record,
  sha256,
  type HistoryBase,
  type Manifest,
} from "./history";

// Synthetic fixtures for #485 (D1) and #486 (Durable Objects). No real data.
const project = resolve(import.meta.dirname, "../..");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
const BASE_SQL: Record<string, string> = {
  "0001_first.sql": "CREATE TABLE first (id TEXT);",
  "0002_second.sql": "CREATE TABLE second (id TEXT);",
  // The two historic files that share a number; both names must survive.
  "0004_generation_jobs_objects.sql": "CREATE TABLE jobs (id TEXT);",
  "0004_scene_stage.sql": "CREATE TABLE stage (id TEXT);",
  "0005_fifth.sql": "CREATE TABLE fifth (id TEXT);",
};
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "history-test-"));
  roots.push(root);
  const config = parse(
    readFileSync(join(project, "wrangler.toml"), "utf8"),
  ) as Record<string, any>;
  mkdirSync(join(root, "migrations"));
  for (const [name, sql] of Object.entries(BASE_SQL))
    writeFileSync(join(root, "migrations", name), sql);
  mkdirSync(join(root, "worker"));
  writeFileSync(
    join(root, "worker/index.ts"),
    'export {GenerationJob} from "./g"; export {SceneGraph} from "./s";',
  );
  mkdirSync(join(root, "deployment"));
  const save = () =>
    writeFileSync(join(root, "wrangler.toml"), stringify(config));
  save();
  const manifest = (): Manifest =>
    JSON.parse(readFileSync(join(root, MANIFEST_PATH), "utf8"));
  /** Overwrites the manifest so that it agrees with the working tree. */
  const rewriteManifest = () => {
    rmSync(join(root, MANIFEST_PATH), { force: true });
    record(root);
  };
  rewriteManifest();
  // What CI reads from the base commit: files, configuration and manifest.
  const base: HistoryBase = {
    d1: Object.entries(BASE_SQL).map(([name, sql]) => ({
      name,
      sha256: sha256(sql),
    })),
    config: structuredClone(config),
    manifest: manifest(),
  };
  const options: Options = { root, target: "local" };
  const sql = (name: string) => join(root, "migrations", name);
  return { root, config, save, base, options, sql, rewriteManifest, manifest };
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const HISTORY = /^(MIGRATION_|DO_HISTORY_|HISTORY_BASE)/;
/** Error-level history findings, sorted. */
const historyErrors = (options: Options) =>
  [
    ...new Set(
      inspect(options)
        .report.findings.filter(
          (f) => f.level === "error" && HISTORY.test(f.code),
        )
        .map((f) => f.code),
    ),
  ].sort();

test("the repository's own history matches its committed manifest", () => {
  const report = inspect({ root: project, target: "local" }).report;
  assert.equal(report.ok, true);
  assert.deepEqual(historyErrors({ root: project, target: "local" }), []);
  // The historic 0004 pair is still reported, as a warning only.
  assert.deepEqual(
    report.findings
      .filter((f) => f.code === "MIGRATION_NUMBER_DUPLICATE")
      .map((f) => f.level),
    ["warning"],
  );
});

test("D1: the unchanged set passes against the manifest and against the base", () => {
  const f = fixture();
  assert.equal(inspect(f.options).report.ok, true);
  assert.equal(inspect({ ...f.options, historyBase: f.base }).report.ok, true);
  assert.deepEqual(historyErrors({ ...f.options, historyBase: f.base }), []);
});

test("D1: an appended migration passes once it is recorded, and not before", () => {
  const f = fixture();
  writeFileSync(f.sql("0006_sixth.sql"), "CREATE TABLE sixth (id TEXT);");
  // Negative control: a new file the manifest does not know blocks.
  assert.deepEqual(historyErrors(f.options), ["MIGRATION_UNRECORDED"]);
  assert.deepEqual(record(f.root), { d1: 1, durableObjects: 0 });
  assert.equal(f.manifest().d1.length, 6);
  assert.equal(inspect(f.options).report.ok, true);
  assert.equal(inspect({ ...f.options, historyBase: f.base }).report.ok, true);
});

const alterations: [string, (f: ReturnType<typeof fixture>) => void, string][] =
  [
    [
      "edited",
      (f) => writeFileSync(f.sql("0002_second.sql"), "DROP TABLE second;"),
      "MIGRATION_EDITED",
    ],
    ["deleted", (f) => rmSync(f.sql("0002_second.sql")), "MIGRATION_DELETED"],
    [
      "renamed",
      (f) => renameSync(f.sql("0002_second.sql"), f.sql("0002_renamed.sql")),
      "MIGRATION_RENAMED",
    ],
    [
      "new duplicate number",
      (f) => writeFileSync(f.sql("0005_again.sql"), "CREATE TABLE again (x);"),
      "MIGRATION_NUMBER_DUPLICATE",
    ],
  ];
for (const [name, alter, expected] of alterations) {
  test(`D1: a ${name} migration fails against the manifest with ${expected}`, () => {
    const f = fixture();
    alter(f);
    const found = historyErrors(f.options);
    assert(found.includes(expected));
    // Each alteration has its own finding: none of the other three appears.
    for (const [, , other] of alterations)
      if (other !== expected) assert(!found.includes(other), other);
    assert.equal(inspect(f.options).report.ok, false);
  });
  test(`D1: a ${name} migration still fails against the base when the manifest is rewritten to match`, () => {
    const f = fixture();
    alter(f);
    // The pull request also rewrites the manifest so the tree is self-consistent.
    writeFileSync(
      join(f.root, MANIFEST_PATH),
      JSON.stringify({
        version: 1,
        d1: Object.keys(BASE_SQL)
          .concat("0002_renamed.sql", "0005_again.sql")
          .filter((n) => {
            try {
              readFileSync(f.sql(n));
              return true;
            } catch {
              return false;
            }
          })
          .sort()
          .map((n) => ({ name: n, sha256: sha256(readFileSync(f.sql(n))) })),
        durableObjects: f.manifest().durableObjects,
      }),
    );
    const selfConsistent = historyErrors(f.options);
    if (expected !== "MIGRATION_NUMBER_DUPLICATE")
      assert.deepEqual(selfConsistent, []);
    const found = historyErrors({ ...f.options, historyBase: f.base });
    assert(found.includes(expected));
    for (const [, , other] of alterations)
      if (other !== expected) assert(!found.includes(other), other);
    if (expected !== "MIGRATION_NUMBER_DUPLICATE")
      assert(found.includes("MIGRATION_MANIFEST_REWRITTEN"));
  });
}

test("D1: both historic 0004 filenames are preserved and only they may share a number", () => {
  const f = fixture();
  const duplicate = inspect(f.options).report.findings.filter(
    (x) => x.code === "MIGRATION_NUMBER_DUPLICATE",
  );
  assert.deepEqual(
    duplicate.map((x) => x.level),
    ["warning"],
  );
  rmSync(f.sql("0004_scene_stage.sql"));
  assert.deepEqual(historyErrors(f.options), ["MIGRATION_DELETED"]);
  // A third file on the historic number is a new duplicate, not a historic one.
  const g = fixture();
  writeFileSync(g.sql("0004_third.sql"), "CREATE TABLE third (x);");
  assert(historyErrors(g.options).includes("MIGRATION_NUMBER_DUPLICATE"));
});

test("D1: a new migration numbered before the newest recorded one is rejected", () => {
  const f = fixture();
  writeFileSync(f.sql("0003_late.sql"), "CREATE TABLE late (x);");
  assert(
    historyErrors({ ...f.options, historyBase: f.base }).includes(
      "MIGRATION_ORDER",
    ),
  );
});

test("a missing or malformed manifest blocks, and recording refuses to bless an edit", () => {
  const f = fixture();
  writeFileSync(f.sql("0001_first.sql"), "DROP TABLE first;");
  assert.throws(() => record(f.root), /MIGRATION_EDITED/);
  assert.equal(f.manifest().d1[0].sha256, sha256(BASE_SQL["0001_first.sql"]));
  writeFileSync(join(f.root, MANIFEST_PATH), '{"version":1,"d1":"x"}');
  assert.deepEqual(historyErrors(f.options), ["MIGRATION_MANIFEST"]);
  rmSync(join(f.root, MANIFEST_PATH));
  assert.deepEqual(historyErrors(f.options), ["MIGRATION_MANIFEST"]);
});

test("a requested base that cannot be read blocks instead of skipping", () => {
  const f = fixture();
  assert.deepEqual(
    historyErrors({ ...f.options, historyBase: "unavailable" }),
    ["HISTORY_BASE"],
  );
});

// Durable Objects (#486). The fixture carries the current wrangler.toml history.
test("DO: the current history passes, and an appended migration passes once recorded", () => {
  const f = fixture();
  assert.deepEqual(
    f.config.migrations.map((m: any) => m.tag),
    ["v1", "v2"],
  );
  assert.equal(inspect({ ...f.options, historyBase: f.base }).report.ok, true);
  f.config.migrations.push({ tag: "v3", new_sqlite_classes: ["Extra"] });
  f.save();
  // Against the base commit an append is fine; the manifest must record it.
  assert.deepEqual(historyErrors({ ...f.options, historyBase: f.base }), [
    "DO_HISTORY_UNRECORDED",
  ]);
  assert.deepEqual(record(f.root), { d1: 0, durableObjects: 1 });
  assert.deepEqual(historyErrors({ ...f.options, historyBase: f.base }), []);
  assert.equal(inspect({ ...f.options, historyBase: f.base }).report.ok, true);
});

const objectAlterations: [string, (m: any[]) => any[], string][] = [
  ["reversed sequence", (m) => [...m].reverse(), "DO_HISTORY_ORDER"],
  [
    "swapped tags",
    (m) => [
      { ...m[0], tag: m[1].tag },
      { ...m[1], tag: m[0].tag },
    ],
    "DO_HISTORY_TAG",
  ],
  [
    "changed operation",
    (m) => [{ ...m[0], new_sqlite_classes: ["Other"] }, m[1]],
    "DO_HISTORY_OPERATION",
  ],
  ["removed migration", (m) => [m[0]], "DO_HISTORY_REMOVED"],
];
const objectCodes = objectAlterations.map((a) => a[2]);
for (const [name, alter, expected] of objectAlterations) {
  test(`DO: a ${name} fails with ${expected}, with or without a rewritten manifest`, () => {
    const f = fixture();
    f.config.migrations = alter(f.config.migrations);
    f.save();
    const own = historyErrors(f.options).filter((c) => objectCodes.includes(c));
    assert.deepEqual(own, [expected]);
    // Rewrite the manifest to agree with the altered configuration.
    writeFileSync(
      join(f.root, MANIFEST_PATH),
      JSON.stringify({ ...f.manifest(), durableObjects: f.config.migrations }),
    );
    assert.deepEqual(
      historyErrors(f.options).filter((c) => c.startsWith("DO_HISTORY")),
      [],
    );
    const found = historyErrors({ ...f.options, historyBase: f.base });
    assert.deepEqual(
      found.filter((c) => objectCodes.includes(c)),
      [expected],
    );
    assert(found.includes("MIGRATION_MANIFEST_REWRITTEN"));
    assert.equal(
      inspect({ ...f.options, historyBase: f.base }).report.ok,
      false,
    );
  });
}

test("DO: a named environment cannot replace the inherited history", () => {
  const f = fixture();
  f.config.env.preview.migrations = [...f.config.migrations].reverse();
  f.save();
  const found = historyErrors({
    ...f.options,
    target: "preview",
    historyBase: f.base,
  });
  assert(found.includes("DO_HISTORY_ORDER"));
});

// The base is read from Git objects of the named commit, not the working tree.
function git(root: string, ...args: string[]) {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function committed() {
  const f = fixture();
  git(f.root, "init", "--quiet");
  git(f.root, "add", "-A");
  git(f.root, "commit", "--quiet", "-m", "base");
  return f;
}
const cli = (root: string, ...args: string[]) =>
  spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(join(project, "node_modules/tsx/dist/loader.mjs")).href,
      join(project, "scripts/deployment/cli.ts"),
      "--target",
      "local",
      "--json",
      ...args,
    ],
    { cwd: root, encoding: "utf8" },
  );

test("the Git base is the commit's content even after the tree and manifest are rewritten together", () => {
  const f = committed();
  assert.deepEqual(plain(readHistoryBase(f.root, "HEAD")), plain(f.base));
  writeFileSync(f.sql("0002_second.sql"), "DROP TABLE second;");
  f.config.migrations.reverse();
  f.save();
  f.rewriteManifest();
  // The working tree agrees with itself, so the manifest alone sees nothing.
  assert.deepEqual(historyErrors(f.options), []);
  const base = readHistoryBase(f.root, "HEAD");
  assert.deepEqual(plain(base), plain(f.base));
  assert.deepEqual(historyErrors({ ...f.options, historyBase: base }), [
    "DO_HISTORY_ORDER",
    "MIGRATION_EDITED",
    "MIGRATION_MANIFEST_REWRITTEN",
  ]);
  // Committing the rewrite does not move the base that CI names.
  const baseCommit = git(f.root, "rev-parse", "HEAD");
  git(f.root, "add", "-A");
  git(f.root, "commit", "--quiet", "-m", "rewrite");
  assert.deepEqual(plain(readHistoryBase(f.root, baseCommit)), plain(f.base));
});

test("CLI --history-base: unchanged and appended exit 0; a rewrite and an unknown ref exit 1", () => {
  const f = committed();
  const unchanged = cli(f.root, "--history-base", "HEAD");
  assert.equal(unchanged.status, 0, unchanged.stdout);
  writeFileSync(f.sql("0006_sixth.sql"), "CREATE TABLE sixth (id TEXT);");
  record(f.root);
  assert.equal(cli(f.root, "--history-base", "HEAD").status, 0);
  rmSync(f.sql("0001_first.sql"));
  f.rewriteManifest();
  // Without a base the self-consistent rewrite is invisible (negative control).
  assert.equal(cli(f.root).status, 0);
  const rewritten = cli(f.root, "--history-base", "HEAD");
  assert.equal(rewritten.status, 1);
  const codes = JSON.parse(rewritten.stdout).findings.map((x: any) => x.code);
  assert(codes.includes("MIGRATION_DELETED"));
  assert(codes.includes("MIGRATION_MANIFEST_REWRITTEN"));
  for (const ref of ["0".repeat(40), "no-such-ref", "HEAD@{1}"]) {
    const missing = cli(f.root, "--history-base", ref);
    assert.equal(missing.status, 1, ref);
    assert(
      JSON.parse(missing.stdout).findings.some(
        (x: any) => x.code === "HISTORY_BASE" && x.level === "error",
      ),
    );
  }
});

test("a base commit that predates the manifest is still compared file by file", () => {
  const f = fixture();
  rmSync(join(f.root, MANIFEST_PATH));
  git(f.root, "init", "--quiet");
  git(f.root, "add", "-A");
  git(f.root, "commit", "--quiet", "-m", "before the manifest");
  assert.equal(readHistoryBase(f.root, "HEAD").manifest, null);
  renameSync(f.sql("0005_fifth.sql"), f.sql("0005_moved.sql"));
  record(f.root);
  assert.deepEqual(
    historyErrors({
      ...f.options,
      historyBase: readHistoryBase(f.root, "HEAD"),
    }),
    ["MIGRATION_RENAMED"],
  );
});
