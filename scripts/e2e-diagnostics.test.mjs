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
