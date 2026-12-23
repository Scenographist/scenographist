// The focused review lane (.github/workflows/review-walkthrough.yml) must run
// exactly the specs its triggers name, and trigger on every local file those
// specs import and on the browser harness. Reads the repository only.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readFileSync(join(root, ".github/workflows/review-walkthrough.yml"), "utf8");
const HARNESS = [
  "package.json",
  "package-lock.json",
  "playwright.config.ts",
  "scripts/e2e-server.mjs",
  "scripts/e2e-diagnostics.mjs",
  "tests/e2e/registration-pacing.ts",
];

/** The quoted entries of the `paths:` list under one trigger. */
function paths(trigger) {
  const block = workflow.split(/\n  (?=\S)/).find((b) => b.startsWith(`${trigger}:`));
  assert.ok(block, `${trigger} trigger`);
  const list = block.split(/\n    paths:\n/)[1];
  assert.ok(list, `${trigger} paths`);
  return [...list.matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1]);
}
const covered = (list, file) => list.some((p) => (p.endsWith("/**") ? file.startsWith(p.slice(0, -2)) : p === file));
const runCommand = workflow.match(/- run: npx playwright test (.+)$/m);
const specs = runCommand ? runCommand[1].split(/\s+/).filter((a) => a.endsWith(".spec.ts")) : [];

/** Repository-relative files a spec imports at run time by relative path. */
function localImports(spec) {
  const source = readFileSync(join(root, spec), "utf8");
  // Type-only imports are erased before the browser or Worker runs anything.
  return [...source.matchAll(/^import (?!type )[^;]*?from '(\.{1,2}\/[^']+)'/gms)].map(([, p]) => {
    const base = normalize(join(dirname(spec), p));
    const file = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((f) => existsSync(join(root, f)));
    assert.ok(file, `${spec} imports ${p}, which does not exist`);
    return file;
  });
}

test("pull_request and push trigger on the same paths", () => {
  assert.deepEqual(paths("pull_request"), paths("push"));
});

test("the job runs every review spec its triggers name, and nothing else", () => {
  assert.ok(specs.length >= 5, "run command lists the lane's specs");
  for (const spec of specs) assert.ok(existsSync(join(root, spec)), `${spec} exists`);
  const named = paths("pull_request").filter((p) => p.endsWith(".spec.ts"));
  assert.deepEqual([...named].sort(), [...specs].sort());
  assert.match(runCommand[1], /--max-failures=1/);
  assert.doesNotMatch(runCommand[1], /--retries|--repeat-each/);
});

test("the shared fixtures, the browser harness and this check trigger the lane", () => {
  const list = paths("pull_request");
  for (const spec of specs) for (const file of localImports(spec)) assert.ok(covered(list, file), `${spec} → ${file} is not a trigger path`);
  for (const file of [...HARNESS, ".github/workflows/review-walkthrough.yml", "scripts/review-walkthrough-lane.test.mjs"])
    assert.ok(covered(list, file), `${file} is not a trigger path`);
  for (const p of list) assert.ok(existsSync(join(root, p.replace(/\/\*\*$/, ""))), `${p} exists`);
});

test("failure diagnostics stay scalar-only", () => {
  assert.match(workflow, /path: test-results\/public-summary\.json/);
  assert.doesNotMatch(workflow, /path: test-results\/?\s*$/m);
});
