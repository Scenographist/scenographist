/**
 * Comparing a database with the recorded migrations, and migrating it, on local D1 (#1320).
 * The bookmark is a stand-in: Time Travel exists only on Cloudflare.
 */
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after } from "node:test";
import { compareApplied, readApplied, type AppliedState } from "./applied";
import { verifyApplied } from "./cli";
import { localEnvironment } from "./local";
import { backupFolder, migrate, MigrateError, type MigrateOptions } from "./migrate";
import { breaksPrevious, databaseAfter, migrationsIn, plainSql, SCHEMA_QUERY, type SchemaRow } from "./schema";
import { readRegister } from "./migration-register";
import { wranglerIn, type Wrangler } from "./wrangler";

const root = resolve(import.meta.dirname, "../.."), files = migrationsIn(root), names = files.map(f => f.name);
const made: string[] = [];
const folder = (mode = 0o700) => { const d = mkdtempSync(join(tmpdir(), "scenographist-applied-")); chmodSync(d, mode); made.push(d); return d; };
after(() => made.forEach(d => rmSync(d, { recursive: true, force: true })));

/** The state of a database that applied these files, without starting D1. */
const stateAfter = (applied: string[], extra = ""): AppliedState => {
  const db = databaseAfter(files.filter(f => applied.includes(f.name)));
  db.exec(extra);
  const schema = db.prepare(SCHEMA_QUERY).all() as SchemaRow[];
  db.close();
  return { names: applied, schema };
};
const codes = (state: AppliedState) => compareApplied(files, state).findings.map(f => f.code);

test("a database fits when its names and schema are those of the recorded files", () => {
  assert.deepEqual(codes(stateAfter(names)), []);
  const behind = compareApplied(files, stateAfter(names.slice(0, -2)));
  assert.deepEqual([behind.findings, behind.pending], [[], names.slice(-2)]);
  const empty = compareApplied(files, { names: null, schema: [] });
  assert.deepEqual([empty.findings, empty.pending, empty.applied], [[], names, 0]);
});

test("layout is ignored, and quoted text is not", () => {
  const same = "CREATE TABLE t (a TEXT DEFAULT 'p, q', CHECK (a IN ('x','y')))";
  assert.equal(plainSql(same), plainSql("CREATE TABLE t(\n  a TEXT DEFAULT 'p, q', -- it's a note\n  CHECK ( a IN ( 'x' , 'y' ) ) /* \"done\" */\n)"));
  for (const [from, to] of [["'p, q'", "'p,q'"], ["'p, q'", "'p,  q'"], ["'x'", "'x '"], ["'y'", "'y -- z'"]])
    assert.notEqual(plainSql(same), plainSql(same.replace(from, to)), to);
  assert.notEqual(plainSql("SELECT [a  b], [a--b]"), plainSql("SELECT [a b], [a--b]"));
});

test("each way of not fitting has its own finding", () => {
  assert.deepEqual(codes({ ...stateAfter(names), names: null }), ["APPLIED_UNLISTED"]);
  assert.deepEqual(codes(stateAfter([...names, "9999_other.sql"])), ["APPLIED_UNKNOWN"]);
  assert.deepEqual(codes(stateAfter([...names, names[0]])), ["APPLIED_TWICE"]);
  const gap = names.at(-3)!;
  assert.deepEqual(codes({ ...stateAfter(names), names: names.filter(n => n !== gap) }), ["APPLIED_ORDER"]);
  // The names fit, but a file was edited after it was applied, or someone changed the schema by hand.
  const edited = compareApplied(files, stateAfter(names, "ALTER TABLE users ADD COLUMN by_hand TEXT"));
  assert.deepEqual(edited.findings.map(f => f.code), ["APPLIED_SCHEMA"]);
  assert.match(edited.findings[0].message, /table users/);
  assert.deepEqual(codes(stateAfter(names, "CREATE TABLE stray (id TEXT)")), ["APPLIED_SCHEMA"]);
  // A name from the database is not printed when it could carry anything else.
  const odd = compareApplied(files, stateAfter([...names, "x\n\u001b[31mSECRET"])).findings[0].message;
  assert(!odd.includes("SECRET"));
});

test("the preflight blocks on a database that does not fit, and warns when it is behind", async () => {
  const answer = (state: AppliedState): Wrangler => async args => {
    const sql = args.at(-1)!;
    const results = sql === SCHEMA_QUERY ? state.schema : sql.startsWith("SELECT COUNT") ? [{ n: state.names ? 1 : 0 }] : state.names!.map(name => ({ name }));
    return { code: 0, stdout: JSON.stringify([{ results }]) };
  };
  const run = (wrangler: Wrangler) => verifyApplied({ target: "preview", ok: true, remote: "verified", findings: [] }, root, ["--remote"], wrangler);
  const fits = await run(answer(stateAfter(names)));
  assert.deepEqual([fits.ok, fits.remote, fits.findings], [true, "verified", []]);
  const behind = await run(answer(stateAfter(names.slice(0, -1))));
  assert.deepEqual([behind.ok, behind.findings.map(f => [f.code, f.level]), behind.applied?.pending], [true, [["APPLIED_PENDING", "warning"]], [names.at(-1)]]);
  const wrong = await run(answer(stateAfter([...names, "9999_other.sql"])));
  assert.deepEqual([wrong.ok, wrong.remote, wrong.findings[0].code], [false, "incomplete", "APPLIED_UNKNOWN"]);
  for (const broken of [async () => ({ code: 1, stdout: "PRIVATE" }), async () => ({ code: 0, stdout: "PRIVATE" })]) {
    const unread = await run(broken);
    assert.deepEqual([unread.ok, unread.findings[0].code], [false, "APPLIED_READ"]);
    assert(!JSON.stringify(unread).includes("PRIVATE"));
  }
});

/** A local D1 that has applied all but the last `behind` migrations and holds one user. */
async function database(behind: number) {
  const home = folder(), config = join(home, "wrangler.toml"), where = ["--local", "--config", config];
  writeFileSync(config, `name = "applied-fixture"
compatibility_date = "2024-12-01"
[[d1_databases]]
binding = "DB"
database_name = "applied-fixture"
database_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
`);
  mkdirSync(join(home, "migrations"));
  for (const f of names.slice(0, names.length - behind)) cpSync(join(root, "migrations", f), join(home, "migrations", f));
  const real = wranglerIn(root, home, { ...localEnvironment(process.env), CI: "1", WRANGLER_LOG_PATH: join(home, "logs") });
  const sql = async (command: string) => {
    const r = await real(["d1", "execute", "DB", ...where, "--json", "--command", command]);
    assert.equal(r.code, 0, command);
    return JSON.parse(r.stdout)[0].results;
  };
  assert.equal((await real(["d1", "migrations", "apply", "DB", ...where])).code, 0);
  await sql("INSERT INTO users (id, email, google_id) VALUES ('u1', 'person@example.test', 'g1')");
  cpSync(join(root, "migrations"), join(home, "migrations"), { recursive: true });
  // The commands name a remote environment, as an operator's do. Only the stand-in turns that into the local one.
  const remote = ["--config", config, "--env", "preview", "--remote"], seen: string[][] = [];
  const ran: string[] = [];
  let bookmark = JSON.stringify({ bookmark: "00000001-00000002-00000003-0123456789abcdef0123456789abcdef" });
  const wrangler: Wrangler = args => {
    ran.push(args.slice(0, args[1] === "migrations" ? 3 : 2).join(" "));
    seen.push(args);
    return args[1] === "time-travel" ? Promise.resolve({ code: 0, stdout: bookmark })
      : real(args.filter((a, i) => a !== "--env" && args[i - 1] !== "--env").map(a => a === "--remote" ? "--local" : a));
  };
  const backupDir = folder();
  const options: MigrateOptions = { root, target: "preview", databaseId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", backupDir, where: remote, wrangler };
  return { options, ran, seen, sql, backupDir, where, real, setBookmark: (v: string) => { bookmark = v; } };
}
const refusal = (code: string) => (e: unknown) => e instanceof MigrateError && e.code === code;

test("local D1 fits the recorded history, and a migration leaves an export and a restore point first", { timeout: 600_000 }, async () => {
  const db = await database(2);
  const before = compareApplied(files, await readApplied(db.real, db.where));
  assert.deepEqual([before.findings, before.pending], [[], names.slice(-2)]);

  // No bookmark, or a malformed one: nothing is applied.
  for (const bad of ["{}", "not json", JSON.stringify({ bookmark: "latest" })]) {
    db.setBookmark(bad);
    await assert.rejects(migrate(db.options), refusal("BOOKMARK"));
  }
  assert(!db.ran.includes("d1 migrations apply"));
  assert.deepEqual(compareApplied(files, await readApplied(db.real, db.where)).pending, names.slice(-2));
  for (const f of readdirSync(db.backupDir)) rmSync(join(db.backupDir, f));

  db.setBookmark(JSON.stringify({ bookmark: "00000001-00000002-00000003-0123456789abcdef0123456789abcdef" }));
  db.ran.length = 0;
  const done = await migrate(db.options);
  assert.deepEqual(done?.applied, names.slice(-2));
  const order = db.ran.filter(c => c !== "d1 execute");
  assert.deepEqual(order, ["d1 export", "d1 time-travel", "d1 migrations apply"]);
  // Every command goes to the chosen environment, and all but the bookmark, which is always remote, say so.
  for (const args of db.seen) {
    assert.equal(args[args.indexOf("--env") + 1], "preview", args.join(" "));
    assert.equal(args.includes("--remote"), args[1] !== "time-travel", args.join(" "));
  }
  const after = compareApplied(files, await readApplied(db.real, db.where));
  assert.deepEqual([after.findings, after.pending], [[], []]);
  assert.deepEqual(await db.sql("SELECT id, email FROM users"), [{ id: "u1", email: "person@example.test" }]);

  // The record and the export are private, and no copy of the data is left behind.
  const left = readdirSync(db.backupDir).sort();
  assert.deepEqual(left.map(f => f.split(".").at(-1)), ["json", "sql"]);
  for (const f of left) assert.equal(statSync(join(db.backupDir, f)).mode & 0o077, 0, f);
  const record = JSON.parse(readFileSync(done!.record, "utf8"));
  assert.deepEqual([record.pending, record.applied, record.bookmark], [names.slice(-2), names.length - 2, done!.bookmark]);
  assert.match(readFileSync(record.export, "utf8"), /person@example\.test/);

  assert.equal(await migrate(db.options), null, "nothing left to apply");
});

test("a failed export, a failed dry run or a database that moved stops before anything is applied", { timeout: 600_000 }, async () => {
  const db = await database(1), wrangler = db.options.wrangler;
  const attempt = (change: Wrangler) => migrate({ ...db.options, wrangler: change });
  await assert.rejects(attempt(async args => args[1] === "export" ? { code: 0, stdout: "" } : wrangler(args)), e => refusal("BACKUP_EXPORT")(e) && (e as MigrateError).kept.length === 1);
  // An export that cannot be restored is no way back.
  await assert.rejects(attempt(async args => {
    if (args[1] !== "export") return wrangler(args);
    writeFileSync(args.at(-1)!, "CREATE TABLE half (");
    return { code: 0, stdout: "" };
  }), refusal("DRY_RUN"));
  // A migration from another checkout that changes only data: same schema, same files pending.
  let failed: unknown;
  await assert.rejects(attempt(async args => {
    if (args[1] === "time-travel") await db.sql("INSERT INTO d1_migrations (name) VALUES ('0099_from_another_checkout.sql')");
    return wrangler(args);
  }), e => { failed = e; return refusal("APPLIED_MOVED")(e); });
  // The refusal names what is left behind, and both files are there.
  assert.equal((failed as MigrateError).kept.length, 2);
  for (const file of (failed as MigrateError).kept) assert(existsSync(file) && (failed as Error).message.includes(file));
  await db.sql("DELETE FROM d1_migrations WHERE name = '0099_from_another_checkout.sql'");
  // Someone else migrates between the first look and the bookmark.
  await assert.rejects(attempt(async args => {
    if (args[1] === "time-travel") assert.equal((await db.real(["d1", "migrations", "apply", "DB", ...db.where])).code, 0);
    return wrangler(args);
  }), refusal("APPLIED_MOVED"));
  assert(!db.ran.includes("d1 migrations apply"));
  assert(!readdirSync(db.backupDir).some(f => f.startsWith("dry-run-")));
});

test("the export goes only to a private folder outside the repository", () => {
  const good = folder();
  assert.equal(existsSync(backupFolder(root, good)), true);
  for (const bad of [undefined, "backups", join(good, "missing"), root, join(root, "deployment"), folder(0o755)])
    assert.throws(() => backupFolder(root, bad), refusal("BACKUP_DIR"), String(bad));
});

// ---- The previous Worker keeps working ----
const SAMPLE = `CREATE TABLE places (id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT, size INTEGER DEFAULT 1, CHECK (size > 0));
CREATE TABLE visits (id TEXT PRIMARY KEY, place_id TEXT, day TEXT, owner TEXT REFERENCES places(id) ON DELETE CASCADE);
CREATE UNIQUE INDEX visits_day ON visits (place_id, day);
CREATE UNIQUE INDEX visits_lower ON visits (lower(day));
CREATE VIEW names AS SELECT id, name FROM places;
CREATE TRIGGER keep_visits BEFORE DELETE ON visits BEGIN SELECT RAISE(ABORT, 'kept'); END;`;
const breaks = (sql: string) => {
  const before = databaseAfter([{ name: "a", sql: SAMPLE }]), then = databaseAfter([{ name: "a", sql: SAMPLE }, { name: "b", sql }]);
  try { return breaksPrevious(before, then); } finally { before.close(); then.close(); }
};
const rebuilt = (columns: string) => `DROP VIEW names; CREATE TABLE next (${columns}); DROP TABLE places; ALTER TABLE next RENAME TO places;
  CREATE VIEW names AS SELECT id, name FROM places;`;

test("adding is compatible with the previous Worker", () => {
  assert.deepEqual(breaks(`ALTER TABLE places ADD COLUMN floor INTEGER NOT NULL DEFAULT 0 CHECK (floor >= 0);
    CREATE TABLE doors (id TEXT PRIMARY KEY, place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE);
    CREATE INDEX places_name ON places (name);
    ALTER TABLE places ADD COLUMN code TEXT CHECK (code IN ('by-name', 'other'));
    CREATE UNIQUE INDEX places_code ON places (name, code);
    CREATE UNIQUE INDEX doors_place ON doors (place_id);`), []);
});

test("each change that breaks the previous Worker is named", () => {
  const cases: [string, RegExp][] = [
    ["DROP TABLE visits", /^table visits is gone$/],
    ["ALTER TABLE places DROP COLUMN note", /^places\.note is gone$/],
    ["ALTER TABLE places RENAME COLUMN name TO title", /^places\.name is gone$/],
    ["CREATE UNIQUE INDEX one_name ON places (name)", /^places refuses repeated values of name$/],
    ["CREATE TRIGGER no_edit BEFORE UPDATE ON places BEGIN SELECT RAISE(ABORT, 'no'); END", /^places has a new or changed trigger, no_edit$/],
    [rebuilt("id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL, size INTEGER DEFAULT 1, CHECK (size > 0)"), /^places\.note no longer accepts an empty value$/],
    [rebuilt("id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT, size TEXT DEFAULT 1, CHECK (size > 0)"), /^places\.size changes type from INTEGER to TEXT$/],
    [rebuilt("id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT, size INTEGER, CHECK (size > 0)"), /^places\.size loses its default$/],
    [rebuilt("id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT, size INTEGER DEFAULT 1, owner TEXT NOT NULL, CHECK (size > 0)"), /^places\.owner is required/],
    [rebuilt("id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT, size INTEGER DEFAULT 1, CHECK (size > 5)"), /^places checks more than before: size > 5$/],
    [rebuilt("id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT REFERENCES visits(id), size INTEGER DEFAULT 1, CHECK (size > 0)"), /^places\.note has a new or changed reference$/],
    ["DROP INDEX visits_day", /^visits no longer has its unique rule on place_id, day$/],
    ["DROP INDEX visits_day; CREATE UNIQUE INDEX visits_day ON visits (place_id COLLATE NOCASE, day)", /^visits refuses repeated values of place_id, day$/],
    ["CREATE UNIQUE INDEX visits_upper ON visits (upper(place_id))", /^visits refuses repeated values of \(expression\)$/],
    ["DROP VIEW names; CREATE VIEW names AS SELECT id FROM places", /^view names changes$/],
    ["DROP TRIGGER keep_visits", /^visits loses its trigger keep_visits$/],
    ["CREATE TABLE doors (id TEXT PRIMARY KEY, place_id TEXT REFERENCES places(id))", /^doors\.place_id can stop the previous Worker deleting from places$/],
    ["CREATE TABLE doors (id TEXT PRIMARY KEY, place_id TEXT NOT NULL REFERENCES Places(id) ON DELETE SET NULL)", /^doors\.place_id can stop the previous Worker deleting from places$/],
    ["ALTER TABLE visits ADD COLUMN code TEXT NOT NULL DEFAULT 'x'; CREATE UNIQUE INDEX visits_code ON visits (code)", /^visits refuses repeated values of code$/],
    ["CREATE TABLE next (id TEXT PRIMARY KEY, place_id TEXT, day TEXT, owner TEXT); DROP TABLE visits; ALTER TABLE next RENAME TO visits", /^visits\.owner loses its reference$/],
    ["ALTER TABLE visits ADD COLUMN door TEXT REFERENCES places(id) ON DELETE RESTRICT", /^visits\.door can stop the previous Worker deleting from places$/],
    [rebuilt("id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT GENERATED ALWAYS AS (name), size INTEGER DEFAULT 1, CHECK (size > 0)"), /^places\.note becomes computed/],
  ];
  for (const [sql, expected] of cases) {
    const found = breaks(sql);
    assert(found.some(p => expected.test(p)), `${sql}\n${JSON.stringify(found)}`);
  }
});

test("every migration given out by the register keeps the previous Worker working, or says how it does not", () => {
  const register = readRegister(root);
  for (const a of register.allocations) {
    const at = files.findIndex(f => f.name === a.name);
    if (at < 0) continue; // Planned, in another branch.
    const before = databaseAfter(files.slice(0, at)), then = databaseAfter(files.slice(0, at + 1));
    const found = breaksPrevious(before, then);
    before.close(); then.close();
    assert.deepEqual(found, a.breaksPrevious ?? [], `${a.name}: keep the previous Worker working (docs/migration-register.md), or list this under breaksPrevious`);
  }
});
