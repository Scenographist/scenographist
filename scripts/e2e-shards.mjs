// Proves that the studio-e2e shards partition Playwright's own discovery:
// every discovered test runs in exactly one shard, and sharding changes no
// test's timeout, expected status (static skips) or annotations.
// Prints scalar counts only; titles and paths stay in this process.
import { spawnSync } from "node:child_process";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { TEST_ID, assignmentDigest } from "./ci/shards.mjs";

// One entry per (spec, project): Playwright's own test identity plus the
// per-test settings sharding must not change.
export function listed(report) {
  const tests = [];
  const walk = (suites, depth = 0) => {
    if (!Array.isArray(suites) || depth > 20) return;
    for (const suite of suites) {
      for (const spec of suite?.specs ?? [])
        for (const test of spec?.tests ?? [])
          tests.push({
            id: `${spec.id}|${test.projectId ?? ""}`,
            file: String(spec.file),
            settings: JSON.stringify([
              test.timeout,
              test.expectedStatus,
              test.annotations ?? [],
            ]),
          });
      walk(suite?.suites, depth + 1);
    }
  };
  walk(report?.suites);
  return tests;
}

export function checkPartition(all, shards) {
  const expected = new Map(all.map((t) => [t.id, t]));
  const seen = new Map();
  let changed = 0,
    extra = 0;
  for (const shard of shards)
    for (const t of shard) {
      seen.set(t.id, (seen.get(t.id) ?? 0) + 1);
      const base = expected.get(t.id);
      if (!base) extra++;
      else if (base.settings !== t.settings) changed++;
    }
  const duplicated = [...seen.values()].filter((n) => n > 1).length;
  const missing = [...expected.keys()].filter((id) => !seen.has(id)).length;
  return {
    ok:
      all.length > 0 &&
      expected.size === all.length &&
      !duplicated &&
      !missing &&
      !extra &&
      !changed,
    tests: all.length,
    files: new Set(all.map((t) => t.file)).size,
    shards: shards.map((s) => ({
      tests: s.length,
      files: new Set(s.map((t) => t.file)).size,
    })),
    duplicated,
    missing,
    extra,
    changed,
  };
}

// The shard total and the weight count must be the same number: both come
// from the studio-e2e-shard matrix (scripts/ci/shards.mjs). Returns the reason
// the arguments are unusable, or null.
export function totalProblem(total, weights) {
  if (!Number.isSafeInteger(total) || total < 1 || total > 8)
    return "Expected a shard total from 1 to 8";
  if (weights === null || weights === undefined) return null;
  if (!/^\d{1,3}(?::\d{1,3}){0,7}$/.test(weights))
    return "PWTEST_SHARD_WEIGHTS must be colon-separated integers";
  const count = weights.split(":").length;
  return count === total
    ? null
    : `PWTEST_SHARD_WEIGHTS has ${count} weight(s) for ${total} shard(s)`;
}

// The complete assignment this runner computed: every slot's test ids and a
// digest of all of them. scripts/e2e-diagnostics.mjs compares one slot with
// what that shard executed; the studio-e2e job compares the digests.
export function planOf(shards) {
  const assignment = shards.map((s) => s.map((t) => t.id).sort());
  const total = assignment.length;
  if (assignment.flat().some((id) => !TEST_ID.test(id)))
    throw new Error("A listed test id is not a Playwright id");
  return {
    version: 1,
    total,
    tests: assignment.flat().length,
    assignment,
    digest: assignmentDigest(total, assignment),
  };
}

function list(args, env) {
  const run = spawnSync(
    "npx",
    ["playwright", "test", "--list", "--reporter=json", ...args],
    { encoding: "utf8", env, maxBuffer: 256 * 1024 * 1024 },
  );
  if (run.status !== 0)
    throw new Error(`playwright --list exited with ${run.status}`);
  return listed(JSON.parse(run.stdout));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  // No default: the total is passed from the matrix (strategy.job-total).
  const [totalArg, flag, planPath] = process.argv.slice(2);
  const total = /^\d+$/.test(totalArg ?? "") ? Number(totalArg) : NaN;
  const weights = process.env.PWTEST_SHARD_WEIGHTS ?? null;
  const problem = totalProblem(total, weights);
  if (problem) throw new Error(problem);
  if (flag !== undefined && (flag !== "--plan" || !planPath))
    throw new Error("Usage: e2e-shards.mjs <total> [--plan <file>]");
  const plain = { ...process.env };
  delete plain.PWTEST_SHARD_WEIGHTS;
  const all = list([], plain);
  const shardsOf = (env) =>
    Array.from({ length: total }, (_, i) =>
      list([`--shard=${i + 1}/${total}`], env),
    );
  const shards = shardsOf(process.env);
  const result = checkPartition(all, shards);
  if (planPath && result.ok) {
    await mkdir(dirname(resolve(planPath)), { recursive: true });
    await writeFile(planPath, JSON.stringify(planOf(shards)) + "\n");
  }
  // Weights only move the boundary; report whether this Playwright honoured them.
  const weightsApplied =
    weights === null
      ? null
      : JSON.stringify(checkPartition(all, shardsOf(plain)).shards) !==
        JSON.stringify(result.shards);
  const summary = { ...result, weights, weightsApplied };
  console.log(JSON.stringify(summary));
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `Shard partition: ${result.ok ? "exact" : "BROKEN"}, ${result.tests} tests in ${result.files} files; ` +
        result.shards
          .map((s, i) => `shard ${i + 1}: ${s.tests} tests/${s.files} files`)
          .join(", ") +
        (weights === null ? "" : `; weights ${weights} applied: ${weightsApplied}`) +
        "\n\n",
    );
  if (weights !== null && !weightsApplied)
    console.log(
      "::warning::PWTEST_SHARD_WEIGHTS was ignored; shards fall back to Playwright's even split",
    );
  if (!result.ok) process.exit(1);
}
