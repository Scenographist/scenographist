export const REPLACEMENTS: Record<string, string>;

export interface MutationSite {
  offset: number;
  line: number;
  column: number;
  original: string;
}

export interface Mutant extends Omit<MutationSite, "offset"> {
  id: string;
  replacement: string;
  outcome: "excluded" | "killed" | "survived" | "timeout";
  exclusion: "budget" | "invalid-syntax" | "not-loaded" | "runner-error" | null;
}

export interface MutationReport {
  schema: "sceno.intelligence.mutation/v2";
  claim: "test-sensitivity-only";
  repository: string;
  sha: string;
  tool: { name: string; version: string; operators: string[] };
  target: { file: string; sourceDigest: string };
  tests: string[];
  baseline: "passed" | "failed";
  counts: { generated: number; excluded: number; tested: number; killed: number; survived: number; timedOut: number } | null;
  mutants: Mutant[];
  digest: string;
}

export const SCHEMA: MutationReport["schema"];
export function sites(source: string): MutationSite[];
export function mutantId(file: string, site: MutationSite): string;
export function mutate(options: { root: string; target: string; testFiles: string[]; repository: string; sha: string; max?: number; timeoutMs?: number; environment?: NodeJS.ProcessEnv; verifySnapshot?: () => void }): MutationReport;
export function validateMutation(report: unknown): string[];
