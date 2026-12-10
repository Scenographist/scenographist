import { readFile, mkdir, writeFile, stat, appendFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

export async function writeDiagnostics(input, output) {
  let summary;
  try {
    if ((await stat(input)).size > 64 * 1024 * 1024)
      summary = {
        version: VERSION,
        available: false,
        reason: "report-too-large",
      };
    else {
      const report = JSON.parse(await readFile(input, "utf8"));
      summary =
        report &&
        Array.isArray(report.suites) &&
        report.stats &&
        ["expected", "unexpected", "flaky", "skipped"].every(
          (key) =>
            Number.isSafeInteger(report.stats[key]) &&
            report.stats[key] >= 0 &&
            report.stats[key] <= 1_000_000_000,
        )
          ? publicDiagnostics(report)
          : { version: VERSION, available: false, reason: "invalid-report" };
    }
  } catch {
    summary = {
      version: VERSION,
      available: false,
      reason: "missing-or-invalid-report",
    };
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(summary, null, 2) + "\n");
  return summary;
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
  const [input, output, flag, label] = process.argv.slice(2);
  if (!input || !output)
    throw new Error("Expected input report and output summary paths");
  const summary = await writeDiagnostics(input, output);
  if (flag === "--summary" && process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      summaryHeader + summaryLine(label ?? "", summary),
    );
}
