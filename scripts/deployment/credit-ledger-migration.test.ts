/// <reference path="../intelligence/node-sqlite.d.ts" />
/** Migration 0073 on a database that already has wallets, reservations and charges (#1195). Synthetic rows. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const files = readdirSync("migrations").filter((name) => name.endsWith(".sql")).sort();
const sql = (name: string) => readFileSync(`migrations/${name}`, "utf8");

/** The credit queries of the Worker before this migration, word for word. */
const PREVIOUS = {
  balance: `
    SELECT funded_microcredits - COALESCE(SUM(COALESCE(settled_microcredits, cap_microcredits)), 0) AS available,
           COALESCE(SUM(CASE WHEN settlement_event_id IS NULL THEN cap_microcredits ELSE 0 END), 0) AS reserved,
           COALESCE(SUM(settled_microcredits), 0) AS spent
    FROM workspace_credit_wallets
    LEFT JOIN workspace_credit_reservations USING (user_id)
    WHERE user_id = ?
    GROUP BY user_id`,
  reserve: `
      INSERT INTO workspace_credit_reservations
        (user_id, job_id, quote_id, quote_version, cap_microcredits)
      SELECT w.user_id, ?, ?, ?, ?
      FROM workspace_credit_wallets w
      WHERE w.user_id = ? AND w.funded_microcredits - COALESCE((
        SELECT SUM(COALESCE(r.settled_microcredits, r.cap_microcredits))
        FROM workspace_credit_reservations r WHERE r.user_id = w.user_id
      ), 0) >= ?
      ON CONFLICT(user_id, job_id) DO NOTHING`,
  settle: `
      UPDATE workspace_credit_reservations
      SET settlement_event_id = ?, settled_microcredits = ?
      WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL AND cap_microcredits >= ?
        AND NOT EXISTS (
          SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND settlement_event_id = ?
        )`,
};

test("the credit ledger migration keeps every balance, hold and charge", () => {
  const db = new DatabaseSync(":memory:");
  const at = files.findIndex((name) => name.startsWith("0073_"));
  for (const name of files.slice(0, at)) db.exec(sql(name));
  const run = (text: string) => db.exec(text);
  run(`INSERT INTO users (id, email) VALUES ('funded', 'a@example.test'), ('empty', 'b@example.test'), ('none', 'c@example.test');
    INSERT INTO workspace_credit_wallets VALUES ('funded', 100), ('empty', 0);
    INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, settlement_event_id, settled_microcredits, created_at, incurred_microcredits) VALUES
      ('funded', 'charged', 'q', 'v', 30, 'e1', 20, 5, 30), ('funded', 'released', 'q', 'v', 30, 'e2', 0, NULL, 0), ('funded', 'open', 'q', 'v', 25, NULL, NULL, 7, 0)`);
  const reservations = () => db.prepare("SELECT * FROM workspace_credit_reservations ORDER BY job_id").all()
    .map((row) => Object.fromEntries(Object.entries(row as object).sort()));
  const before = reservations();
  db.exec("BEGIN"); db.exec(sql(files[at])); db.exec("COMMIT");

  assert.deepEqual(reservations(), before);
  const plain = (text: string) => db.prepare(text).all().map((row) => ({ ...(row as object) }));
  assert.deepEqual(plain("SELECT * FROM workspace_credit_wallets ORDER BY user_id"), [
    { user_id: "empty", funded_microcredits: 0, spent_microcredits: 0, debt_microcredits: 0 },
    { user_id: "funded", funded_microcredits: 100, spent_microcredits: 20, debt_microcredits: 0 },
  ]);
  assert.deepEqual(plain("SELECT kind, microcredits, job_id FROM credit_ledger ORDER BY seq"), [
    { kind: "opening", microcredits: 100, job_id: null },
    { kind: "settlement", microcredits: -20, job_id: "charged" },
    { kind: "release", microcredits: 0, job_id: "released" },
  ]);
  assert.deepEqual(plain("SELECT id, remaining_microcredits FROM credit_lots"), [{ id: "opening:funded", remaining_microcredits: 80 }]);
  // The hold that was open is settled by the new rules.
  run("UPDATE workspace_credit_reservations SET settlement_event_id = 'e3', settled_microcredits = 25 WHERE job_id = 'open'");
  assert.deepEqual(plain("SELECT remaining_microcredits AS n FROM credit_lots"), [{ n: 55 }]);
  // The release before this one, in its own words: balance, reserve, repeat, settle.
  const balance = (user: string) => ({ ...(db.prepare(PREVIOUS.balance).all(user)[0] as object) });
  assert.deepEqual(balance("funded"), { available: 55, reserved: 0, spent: 45 });
  assert.deepEqual(balance("empty"), { available: 0, reserved: 0, spent: 0 });
  const reserve = (job: string, cap: number) => db.prepare(`${PREVIOUS.reserve} RETURNING job_id`).all(job, "q", "v", cap, "funded", cap).length;
  assert.deepEqual([reserve("later", 30), reserve("later", 30), reserve("too much", 26)], [1, 0, 0]);
  assert.deepEqual(balance("funded"), { available: 25, reserved: 30, spent: 45 });
  db.prepare(PREVIOUS.settle).all("e4", 10, "funded", "later", 10, "funded", "e4");
  assert.deepEqual(balance("funded"), { available: 45, reserved: 0, spent: 55 });
  assert.deepEqual(plain("SELECT remaining_microcredits AS n FROM credit_lots"), [{ n: 45 }]);
  assert.deepEqual(plain("PRAGMA foreign_key_check"), []);
});

test("a wallet with less than was charged stops the migration and changes nothing", () => {
  // The query docs/migration-register.md gives to run first.
  const check = /```sql\n([\s\S]*?)```/.exec(readFileSync("docs/migration-register.md", "utf8"))![1];
  const at = files.findIndex((name) => name.startsWith("0073_"));
  for (const [funded, stops] of [[19, true], [0, true], [20, false]] as const) {
    const db = new DatabaseSync(":memory:");
    for (const name of files.slice(0, at)) db.exec(sql(name));
    db.exec(`INSERT INTO users (id, email) VALUES ('u', 'a@example.test'); INSERT INTO workspace_credit_wallets VALUES ('u', ${funded});
      INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, settlement_event_id, settled_microcredits) VALUES ('u', 'j', 'q', 'v', 30, 'e', 20)`);
    const schema = () => db.prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all();
    const before = schema();
    assert.equal(db.prepare(check).all().length, stops ? 1 : 0);
    const apply = () => { db.exec("BEGIN"); try { db.exec(sql(files[at])); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; } };
    if (!stops) { apply(); continue; }
    assert.throws(apply, /constraint failed/i);
    assert.deepEqual(schema(), before);
    assert.deepEqual(db.prepare("SELECT funded_microcredits AS n FROM workspace_credit_wallets").all().map((row) => ({ ...(row as object) })), [{ n: funded }]);
  }
});
