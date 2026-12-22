import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const wrangler = resolve("node_modules/wrangler/bin/wrangler.js");

test("a failed second D1 file leaves the first committed and resumes without replay", { timeout: 35_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "scenographist-migration-resume-"));
  const config = join(root, "wrangler.toml");
  const migrations = join(root, "migrations");
  const second = join(migrations, "0002_next.sql");
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [
      wrangler, "d1", ...args, "--local", "--config", config, "--persist-to", join(root, "state"),
    ], {
      cwd: root,
      env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG_PATH: join(root, "logs") },
      timeout: 10_000,
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result;
  };
  const apply = () => run("migrations", "apply", "DB");
  const rows = (sql: string) => {
    const result = run("execute", "DB", "--json", "--command", sql);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout)[0].results;
  };
  const names = () => rows("SELECT name FROM d1_migrations ORDER BY id").map(({ name }: { name: string }) => name);
  try {
    writeFileSync(config, `name = "migration-resume-fixture"
compatibility_date = "2024-12-01"
[[d1_databases]]
binding = "DB"
database_name = "migration-resume-fixture"
database_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
`);
    mkdirSync(migrations);
    writeFileSync(join(migrations, "0001_previous.sql"), "CREATE TABLE saved (id TEXT PRIMARY KEY, value TEXT); INSERT INTO saved VALUES ('draft', 'original');");
    writeFileSync(second, "CREATE TABLE subsequent (id TEXT PRIMARY KEY); INSERT INTO missing_table VALUES (1);");

    assert.equal(apply().status, 1);
    assert.deepEqual(names(), ["0001_previous.sql"]);
    assert.deepEqual(rows("SELECT * FROM saved"), [{ id: "draft", value: "original" }]);
    assert.deepEqual(rows("SELECT name FROM sqlite_master WHERE name = 'subsequent'"), []);

    // Only the still-unapplied synthetic file is corrected before resuming.
    writeFileSync(second, "CREATE TABLE subsequent (id TEXT PRIMARY KEY); INSERT INTO subsequent VALUES ('next');");
    const resumed = apply();
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.deepEqual(names(), ["0001_previous.sql", "0002_next.sql"]);
    assert.deepEqual(rows("SELECT * FROM saved"), [{ id: "draft", value: "original" }]);
    assert.deepEqual(rows("SELECT * FROM subsequent"), [{ id: "next" }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
