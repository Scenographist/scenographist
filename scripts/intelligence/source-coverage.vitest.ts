// The client Vitest config plus the coverage setup file (#606). Used by source-coverage.ts only.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TestModule } from "vitest/node";
import base from "../../vitest.client.config";
import { ranTests } from "./source-coverage-scope";

const root = resolve(import.meta.dirname, "../.."), out = process.env.SOURCE_COVERAGE_OUT;
if (!out) throw new Error("SOURCE_COVERAGE_OUT is not set");
export default {
  ...base,
  root,
  test: {
    ...base.test,
    setupFiles: [resolve(import.meta.dirname, "source-coverage.setup.mjs"), ...[base.test?.setupFiles ?? []].flat()],
    reporters: [{
      onTestRunEnd(modules: readonly TestModule[]) {
        writeFileSync(join(out, "tests.json"), JSON.stringify(modules.map((m) => ({ id: m.relativeModuleId, tests: ranTests(m.children.allTests()) }))), { flag: "wx" });
      },
    }],
  },
};
