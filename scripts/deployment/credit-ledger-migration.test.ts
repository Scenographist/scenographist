/// <reference path="../intelligence/node-sqlite.d.ts" />
/** Migration 0049 on a database that already has wallets, reservations and charges (#1195). Synthetic rows. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const files = readdirSync("migrations").filter((name) => name.endsWith(".sql")).sort();
const sql = (name: string) => readFileSync(`migrations/${name}`, "utf8");

test("the credit ledger migration keeps every balance, hold and charge", () => {
  const db = new DatabaseSync(":memory:");
  const at = files.findIndex((name) => name.startsWith("0049_"));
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
    { user_id: "empty", funded_microcredits: 0, settled_microcredits: 0, debt_microcredits: 0 },
    { user_id: "funded", funded_microcredits: 100, settled_microcredits: 20, debt_microcredits: 0 },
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
  // The release before this one still computes the same balance from the same columns.
  assert.deepEqual(plain(`SELECT w.funded_microcredits - SUM(COALESCE(r.settled_microcredits, r.cap_microcredits)) AS n
    FROM workspace_credit_wallets w JOIN workspace_credit_reservations r USING (user_id)`), [{ n: 55 }]);
  assert.deepEqual(plain("PRAGMA foreign_key_check"), []);
});
