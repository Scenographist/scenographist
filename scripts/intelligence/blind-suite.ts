/**
 * Runs the hidden acceptance suite of docs/blind-journey-suite.md (#576), one step per person:
 *
 *   seal    reviewer   cases -> a private key folder, and a separate folder for the runner
 *   commit  owner      the key's commitment and the fixed checks -> one dated record
 *   run     runner     every input once, with the check fixed for its type -> submission
 *   grade   reviewer   the submission against the key the owner's record commits to
 *
 * It writes no cases and holds no answers. A person who did not write the product does that.
 *   node --import tsx scripts/intelligence/blind-suite.ts <step> --help
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { gradeBlindJourney } from "../../shared/acceptance/journey-evidence";
import { digest, fieldId, hashRecord, instant } from "../../shared/venue/operations";

const MAX_BYTES = 100 * 1024 * 1024;
const answer = z.enum(["detect", "accept"]);
const sha = z.string().regex(/^[0-9a-f]{40}$/);

/** What the reviewer writes: 12 families, each with a faulty input and a valid one. */
const familiesSchema = z.array(z.object({
  name: z.string().min(1).max(200), type: fieldId,
  fault: z.string().min(1), valid: z.string().min(1), reference: z.string().min(1),
}).strict()).length(12);

/**
 * One fixed command per type. `{input}` and `{reference}` are replaced; there is no shell. The program is named by its
 * full path, and every path is listed: a name looked up in PATH, or a path inside an option, could be swapped unseen.
 */
export const checksSchema = z.record(fieldId, z.object({
  argv: z.array(z.string().min(1)).min(1).max(40), detect: z.array(z.number().int().min(0).max(255)).min(1), accept: z.array(z.number().int().min(0).max(255)).min(1),
  /** The SHA-256 of every file that the command names: the program and its scripts. */
  files: z.record(z.string().min(1), digest),
  timeoutSeconds: z.number().int().min(1).max(3600),
}).strict().refine((c) => !c.detect.some((code) => c.accept.includes(code)), "An exit code cannot mean both")
  .refine((c) => isAbsolute(c.argv[0]) && Object.hasOwn(c.files, c.argv[0]), "A check starts with the full path of a listed program")
  .refine((c) => c.argv.every((a) => Object.hasOwn(c.files, a) || !/[\\/]/.test(a.replace(/\{(input|reference)\}/g, ""))), "Every path in a check is an argument of its own, and is listed")
  .refine((c) => c.argv.filter((a) => a.includes("{input}")).length === 1 && c.argv.some((a) => a.includes("{reference}")), "A check needs {input} once, and {reference}"));

const packageSchema = z.object({
  version: z.literal(1), cases: z.array(z.object({ id: fieldId, type: fieldId, extension: z.string().regex(/^(\.[A-Za-z0-9]{1,12})?$/), input: digest, reference: digest }).strict()).length(24),
}).strict();
const buildSchema = z.object({ frontend: sha, api: sha, configuration: digest, browser: z.string().max(200).nullable(), receiver: z.string().max(200).nullable() }).strict();
const recordSchema = z.object({
  version: z.literal(1), reviewer: fieldId, runner: fieldId, commitment: digest, package: digest, checks: digest, build: buildSchema, committedAt: instant,
}).strict().refine((r) => r.reviewer !== r.runner, "The reviewer and the runner must be different people");
const submissionSchema = z.object({
  version: z.literal(1), runner: fieldId, package: digest, checks: digest, build: buildSchema, startedAt: instant,
  /** The published result has the hash of the submission. Without random bits, the 24 answers could be guessed from it. */
  nonce: z.string().regex(/^[0-9a-f]{32}$/),
  results: z.array(z.object({ id: fieldId, input: digest, result: answer, brokenRuns: z.number().int().min(0).max(10) }).strict()).length(24),
}).strict();
const keySchema = z.object({ version: z.literal(1), reviewer: fieldId, cases: z.array(z.object({ id: fieldId, input: digest, family: fieldId, expected: answer }).strict()).length(24) }).strict();

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
/** Never overwrites: the first result stays. */
const writeNew = (path: string, value: unknown, mode = 0o644) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode });
function readCase(path: string): Buffer {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) throw new Error(`Not a usable case file: ${basename(path)}`);
  return readFileSync(path);
}

/** Whoever works on the product has the repository. A key or a case in it is no longer hidden, even if it is not committed. */
function outsideRepositories(path: string) {
  const real = existsSync(path) ? realpathSync(path) : join(realpathSync(dirname(resolve(path))), basename(path));
  for (let at = real; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) throw new Error(`${basename(path)} would be inside a repository`);
    if (at === dirname(at)) return;
  }
}

/**
 * Reviewer. Copies the 24 inputs and their references under names that say nothing, in random order.
 * A pair keeps one file extension, because checks may need it. `visiblePairs` counts the families whose type and
 * reference no other family uses: the runner can tell that those two cases belong together.
 */
export async function seal(familiesInput: unknown, from: string, reviewer: string, secret: string, open: string) {
  const families = familiesSchema.parse(familiesInput);
  outsideRepositories(secret);
  outsideRepositories(open);
  outsideRepositories(from);
  // Before either is made, so that the same command works once the cause is gone.
  for (const folder of [secret, open]) if (existsSync(folder)) throw new Error(`${basename(folder)} already exists`);
  if (new Set(families.map((f) => f.name)).size !== 12) throw new Error("The 12 families need different names");
  const rows = families.flatMap((f) => {
    // 128 random bits: a plain name would let the runner try keys against the commitment.
    const family = randomBytes(16).toString("hex");
    const reference = readCase(resolve(from, f.reference)), extension = extname(f.fault);
    if (extname(f.valid) !== extension) throw new Error("The two inputs of a family need the same file extension");
    return (["fault", "valid"] as const).map((side) => ({
      id: randomBytes(16).toString("hex"), family, name: f.name, type: f.type, extension, expected: side === "fault" ? "detect" as const : "accept" as const, bytes: readCase(resolve(from, f[side])), reference,
    }));
  });
  if (new Set(rows.map((r) => sha256(r.bytes))).size !== 24) throw new Error("Two inputs are the same file");
  if (rows.some((r) => r.bytes.equals(r.reference))) throw new Error("An input is the same file as its reference, which shows that it is valid");
  for (let i = rows.length - 1; i > 0; i--) { const j = randomInt(i + 1); [rows[i], rows[j]] = [rows[j], rows[i]]; }
  const key = keySchema.parse({ version: 1, reviewer, cases: rows.map((r) => ({ id: r.id, input: sha256(r.bytes), family: r.family, expected: r.expected })) });
  const plan = packageSchema.parse({ version: 1, cases: rows.map((r) => ({ id: r.id, type: r.type, extension: r.extension, input: sha256(r.bytes), reference: sha256(r.reference) })) });
  mkdirSync(secret, { mode: 0o700 });
  mkdirSync(open);
  writeNew(join(secret, "key.json"), key, 0o600);
  writeNew(join(secret, "names.json"), rows.map((r) => ({ id: r.id, name: r.name, expected: r.expected })), 0o600);
  for (const r of rows) {
    writeFileSync(join(open, `${r.id}.input${r.extension}`), r.bytes, { flag: "wx" });
    writeFileSync(join(open, `${r.id}.reference${r.extension}`), r.reference, { flag: "wx" });
  }
  writeNew(join(open, "package.json"), plan);
  const looks = plan.cases.map((c) => `${c.type} ${c.extension} ${c.reference}`);
  return { commitment: await hashRecord(key), package: await hashRecord(plan), visiblePairs: new Set(looks.filter((look) => looks.filter((other) => other === look).length === 2)).size };
}

/** Owner. Fixes the build too: a build made after the inputs were handed over could be made for them. Refuses when a case has a type without a fixed check: that is a gap to record, not to work around. */
export async function commit(input: { reviewer: string; runner: string; commitment: string; plan: unknown; checks: unknown; build: unknown; at: string }) {
  const plan = packageSchema.parse(input.plan), checks = checksSchema.parse(input.checks);
  const without = Array.from(new Set(plan.cases.filter((c) => !Object.hasOwn(checks, c.type)).map((c) => c.type))).sort();
  if (without.length) throw new Error(`No check for: ${without.join(", ")}. Record the gap; the suite cannot run`);
  return recordSchema.parse({ version: 1, reviewer: input.reviewer, runner: input.runner, commitment: input.commitment, package: await hashRecord(plan), checks: await hashRecord(checks), build: input.build, committedAt: input.at });
}

/** Every file that a command names is listed, and is still the one that was listed. */
function sameFiles(checks: z.infer<typeof checksSchema>) {
  for (const { argv, files } of Object.values(checks)) {
    for (const part of argv) if (!/\{(input|reference)\}/.test(part) && !Object.hasOwn(files, part) && lstatSync(part, { throwIfNoEntry: false })) throw new Error(`${part} is not listed in the files of its check`);
    for (const [path, expected] of Object.entries(files)) if (!existsSync(path) || sha256(readFileSync(path)) !== expected) throw new Error(`${path} is not the file that the check names`);
  }
}

type Attempt = { id: string; attempt: number; exit: number | null; signal: string | null; result: "detect" | "accept" | null };
/**
 * Runner. The first run that gives an answer counts. A run that breaks, such as by a timeout or an exit code
 * without a meaning, is logged and tried again. If a case never gives an answer there is no submission at all.
 */
export async function run(input: { record: unknown; checks: unknown; build: unknown; folder: string; at: string; tries?: number; log: (attempt: Attempt) => void }) {
  const record = recordSchema.parse(input.record), checks = checksSchema.parse(input.checks), build = buildSchema.parse(input.build);
  const plan = packageSchema.parse(readJson(join(input.folder, "package.json")));
  if (await hashRecord(plan) !== record.package) throw new Error("This is not the package the owner recorded");
  if (await hashRecord(checks) !== record.checks) throw new Error("The checks changed after the commitment");
  if (await hashRecord(build) !== await hashRecord(record.build)) throw new Error("This is not the build in the owner's record");
  sameFiles(checks);
  if (Date.parse(input.at) < Date.parse(record.committedAt)) throw new Error("The run cannot start before the commitment");
  const pathOf = (c: (typeof plan.cases)[number], part: "input" | "reference") => join(resolve(input.folder), `${c.id}.${part}${c.extension}`);
  const intact = (c: (typeof plan.cases)[number]) => (["input", "reference"] as const).every((part) => sha256(readCase(pathOf(c, part))) === c[part]);
  if (!plan.cases.every(intact)) throw new Error("A case file is not the one in the package");
  const results = [], unanswered: string[] = [];
  for (const c of plan.cases) {
    const check = checks[c.type];
    let result: Attempt["result"] = null, attempt = 0;
    while (result === null && attempt < (input.tries ?? 2)) {
      attempt++;
      const fill = (text: string) => text.replaceAll("{input}", pathOf(c, "input")).replaceAll("{reference}", pathOf(c, "reference"));
      const [command, ...args] = check.argv.map(fill);
      // Nothing is inherited: a setting such as NODE_OPTIONS could change what a listed program does.
      const done = spawnSync(command, args, { env: { PATH: "/usr/bin:/bin", LANG: "C" }, stdio: "ignore", timeout: check.timeoutSeconds * 1000, killSignal: "SIGKILL" });
      result = done.status === null || done.error ? null : check.detect.includes(done.status) ? "detect" : check.accept.includes(done.status) ? "accept" : null;
      input.log({ id: c.id, attempt, exit: done.status, signal: done.signal, result });
      if (!intact(c)) throw new Error("A check changed its case file");
    }
    if (result === null) unanswered.push(c.id);
    else results.push({ id: c.id, input: c.input, result, brokenRuns: attempt - 1 });
  }
  sameFiles(checks);
  if (unanswered.length) throw new Error(`The suite was not run: no answer for ${unanswered.join(", ")}`);
  return submissionSchema.parse({ version: 1, runner: record.runner, package: record.package, checks: record.checks, build, startedAt: input.at, nonce: randomBytes(16).toString("hex"), results });
}

/**
 * Reviewer. `published` has counts and no case ids. `wrong` stays with the reviewer: whoever has the submission and
 * the ids that were wrong has the whole key. The counts and the submission together also give many answers, and after a
 * pass all of them. So a suite is used up once it has been graded, whatever the result.
 */
export async function grade(recordInput: unknown, submissionInput: unknown, keyInput: unknown) {
  const record = recordSchema.parse(recordInput), submission = submissionSchema.parse(submissionInput), key = keySchema.parse(keyInput);
  if (submission.runner !== record.runner || submission.package !== record.package || submission.checks !== record.checks ||
    await hashRecord(submission.build) !== await hashRecord(record.build)) throw new Error("The submission is not for the owner's record");
  if (Date.parse(submission.startedAt) < Date.parse(record.committedAt)) throw new Error("The run started before the commitment");
  if (key.reviewer !== record.reviewer) throw new Error("Independent answer key is missing or changed");
  if (key.cases.some((c) => !/^[0-9a-f]{32}$/.test(c.family))) throw new Error("A family id is not 32 random hex digits, so it could be guessed");
  const rows = await gradeBlindJourney(record.runner, submission.results.map(({ brokenRuns: _, ...row }) => row), key, record.commitment);
  const expected = new Map(key.cases.map((c) => [c.id, c.expected]));
  const wrong = rows.filter((row) => !row.pass).map((row) => row.id);
  return { wrong: wrong.sort(), published: {
    version: 1 as const, passed: wrong.length === 0, right: rows.length - wrong.length, of: rows.length,
    missedFaults: wrong.filter((id) => expected.get(id) === "detect").length, refusedEquivalents: wrong.filter((id) => expected.get(id) === "accept").length,
    brokenRuns: submission.results.reduce((sum, row) => sum + row.brokenRuns, 0),
    build: submission.build, commitment: record.commitment, submission: await hashRecord(submission), reviewer: record.reviewer, runner: record.runner,
  } };
}

const USAGE: Record<string, string> = {
  seal: "seal --families families.json --from <folder> --reviewer <id> --private <new folder> --runner-package <new folder>",
  commit: "commit --reviewer <id> --runner <id> --commitment <hash from seal> --package <package.json> --checks checks.json --build build.json --out record.json",
  run: "run --record record.json --checks checks.json --build build.json --folder <runner package> --log attempts.jsonl --out submission.json",
  grade: "grade --record record.json --submission submission.json --key key.json --out result.json --wrong <private file>",
};
export async function main(argv: string[]): Promise<number> {
  const [step, ...rest] = argv;
  try {
    if (!Object.hasOwn(USAGE, step ?? "") || rest.includes("--help")) throw new Error(`Usage: blind-suite.ts ${USAGE[step ?? ""] ?? Object.values(USAGE).join("\n   or: ")}`);
    const at = (name: string) => { const value = rest[rest.indexOf(`--${name}`) + 1]; if (!rest.includes(`--${name}`) || !value) throw new Error(`Missing --${name}. Usage: ${USAGE[step]}`); return value; };
    const now = new Date().toISOString();
    if (step === "seal") {
      console.log(JSON.stringify(await seal(readJson(at("families")), at("from"), at("reviewer"), at("private"), at("runner-package")), null, 2));
      return 0;
    }
    if (step === "commit") {
      writeNew(at("out"), await commit({ reviewer: at("reviewer"), runner: at("runner"), commitment: at("commitment"), plan: readJson(at("package")), checks: readJson(at("checks")), build: readJson(at("build")), at: now }));
      return 0;
    }
    if (step === "run") {
      const out = at("out"), log = at("log");
      // Opened first, and never replaced: a second run needs a new log, so the first one stays visible.
      writeFileSync(log, "", { flag: "wx", mode: 0o600 });
      writeNew(out, await run({ record: readJson(at("record")), checks: readJson(at("checks")), build: readJson(at("build")), folder: at("folder"), at: now, log: (row) => writeFileSync(log, `${JSON.stringify(row)}\n`, { flag: "a" }) }), 0o600);
      return 0;
    }
    const { published: result, wrong } = await grade(readJson(at("record")), readJson(at("submission")), readJson(at("key")));
    writeNew(at("wrong"), wrong, 0o600);
    writeNew(at("out"), result);
    console.log(`${result.right} of ${result.of} right; ${result.missedFaults} faults missed, ${result.refusedEquivalents} valid inputs refused`);
    return result.passed ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
