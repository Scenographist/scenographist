// The steps of the hidden suite (#576) with made-up cases that anyone can read. They show that the steps work and
// refuse; they never count as the hidden suite.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checksSchema, commit, grade, main, run, seal } from "./blind-suite";

const AT = "2026-12-26T10:00:00.000Z", LATER = "2026-12-26T11:00:00.000Z";
const build = { frontend: "a".repeat(40), api: "b".repeat(40), configuration: "c".repeat(64), browser: null, receiver: null };
/** Compares the first word: exit 3 when it differs, 0 when it is the same. */
const COMPARE = `const [a,b]=process.argv.slice(1).map((p)=>require("fs").readFileSync(p,"utf8").split(" ")[0]);process.exit(a===b?0:3)`;
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const files = { [process.execPath]: sha256(process.execPath) };
const check = (script = COMPARE, over = {}) => ({ argv: [process.execPath, "-e", script, "{input}", "{reference}"], files, detect: [3], accept: [0], timeoutSeconds: 20, ...over });
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

async function fixture(t: TestContext, { perFamily = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "blind-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const families = Array.from({ length: 12 }, (_, i) => {
    const word = perFamily ? `word${i}` : "same";
    writeFileSync(join(dir, `f${i}.txt`), `wrong${i} x`);
    writeFileSync(join(dir, `v${i}.txt`), `${word} written another way ${i}`);
    writeFileSync(join(dir, `r${i}.txt`), `${word} reference`);
    return { name: `secret name ${i}`, type: i < 6 ? "scene" : "archive", fault: `f${i}.txt`, valid: `v${i}.txt`, reference: `r${i}.txt` };
  });
  const secret = join(dir, "private"), folder = join(dir, "runner");
  const sealed = await seal(families, dir, "reviewer", secret, folder);
  const checks = { scene: check(), archive: check() };
  const plan = json(join(folder, "package.json"));
  const record = await commit({ reviewer: "reviewer", runner: "runner", commitment: sealed.commitment, plan, checks, build, at: AT });
  const log: { id: string; attempt: number; result: string | null }[] = [];
  const go = (over = {}) => run({ record, checks, build, folder, at: LATER, log: (row) => log.push(row), ...over });
  return { dir, families, secret, folder, sealed, checks, plan, record, log, go, key: json(join(secret, "key.json")) };
}

test("sealed, committed, run and graded: a right product passes, and the result gives nothing away", async (t) => {
  const f = await fixture(t);
  const submission = await f.go();
  const { published: result, wrong } = await grade(f.record, submission, f.key);
  assert.deepEqual([result.passed, result.right, wrong], [true, 24, []]);
  assert.equal(f.log.length, 24);
  const shown = [JSON.stringify(result), JSON.stringify(f.record), JSON.stringify(submission), readFileSync(join(f.folder, "package.json"), "utf8"), readdirSync(f.folder).join()].join();
  assert.doesNotMatch(shown, /secret name|wrong\d|expected|family/);
  // The hash of the submission is published. The same answers give another one each time.
  assert.match(submission.nonce, /^[0-9a-f]{32}$/);
  const { published: again } = await grade(f.record, await f.go(), f.key);
  assert.notEqual(again.submission, result.submission);
  // In the order they were written, every other case would be a fault.
  assert.notEqual(f.key.cases.map((c: { expected: string }) => c.expected).join(), Array(12).fill("detect,accept").join());
  for (const row of f.key.cases) assert.ok(!shown.includes(row.family), "a family id stays with the key");
  assert.equal(statSync(f.secret).mode & 0o077, 0);
  assert.equal(statSync(join(f.secret, "key.json")).mode & 0o077, 0);
});

test("a product that misses faults, or refuses valid work, fails with the counts kept apart", async (t) => {
  const f = await fixture(t);
  const blind = { scene: check(), archive: check("process.exit(0)") };
  const record = await commit({ ...f.record, plan: f.plan, checks: blind, at: AT });
  const { published: missed, wrong } = await grade(record, await f.go({ record, checks: blind }), f.key);
  assert.deepEqual([missed.passed, missed.right, missed.missedFaults, missed.refusedEquivalents, wrong.length], [false, 18, 6, 0, 6]);
  const strict = { scene: check("process.exit(3)"), archive: check() };
  const other = await commit({ ...f.record, plan: f.plan, checks: strict, at: AT });
  const { published: refused } = await grade(other, await f.go({ record: other, checks: strict }), f.key);
  assert.deepEqual([refused.missedFaults, refused.refusedEquivalents], [0, 6]);
});

test("a run that breaks is logged and tried again; without an answer nothing is submitted", async (t) => {
  const f = await fixture(t);
  const marker = join(f.dir, "once");
  const script = join(f.dir, "once.cjs");
  writeFileSync(script, `const fs=require("fs");if(!fs.existsSync(${JSON.stringify(marker)})){fs.writeFileSync(${JSON.stringify(marker)},"");process.exit(9)}${COMPARE.replace("slice(1)", "slice(2)")}`);
  const once = { scene: { ...check(), argv: [process.execPath, script, "{input}", "{reference}"], files: { ...files, [script]: sha256(script) } }, archive: check() };
  const record = await commit({ ...f.record, plan: f.plan, checks: once, at: AT });
  const { published: result } = await grade(record, await f.go({ record, checks: once }), f.key);
  assert.deepEqual([result.passed, result.brokenRuns], [true, 1]);
  assert.deepEqual(f.log.filter((row) => row.result === null).map((row) => row.attempt), [1]);
  for (const bad of [check("process.exit(9)"), check("setTimeout(()=>{},9e3)", { timeoutSeconds: 1 }), { ...check(), argv: [script, "{input}", "{reference}"], files: { [script]: sha256(script) } }]) {
    // Only the smaller half is slow, one try each.
    const checks = { scene: check(), archive: bad };
    const broken = await commit({ ...f.record, plan: { ...f.plan }, checks, at: AT });
    await assert.rejects(f.go({ record: broken, checks, tries: 1 }), /was not run: no answer for/);
  }
});

test("nothing can change after the commitment", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.go({ checks: { ...f.checks, scene: check("process.exit(3)") } }), /checks changed/);
  await assert.rejects(f.go({ at: "2026-12-26T09:00:00.000Z" }), /before the commitment/);
  const submission = await f.go();
  const flipped = { ...f.key, cases: f.key.cases.map((c: { expected: string }, i: number) => (i ? c : { ...c, expected: c.expected === "detect" ? "accept" : "detect" })) };
  await assert.rejects(grade(f.record, submission, flipped), /missing or changed/);
  await assert.rejects(grade(f.record, { ...submission, runner: "someone" }, f.key), /not for the owner's record/);
  await assert.rejects(grade(f.record, { ...submission, startedAt: "2026-12-26T09:00:00.000Z" }, f.key), /before the commitment/);
  await assert.rejects(grade(f.record, submission, { ...f.key, cases: f.key.cases.map((c: object) => ({ ...c, family: "units" })) }), /could be guessed/);
  await assert.rejects(grade({ ...f.record, reviewer: "other" }, submission, f.key), /missing or changed/);
  const other = json(join(f.folder, "package.json"));
  writeFileSync(join(f.folder, "package.json"), JSON.stringify({ ...other, cases: other.cases.toReversed() }));
  await assert.rejects(f.go(), /not the package/);
  writeFileSync(join(f.folder, "package.json"), JSON.stringify(other));
  await assert.rejects(grade(f.record, { ...submission, results: submission.results.slice(1) }, f.key));
  writeFileSync(join(f.folder, readdirSync(f.folder).find((name) => name.includes(".input"))!), "changed");
  await assert.rejects(f.go(), /not the one in the package/);
});

test("a check may not touch its case, and an exit code has one meaning", async (t) => {
  const f = await fixture(t);
  const checks = { scene: check(`require("fs").writeFileSync(process.argv[1],"x")`), archive: check() };
  const record = await commit({ ...f.record, plan: f.plan, checks, build, at: AT });
  await assert.rejects(f.go({ record, checks }), /changed its case file/);
  assert.throws(() => checksSchema.parse({ a: check(COMPARE, { accept: [3] }) }));
  const argv = (...parts: string[]) => () => checksSchema.parse({ a: check(COMPARE, { argv: parts }) });
  assert.doesNotThrow(argv(process.execPath, "{input}", "{reference}"));
  assert.throws(argv(process.execPath, "{input}"));
  assert.throws(argv("node", "{input}", "{reference}"), /full path/);
  assert.throws(() => checksSchema.parse({ a: check(COMPARE, { argv: ["node", "{input}", "{reference}"], files: { node: "0".repeat(64) } }) }), /full path/, "listed, but looked up in PATH");
  assert.throws(argv(process.execPath, "--require=/tmp/x.cjs", "{input}", "{reference}"), /is listed/);
});

test("a check script that changes before or during the run stops it, and no setting reaches it", async (t) => {
  const f = await fixture(t);
  const script = join(f.dir, "check.cjs");
  const using = async (text: string) => {
    writeFileSync(script, text);
    const own = { ...check(), argv: [process.execPath, script, "{input}", "{reference}"], files: { ...files, [script]: sha256(script) } };
    const checks = { scene: own, archive: check() };
    return { checks, record: await commit({ ...f.record, plan: f.plan, checks, at: AT }) };
  };
  const first = await using("process.exit(0)");
  writeFileSync(script, "process.exit(3)");
  await assert.rejects(f.go(first), /not the file that the check names/);
  assert.equal(f.log.length, 0, "nothing was run");
  await assert.rejects(f.go(await using(`require("fs").appendFileSync(__filename, " ")`)), /not the file that the check names/);
  process.env.NODE_OPTIONS = "--no-warnings";
  t.after(() => { delete process.env.NODE_OPTIONS; });
  f.log.length = 0;
  await f.go(await using("process.exit(process.env.NODE_OPTIONS ? 3 : 0)"));
  assert.equal(f.log.filter((row) => row.result === "accept").length, 18, "12 of one type and 6 of the other");
});

test("one person cannot do both parts, and a missing check stops the suite", async (t) => {
  const f = await fixture(t);
  await assert.rejects(commit({ ...f.record, runner: "reviewer", plan: f.plan, checks: f.checks, build, at: AT }));
  await assert.rejects(commit({ ...f.record, plan: f.plan, checks: { scene: f.checks.scene }, build, at: AT }), /No check for: archive/);
});

test("preparing refuses repeated files and says when pairs show", async (t) => {
  const f = await fixture(t);
  assert.equal(f.sealed.visiblePairs, 0);
  assert.equal((await fixture(t, { perFamily: true })).sealed.visiblePairs, 12);
  const again = (families: unknown) => seal(families, f.dir, "reviewer", join(f.dir, "p2"), join(f.dir, "r2"));
  await assert.rejects(again(f.families.map((x) => ({ ...x, valid: "v0.txt" }))), /same file/);
  await assert.rejects(again(f.families.map((x) => ({ ...x, name: "one" }))), /different names/);
  await assert.rejects(again(f.families.slice(1)));
  await assert.rejects(again(f.families.map((x, i) => (i ? x : { ...x, valid: x.reference }))), /same file as its reference/);
  writeFileSync(join(f.dir, "v0.dat"), "other");
  await assert.rejects(again(f.families.map((x, i) => (i ? x : { ...x, valid: "v0.dat" }))), /same file extension/);
  mkdirSync(join(f.dir, "r2"));
  await assert.rejects(again(f.families), /r2 already exists/);
  assert.equal(existsSync(join(f.dir, "p2")), false, "so the same command can be used again");
  rmSync(join(f.dir, "r2"), { recursive: true });
  // A repository reached through a link is still a repository.
  mkdirSync(join(f.dir, "repo/.git"), { recursive: true });
  mkdirSync(join(f.dir, "repo/sub"));
  symlinkSync(join(f.dir, "repo/sub"), join(f.dir, "link"));
  await assert.rejects(seal(f.families, f.dir, "reviewer", join(f.dir, "link/p"), join(f.dir, "r2")), /inside a repository/);
  await again(f.families);
});

test("the commands work from files and never replace a first result", async (t) => {
  const f = await fixture(t);
  const put = (name: string, value: unknown) => { const path = join(f.dir, name); writeFileSync(path, JSON.stringify(value)); return path; };
  t.mock.method(console, "log", () => {});
  const errors: string[] = [];
  t.mock.method(console, "error", (line: string) => errors.push(line));
  const checks = put("checks.json", f.checks), out = (name: string) => join(f.dir, name);
  assert.equal(await main(["commit", "--reviewer", "reviewer", "--runner", "runner", "--commitment", f.sealed.commitment, "--package", join(f.folder, "package.json"), "--checks", checks, "--build", put("build.json", build), "--out", out("record.json")]), 0);
  const args = (log: string) => ["run", "--record", out("record.json"), "--checks", checks, "--build", out("build.json"), "--folder", f.folder, "--log", out(log), "--out", out("submission.json")];
  assert.equal(await main(args("log1")), 0);
  for (const name of ["log1", "submission.json"]) assert.equal(statSync(out(name)).mode & 0o077, 0, "both hold the answers");
  assert.equal(await main(args("log1")), 2);
  assert.match(errors.at(-1)!, /EEXIST/);
  assert.equal(await main(["grade", "--record", out("record.json"), "--submission", out("submission.json"), "--key", join(f.secret, "key.json"), "--out", out("result.json"), "--wrong", out("wrong.json")]), 0);
  assert.equal(json(out("result.json")).passed, true);
  assert.equal(await main(["grade"]), 2);
});
