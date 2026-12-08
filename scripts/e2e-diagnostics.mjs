import { readFile, mkdir, writeFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
const location = (value) => {
  if (typeof value !== "string" || value.includes("..")) return "unknown-test";
  return /^(?:tests\/e2e\/)?[a-zA-Z0-9_-]+\.spec\.[jt]s$/.test(value)
    ? value
    : "unknown-test";
};

// Deliberately no arbitrary strings: reports may embed screenshots, traces,
// private URLs, DOM, stdout and error messages (including inline base64 bodies).
export function publicDiagnostics(report) {
  const failures = [];
  let visited = 0;
  function walk(suites, depth = 0) {
    if (!Array.isArray(suites) || depth > 20) return;
    for (const suite of suites) {
      if (++visited > 10_000) return;
      if (!suite || typeof suite !== "object") continue;
      for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
        for (const test of Array.isArray(spec?.tests) ? spec.tests : []) {
          for (const result of Array.isArray(test?.results)
            ? test.results
            : []) {
            if (failures.length >= 10_000) return;
            if (
              result &&
              result.status !== "passed" &&
              result.status !== "skipped"
            )
              failures.push({
                file: location(spec.file),
                line: count(spec.line),
                column: count(spec.column),
                status: statuses.has(result.status) ? result.status : "unknown",
                retry: count(result.retry),
                errorCount: count(
                  Array.isArray(result.errors) ? result.errors.length : 0,
                ),
              });
          }
        }
      }
      walk(suite.suites, depth + 1);
    }
  }
  walk(report?.suites);
  const stats = report?.stats;
  return {
    version: 1,
    available: true,
    stats: {
      expected: count(stats?.expected),
      unexpected: count(stats?.unexpected),
      flaky: count(stats?.flaky),
      skipped: count(stats?.skipped),
    },
    failures,
  };
}

export async function writeDiagnostics(input, output) {
  let summary;
  try {
    if ((await stat(input)).size > 64 * 1024 * 1024)
      summary = { version: 1, available: false, reason: "report-too-large" };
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
          : { version: 1, available: false, reason: "invalid-report" };
    }
  } catch {
    summary = {
      version: 1,
      available: false,
      reason: "missing-or-invalid-report",
    };
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(summary, null, 2) + "\n");
  return summary;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output)
    throw new Error("Expected input report and output summary paths");
  await writeDiagnostics(input, output);
}
