// The Experience Studio workflow must run exactly the specs its path filter
// names, and must re-run when the shared harness those specs use changes.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, posix, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const workflow = await readFile(
  join(root, ".github/workflows/experience-studio.yml"),
  "utf8",
);

// Path filters of one event, in order.
function paths(event) {
  const block = workflow.split(/^  (?=\w)/m).find((b) => b.startsWith(event + ":"));
  assert.ok(block, `missing ${event} trigger`);
  return [...block.matchAll(/^\s+- '([^']+)'$/gm)].map((m) => m[1]);
}
const pullRequest = paths("pull_request");
const push = paths("push");
const triggered = (files) =>
  files.some((f) => pullRequest.some((glob) => posix.matchesGlob(f, glob)));
const command = workflow.match(/npx playwright test '([^']+)'/);
assert.ok(command, "journey command must select specs by one quoted pattern");
const selection = new RegExp(command[1]);
const specGlob = "tests/e2e/experience-journey*.spec.ts";

function listFiles(configDir, args = []) {
  const run = spawnSync(
    "npx",
    ["playwright", "test", "--list", "--reporter=json", ...args, command[1]],
    { cwd: configDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(run.status, 0, "playwright --list must find the journey specs");
  const files = new Set();
  const walk = (suites) => {
    for (const s of suites ?? []) {
      for (const spec of s.specs ?? []) files.add(spec.file);
      walk(s.suites);
    }
  };
  walk(JSON.parse(run.stdout).suites);
  return [...files].sort();
}

test("pull request and push triggers are identical and include the shared harness", () => {
  assert.deepEqual(push, pullRequest);
  assert.ok(pullRequest.includes(specGlob));
  for (const harness of [
    ".github/workflows/experience-studio.yml",
    "package.json",
    "package-lock.json",
    "playwright.config.ts",
    "scripts/e2e-server.mjs",
    "scripts/e2e-diagnostics.mjs",
    "scripts/e2e-selection.test.mjs",
    "tests/e2e/fixture-auth.ts",
    "tests/e2e/registration-pacing.ts",
    "tests/fixtures/experience/av.ts",
  ])
    assert.ok(triggered([harness]), `${harness} must trigger the journey run`);
  // A harness-only change set triggers; an unrelated one does not.
  assert.ok(triggered(["playwright.config.ts", "docs/deployment.md"]));
  assert.ok(!triggered(["docs/deployment.md", "tests/e2e/studio.spec.ts"]));
});

test("the selection pattern and the trigger glob agree on every candidate name", () => {
  const candidates = [
    "tests/e2e/experience-journey.spec.ts",
    "tests/e2e/experience-journey-integrity.spec.ts",
    "tests/e2e/experience-journey-new-case.spec.ts",
    "tests/e2e/experience-journey2.spec.ts",
    "tests/e2e/experience-geometry.spec.ts",
    "tests/e2e/experience-presets.spec.ts",
    "tests/e2e/experience-journey-helpers.ts",
    "tests/e2e/nested/experience-journey.spec.ts",
    "tests/e2e/experience-journey.spec.ts.snap",
  ];
  for (const file of candidates)
    assert.equal(
      selection.test(file),
      posix.matchesGlob(file, specGlob),
      `selection and trigger disagree on ${file}`,
    );
  assert.ok(selection.test("tests/e2e/experience-journey-new-case.spec.ts"));
  assert.ok(triggered(["tests/e2e/experience-journey-new-case.spec.ts"]));
});

test("Playwright discovery under the pattern equals the trigger glob on disk", async () => {
  const onDisk = (await readdir(join(root, "tests/e2e")))
    .filter((f) => posix.matchesGlob(`tests/e2e/${f}`, specGlob))
    .sort();
  assert.ok(onDisk.length >= 4);
  assert.deepEqual(listFiles(root), onDisk);
});

test("a new matching spec filename is picked up without editing the workflow", async () => {
  // A fixture tree with the repository layout, inside the checkout so that
  // @playwright/test resolves; test-results/ is ignored by git.
  const dir = join(root, "test-results", "selection-fixture");
  await rm(dir, { recursive: true, force: true });
  try {
    await mkdir(join(dir, "tests/e2e"), { recursive: true });
    await writeFile(
      join(dir, "playwright.config.mjs"),
      "export default { testDir: './tests/e2e' };\n",
    );
    const body =
      "import { test } from '@playwright/test';\ntest('fixture', () => {});\n";
    for (const name of [
      "experience-journey-new-case.spec.ts",
      "experience-geometry.spec.ts",
    ])
      await writeFile(join(dir, "tests/e2e", name), body);
    assert.deepEqual(listFiles(dir), ["experience-journey-new-case.spec.ts"]);
    assert.ok(
      triggered([relative(dir, join(dir, "tests/e2e/experience-journey-new-case.spec.ts"))]),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
