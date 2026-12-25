// The Worker Vitest config plus the route recorder (#606). Used by route-execution.ts only.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TestModule } from "vitest/node";
import base from "../../vitest.config";
import type { RawRun } from "./route-execution";

const out = process.env.ROUTE_EXECUTION_OUT;
if (!out) throw new Error("ROUTE_EXECUTION_OUT is not set");
const here = import.meta.dirname, root = resolve(here, "../..");
export default {
  ...base,
  root,
  test: {
    ...base.test,
    include: [...(base.test?.include ?? []), "scripts/intelligence/route-execution.inventory.ts"],
    setupFiles: [resolve(here, "route-execution.setup.ts"), ...[base.test?.setupFiles ?? []].flat()],
    reporters: ["default", {
      onTestRunEnd(modules: readonly TestModule[], errors: readonly unknown[]) {
        const run: RawRun = {
          unhandledErrors: errors.length,
          files: modules.map((m) => ({
            file: m.relativeModuleId, ok: m.ok(),
            tests: [...m.children.allTests()].map((t) => ({ id: t.id, state: t.result().state })),
            events: (m.meta() as any).routeEvents ?? null,
            inventory: (m.meta() as any).routeInventory ?? null,
          })),
        };
        writeFileSync(out, JSON.stringify(run), { flag: "wx" });
      },
    }],
  },
};
