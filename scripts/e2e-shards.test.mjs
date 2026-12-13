import test from "node:test";
import assert from "node:assert/strict";
import { checkPartition, listed } from "./e2e-shards.mjs";

const report = (specs) => ({
  suites: [{ title: "PRIVATE", specs, suites: [] }],
});
const spec = (id, file, timeout = 60_000, expectedStatus = "passed") => ({
  id,
  file,
  title: "PRIVATE_TITLE",
  tests: [{ projectId: "", timeout, expectedStatus, annotations: [] }],
});
const all = listed(
  report([spec("a", "a.spec.ts"), spec("b", "a.spec.ts"), spec("c", "b.spec.ts")]),
);

test("an exact partition of discovery passes with scalar counts only", () => {
  const result = checkPartition(all, [all.slice(0, 1), all.slice(1)]);
  assert.deepEqual(result, {
    ok: true,
    tests: 3,
    files: 2,
    shards: [
      { tests: 1, files: 1 },
      { tests: 2, files: 2 },
    ],
    duplicated: 0,
    missing: 0,
    extra: 0,
    changed: 0,
  });
  assert.equal(JSON.stringify(result).includes("PRIVATE"), false);
});

test("missing, duplicated, extra or re-timed tests break the partition", () => {
  assert.equal(checkPartition(all, [all.slice(0, 1), all.slice(2)]).missing, 1);
  assert.equal(checkPartition(all, [all.slice(0, 2), all.slice(1)]).duplicated, 1);
  const stray = listed(report([spec("z", "z.spec.ts")]));
  assert.equal(checkPartition(all, [all, stray]).extra, 1);
  const retimed = listed(report([spec("c", "b.spec.ts", 150_000)]));
  const skipped = listed(report([spec("c", "b.spec.ts", 60_000, "skipped")]));
  for (const changed of [retimed, skipped]) {
    const result = checkPartition(all, [all.slice(0, 2), changed]);
    assert.equal(result.changed, 1);
    assert.equal(result.ok, false);
  }
  assert.equal(checkPartition([], [[], []]).ok, false);
});

// ---- #484 / #483: one shard total, and the plan each shard is held to ------
import { planOf, totalProblem } from "./e2e-shards.mjs";
import { assignmentDigest } from "./ci/shards.mjs";

test("the weight count must equal the shard total; there is no default total", () => {
  assert.equal(totalProblem(2, "40:60"), null);
  assert.equal(totalProblem(2, null), null);
  assert.equal(totalProblem(3, "30:30:40"), null);
  // The audit's altered copies: denominator 3 with two weights, one slot with two weights.
  assert.equal(totalProblem(3, "40:60"), "PWTEST_SHARD_WEIGHTS has 2 weight(s) for 3 shard(s)");
  assert.equal(totalProblem(1, "40:60"), "PWTEST_SHARD_WEIGHTS has 2 weight(s) for 1 shard(s)");
  assert.equal(totalProblem(2, "40;60"), "PWTEST_SHARD_WEIGHTS must be colon-separated integers");
  for (const total of [NaN, 0, 9, 1.5, undefined])
    assert.equal(totalProblem(total, null), "Expected a shard total from 1 to 8");
});

test("the plan lists every slot's ids and a digest of the complete assignment, nothing else", () => {
  const hex = (id, file) => spec(id, file);
  const tests = listed(
    report([hex("aa-01", "a.spec.ts"), hex("bb-02", "a.spec.ts"), hex("cc-03", "b.spec.ts")]),
  );
  const plan = planOf([tests.slice(0, 1), tests.slice(1).reverse()]);
  assert.deepEqual(plan, {
    version: 1,
    total: 2,
    tests: 3,
    assignment: [["aa-01|"], ["bb-02|", "cc-03|"]],
    digest: assignmentDigest(2, [["aa-01|"], ["bb-02|", "cc-03|"]]),
  });
  assert.equal(JSON.stringify(plan).includes("PRIVATE"), false);
  // A different split of the same tests is a different plan.
  assert.notEqual(planOf([tests.slice(0, 2), tests.slice(2)]).digest, plan.digest);
  // Ids that are not Playwright ids (a title, say) never reach the plan.
  assert.throws(() => planOf([listed(report([spec("PRIVATE TITLE", "a.spec.ts")]))]));
});
