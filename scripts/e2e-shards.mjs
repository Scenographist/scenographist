// Proves that the studio-e2e shards partition Playwright's own discovery:
// every discovered test runs in exactly one shard, and sharding changes no
// test's timeout, expected status (static skips) or annotations.
// Prints scalar counts only; titles and paths stay in this process.
import { spawnSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
  const total = Number(process.argv[2] ?? 2);
  if (!Number.isSafeInteger(total) || total < 1 || total > 8)
    throw new Error("Expected a shard total from 1 to 8");
  const weights = process.env.PWTEST_SHARD_WEIGHTS ?? null;
  if (weights !== null && !/^\d{1,3}(?::\d{1,3}){0,7}$/.test(weights))
    throw new Error("PWTEST_SHARD_WEIGHTS must be colon-separated integers");
  const plain = { ...process.env };
  delete plain.PWTEST_SHARD_WEIGHTS;
  const all = list([], plain);
  const shardsOf = (env) =>
    Array.from({ length: total }, (_, i) =>
      list([`--shard=${i + 1}/${total}`], env),
    );
  const result = checkPartition(all, shardsOf(process.env));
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
