// The client or Worker Vitest config with one module replaced by a mutant (#606). Used by vitest-mutation.ts only.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const { MUTATION_SUITE, MUTATION_TARGET, MUTATION_SOURCE, MUTATION_MARKER } = process.env;
if (!MUTATION_TARGET || !MUTATION_MARKER) throw new Error("run this through vitest-mutation.ts");
const base = (MUTATION_SUITE === "worker" ? await import("../../vitest.config") : await import("../../vitest.client.config")).default;
export default {
  ...base,
  root: resolve(import.meta.dirname, "../.."),
  plugins: [{
    name: "mutant", enforce: "pre" as const,
    transform(_code: string, id: string) {
      if (id.split("?")[0] !== MUTATION_TARGET) return;
      writeFileSync(MUTATION_MARKER, "");
      return MUTATION_SOURCE ? { code: readFileSync(MUTATION_SOURCE, "utf8"), map: null } : undefined;
    },
  }, ...(base.plugins ?? [])],
};
