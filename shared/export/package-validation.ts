/**
 * What a registered checker reports about one file of a handoff package
 * (#1099). It states what it expected and what it saw. The result follows from
 * those, so a report cannot say "passed" beside a value that does not match.
 */
import { z } from "zod";
import { canonicalJson, sha256Hex } from "./take-publication";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const line = z.string().trim().min(1).max(200);
const value = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);

export const validationCheckSchema = z.object({ name: line, expected: value, observed: value }).strict();
export type ValidationCheck = z.infer<typeof validationCheckSchema>;
export const validationReportSchema = z.object({
  path: z.string().min(1).max(300),
  /** The bytes that were checked, and the package they were part of. */
  sha256: digest,
  packageSha256: digest,
  tool: line,
  toolVersion: line,
  ranAt: z.iso.datetime(),
  checks: z.array(validationCheckSchema).min(1).max(50),
  findings: z.array(z.object({
    severity: z.enum(["error", "warning"]), code: line, message: z.string().max(500), pointer: z.string().max(300).optional(),
  }).strict()).max(50).default([]),
}).strict();
export type ValidationReport = z.infer<typeof validationReportSchema>;

export const checksPass = (checks: ValidationCheck[]) => checks.length > 0 && checks.every((c) => c.expected === c.observed);

/** One digest for the whole package: every path with its size and SHA-256, in a fixed order. */
export function packageSha256(files: { path: string; bytes: number; sha256: string }[]) {
  const rows = files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return sha256Hex(canonicalJson(rows));
}

/** What the runner is told about a package it may read. No names, owner or history. */
export const runnerManifestSchema = z.object({
  packageId: line, packageSha256: digest,
  files: z.array(z.object({ path: z.string(), bytes: z.number().int().nonnegative(), sha256: digest }).strict()),
}).strict();
export type RunnerManifest = z.infer<typeof runnerManifestSchema>;
