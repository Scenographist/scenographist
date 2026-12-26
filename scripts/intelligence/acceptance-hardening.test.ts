// Independent checks of the hidden suite (#576) and the pilot records (#579), with made-up data only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { hashRecord } from "../../shared/venue/operations";
import * as suite from "./blind-suite";
import * as pilot from "./pilot-records";

const NOW = new Date("2026-12-26T12:00:00Z");
const temporary = (t: TestContext) => { const dir = mkdtempSync(join(tmpdir(), "acceptance-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

function studios(t: TestContext) {
  const dir = temporary(t), live = join(dir, "live"), list = join(dir, "withdrawals.json"), backups = join(dir, "backups");
  const effort = { activeSeconds: 100, waitingSeconds: 1, reviewSeconds: 1, repairSeconds: 1, supportSeconds: 1, corrections: 0, misunderstoodSuggestions: 0, inaccessibleSteps: 0 };
  const task = { state: "complete", effort, costMinor: 1, grade: { reviewer: "grader", a: "a".repeat(64), b: "b".repeat(64), receiver: "parser", accepted: true, hardViolations: 0 } };
  const assignments = Array.from({ length: 12 }, (_, i) => ({ studio: `s${i}`, author: `a${i}`, assignment: `p${i}`, industry: ["game", "film", "stage", "architecture"][Math.floor(i / 3)], order: "usual-first", assignedAt: "2026-12-01T10:00:00Z", usualBrief: "X", usual: task, scenographist: task, purchase: "none", firstProject: null, secondProject: null }));
  for (const { studio } of assignments) { mkdirSync(join(live, "files", studio), { recursive: true }); for (let i = 0; i < 40; i++) writeFileSync(join(live, "files", studio, `${i}`), `work of ${studio}`); }
  writeFileSync(join(live, "ledger.json"), JSON.stringify({ version: 1, kind: "synthetic", currency: "CAD", assignments }));
  return { dir, live, list, backups };
}

test("a withdrawal killed before the owner gets the new digest can be finished with the old one", async (t) => {
  const f = studios(t);
  // What a kill between the list and the records leaves. The owner still holds "none".
  writeFileSync(f.list, JSON.stringify({ version: 1, withdrawn: [{ studio: "s3", at: NOW.toISOString() }] }));
  const head = await pilot.withdraw(f.live, f.list, "none", "s3", NOW);
  assert.deepEqual(pilot.leftovers(f.live, await pilot.readWithdrawals(f.list, head)), []);
  // The same for a later one, and an older list is still refused.
  const old = readFileSync(f.list);
  const two = await pilot.withdraw(f.live, f.list, head, "s5", NOW);
  assert.equal(await pilot.withdraw(f.live, f.list, head, "s5", NOW), two);
  writeFileSync(f.list, JSON.stringify({ version: 1, withdrawn: [{ studio: "s4", at: NOW.toISOString() }, { studio: "s5", at: NOW.toISOString() }] }));
  await assert.rejects(pilot.readWithdrawals(f.list, head), /not the newest list/, "a list that lost an entry is not a newer one");
  writeFileSync(f.list, old);
  await assert.rejects(pilot.readWithdrawals(f.list, two), /not the newest list/);
});

test("killed at any moment, a withdrawal can be repeated until nothing is left", async (t) => {
  const f = studios(t);
  const program = fileURLToPath(new URL("./pilot-records.ts", import.meta.url));
  const command = (studio: string) => spawn(process.execPath, ["--import", "tsx", program, "withdraw", "--folder", f.live, "--withdrawals", f.list, "--head", "none", "--studio", studio], { stdio: "ignore" });
  const started = performance.now();
  await once(command("s0"), "exit");
  const usual = performance.now() - started;
  let cut = 0;
  for (let i = 1; i <= 6; i++) {
    const child = command(`s${i}`);
    const timer = setTimeout(() => child.kill("SIGKILL"), usual * (0.7 + i * 0.05));
    await once(child, "exit");
    clearTimeout(timer);
    if (child.signalCode) cut++;
    const head = await pilot.withdraw(f.live, f.list, "none", `s${i}`, NOW);
    assert.deepEqual(pilot.leftovers(f.live, await pilot.readWithdrawals(f.list, head)), []);
    assert.equal(existsSync(join(f.live, "files", `s${i}`)), false);
  }
  assert.equal(readdirSync(join(f.live, "files")).length, 5);
  t.diagnostic(`${cut} of 6 were killed before they ended`);
});

test("what a killed restore leaves is reported, and does not block the next one", async (t) => {
  const f = studios(t);
  const backup = await pilot.backup(f.live, f.backups, f.list, "none", new Date("2027-01-26T00:00:00Z"), NOW);
  const back = join(f.dir, "back");
  cpSync(f.live, `${back}.partial`, { recursive: true });
  await assert.rejects(pilot.withdraw(f.live, f.list, "none", "s3", NOW), /unfinished restore: .*back\.partial/, "s3 is still in it");
  await pilot.restore(backup, back, f.list, "none", NOW);
  assert.equal(existsSync(`${back}.partial`), false);
  assert.equal(existsSync(join(back, "files/s3")), false);
  await pilot.withdraw(f.live, f.list, "none", "s3", NOW);
});

/** Runs a command that kills itself once `when` holds, checked before every file system call it makes. */
function killed(args: string[], when: string) {
  const script = `const fs=process.getBuiltinModule("fs");for(const k of ["rmSync","cpSync","renameSync","writeFileSync"]){const real=fs[k];fs[k]=(...a)=>{if(${when})process.kill(process.pid,"SIGKILL");return real(...a)}}process.getBuiltinModule("module").syncBuiltinESMExports();`;
  const done = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(script)}`, "--import", "tsx", fileURLToPath(new URL("./pilot-records.ts", import.meta.url)), ...args], { encoding: "utf8" });
  assert.equal(done.signal, "SIGKILL", done.stderr);
}

test("a backup whose deletion was killed is still deleted the next time", async (t) => {
  const f = studios(t);
  const old = new Date("2026-01-01T00:00:00Z");
  await pilot.backup(f.live, f.backups, f.list, "none", new Date("2026-01-02T00:00:00Z"), old).catch(() => {});
  const [name] = readdirSync(f.backups), path = join(f.backups, name);
  for (const part of ["files", "ledger.json"]) {
    killed(["expire", "--backups", f.backups], `k==="rmSync"&&!fs.existsSync(${JSON.stringify(join(path, part))})`);
    assert.equal(existsSync(join(path, "backup.json")), true, "the date is the last thing to go");
  }
  assert.deepEqual(pilot.expire(f.backups, NOW), { deleted: [name], unknown: [] });
});

test("an unfinished restore is found wherever it is", async (t) => {
  const f = studios(t);
  const backup = await pilot.backup(f.live, f.backups, f.list, "none", new Date("2100-01-26T00:00:00Z"), new Date("2026-12-20T00:00:00Z"));
  const far = join(f.dir, "far/away");
  mkdirSync(join(f.dir, "far"));
  killed(["restore", "--backup", backup, "--folder", far, "--withdrawals", f.list, "--head", "none"], `k==="renameSync"&&String(a[0]).endsWith(".partial")`);
  assert.equal(existsSync(`${far}.partial/files/s3`), true);
  await assert.rejects(pilot.withdraw(f.live, f.list, "none", "s3", NOW), /unfinished restore: .*far\/away\.partial/);
  await assert.rejects(pilot.restore(backup, join(f.dir, "near"), f.list, "none", NOW), /Another restore was not finished/);
  await pilot.restore(backup, far, f.list, "none", NOW);
  const head = await pilot.withdraw(f.live, f.list, "none", "s3", NOW);
  t.mock.method(console, "log", () => {});
  const check = ["check", "--folder", f.live, "--withdrawals", f.list, "--head", head];
  assert.equal(await pilot.main(check), 0);
  mkdirSync(join(f.dir, "x.partial"));
  assert.equal(await pilot.main(check), 1);
});

test("stray files, a list that says one thing twice, a clock set back and a bad row are not passed over", async (t) => {
  const f = studios(t);
  const taken = await pilot.backup(f.live, f.backups, f.list, "none", new Date("2027-01-26T00:00:00Z"), NOW);
  await assert.rejects(pilot.restore(taken, join(f.dir, "x"), f.list, "none", new Date("2026-12-25T00:00:00Z")), /check the clock/);
  writeFileSync(join(f.live, "files/s3.zip"), "work of s3");
  await assert.rejects(pilot.withdraw(f.live, f.list, "none", "s3", NOW), /files\/s3\.zip: belongs to no studio/);
  rmSync(join(f.live, "files/s3.zip"));
  const text = readFileSync(f.list, "utf8").trim();
  writeFileSync(f.list, `${text.slice(0, -1)}, "withdrawn": []}`);
  await assert.rejects(pilot.readWithdrawals(f.list, "none"), /says one thing twice/);
  writeFileSync(f.list, text);
  const ledger = JSON.parse(readFileSync(join(f.live, "ledger.json"), "utf8"));
  ledger.assignments[7].assignedAt = "2030-01-01T00:00:00Z";
  writeFileSync(join(f.live, "ledger.json"), JSON.stringify(ledger));
  await assert.rejects(pilot.withdraw(f.live, f.list, "none", "s4", NOW), /not finished/);
  assert.equal(existsSync(join(f.live, "files/s4")), false, "someone else's mistake does not keep the files");
});

test("a backup has an end date, is not used after it, and is deleted by one command", async (t) => {
  const f = studios(t);
  const soon = await pilot.backup(f.live, f.backups, f.list, "none", new Date("2026-12-27T00:00:00Z"), NOW);
  const late = await pilot.backup(f.live, f.backups, f.list, "none", new Date("2027-01-26T00:00:00Z"), new Date(NOW.getTime() + 1_000));
  const after = new Date("2026-12-28T00:00:00Z");
  await assert.rejects(pilot.restore(soon, join(f.dir, "x"), f.list, "none", after), /should have been deleted/);
  await assert.rejects(pilot.restore(f.live, join(f.dir, "x"), f.list, "none", NOW), /no end date/);
  await assert.rejects(pilot.backup(f.live, f.backups, f.list, "none", NOW, NOW), /end date/);
  mkdirSync(join(f.backups, "by-hand"));
  assert.deepEqual(pilot.expire(f.backups, NOW), { deleted: [], unknown: ["by-hand"] });
  const { deleted, unknown } = pilot.expire(f.backups, after);
  assert.deepEqual([deleted.length, unknown, existsSync(soon), existsSync(late), existsSync(join(f.backups, "by-hand"))], [1, ["by-hand"], false, true, true]);
  // A withdrawal does not reach into a backup, but a new one is refused until the live records are clean.
  const live = readFileSync(join(f.live, "ledger.json"));
  const head = await pilot.withdraw(f.live, f.list, "none", "s3", NOW);
  assert.ok(pilot.leftovers(late, await pilot.readWithdrawals(f.list, head)).length);
  writeFileSync(join(f.live, "ledger.json"), live);
  await assert.rejects(pilot.backup(f.live, f.backups, f.list, head, new Date("2027-01-26T00:00:00Z"), after), /s3: measures/);
});

// ---- the hidden suite --------------------------------------------------------------

const build = { frontend: "a".repeat(40), api: "b".repeat(40), configuration: "c".repeat(64), browser: null, receiver: null };
const digestOf = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
async function sealed(t: TestContext) {
  const dir = temporary(t);
  const families = Array.from({ length: 12 }, (_, i) => {
    writeFileSync(join(dir, `f${i}`), `wrong${i} x`);
    writeFileSync(join(dir, `v${i}`), `same another ${i}`);
    writeFileSync(join(dir, `r${i}`), "same reference");
    return { name: `n${i}`, type: "scene", fault: `f${i}`, valid: `v${i}`, reference: `r${i}` };
  });
  const script = join(dir, "check.cjs");
  // Misses the faults of the first four families.
  writeFileSync(script, `const [a,b]=process.argv.slice(2).map((p)=>require("fs").readFileSync(p,"utf8").split(" ")[0]);process.exit(a===b||/wrong[0-3]$/.test(a)?0:3)`);
  const secret = join(dir, "private"), folder = join(dir, "runner");
  const { commitment } = await suite.seal(families, dir, "reviewer", secret, folder);
  const files = { [process.execPath]: digestOf(process.execPath), [script]: digestOf(script) };
  const checks = { scene: { argv: [process.execPath, script, "{input}", "{reference}"], files, detect: [3], accept: [0], timeoutSeconds: 20 } };
  const plan = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const record = await suite.commit({ reviewer: "reviewer", runner: "runner", commitment, plan, checks, build, at: NOW.toISOString() });
  const go = (over = {}) => suite.run({ record, checks, build, folder, at: NOW.toISOString(), log: () => {}, ...over });
  return { dir, families, script, checks, plan, record, commitment, folder, go, key: JSON.parse(readFileSync(join(secret, "key.json"), "utf8")) };
}

test("the published result names no case", async (t) => {
  const f = await sealed(t);
  const submission = await f.go();
  const { published, wrong } = await suite.grade(f.record, submission, f.key);
  assert.deepEqual([published.right, published.missedFaults, wrong.length], [20, 4, 4]);
  const shown = JSON.stringify(published);
  for (const { id } of f.key.cases) assert.ok(!shown.includes(id), "with the wrong ids, each submitted answer would show the right one");
  // The counts still say much to someone who has the submission: no valid input was refused, so every "detect" is right.
  assert.equal(published.refusedEquivalents, 0);
});

test("the build and the files of a check are fixed by the owner's record", async (t) => {
  const f = await sealed(t);
  await assert.rejects(f.go({ build: { ...build, frontend: "d".repeat(40) } }), /not the build in the owner's record/);
  const submission = await f.go();
  await assert.rejects(suite.grade(f.record, { ...submission, build: { ...build, api: "d".repeat(40) } }, f.key), /not for the owner's record/);
  const good = readFileSync(f.script);
  writeFileSync(f.script, "process.exit(3)");
  await assert.rejects(f.go(), /check\.cjs is not the file/);
  writeFileSync(f.script, good);
  const { [f.script]: _, ...files } = f.checks.scene.files;
  const checks = { scene: { ...f.checks.scene, files } };
  await assert.rejects(suite.commit({ ...f.record, plan: f.plan, checks, build, at: NOW.toISOString() }), /is listed/);
});

test("the cases and the key are never written into a repository", async (t) => {
  const f = await sealed(t);
  const repo = join(f.dir, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "a"));
  for (const [secret, open] of [[join(repo, "a/key"), join(f.dir, "p")], [join(f.dir, "q"), join(repo, "a/cases")]]) {
    await assert.rejects(suite.seal(f.families, f.dir, "reviewer", secret, open), /inside a repository/);
    assert.equal(existsSync(secret) || existsSync(open), false);
  }
  assert.equal(await hashRecord(f.key), f.commitment);
});
