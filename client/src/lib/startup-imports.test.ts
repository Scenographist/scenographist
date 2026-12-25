import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)).map((f) => join(dir, f));
/** A runtime import, as opposed to `import type` or `import()`. */
const loadsPdfLib = (code: string) => /^\s*(import|export)\s+(?!type\b)[^;]*?["']pdf-lib["']/m.test(code);

// The PDF writer is about 180 kB compressed. Studio reaches shared/export through its lenses, so one
// static import puts the writer in every first load, for people who never make a PDF (#157).
it("no client or shared file loads the PDF writer at startup", () => {
  expect(loadsPdfLib('import { PDFDocument, type PDFPage } from "pdf-lib";')).toBe(true);
  expect(loadsPdfLib('import type { PDFPage } from "pdf-lib";\nconst lib = await import("pdf-lib");')).toBe(false);
  const files = [...sources("client/src"), ...sources("shared")];
  expect(files.length).toBeGreaterThan(300);
  expect(files.filter((f) => loadsPdfLib(readFileSync(f, "utf8")))).toEqual([]);
});
