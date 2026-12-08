import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicDiagnostics, writeDiagnostics } from "./e2e-diagnostics.mjs";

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
        version: 1,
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
        version: 1,
        available: false,
        reason: "missing-or-invalid-report",
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
