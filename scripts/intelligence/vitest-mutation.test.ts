// Mutation testing of Vitest suites (SCENO-INT-26, #606).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { REPLACEMENTS as NODE_REPLACEMENTS } from "./mutation.mjs";
import { digestOf } from "./repo-graph";
import { apply, mutateVitest, readReport, REPLACEMENTS, sites, validateVitestMutation, type VitestMutation } from "./vitest-mutation";

test("operators and booleans in code are sites; types, strings, comments and generics are not", () => {
  assert.deepEqual(REPLACEMENTS, NODE_REPLACEMENTS);
  const text = [
    "type On = true | false; interface Box { open: true }",
    "const list: Array<number> = []; // a && b",
    "export const ok = (a: number, b?: true) => a <= 1 && b !== undefined;",
    'const s = "a === b", t = `${1 < 2} && x`, u = false as boolean;',
  ].join("\n");
  const found = sites("shared/x.ts", text);
  assert.deepEqual(found.map((s) => [s.line, s.original]), [[3, "<="], [3, "&&"], [3, "!=="], [4, "<"], [4, "false"]]);
  assert.match(apply(text, found[0]), /=> a < 1 && b/);
  assert.equal(apply(text, found[4]).length, text.length - 1);
});

test("only a named test that failed counts as a failure", () => {
  const T = ["shared/a.test.ts"];
  const report = (status: string, ...each: string[]) => ({ testResults: [{ name: "/repo/shared/a.test.ts", status, assertionResults: each.map((s) => ({ status: s })) }] });
  assert.equal(readReport(report("passed", "passed", "skipped"), T), "passed");
  assert.equal(readReport(report("failed", "passed", "failed"), T), "failed");
  // The file did not load, a hook failed, everything was skipped, or another file was reported.
  for (const bad of [report("failed"), report("failed", "passed"), report("passed", "skipped"), { testResults: [] }, null, { testResults: [{ ...report("passed", "passed").testResults[0], name: "/repo/b.test.ts" }] }])
    assert.equal(readReport(bad, T), "error");
});

test("a real run separates killed, surviving, unloaded and untested mutants, and refuses edited files", async (t) => {
  const here = resolve(import.meta.dirname, "../.."), root = mkdtempSync(join(tmpdir(), "vitest-mutation-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file: string, text: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  put("shared/limit.ts", [
    "export const over = (n: number) => n > 10;",
    "export const both = (a: boolean, b: boolean) => a && b;",
    "if (over(0) === true) throw new Error('broken at load');",
  ].join("\n"));
  put("shared/other.ts", "export const other = 1 < 2;\n");
  put("client/src/limit.test.ts", 'import { expect, it } from "vitest";\nimport { both, over } from "../../shared/limit";\nit("over", () => { expect(over(11)).toBe(true); expect(over(9)).toBe(false); });\nit("both", () => { expect(both(true, false)).toBe(false); });\n');
  put("vitest.client.config.ts", 'export default { test: { include: ["client/**/*.test.ts"] } };\n');
  put("vitest.config.ts", "export default {};\n");
  put("package.json", '{ "type": "module" }\n');
  put(".gitignore", "node_modules\n");
  mkdirSync(join(root, "scripts/intelligence"), { recursive: true });
  copyFileSync(join(here, "scripts/intelligence/vitest-mutation.vitest.ts"), join(root, "scripts/intelligence/vitest-mutation.vitest.ts"));
  symlinkSync(join(here, "node_modules"), join(root, "node_modules"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "fixture");
  const commit = git("rev-parse", "HEAD");
  const options = { commit, suite: "client" as const, target: "shared/limit.ts", tests: ["client/src/limit.test.ts"] };

  const doc = await mutateVitest(root, { ...options, max: 3 });
  assert.deepEqual(validateVitestMutation(doc), []);
  assert.deepEqual(doc.mutants.map((m) => [m.line, m.original, m.outcome, m.exclusion]), [
    [1, ">", "survived", null], // nothing tests exactly 10
    [2, "&&", "killed", null],
    [3, "===", "excluded", "runner-error"], // the module throws at load: no test ran, so no test noticed
    [3, "true", "excluded", "budget"],
  ]);
  assert.deepEqual(doc.counts, { generated: 4, excluded: 2, tested: 2, killed: 1, survived: 1, timedOut: 0 });

  const reseal = (patch: object) => { const d = { ...doc, ...patch } as VitestMutation; return { ...d, digest: digestOf(d) }; };
  const cases: [string, unknown, string][] = [
    ["claims correctness", reseal({ claim: "verified" }), "claim"],
    ["survivor hidden", reseal({ mutants: doc.mutants.slice(1) }), "counts"],
    ["excluded counted as killed", reseal({ counts: { ...doc.counts!, killed: 3 } }), "counts"],
    ["excluded without a reason", reseal({ mutants: doc.mutants.map((m) => ({ ...m, exclusion: null })) }), "mutants"],
    ["another suite's test", reseal({ tests: ["worker/test/a.test.ts"] }), "tests"],
    ["extra field", reseal({ score: 1 }), "fields"],
    ["stale digest", { ...doc, suite: "worker" }, "digest"],
  ];
  for (const [name, value, code] of cases) assert.ok(validateVitestMutation(value).includes(code), `${name}: ${validateVitestMutation(value)}`);

  // Tests that fail, or never run, without any mutant are not evidence of anything.
  put("client/src/limit.test.ts", 'import { expect, it } from "vitest";\nimport { over } from "../../shared/limit";\nit("over", () => { expect(over(1)).toBe(true); });\n');
  git("commit", "-qam", "failing"); 
  const failing = await mutateVitest(root, { ...options, commit: git("rev-parse", "HEAD") });
  assert.deepEqual([failing.baseline, failing.counts, failing.mutants, validateVitestMutation(failing)], ["failed", null, [], []]);
  git("rm", "-q", "vitest.client.config.ts"); git("commit", "-qm", "no config");
  await assert.rejects(mutateVitest(root, { ...options, commit: git("rev-parse", "HEAD") }), /tests-not-run/);
  git("checkout", "-q", commit);
  await assert.rejects(mutateVitest(root, { ...options, target: "shared/other.ts" }), /target-not-loaded/);
  await assert.rejects(mutateVitest(root, { ...options, target: "scripts/x.ts" }), /not-a-target/);
  await assert.rejects(mutateVitest(root, { ...options, suite: "worker" }), /not-a-test/);
  put("client/src/limit.test.ts", "// edited\n");
  await assert.rejects(mutateVitest(root, options), /not-the-commit/);
});
