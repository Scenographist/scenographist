/**
 * Upgrades from every earlier schema version, with a row in every table.
 *
 * SQLite in memory, not D1: it shows what the SQL does to existing rows. How
 * Wrangler applies and resumes files is in migration-resume.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

type Row = Record<string, any>;
// Node 22 has this module; the installed Node types do not describe it yet.
interface Database {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): Row[]; get(...values: unknown[]): Row | undefined; run(...values: unknown[]): unknown };
  close(): void;
}
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Database };
const files = readdirSync("migrations").filter(f => f.endsWith(".sql")).sort();
const sql = new Map(files.map(f => [f, readFileSync(`migrations/${f}`, "utf8")]));

/** Columns a later migration clears on purpose. Anything else must survive. */
const CLEARED: Record<string, { by: string; columns: string[] }> = {
  request_errors: { by: "0016", columns: ["job_id", "export_id"] },
};
/** Values that a trigger or a fixed list requires and the column does not say. */
const NEEDS: Record<string, Row> = {
  users: { google_id: "google-1" },
  admin_grants: { google_sub: "google-1", granted_by: null },
  request_rollups: { route: "/api/scenes", status_class: "2xx" },
  request_errors: { route: "/api/scenes", status: 500, job_id: "job", export_id: "export" },
  auth_events: { kind: "signin.success.password" },
  telemetry_control: { name: "TELEMETRY" },
  usage_events: { unit: "gpu-millisecond", outcome: "completed", reported_by: "worker", started_ms: 1, ended_ms: 2 },
  account_deletions: { stage: "deleted", finished_at: "2026-01-01T00:00:00.000Z" },
  sign_in_failures: { account_hash: "a".repeat(64) },
  plan_overrides: { plan: "studio", created_at: 1, expires_at: 2 },
};

const open = () => { const db = new DatabaseSync(":memory:"); db.exec("PRAGMA foreign_keys = ON"); return db; };
function apply(db: Database, file: string) {
  db.exec("BEGIN");
  try { db.exec(sql.get(file)!); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
}
/** A row that a migration adds on purpose to a table that may already hold some. */
const ADDED: Record<string, { by: string; column: string; value: string }[]> = {
  scheduled_runs: [
    { by: "0079_", column: "task", value: "sendAlerts" },
    { by: "0103_", column: "task", value: "sweepAccountDeletions" },
    { by: "0105_", column: "task", value: "pruneSignInFailures" },
  ],
};
const tables = (db: Database) => db.prepare(
  "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
const rows = (db: Database, table: string) => db.prepare(`SELECT * FROM "${table}"`).all();
const shape = (db: Database) => db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map(r => ({ ...r }));

/** One row in every empty table, parents first. Fails when a table needs a value listed in NEEDS. */
function seed(db: Database, tag: string) {
  let left = tables(db).filter(t => rows(db, t.name).length === 0);
  const why = new Map<string, string>();
  for (let moved = true; moved && left.length;) {
    const before = left.length;
    left = left.filter(({ name, sql: definition }) => {
      if (rows(db, name).length) return false; // A trigger on an earlier table filled it.
      const parents = db.prepare(`PRAGMA foreign_key_list("${name}")`).all();
      const row: Row = {};
      for (const c of db.prepare(`PRAGMA table_xinfo("${name}")`).all()) {
        const parent = parents.find(p => p.from === c.name && p.table !== name);
        const listed = new RegExp(`\\b${c.name}\\s+IN\\s*\\(\\s*'([^']*)'`, "i").exec(definition);
        if (c.hidden) continue;
        if (NEEDS[name] && c.name in NEEDS[name]) row[c.name] = NEEDS[name][c.name];
        // Two parents of the fleet tables share this column, so every row uses one value.
        else if (c.name === "environment") row[c.name] = "fixture";
        else if (parent) row[c.name] = rows(db, parent.table)[0]?.[parent.to ?? "id"] ?? null;
        else if ((c.dflt_value !== null && !c.pk) || (!c.notnull && !c.pk)) continue;
        else if (listed) row[c.name] = listed[1];
        else if (/INT|REAL/i.test(c.type)) row[c.name] = 1;
        else row[c.name] = new RegExp(`json_valid\\(${c.name}\\)`).test(definition) ? "{}" : `${tag}-${name}-${c.name}`;
      }
      const names = Object.keys(row);
      try {
        db.prepare(`INSERT INTO "${name}" (${names.map(n => `"${n}"`)}) VALUES (${names.map(() => "?")})`).run(...Object.values(row));
        return false;
      } catch (e) { why.set(name, (e as Error).message); return true; }
    });
    moved = left.length < before;
  }
  assert.deepEqual(left.map(t => `${t.name}: ${why.get(t.name)}`), [], "tables without a row");
}

const fresh = open();
for (const f of files) apply(fresh, f);

test("every earlier version upgrades to the same schema and keeps every row", () => {
  for (let from = 1; from <= files.length; from++) {
    const db = open();
    for (const f of files.slice(0, from)) apply(db, f);
    seed(db, `v${from}`);
    const saved = tables(db).map(t => ({ name: t.name as string, rows: rows(db, t.name) }));
    for (const f of files.slice(from)) apply(db, f);
    const at = `upgrading from ${files[from - 1]}`;
    assert.deepEqual(shape(db), shape(fresh), at);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [], at);
    assert.equal((db.prepare("PRAGMA integrity_check").get() as Row).integrity_check, "ok", at);
    for (const { name, rows: old } of saved) {
      const cleared = CLEARED[name] && files.slice(from).some(f => f.startsWith(CLEARED[name].by)) ? CLEARED[name].columns : [];
      const now = rows(db, name);
      const added = (ADDED[name] ?? []).filter(a => files.slice(from).some(f => f.startsWith(a.by)));
      assert.equal(now.length, old.length + added.length, `${at}: rows of ${name}`);
      assert.deepEqual(now.slice(old.length).map((row, i) => row[added[i].column]), added.map(a => a.value), `${at}: added to ${name}`);
      old.forEach((row, i) => {
        for (const [column, value] of Object.entries(row))
          assert.deepEqual(now[i][column], cleared.includes(column) ? null : value, `${at}: ${name}.${column}`);
      });
    }
    db.close();
  }
});

test("a migration that stops part way leaves the previous version, and then applies", () => {
  for (const [i, file] of files.entries()) {
    const db = open();
    for (const f of files.slice(0, i)) apply(db, f);
    if (i) seed(db, "before");
    const schema = shape(db), saved = tables(db).map(t => rows(db, t.name));
    db.exec("BEGIN");
    assert.throws(() => db.exec(`${sql.get(file)}\n;SELECT * FROM connection_lost;`), /connection_lost/, file);
    db.exec("ROLLBACK");
    assert.deepEqual(shape(db), schema, file);
    assert.deepEqual(tables(db).map(t => rows(db, t.name)), saved, file);
    apply(db, file);
    db.close();
  }
});

test("an hourly job that a later version adds is watched from then, so it is not late before its first run", () => {
  const list = /SCHEDULED_TASKS = \[([^\]]+)\]/.exec(readFileSync("worker/services/schedule.ts", "utf8"))![1];
  const jobs = [...list.matchAll(/"(\w+)"/g)].map(m => m[1]);
  // These came with the watch itself, and count from its start.
  const first = ["sweepDeleted", "pruneTelemetry", "recoverExports", "sweepJobCredits", "sweepCredits", "sweepQuarantine", "sweepRevocations"];
  assert.deepEqual(jobs.slice(0, first.length), first);
  const start = new Map(rows(fresh, "scheduled_runs").map(r => [r.task, Date.parse(r.watched_since)]));
  for (const job of jobs.slice(first.length)) assert.ok(Date.now() - start.get(job)! < 60_000, `${job} has no start in a migration`);
});
