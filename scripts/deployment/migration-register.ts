/**
 * Which pull request holds which D1 migration number, before it merges.
 *
 * deployment/migration-history.json records what `main` has. Two open branches
 * can still pick the same next number, and the second then fails after the
 * first merges. deployment/migration-register.json hands the numbers out, so
 * the clash is an edit conflict in one small file instead.
 *
 *   npm run migrations:plan                       what is merged, planned and free
 *   npm run migrations:plan -- origin/a origin/b  check branches against it too
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MIGRATIONS_DIR, migrationNumber } from "./history";

export const REGISTER_PATH = "deployment/migration-register.json";
export interface Allocation {
  number: number;
  name: string;
  pr: number;
  summary: string;
  /** What fails when the Worker that needs this is deployed before it is applied. */
  workerFirst: string;
  /** Whether the Worker before it still works on the new schema. */
  workerRollback: string;
  /** Accepted breaks of the compatibility rule, exactly as applied.test.ts names them. */
  breaksPrevious?: string[];
}
/** Migrations up to `after` predate the register and need no entry. */
export interface Register { version: 1; after: number; allocations: Allocation[] }

const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

export function parseRegister(value: any): Register {
  if (value?.version !== 1 || !Number.isInteger(value.after) || !Array.isArray(value.allocations))
    throw new Error("The migration register is malformed.");
  let last = value.after;
  for (const a of value.allocations) {
    if (!Number.isInteger(a?.number) || !Number.isInteger(a.pr) || ![a.name, a.summary, a.workerFirst, a.workerRollback].every(text))
      throw new Error(`Register entry ${a?.name ?? "?"} is incomplete.`);
    if (a.breaksPrevious !== undefined && !(Array.isArray(a.breaksPrevious) && a.breaksPrevious.length && a.breaksPrevious.every(text)))
      throw new Error(`Register entry ${a.name} has an empty breaksPrevious. Leave it out instead.`);
    if (migrationNumber(a.name) !== a.number || !a.name.startsWith(`${String(a.number).padStart(4, "0")}_`))
      throw new Error(`Register entry ${a.name} does not carry its number ${a.number}.`);
    if (a.number <= last) throw new Error(`Number ${a.number} is given out twice or out of order.`);
    last = a.number;
  }
  return value;
}

export const nextNumber = (register: Register, files: string[]) =>
  Math.max(register.after, ...register.allocations.map(a => a.number), ...files.map(f => migrationNumber(f) ?? 0)) + 1;

/** Problems with a set of migration files, in plain words. Empty when it fits the register. */
export function checkFiles(register: Register, files: string[]): string[] {
  const problems: string[] = [], present = new Set(files);
  const next = String(nextNumber(register, files)).padStart(4, "0");
  for (const file of files) {
    const number = migrationNumber(file);
    if (number === undefined || number <= register.after) continue;
    const held = register.allocations.find(a => a.number === number);
    if (!held) problems.push(`${file} has no entry in ${REGISTER_PATH}. Add one; the next free number is ${next}.`);
    else if (held.name !== file) problems.push(`${file} uses number ${number}, which belongs to ${held.name} (pull request ${held.pr}).`);
  }
  const newest = Math.max(0, ...register.allocations.filter(a => present.has(a.name)).map(a => a.number));
  for (const a of register.allocations)
    if (a.number < newest && !present.has(a.name))
      problems.push(`${a.name} (pull request ${a.pr}) must merge first, or take a new number: a later one is already here.`);
  return problems;
}

const local = (root: string) => readdirSync(join(root, MIGRATIONS_DIR)).filter(f => f.endsWith(".sql")).sort();
export const readRegister = (root: string) => parseRegister(JSON.parse(readFileSync(join(root, REGISTER_PATH), "utf8")));

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.cwd(), register = readRegister(root), files = local(root), refs = process.argv.slice(2);
  for (const a of register.allocations)
    console.log(`${String(a.number).padStart(4, "0")}  ${files.includes(a.name) ? "here   " : "planned"}  pull request ${a.pr}  ${a.name}`);
  console.log(`Next free number: ${String(nextNumber(register, files)).padStart(4, "0")}`);
  let bad = false;
  const report = (where: string, problems: string[]) => {
    bad ||= problems.length > 0;
    console.log(`${where}: ${problems.length ? "" : "fits the register"}`);
    for (const p of problems) console.log(`  - ${p}`);
  };
  report("This checkout", checkFiles(register, files));
  for (const ref of refs) {
    if (ref.startsWith("-")) throw new Error("Expected branch or commit names.");
    const names = execFileSync("git", ["ls-tree", "--name-only", ref, `${MIGRATIONS_DIR}/`], { encoding: "utf8" })
      .split("\n").filter(f => f.endsWith(".sql")).map(f => f.slice(MIGRATIONS_DIR.length + 1));
    report(ref, checkFiles(register, names));
  }
  process.exitCode = bad ? 1 : 0;
}
