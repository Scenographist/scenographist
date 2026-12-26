// The worker Vitest config plus the counters (#606). Used by source-coverage.ts only.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TestModule } from "vitest/node";
import base from "../../vitest.config";
import { inScope, ranTests } from "./source-coverage-scope";
import { instrument } from "./worker-coverage";

const root = resolve(import.meta.dirname, "../.."), out = process.env.SOURCE_COVERAGE_OUT;
if (!out) throw new Error("SOURCE_COVERAGE_OUT is not set");
export default {
  ...base,
  root,
  plugins: [{
    name: "source-coverage", enforce: "pre" as const,
    transform(code: string, id: string) {
      const file = id.startsWith(`${root}/`) ? id.slice(root.length + 1).replace(/\?.*$/, "") : "";
      return inScope("workerd", file) && !/[?&]raw\b/.test(id) ? { code: instrument(file, code), map: null } : undefined;
    },
  }, ...(base.plugins ?? [])],
  test: {
    ...base.test,
    setupFiles: [...[base.test?.setupFiles ?? []].flat(), resolve(import.meta.dirname, "worker-coverage.setup.ts")],
    reporters: [{
      onTestRunEnd(modules: readonly TestModule[], errors: readonly unknown[]) {
        writeFileSync(join(out, "runs.json"), JSON.stringify(modules.map((m) => ({
          id: m.relativeModuleId, passed: m.ok() && !errors.length, tests: ranTests(m.children.allTests()), counters: (m.meta() as any).counters ?? null,
        }))), { flag: "wx" });
      },
    }],
  },
};
