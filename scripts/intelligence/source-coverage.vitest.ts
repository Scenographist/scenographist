// The client Vitest config plus the coverage setup file (#606). Used by source-coverage.ts only.
import { resolve } from "node:path";
import base from "../../vitest.client.config";

const root = resolve(import.meta.dirname, "../..");
export default {
  ...base,
  root,
  test: { ...base.test, setupFiles: [resolve(import.meta.dirname, "source-coverage.setup.mjs"), ...[base.test?.setupFiles ?? []].flat()] },
};
