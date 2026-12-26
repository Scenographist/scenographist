// Rehearsal of a withdrawal and a restore (#579) with twelve made-up studios. No participant exists.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { summarizeRevisionPilot } from "../../shared/acceptance/revision-pilot";
import { leftovers, main, readWithdrawals, restore, withdraw } from "./pilot-records";

const NOW = new Date("2026-12-26T12:00:00Z");
const effort = (activeSeconds: number) => ({ activeSeconds, waitingSeconds: 1, reviewSeconds: 1, repairSeconds: 1, supportSeconds: 1, corrections: 0, misunderstoodSuggestions: 0, inaccessibleSteps: 0 });
const task = (seconds: number) => ({ state: "complete", effort: effort(seconds), costMinor: 31_337, grade: { reviewer: "grader", a: "a".repeat(64), b: "b".repeat(64), receiver: "parser", accepted: true, hardViolations: 0 } });

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "pilot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const live = join(dir, "live"), backup = join(dir, "backup"), list = join(dir, "withdrawals.json");
  const assignments = Array.from({ length: 12 }, (_, i) => ({
    studio: `s${i}`, author: `a${i}`, assignment: `p${i}`, industry: ["game", "film", "stage", "architecture"][Math.floor(i / 3)], order: "usual-first", assignedAt: "2026-12-01T10:00:00Z", usualBrief: "X",
    usual: task(100), scenographist: task(60), purchase: "settled", firstProject: `first${i}`, secondProject: { id: `second${i}`, createdAt: "2026-12-05T10:00:00Z" },
  }));
  mkdirSync(join(live, "files"), { recursive: true });
  for (const { studio } of assignments) { mkdirSync(join(live, "files", studio)); writeFileSync(join(live, "files", studio, "b.glb"), `work of ${studio}`); }
  writeFileSync(join(live, "ledger.json"), JSON.stringify({ version: 1, kind: "synthetic", currency: "CAD", assignments }));
  cpSync(live, backup, { recursive: true });
  writeFileSync(join(backup, "backup.json"), JSON.stringify({ version: 1, takenAt: "2026-12-20T12:00:00.000Z", deleteBy: "2100-01-01T00:00:00.000Z" }));
  const ledger = (folder = live) => JSON.parse(readFileSync(join(folder, "ledger.json"), "utf8"));
  return { dir, live, backup, list, ledger };
}

test("a withdrawal removes the measures and files, and keeps only that one assignment was withdrawn", async (t) => {
  const f = fixture(t);
  const head = await withdraw(f.live, f.list, "none", "s3", NOW);
  const gone = { state: "withdrawn", effort: null, grade: null, costMinor: null };
  const row = f.ledger().assignments[3];
  assert.deepEqual([row.usual, row.scenographist, row.purchase, row.firstProject, row.secondProject], [gone, gone, "none", null, null]);
  assert.equal(existsSync(join(f.live, "files/s3")), false);
  assert.equal(readFileSync(join(f.live, "files/s4/b.glb"), "utf8"), "work of s4", "nobody else is touched");
  assert.equal(f.ledger().assignments.length, 12, "the row is not replaced");
  const summary = summarizeRevisionPilot(f.ledger(), NOW);
  assert.deepEqual([summary.assigned, summary.completePairs, summary.settledUnrefunded, summary.secondProjects], [12, 11, 11, 11]);
  assert.deepEqual(leftovers(f.live, await readWithdrawals(f.list, head)), []);
  assert.equal(await withdraw(f.live, f.list, head, "s3", NOW), head, "again changes nothing");
});

test("restoring a backup from before the withdrawal does not bring the studio back", async (t) => {
  const f = fixture(t);
  const one = await withdraw(f.live, f.list, "none", "s3", NOW);
  const old = readFileSync(f.list);
  const two = await withdraw(f.live, f.list, one, "s7", NOW);
  assert.equal(f.ledger(f.backup).assignments[3].usual.state, "complete", "the backup itself still has them");
  const back = join(f.dir, "back");
  await restore(f.backup, back, f.list, two, NOW);
  for (const [i, studio] of [[3, "s3"], [7, "s7"]] as const) {
    assert.equal(f.ledger(back).assignments[i].usual.effort, null);
    assert.equal(existsSync(join(back, "files", studio)), false);
  }
  assert.equal(readFileSync(join(back, "files/s4/b.glb"), "utf8"), "work of s4");
  assert.deepEqual(f.ledger(back), f.ledger(), "the same as the live records");
  await assert.rejects(restore(f.backup, back, f.list, two, NOW), /already exists/);

  // An older or missing list would forget s7.
  const elsewhere = join(f.dir, "elsewhere");
  writeFileSync(f.list, old);
  await assert.rejects(restore(f.backup, elsewhere, f.list, two, NOW), /not the newest list/);
  rmSync(f.list);
  await assert.rejects(restore(f.backup, elsewhere, f.list, two, NOW), /missing/);
  assert.equal(existsSync(elsewhere) || existsSync(`${elsewhere}.partial`), false);
});

test("a withdrawal cut short is visible and can be finished", async (t) => {
  const f = fixture(t);
  const ledger = readFileSync(join(f.live, "ledger.json"));
  const head = await withdraw(f.live, f.list, "none", "s3", NOW);
  // As after a crash: listed, but the records are still there.
  writeFileSync(join(f.live, "ledger.json"), ledger);
  mkdirSync(join(f.live, "files/s3"));
  assert.deepEqual(leftovers(f.live, await readWithdrawals(f.list, head)), ["s3: measures", "s3: files"]);
  assert.equal(await withdraw(f.live, f.list, head, "s3", NOW), head);
  assert.deepEqual(leftovers(f.live, await readWithdrawals(f.list, head)), []);
});

test("a link is removed without touching what it points to, and an odd name is refused", async (t) => {
  const f = fixture(t);
  const outside = join(f.dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "keep");
  rmSync(join(f.live, "files/s3"), { recursive: true });
  symlinkSync(outside, join(f.live, "files/s3"));
  await withdraw(f.live, f.list, "none", "s3", NOW);
  assert.equal(readFileSync(join(outside, "keep"), "utf8"), "keep");
  await assert.rejects(withdraw(f.live, join(f.dir, "l2"), "none", "../backup", NOW), /No such studio/);
  assert.equal(existsSync(join(f.dir, "l2")), false);
});

test("the commands report what is left", async (t) => {
  const f = fixture(t);
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));
  t.mock.method(console, "error", () => {});
  assert.equal(await main(["withdraw", "--folder", f.live, "--withdrawals", f.list, "--head", "none", "--studio", "s1"]), 0);
  const where = ["--withdrawals", f.list, "--head", lines[0]];
  assert.equal(await main(["check", "--folder", f.live, ...where]), 0);
  assert.equal(await main(["check", "--folder", f.backup, ...where]), 1);
  assert.deepEqual(lines.slice(1), ["s1: measures", "s1: files"]);
  assert.equal(await main(["restore", "--backup", f.backup, "--folder", join(f.dir, "new"), ...where]), 0);
  assert.equal(await main(["restore"]), 2);
});
