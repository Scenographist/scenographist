export interface CoverageRun {
  exitCode: number;
  timedOut: boolean;
  lcov: string | null;
}

export interface CoverageReport {
  schema: "sceno.intelligence.coverage/v1";
  claim: "execution-only";
  repository: string;
  sha: string;
  tool: { name: string; version: string };
  tests: { testFile: string; exitCode: number | null; symbols: string[] }[];
  files: { file: string; lines: { found: number; hit: number }; functions: { found: number; hit: number }; unexecuted: string[] }[];
  exclusions: { file: string; reason: string }[];
  problems: string[];
  digest: string;
}

export function runCovered(testFile: string, root: string, options?: { timeoutMs?: number; environment?: NodeJS.ProcessEnv }): CoverageRun;
export function coverageDocument(runs: (CoverageRun & { testFile: string })[], options: { root: string; repository: string; sha: string }): CoverageReport;
export function validateCoverage(report: unknown): string[];
