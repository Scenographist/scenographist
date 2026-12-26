import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { checkFiles, nextNumber, parseRegister, readRegister, type Register } from "./migration-register";

const entry = (number: number, pr = number) => ({
  number, pr, name: `${String(number).padStart(4, "0")}_x.sql`, summary: "s", workerFirst: "w", workerRollback: "r",
});
const register = (...allocations: object[]): Register => parseRegister({ version: 1, after: 37, allocations });
const old = ["0036_old.sql", "0037_old.sql"];

test("the migrations in this checkout fit the register", () => {
  assert.deepEqual(checkFiles(readRegister("."), readdirSync("migrations").filter(f => f.endsWith(".sql"))), []);
});

test("a number is given out once, in order, and under its own name", () => {
  assert.throws(() => register(entry(38), entry(38)), /twice/);
  assert.throws(() => register(entry(40), entry(39)), /order/);
  assert.throws(() => register(entry(37)), /twice/);
  assert.throws(() => register({ ...entry(38), name: "0039_x.sql" }), /its number/);
  assert.throws(() => register({ ...entry(38), workerRollback: " " }), /incomplete/);
});

test("a branch that takes a number it does not hold is told whose it is", () => {
  const r = register(entry(38, 791));
  assert.match(checkFiles(r, [...old, "0038_mine.sql"])[0], /belongs to 0038_x\.sql \(pull request 791\)/);
  assert.match(checkFiles(r, [...old, "0038_x.sql", "0039_new.sql"])[0], /no entry.*next free number is 0040/);
  assert.deepEqual(checkFiles(r, [...old, "0038_x.sql"]), []);
});

test("a later migration waits for the earlier ones, and gaps stay gaps", () => {
  const r = register(entry(38, 791), entry(40, 943));
  assert.match(checkFiles(r, [...old, "0040_x.sql"])[0], /0038_x\.sql \(pull request 791\) must merge first/);
  assert.deepEqual(checkFiles(r, [...old, "0038_x.sql", "0040_x.sql"]), []);
  assert.deepEqual(checkFiles(r, old), []);
  assert.equal(nextNumber(r, old), 41);
});
