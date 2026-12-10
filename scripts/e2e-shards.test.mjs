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
