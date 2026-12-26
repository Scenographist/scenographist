// Setup file of worker-coverage.vitest.ts (#606): hands the counters of one test file to the reporter.
import { afterAll } from "vitest";
import { COUNTERS } from "./worker-coverage.name";

// Vitest reads the fixtures it should prepare from the first argument; none are needed.
afterAll(({}, suite) => {
  const all = ((globalThis as any)[COUNTERS] ?? {}) as Record<string, { text: string; hits: Set<number> }>;
  (suite.file.meta as any).counters = Object.entries(all).map(([file, c]) => ({ file, text: c.text, hits: [...c.hits].sort((a, b) => a - b) }));
});
