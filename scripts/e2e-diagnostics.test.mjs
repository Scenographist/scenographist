import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERSION,
  publicDiagnostics,
  summaryLine,
  writeDiagnostics,
} from "./e2e-diagnostics.mjs";

test("incomplete report metadata cannot masquerade as a zero-failure run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "e2e-diagnostics-"));
  try {
    const input = join(dir, "report.json"),
      output = join(dir, "summary.json");
    for (const report of [
      {},
      { suites: [], stats: {} },
      {
        suites: [],
        stats: { expected: -1, unexpected: 0, flaky: 0, skipped: 0 },
      },
    ]) {
      await writeFile(input, JSON.stringify(report));
      assert.deepEqual(await writeDiagnostics(input, output), {
        version: VERSION,
        available: false,
        reason: "invalid-report",
      });
    }
    await writeFile(
      input,
      JSON.stringify({
        suites: [],
        stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 0 },
      }),
    );
    assert.equal((await writeDiagnostics(input, output)).available, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("public diagnostics retain failure locations but exclude all private evidence", () => {
  const privateData = "PRIVATE_IMAGE_URL_AND_BASE64";
  const result = publicDiagnostics({
    stats: { unexpected: 1 },
    errors: [privateData],
    suites: [
      {
        title: privateData,
        suites: [
          {
            specs: [
              {
                file: "tests/e2e/studio.spec.ts",
                line: 42,
                column: 3,
                title: privateData,
                tests: [
                  {
                    title: privateData,
                    results: [
                      {
                        status: "failed",
                        retry: 1,
                        errors: [{ message: privateData }],
                        stdout: [privateData],
                        stderr: [privateData],
                        attachments: [
                          {
                            body: privateData,
                            path: privateData,
                            contentType: "image/png",
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.deepEqual(result.failures, [
    {
      file: "tests/e2e/studio.spec.ts",
      line: 42,
      column: 3,
      status: "failed",
      retry: 1,
      errorCount: 1,
    },
  ]);
  assert.equal(JSON.stringify(result).includes(privateData), false);
  assert.deepEqual(result.stats, {
    expected: 0,
    unexpected: 1,
    flaky: 0,
    skipped: 0,
  });
});

test("unsafe report strings and non-finite numbers cannot enter the public summary", () => {
  for (const file of [
    "https://private.example/artboard.png",
    "/Users/private/test.spec.ts",
    "../private.spec.ts",
  ]) {
    const summary = publicDiagnostics({
      stats: { expected: Infinity },
      suites: [
        {
          specs: [
            {
              file,
              line: -1,
              tests: [{ results: [{ status: "private-secret", retry: NaN }] }],
            },
          ],
        },
      ],
    });
    assert.equal(summary.failures[0].file, "unknown-test");
    assert.equal(summary.failures[0].status, "unknown");
    assert.equal(summary.failures[0].line, 0);
    assert.equal(summary.failures[0].retry, 0);
    assert.equal(summary.stats.expected, 0);
  }
});

test("missing and truncated reports produce fixed diagnostics without leaking paths or content", async () => {
  const dir = await mkdtemp(join(tmpdir(), "e2e-diagnostics-"));
  try {
    const input = join(dir, "private-report.json");
    const output = join(dir, "public-summary.json");
    for (const content of [null, '{"PRIVATE_SECRET":']) {
      if (content !== null) await writeFile(input, content);
      await writeDiagnostics(input, output);
      assert.deepEqual(JSON.parse(await readFile(output, "utf8")), {
        version: VERSION,
        available: false,
        reason: "missing-or-invalid-report",
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const passingReport = (overrides = {}) => ({
  config: { shard: { current: 2, total: 2 } },
  stats: {
    duration: 61_234.5,
    expected: 2,
    unexpected: 0,
    flaky: 1,
    skipped: 1,
  },
  suites: [
    {
      title: "PRIVATE_TITLE",
      specs: [
        {
          file: "a.spec.ts",
          line: 3,
          column: 1,
          title: "PRIVATE_TITLE",
          tests: [
            { results: [{ status: "passed", duration: 1000.4 }] },
            {
              results: [
                { status: "failed", retry: 0, duration: 500 },
                { status: "passed", retry: 1, duration: 700 },
              ],
            },
          ],
        },
      ],
      suites: [
        {
          specs: [
            {
              file: "b.spec.ts",
              line: 9,
              column: 3,
              tests: [{ results: [{ status: "skipped", duration: 0 }] }],
            },
          ],
        },
      ],
    },
  ],
  ...overrides,
});

test("scalar durations, counts, skips and shard identity are reported for baselines", () => {
  const summary = publicDiagnostics(passingReport());
  assert.equal(summary.version, VERSION);
  assert.deepEqual(summary.shard, { current: 2, total: 2 });
  assert.equal(summary.durationMs, 61_235);
  assert.deepEqual(summary.counts, {
    tests: 3,
    results: 4,
    retries: 1,
    passed: 2,
    failed: 0,
    timedOut: 0,
    skipped: 1,
    interrupted: 0,
    unknown: 0,
    notRun: 0,
    expectedFailed: 0,
  });
  assert.equal(summary.outcome, "passed");
  assert.deepEqual(summary.files, [
    { file: "a.spec.ts", tests: 2, skipped: 0, durationMs: 2200 },
    { file: "b.spec.ts", tests: 1, skipped: 1, durationMs: 0 },
  ]);
  // The retried failure is still listed by location only.
  assert.deepEqual(summary.failures, [
    {
      file: "a.spec.ts",
      line: 3,
      column: 1,
      status: "failed",
      retry: 0,
      errorCount: 0,
    },
  ]);
  assert.equal(JSON.stringify(summary).includes("PRIVATE"), false);
  assert.equal(
    summaryLine("studio-e2e 2/2", summary),
    "| studio-e2e 2/2 | passed | 3 | 2 | 1 | 0 | 0 | 1 | 1.0 min |\n",
  );
});

test("absent diagnostics never read as a successful zero", async () => {
  // A real run with zero tests is available and reports measured zeros.
  const empty = publicDiagnostics({
    stats: { duration: 0, expected: 0, unexpected: 0, flaky: 0, skipped: 0 },
    suites: [],
  });
  assert.equal(empty.available, true);
  assert.equal(empty.durationMs, 0);
  assert.equal(empty.counts.tests, 0);
  assert.equal(
    summaryLine("experience", empty),
    "| experience | empty | 0 | 0 | 0 | 0 | 0 | 0 | 0.0 min |\n",
  );
  // Missing duration, shard or unrun tests stay null/uncounted, not zero.
  const partial = publicDiagnostics(
    passingReport({
      config: { shard: { current: 3, total: 2 } },
      stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 0 },
      suites: [{ specs: [{ file: "c.spec.ts", tests: [{ results: [] }] }] }],
    }),
  );
  assert.equal(partial.durationMs, null);
  assert.equal(partial.shard, null);
  assert.equal(partial.counts.tests, 1);
  assert.equal(partial.counts.results, 0);
  assert.equal(partial.counts.passed + partial.counts.unknown, 0);
  assert.equal(partial.counts.notRun, 1);
  assert.equal(partial.outcome, "incomplete");
  assert.match(summaryLine("x", partial), /\| n\/a \|$/m);
  // A missing report is unavailable, with the reason and no numbers at all.
  const dir = await mkdtemp(join(tmpdir(), "e2e-diagnostics-"));
  try {
    const summary = await writeDiagnostics(
      join(dir, "absent.json"),
      join(dir, "out.json"),
    );
    assert.equal(summary.available, false);
    assert.equal("counts" in summary || "durationMs" in summary, false);
    assert.equal(
      summaryLine("experience", summary),
      "| experience | unavailable (missing-or-invalid-report) | | | | | | | |\n",
    );
    assert.equal(
      summaryLine("<img src=x>", { available: false, reason: "<b>" }),
      "| browser suite | unavailable (unknown) | | | | | | | |\n",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unsafe durations and file names cannot enter per-file baselines", () => {
  const summary = publicDiagnostics({
    stats: { duration: Infinity },
    suites: [
      {
        specs: [
          {
            file: "/Users/private/secret.spec.ts",
            tests: [{ results: [{ status: "passed", duration: -5 }] }],
          },
          {
            file: "ok.spec.ts",
            tests: [{ results: [{ status: "passed", duration: "9" }] }],
          },
        ],
      },
    ],
  });
  assert.equal(summary.durationMs, null);
  assert.deepEqual(summary.files, [
    { file: "ok.spec.ts", tests: 1, skipped: 0, durationMs: 0 },
    { file: "unknown-test", tests: 1, skipped: 0, durationMs: 0 },
  ]);
});

test("a cancelled run reads as incomplete, never as a pass with skips", () => {
  // Shape of a real report after SIGINT mid-run (Playwright 1.65): two passed,
  // one interrupted, ten never started, and stats that count all eleven as
  // skipped with nothing unexpected.
  const notStarted = Array.from({ length: 10 }, () => ({ results: [] }));
  const summary = publicDiagnostics({
    stats: { duration: 44_943, expected: 2, unexpected: 0, flaky: 0, skipped: 11 },
    suites: [
      {
        specs: [
          {
            file: "gltf-decoders.spec.ts",
            line: 46,
            column: 40,
            tests: [
              { results: [{ status: "passed", duration: 6400 }] },
              { results: [{ status: "passed", duration: 6000 }] },
              { results: [{ status: "interrupted", duration: 3400 }] },
            ],
          },
          { file: "large-scene-recovery.spec.ts", tests: notStarted },
        ],
      },
    ],
  });
  assert.equal(summary.outcome, "incomplete");
  assert.equal(summary.counts.interrupted, 1);
  assert.equal(summary.counts.notRun, 10);
  assert.equal(summary.counts.skipped, 0);
  assert.equal(
    summaryLine("studio-e2e 1/2", summary),
    "| studio-e2e 1/2 | incomplete | 13 | 2 | 0 | 0 | 11 | 0 | 0.7 min |\n",
  );
  // A failure outranks an interruption.
  const failed = publicDiagnostics({
    stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
    suites: [{ specs: [{ file: "a.spec.ts", tests: [{ results: [{ status: "failed" }] }, { results: [] }] }] }],
  });
  assert.equal(failed.outcome, "failed");
});

test("test.fail() that fails is expected, not a failure, and one that passes is", () => {
  // Shape of a local Playwright 1.65 run with one test.fail() (stats unexpected 0),
  // as in confirm-refusal.spec.ts on main.
  const report = (knownBugStatus, unexpected) => ({
    stats: { duration: 500, expected: 2 - unexpected, unexpected, flaky: 0, skipped: 0 },
    suites: [{ specs: [
      { file: "x.spec.ts", line: 2, column: 5, tests: [{ expectedStatus: "passed", status: "expected", results: [{ status: "passed", duration: 10 }] }] },
      { file: "x.spec.ts", line: 3, column: 6, tests: [{ expectedStatus: "failed", status: unexpected ? "unexpected" : "expected", results: [{ status: knownBugStatus, duration: 10, errors: [{}] }] }] },
    ] }],
  });
  const asExpected = publicDiagnostics(report("failed", 0));
  assert.equal(asExpected.outcome, "passed");
  assert.equal(asExpected.counts.expectedFailed, 1);
  assert.equal(asExpected.counts.failed, 0);
  assert.deepEqual(asExpected.failures, []);
  assert.equal(summaryLine("studio-e2e 2/2", asExpected), "| studio-e2e 2/2 | passed | 2 | 1 (+1 expected to fail) | 0 | 0 | 0 | 0 | 0.0 min |\n");
  // The bug got fixed but the marker stayed: Playwright reports it unexpected, and so do we.
  const fixedUnmarked = publicDiagnostics(report("passed", 1));
  assert.equal(fixedUnmarked.outcome, "failed");
  assert.equal(fixedUnmarked.counts.failed, 1);
  assert.equal(fixedUnmarked.counts.expectedFailed, 0);
});

// ---- #464: a shard that reported nothing, or only skips, must fail ----------
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  checkReport,
  diagnose,
  loadApprovedSkips,
  problemText,
} from "./e2e-diagnostics.mjs";
import { assignmentDigest } from "./ci/shards.mjs";

const SKIP_REASON = "opt-in: SYNTHETIC_HARNESS=1";
const approved = [{ file: "harness.spec.ts", reason: SKIP_REASON, max: 2 }];
const skipNote = (description) => ({
  type: "skip",
  description,
  location: { file: "/PRIVATE/path/harness.spec.ts", line: 1, column: 1 },
});
// One synthetic case: status "passed" or "skipped" (with a reason), by id.
const kase = (id, file, line, status = "passed", reason) => ({
  id,
  file,
  line,
  column: 1,
  title: "PRIVATE_TITLE",
  tests: [
    {
      projectId: "",
      expectedStatus: status === "skipped" ? "skipped" : "passed",
      annotations: reason === undefined ? [] : [skipNote(reason)],
      results: [{ status, duration: 10, retry: 0 }],
    },
  ],
});
const synthetic = (specs, shard = { current: 1, total: 2 }) => ({
  config: { shard },
  stats: {
    expected: specs.filter((s) => s.tests[0].results[0]?.status === "passed").length,
    unexpected: 0,
    flaky: 0,
    skipped: specs.filter((s) => s.tests[0].results[0]?.status === "skipped").length,
  },
  suites: [{ title: "PRIVATE", specs, suites: [] }],
});
// Two passes and one approved skip: the normal shape of a shard report.
const normal = () =>
  synthetic([
    kase("aa-01", "a.spec.ts", 3),
    kase("bb-02", "a.spec.ts", 9),
    kase("cc-03", "harness.spec.ts", 5, "skipped", SKIP_REASON),
  ]);
const planFor = (first, second = ["dd-04|"]) => ({
  version: 1,
  total: 2,
  tests: first.length + second.length,
  assignment: [first, second],
  digest: assignmentDigest(2, [first, second]),
});
const NORMAL_IDS = ["aa-01|", "bb-02|", "cc-03|"];
const codes = (check) => check.problems.map((p) => p.code);

test("a normal report with the approved skips passes", () => {
  const check = checkReport(normal(), { approved });
  assert.deepEqual(check, { ok: true, problems: [], record: null });
});

test("an empty suite fails, naming the cause", () => {
  const check = checkReport(synthetic([]), { approved });
  assert.deepEqual(codes(check), ["empty-suite"]);
  assert.match(problemText(check.problems[0]), /empty-suite: the report contains no tests/);
});

test("an all-skipped report fails even when every skip is approved", () => {
  const check = checkReport(
    synthetic([
      kase("aa-01", "harness.spec.ts", 3, "skipped", SKIP_REASON),
      kase("bb-02", "harness.spec.ts", 9, "skipped", SKIP_REASON),
    ]),
    { approved },
  );
  assert.deepEqual(codes(check), ["all-skipped"]);
  assert.match(problemText(check.problems[0]), /all-skipped: every test in the report was skipped/);
});

test("one duplicate test id fails and names the id", () => {
  const report = normal();
  report.suites[0].specs.push(kase("aa-01", "b.spec.ts", 7));
  const check = checkReport(report, { approved });
  assert.deepEqual(check.problems, [
    { code: "duplicate-test-id", id: "aa-01|", file: "b.spec.ts", line: 7 },
  ]);
  assert.match(problemText(check.problems[0]), /duplicate-test-id: .*\[id aa-01\|, b\.spec\.ts:7\]/);
});

test("one unexpected skip fails and names the spec, never the reason", () => {
  for (const spec of [
    // A reason nobody approved.
    kase("dd-04", "a.spec.ts", 21, "skipped", "PRIVATE new reason"),
    // An approved reason, but in a spec it was not approved for.
    kase("dd-04", "a.spec.ts", 21, "skipped", SKIP_REASON),
    // A skip with no recorded reason at all.
    kase("dd-04", "harness.spec.ts", 21, "skipped"),
  ]) {
    const report = normal();
    report.suites[0].specs.push(spec);
    const check = checkReport(report, { approved });
    assert.deepEqual(check.problems, [
      { code: "unapproved-skip", file: spec.file, line: 21 },
    ]);
    assert.equal(JSON.stringify(check).includes("PRIVATE"), false);
    assert.match(problemText(check.problems[0]), /unapproved-skip: .*e2e-approved-skips\.json/);
  }
  // Two reasons on one test: both must be approved.
  const report = normal();
  const mixed = kase("dd-04", "harness.spec.ts", 21, "skipped", SKIP_REASON);
  mixed.tests[0].results[0].annotations = [skipNote("another reason")];
  report.suites[0].specs.push(mixed);
  assert.deepEqual(codes(checkReport(report, { approved })), ["unapproved-skip"]);
  // With no approved list, the normal report's own skip is unexpected too.
  assert.deepEqual(codes(checkReport(normal())), ["unapproved-skip"]);
});

test("a failed or interrupted run, or a test without an id, is not a completed run", () => {
  const failed = normal();
  failed.suites[0].specs[0].tests[0].results[0].status = "failed";
  assert.deepEqual(codes(checkReport(failed, { approved })), ["outcome-failed"]);
  const notRun = normal();
  notRun.suites[0].specs[1].tests[0].results = [];
  assert.deepEqual(codes(checkReport(notRun, { approved })), ["outcome-incomplete"]);
  const anonymous = normal();
  delete anonymous.suites[0].specs[0].id;
  assert.deepEqual(codes(checkReport(anonymous, { approved })), ["missing-test-id"]);
});

test("planned ids are compared with executed ids for the shard's own slot", () => {
  const good = checkReport(normal(), { approved, plan: planFor(NORMAL_IDS), shard: 1 });
  assert.equal(good.ok, true);
  assert.deepEqual(good.record, {
    version: 1,
    slot: 1,
    total: 2,
    digest: planFor(NORMAL_IDS).digest,
    planned: NORMAL_IDS,
    completed: NORMAL_IDS,
  });

  // Planned but never executed: absent from the report, or present with no result.
  const absent = checkReport(normal(), { approved, plan: planFor([...NORMAL_IDS, "ee-05|"]), shard: 1 });
  assert.deepEqual(absent.problems, [{ code: "planned-not-executed", id: "ee-05|" }]);
  const idle = normal();
  idle.suites[0].specs[1].tests[0].results = [];
  assert.deepEqual(
    checkReport(idle, { approved, plan: planFor(NORMAL_IDS), shard: 1 }).problems,
    [{ code: "outcome-incomplete" }, { code: "planned-not-executed", id: "bb-02|" }],
  );

  // Executed but planned for the other slot.
  const stray = checkReport(normal(), { approved, plan: planFor(["aa-01|", "bb-02|"], ["cc-03|"]), shard: 1 });
  assert.deepEqual(stray.problems, [
    { code: "executed-not-planned", id: "cc-03|", file: "harness.spec.ts", line: 5 },
  ]);
  assert.match(problemText(stray.problems[0]), /executed-not-planned: .*id cc-03\|/);

  // The report says it is shard 1 of 2; holding it to slot 2 fails.
  const other = checkReport(normal(), { approved, plan: planFor(["dd-04|"], NORMAL_IDS), shard: 2 });
  assert.deepEqual(codes(other), ["shard-mismatch"]);
  // A report produced without --shard cannot stand in for a slot.
  const unsharded = normal();
  unsharded.config.shard = null;
  assert.deepEqual(codes(checkReport(unsharded, { approved, plan: planFor(NORMAL_IDS), shard: 1 })), ["shard-mismatch"]);
});

test("a missing or tampered plan fails instead of skipping the comparison", () => {
  assert.deepEqual(codes(checkReport(normal(), { approved, plan: null, shard: 1 })), ["plan-missing"]);
  const tampered = { ...planFor(NORMAL_IDS), assignment: [["aa-01|"], ["dd-04|"]] };
  assert.deepEqual(codes(checkReport(normal(), { approved, plan: tampered, shard: 1 })), ["plan-invalid"]);
  const named = planFor(["PRIVATE title"]);
  assert.deepEqual(codes(checkReport(normal(), { approved, plan: named, shard: 1 })), ["plan-invalid"]);
  for (const shard of [0, 3, NaN, undefined])
    assert.deepEqual(codes(checkReport(normal(), { approved, plan: planFor(NORMAL_IDS), shard })), ["plan-slot-invalid"]);
});

test("the written summary carries the verdict and the shard record, with scalars and ids only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "e2e-diagnostics-"));
  try {
    const input = join(dir, "report.json"),
      output = join(dir, "out", "summary.json"),
      plan = join(dir, "plan.json");
    await writeFile(input, JSON.stringify(normal()));
    await writeFile(plan, JSON.stringify(planFor(NORMAL_IDS)));
    const env = { GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "9001", GITHUB_RUN_ATTEMPT: "2" };
    const { summary, check } = await diagnose(input, output, { approved, plan, shard: 1, env });
    assert.equal(check.ok, true);
    assert.deepEqual(summary.check, { ok: true, problems: [] });
    assert.deepEqual(summary.record, {
      version: 1,
      slot: 1,
      total: 2,
      digest: planFor(NORMAL_IDS).digest,
      planned: NORMAL_IDS,
      completed: NORMAL_IDS,
      commit: "a".repeat(40),
      run: "9001",
      attempt: 2,
      verified: true,
    });
    const written = await readFile(output, "utf8");
    assert.deepEqual(JSON.parse(written), summary);
    assert.equal(written.includes("PRIVATE"), false);
    assert.equal(written.includes(SKIP_REASON), false);

    // Unusable identity values are dropped, and an unverified shard says so.
    await writeFile(plan, JSON.stringify(planFor([...NORMAL_IDS, "ee-05|"])));
    const bad = await diagnose(input, output, {
      approved,
      plan,
      shard: 1,
      env: { GITHUB_SHA: "PRIVATE", GITHUB_RUN_ID: "x", GITHUB_RUN_ATTEMPT: "" },
    });
    assert.equal(bad.summary.record.verified, false);
    assert.deepEqual(
      [bad.summary.record.commit, bad.summary.record.run, bad.summary.record.attempt],
      [null, null, null],
    );
    // A plan path that does not exist is a failure, not a skipped comparison.
    const gone = await diagnose(input, output, { approved, plan: join(dir, "none.json"), shard: 1, env });
    assert.deepEqual(gone.summary.check.problems, [{ code: "plan-missing" }]);
    assert.equal(gone.summary.record, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI: each synthetic report exits 1 with a message naming the cause; the normal one exits 0", async () => {
  const cli = fileURLToPath(new URL("./e2e-diagnostics.mjs", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "e2e-diagnostics-"));
  try {
    const output = join(dir, "summary.json");
    const run = async (report, extra = []) => {
      const input = join(dir, "report.json");
      await rm(input, { force: true });
      if (report !== undefined)
        await writeFile(input, typeof report === "string" ? report : JSON.stringify(report));
      const out = spawnSync(process.execPath, [cli, input, output, ...extra], {
        encoding: "utf8",
        env: { PATH: process.env.PATH },
      });
      assert.equal(out.stdout.includes("PRIVATE") || out.stderr.includes("PRIVATE"), false);
      return out;
    };
    // The repository's approved list is used here; give the normal report a skip from it.
    const [entry] = await loadApprovedSkips();
    const real = synthetic([
      kase("aa-01", "a.spec.ts", 3),
      kase("bb-02", "a.spec.ts", 9),
      kase("cc-03", entry.file, 5, "skipped", entry.reason),
    ]);
    const ok = await run(real);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stderr, "");
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")).check, { ok: true, problems: [] });

    const duplicate = normal();
    duplicate.suites[0].specs = [kase("aa-01", "a.spec.ts", 3), kase("aa-01", "a.spec.ts", 9)];
    const unexpected = synthetic([
      kase("aa-01", "a.spec.ts", 3),
      kase("bb-02", "a.spec.ts", 9, "skipped", "PRIVATE unapproved reason"),
    ]);
    for (const [report, cause] of [
      [undefined, /missing-report: .*\(missing-or-invalid-report\)/],
      ["{truncated", /missing-report: .*\(missing-or-invalid-report\)/],
      [{ suites: "none" }, /missing-report: .*\(invalid-report\)/],
      [synthetic([]), /empty-suite: /],
      [synthetic([kase("aa-01", entry.file, 3, "skipped", entry.reason)]), /all-skipped: /],
      [duplicate, /duplicate-test-id: .*id aa-01\|/],
      [unexpected, /unapproved-skip: .*a\.spec\.ts:9/],
    ]) {
      const out = await run(report);
      assert.equal(out.status, 1, String(cause));
      assert.match(out.stderr, cause);
      assert.match(out.stderr, /^::error::e2e-diagnostics: /);
      assert.equal(JSON.parse(await readFile(output, "utf8")).check.ok, false);
    }

    // With a plan: the slot's ids must match, and --plan needs --shard.
    const plan = join(dir, "plan.json");
    await writeFile(plan, JSON.stringify(planFor(NORMAL_IDS)));
    assert.equal((await run(real, ["--plan", plan, "--shard", "1"])).status, 0);
    await writeFile(plan, JSON.stringify(planFor(["aa-01|", "bb-02|", "cc-03|", "ee-05|"])));
    const short = await run(real, ["--plan", plan, "--shard", "1", "--summary", "studio-e2e 1/2"]);
    assert.equal(short.status, 1);
    assert.match(short.stderr, /planned-not-executed: .*id ee-05\|/);
    assert.match((await run(real, ["--plan", join(dir, "none.json"), "--shard", "1"])).stderr, /plan-missing: /);
    assert.notEqual((await run(real, ["--plan", plan])).status, 0);
    assert.notEqual((await run(real, ["--unknown", "x"])).status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the approved skip list is explicit and every entry is a real test.skip() reason in that spec", async () => {
  const list = await loadApprovedSkips();
  assert.ok(list.length > 0);
  assert.equal(new Set(list.map((e) => `${e.file}\n${e.reason}`)).size, list.length);
  for (const { file, reason } of list) {
    const source = readFileSync(new URL(`../tests/e2e/${file}`, import.meta.url), "utf8");
    assert.ok(
      source.split("\n").some((line) => line.includes("test.skip(") && line.includes(`'${reason}'`)),
      `${file}: ${reason}`,
    );
  }
  for (const { max } of list) assert.ok(Number.isSafeInteger(max) && max >= 1, "max");
  const dir = await mkdtemp(join(tmpdir(), "e2e-diagnostics-"));
  try {
    const path = join(dir, "skips.json");
    await writeFile(path, JSON.stringify({ approved: [{ file: "a.spec.ts", reason: "r", max: 3 }] }));
    assert.deepEqual(await loadApprovedSkips(path), [{ file: "a.spec.ts", reason: "r", max: 3 }]);
    for (const bad of [
      {},
      { approved: [{ file: "a.spec.ts" }] },
      { approved: [{ file: "../x", reason: "r", max: 1 }] },
      // A count is required: an entry without one would approve any number of skips.
      { approved: [{ file: "a.spec.ts", reason: "r" }] },
      { approved: [{ file: "a.spec.ts", reason: "r", max: 0 }] },
      { approved: [{ file: "a.spec.ts", reason: "r", max: "3" }] },
      { approved: [{ file: "a.spec.ts", reason: "r", max: 1001 }] },
    ]) {
      await writeFile(path, JSON.stringify(bad));
      await assert.rejects(loadApprovedSkips(path));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an approved reason covers its max and no more: one pass and 500 approved-reason skips fail", () => {
  const skips = (n) =>
    Array.from({ length: n }, (_, i) =>
      kase(`${(i + 16).toString(16)}-ff`, "harness.spec.ts", 10 + i, "skipped", SKIP_REASON),
    );
  // Exactly the approved number passes.
  assert.equal(checkReport(synthetic([kase("aa-01", "a.spec.ts", 3), ...skips(2)]), { approved }).ok, true);
  // One more test taking the approved reason is named by its spec and line.
  const third = checkReport(synthetic([kase("aa-01", "a.spec.ts", 3), ...skips(3)]), { approved });
  assert.deepEqual(third.problems, [{ code: "skip-count-exceeded", file: "harness.spec.ts", line: 12 }]);
  assert.match(problemText(third.problems[0]), /skip-count-exceeded: .*max.*harness\.spec\.ts:12/);
  // The audit's shape: 1 passed test and 500 skips carrying an approved reason.
  const flood = checkReport(synthetic([kase("aa-01", "a.spec.ts", 3), ...skips(500)]), { approved });
  assert.equal(flood.ok, false);
  assert.deepEqual([...new Set(codes(flood))], ["skip-count-exceeded"]);
  // Counts are per file and reason: another file's skips do not use this entry's allowance.
  const two = [...approved, { file: "other.spec.ts", reason: SKIP_REASON, max: 1 }];
  const mixed = synthetic([kase("aa-01", "a.spec.ts", 3), ...skips(2), kase("bb-02", "other.spec.ts", 4, "skipped", SKIP_REASON)]);
  assert.equal(checkReport(mixed, { approved: two }).ok, true);
  // An entry without a count approves nothing.
  const uncounted = [{ file: "harness.spec.ts", reason: SKIP_REASON }];
  assert.deepEqual(codes(checkReport(normal(), { approved: uncounted })), ["unapproved-skip"]);
});
