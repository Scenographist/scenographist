import { readFile, mkdir, writeFile, stat, appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TEST_ID, assignmentDigest } from "./ci/shards.mjs";

export const VERSION = 4;
const statuses = new Set([
  "passed",
  "failed",
  "timedOut",
  "skipped",
  "interrupted",
]);
const count = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
    ? value
    : 0;
// Durations are optional: an absent or invalid value stays null so it can
// never be mistaken for a measured zero.
const millis = (value) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1e10
    ? Math.round(value)
    : null;
const location = (value) => {
  if (typeof value !== "string" || value.includes("..")) return "unknown-test";
  return /^(?:tests\/e2e\/)?[a-zA-Z0-9_-]+\.spec\.[jt]s$/.test(value)
    ? value
    : "unknown-test";
};
const shardOf = (value) => {
  const current = value?.current,
    total = value?.total;
  return Number.isSafeInteger(current) &&
    Number.isSafeInteger(total) &&
    total >= 1 &&
    total <= 64 &&
    current >= 1 &&
    current <= total
    ? { current, total }
    : null;
};

// Deliberately no arbitrary strings: reports may embed screenshots, traces,
// private URLs, DOM, stdout and error messages (including inline base64 bodies).
// Only counts, millisecond durations, validated spec file names and line
// numbers leave this function.
export function publicDiagnostics(report) {
  const failures = [];
  const files = new Map();
  const counts = {
    tests: 0,
    results: 0,
    retries: 0,
    passed: 0,
    failed: 0,
    timedOut: 0,
    skipped: 0,
    interrupted: 0,
    unknown: 0,
    notRun: 0,
    expectedFailed: 0,
  };
  let visited = 0;
  function walk(suites, depth = 0) {
    if (!Array.isArray(suites) || depth > 20) return;
    for (const suite of suites) {
      if (++visited > 10_000) return;
      if (!suite || typeof suite !== "object") continue;
      for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
        const file = location(spec?.file);
        for (const test of Array.isArray(spec?.tests) ? spec.tests : []) {
          if (counts.tests >= 100_000) return;
          counts.tests++;
          const results = Array.isArray(test?.results) ? test.results : [];
          const entry = files.get(file) ?? {
            file,
            tests: 0,
            skipped: 0,
            durationMs: 0,
          };
          entry.tests++;
          let final = "unknown";
          // test.fail(): Playwright expects a failure, and a pass is the surprise.
          const expectsFailure = test?.expectedStatus === "failed";
          for (const result of results) {
            counts.results++;
            if (count(result?.retry) > 0) counts.retries++;
            entry.durationMs += millis(result?.duration) ?? 0;
            final = statuses.has(result?.status) ? result.status : "unknown";
            if (failures.length >= 10_000) continue;
            if (
              result &&
              result.status !== "passed" &&
              result.status !== "skipped" &&
              !(expectsFailure && result.status === "failed")
            )
              failures.push({
                file,
                line: count(spec.line),
                column: count(spec.column),
                status: final,
                retry: count(result.retry),
                errorCount: count(
                  Array.isArray(result.errors) ? result.errors.length : 0,
                ),
              });
          }
          // A test with no result never ran (after --max-failures or a cancelled
          // job). Playwright's own stats count these as skipped; keep them apart.
          if (!results.length) counts.notRun++;
          else if (expectsFailure && final === "failed") counts.expectedFailed++;
          else if (expectsFailure && final === "passed") counts.failed++;
          else counts[final]++;
          if (final === "skipped") entry.skipped++;
          files.set(file, entry);
        }
      }
      walk(suite.suites, depth + 1);
    }
  }
  walk(report?.suites);
  const stats = report?.stats;
  const unexpected = count(stats?.unexpected);
  // One word for the run, so a cancelled or truncated run never reads as a pass.
  const outcome =
    counts.failed + counts.timedOut + counts.unknown > 0 || unexpected > 0
      ? "failed"
      : counts.interrupted + counts.notRun > 0
        ? "incomplete"
        : counts.tests === 0
          ? "empty"
          : "passed";
  return {
    version: VERSION,
    available: true,
    outcome,
    shard: shardOf(report?.config?.shard),
    durationMs: millis(stats?.duration),
    stats: {
      expected: count(stats?.expected),
      unexpected,
      flaky: count(stats?.flaky),
      skipped: count(stats?.skipped),
    },
    counts,
    files: [...files.values()].sort((a, b) =>
      a.file < b.file ? -1 : a.file > b.file ? 1 : 0,
    ),
    failures,
  };
}

const REPORT_STATS = ["expected", "unexpected", "flaky", "skipped"];
// The parsed report, or the fixed reason it cannot be used.
async function loadReport(input) {
  try {
    if ((await stat(input)).size > 64 * 1024 * 1024)
      return { reason: "report-too-large" };
    const report = JSON.parse(await readFile(input, "utf8"));
    return report &&
      Array.isArray(report.suites) &&
      report.stats &&
      REPORT_STATS.every(
        (key) =>
          Number.isSafeInteger(report.stats[key]) &&
          report.stats[key] >= 0 &&
          report.stats[key] <= 1_000_000_000,
      )
      ? { report }
      : { reason: "invalid-report" };
  } catch {
    return { reason: "missing-or-invalid-report" };
  }
}

export async function writeDiagnostics(input, output) {
  // The scalar summary alone, without the verification fields.
  return (await diagnose(input, output, { verify: false })).summary;
}

// ---- Verification (#464): a run that reported nothing must not look green ----

const idOf = (spec, test) => {
  const id = `${spec?.id}|${test?.projectId ?? ""}`;
  return TEST_ID.test(id) ? id : null;
};
const baseName = (file) => file.replace(/^tests\/e2e\//, "");

// One entry per (spec, project) in the report: identity, location, final
// status and the reasons Playwright recorded for a skip.
function cases(report) {
  const out = [];
  const walk = (suites, depth = 0) => {
    if (!Array.isArray(suites) || depth > 20) return;
    for (const suite of suites) {
      if (!suite || typeof suite !== "object") continue;
      for (const spec of Array.isArray(suite.specs) ? suite.specs : [])
        for (const test of Array.isArray(spec?.tests) ? spec.tests : []) {
          if (out.length >= 100_000) return;
          const results = Array.isArray(test?.results) ? test.results : [];
          const last = results.at(-1)?.status;
          const final = !results.length
            ? "notRun"
            : statuses.has(last)
              ? last
              : "unknown";
          const reasons = [test, ...results]
            .flatMap((x) => (Array.isArray(x?.annotations) ? x.annotations : []))
            .filter((a) => a?.type === "skip" || a?.type === "fixme")
            .map((a) => (a.type === "skip" ? a.description : undefined));
          out.push({
            id: idOf(spec, test),
            file: location(spec?.file),
            line: count(spec?.line),
            final,
            expectsFailure: test?.expectedStatus === "failed",
            reasons,
          });
        }
      walk(suite.suites, depth + 1);
    }
  };
  walk(report?.suites);
  return out;
}

const validMax = (max) => Number.isSafeInteger(max) && max >= 1 && max <= 1000;
// The explicit list of approved skips: a spec file, the exact reason its
// test.skip() gives, and `max`, the most cases one report may skip for that
// reason. Anything else that skips, or one skip more, fails the check.
export async function loadApprovedSkips(
  path = fileURLToPath(new URL("./e2e-approved-skips.json", import.meta.url)),
) {
  return approvedSkipsFromJson(JSON.parse(await readFile(path, "utf8")));
}

export function approvedSkipsFromJson(parsed) {
  if (!Array.isArray(parsed?.approved))
    throw new Error("approved skips: expected { approved: [...] }");
  return parsed.approved.map((entry) => {
    if (
      location(entry?.file) === "unknown-test" ||
      typeof entry?.reason !== "string" ||
      !entry.reason ||
      !validMax(entry.max)
    )
      throw new Error(
        "approved skips: each entry needs a spec file, a reason and a max from 1 to 1000",
      );
    return { file: baseName(entry.file), reason: entry.reason, max: entry.max };
  });
}

function planProblem(plan, shard) {
  if (!plan || typeof plan !== "object") return "plan-missing";
  const { total, assignment, digest } = plan;
  if (
    !Number.isSafeInteger(total) ||
    total < 1 ||
    total > 64 ||
    !Array.isArray(assignment) ||
    assignment.length !== total ||
    assignment.some(
      (ids) => !Array.isArray(ids) || ids.some((id) => !TEST_ID.test(id)),
    ) ||
    digest !== assignmentDigest(total, assignment)
  )
    return "plan-invalid";
  if (!Number.isSafeInteger(shard) || shard < 1 || shard > total)
    return "plan-slot-invalid";
  return null;
}

const MAX_PROBLEMS = 200;
// Statuses that count as a case having been run to its intended end.
const settled = (c) =>
  c.final === "passed" ||
  c.final === "skipped" ||
  (c.expectsFailure && c.final === "failed");

// Every reason this report must not be read as a completed run. `approved` is
// the explicit skip list; with `plan` (from scripts/e2e-shards.mjs --plan) and
// `shard`, the ids planned for that slot are compared with the ids executed.
// Problems carry only codes, validated spec file names, line numbers and ids.
export function checkReport(report, { approved = [], plan, shard } = {}) {
  const problems = [];
  const add = (problem) =>
    problems.length < MAX_PROBLEMS && problems.push(problem);
  const all = cases(report);
  const outcome = publicDiagnostics(report).outcome;
  if (!all.length) add({ code: "empty-suite" });
  else if (all.every((c) => c.final === "skipped")) add({ code: "all-skipped" });
  if (outcome === "failed" || outcome === "incomplete")
    add({ code: `outcome-${outcome}` });

  const seen = new Map();
  for (const c of all) {
    if (c.id === null) {
      add({ code: "missing-test-id", file: c.file, line: c.line });
      continue;
    }
    seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
    if (seen.get(c.id) === 2)
      add({ code: "duplicate-test-id", id: c.id, file: c.file, line: c.line });
  }

  // An entry without a valid max approves nothing.
  const allowed = new Map(
    approved
      .filter((a) => validMax(a.max))
      .map((a) => [`${a.file}\n${a.reason}`, { max: a.max, used: 0 }]),
  );
  for (const c of all) {
    if (c.final !== "skipped") continue;
    const entries = c.reasons.map((reason) =>
      typeof reason === "string"
        ? allowed.get(`${baseName(c.file)}\n${reason}`)
        : undefined,
    );
    if (!entries.length || entries.includes(undefined)) {
      add({ code: "unapproved-skip", file: c.file, line: c.line });
      continue;
    }
    // One more skip than the entry allows: a new test took an approved reason.
    for (const entry of new Set(entries))
      if (++entry.used > entry.max)
        add({ code: "skip-count-exceeded", file: c.file, line: c.line });
  }

  let record = null;
  if (plan !== undefined) {
    const broken = planProblem(plan, shard);
    if (broken) add({ code: broken });
    else {
      const reported = shardOf(report?.config?.shard);
      if (reported?.current !== shard || reported?.total !== plan.total)
        add({ code: "shard-mismatch" });
      const planned = [...plan.assignment[shard - 1]].sort();
      const executed = new Set(
        all.filter((c) => c.id !== null && c.final !== "notRun").map((c) => c.id),
      );
      for (const id of planned)
        if (!executed.has(id)) add({ code: "planned-not-executed", id });
      const wanted = new Set(planned);
      for (const c of all)
        if (c.id !== null && !wanted.has(c.id))
          add({ code: "executed-not-planned", id: c.id, file: c.file, line: c.line });
      record = {
        version: 1,
        slot: shard,
        total: plan.total,
        digest: plan.digest,
        planned,
        completed: all
          .filter((c) => c.id !== null && settled(c))
          .map((c) => c.id)
          .sort(),
      };
    }
  }
  return { ok: problems.length === 0, problems, record };
}

const PROBLEM_TEXT = {
  "missing-report": "the Playwright report is missing or unusable",
  "empty-suite": "the report contains no tests (empty suite)",
  "all-skipped": "every test in the report was skipped",
  "outcome-failed": "the run failed",
  "outcome-incomplete": "the run was interrupted or left tests not run",
  "missing-test-id": "a test has no Playwright id",
  "duplicate-test-id": "the same test id is reported more than once",
  "unapproved-skip":
    "a test was skipped for a reason that is not in scripts/e2e-approved-skips.json",
  "skip-count-exceeded":
    "more tests were skipped for an approved reason than its max in scripts/e2e-approved-skips.json allows",
  "plan-missing": "the shard plan from scripts/e2e-shards.mjs --plan is missing",
  "plan-invalid": "the shard plan is malformed or its digest does not match",
  "plan-slot-invalid": "--shard is not a slot of the shard plan",
  "shard-mismatch": "the report was not produced by the planned shard",
  "planned-not-executed": "a planned test was not executed",
  "executed-not-planned": "a test ran that the plan did not assign to this shard",
};
export function problemText(problem) {
  const where = [
    problem.reason && `(${problem.reason})`,
    problem.id && `id ${problem.id}`,
    problem.file &&
      `${problem.file}${problem.line ? `:${problem.line}` : ""}`,
  ].filter(Boolean);
  return `${problem.code}: ${PROBLEM_TEXT[problem.code] ?? "check failed"}${
    where.length ? ` [${where.join(", ")}]` : ""
  }`;
}

const identity = (env) => ({
  commit: /^[0-9a-f]{40,64}$/.test(env.GITHUB_SHA ?? "") ? env.GITHUB_SHA : null,
  run: /^\d{1,20}$/.test(env.GITHUB_RUN_ID ?? "") ? env.GITHUB_RUN_ID : null,
  attempt: /^\d{1,6}$/.test(env.GITHUB_RUN_ATTEMPT ?? "")
    ? Number(env.GITHUB_RUN_ATTEMPT)
    : null,
});

// Writes the public summary and returns it with the verification result.
// options.plan is a path to the shard plan (with options.shard, the slot);
// options.approved replaces the approved-skip list (tests).
export async function diagnose(input, output, options = {}) {
  const loaded = await loadReport(input);
  let summary, check;
  if (!loaded.report) {
    summary = { version: VERSION, available: false, reason: loaded.reason };
    check = {
      ok: false,
      problems: [{ code: "missing-report", reason: loaded.reason }],
      record: null,
    };
  } else if (options.verify === false) {
    summary = publicDiagnostics(loaded.report);
  } else {
    summary = publicDiagnostics(loaded.report);
    let plan;
    if (options.plan !== undefined)
      try {
        plan = JSON.parse(await readFile(options.plan, "utf8"));
      } catch {
        plan = null;
      }
    check = checkReport(loaded.report, {
      approved: options.approved ?? (await loadApprovedSkips()),
      plan,
      shard: options.shard,
    });
  }
  if (options.verify !== false) {
    summary.check = { ok: check.ok, problems: check.problems };
    if (check.record)
      summary.record = {
        ...check.record,
        ...identity(options.env ?? process.env),
        verified: check.ok,
      };
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(summary, null, 2) + "\n");
  return { summary, check };
}

const minutes = (ms) => (ms === null ? "n/a" : `${(ms / 60_000).toFixed(1)} min`);

// One Markdown table row of scalars for the job summary. Absent diagnostics
// say so explicitly instead of printing zeros.
export function summaryLine(label, summary) {
  if (!/^[A-Za-z0-9 ._/()-]{1,64}$/.test(label)) label = "browser suite";
  if (!summary?.available)
    return `| ${label} | unavailable (${
      /^[a-z-]{1,40}$/.test(summary?.reason ?? "") ? summary.reason : "unknown"
    }) | | | | | | | |\n`;
  const c = summary.counts;
  const passed = c.expectedFailed ? `${c.passed} (+${c.expectedFailed} expected to fail)` : c.passed;
  return `| ${label} | ${summary.outcome} | ${c.tests} | ${passed} | ${
    c.skipped
  } | ${c.failed + c.timedOut + c.unknown} | ${c.interrupted + c.notRun} | ${
    summary.stats.flaky
  } | ${minutes(summary.durationMs)} |\n`;
}
export const summaryHeader =
  "| Suite | Outcome | Tests | Passed | Skipped | Failed | Interrupted or not run | Flaky | Duration |\n|---|---|---|---|---|---|---|---|---|\n";

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [input, output, ...rest] = process.argv.slice(2);
  if (!input || !output)
    throw new Error("Expected input report and output summary paths");
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!["--summary", "--plan", "--shard"].includes(rest[i]) || rest[i + 1] === undefined)
      throw new Error(
        "Usage: e2e-diagnostics.mjs <report> <summary> [--summary <label>] [--plan <file> --shard <slot>]",
      );
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  if ((flags.plan === undefined) !== (flags.shard === undefined))
    throw new Error("--plan and --shard go together");
  const { summary, check } = await diagnose(input, output, {
    plan: flags.plan,
    shard: /^\d{1,2}$/.test(flags.shard ?? "") ? Number(flags.shard) : NaN,
  });
  if (flags.summary !== undefined && process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      summaryHeader + summaryLine(flags.summary, summary),
    );
  // A missing, empty, all-skipped or mismatched report fails the step, each
  // with a line naming the cause.
  for (const problem of check.problems)
    console.error(`::error::e2e-diagnostics: ${problemText(problem)}`);
  if (check.problems.length >= MAX_PROBLEMS)
    console.error(`::error::e2e-diagnostics: only the first ${MAX_PROBLEMS} problems are listed`);
  if (!check.ok) process.exit(1);
}
