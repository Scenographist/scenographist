/**
 * Separate checks on handoff packages (#1099): which results still hold, and
 * what they say about the package as a whole.
 *
 * Only a registered runner can record one. It holds EXPORT_VALIDATION_SECRET;
 * while that is unset or shorter than 32 characters nothing can be recorded.
 * A person's own statement about a file is a claim on a receipt (receipts.ts)
 * and never counts here.
 */
import type { Env } from "../../env";
import { canonicalJson, sha256Hex } from "../../../shared/export/take-publication";
import { checksPass, packageSha256, type ValidationCheck, type ValidationReport } from "../../../shared/export/package-validation";
import { liveScene, stayingAccount } from "../../db/deleted";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { currentDigests, type Digests } from "./digests";
import { packageExpiry } from "./lifetime";
import { currentReceipt, packageFiles, MAX_FILES, MAX_RECEIPT_BYTES, type FileRow, type PackageRow } from "./receipts";

export const RUNNER_SECRET_MIN_LENGTH = 32;
export function runnerSecret(env: Pick<Env, "EXPORT_VALIDATION_SECRET">): string | null {
  const secret = env.EXPORT_VALIDATION_SECRET;
  return typeof secret === "string" && secret.length >= RUNNER_SECRET_MIN_LENGTH ? secret : null;
}

/** How long the runner may read a package after its owner asks for a check. */
export const REQUEST_HOURS = 24;

interface ValidationRow {
  id: string; path: string; file_sha256: string; package_sha256: string; tool: string; tool_version: string;
  result: "passed" | "failed"; checks: string; report_key: string; ran_at: string; recorded_at: string;
}
export type ValidationState = "validated" | "failed" | "partial" | "not-yet";
export interface ValidationSummary {
  /**
   * validated: every required file has a passed result that still holds.
   * failed: a result that still holds says a file is wrong, whichever file.
   * partial: some required files passed and the rest have no result.
   */
  state: ValidationState;
  /** The files that have to pass: those the current receipt requires, or every file. */
  required: number;
  passed: number;
  tools: string[];
}
const NOTHING: Omit<ValidationSummary, "required"> = { state: "not-yet", passed: 0, tools: [] };

async function digestOf(files: FileRow[], digests: Digests) {
  if (!files.length || files.some((f) => !digests.has(f.path))) return null;
  return packageSha256(files.map((f) => ({ path: f.path, bytes: digests.get(f.path)!.bytes, sha256: digests.get(f.path)!.sha256 })));
}

/** The latest result of each tool on each file that was made on the bytes stored now. */
export async function packageValidation(env: Env, pkg: PackageRow, files?: FileRow[]) {
  const { results: rows } = await env.DB.prepare(
    "SELECT * FROM export_validations WHERE package_id = ? ORDER BY recorded_at DESC, ran_at DESC, id",
  ).bind(pkg.id).all<ValidationRow>();
  const all = files ?? (await packageFiles(env, pkg.id));
  // Most packages have no result: nothing is read from storage for them.
  if (!rows.length || (await packageExpiry(env, pkg)).expired) return { summary: { ...NOTHING, required: all.length }, results: [], lapsed: rows.length };
  const digests = await currentDigests(env, pkg, all), whole = await digestOf(all, digests);
  const seen = new Set<string>();
  const current = rows.filter((r) => {
    if (r.package_sha256 !== whole || r.file_sha256 !== digests.get(r.path)?.sha256) return false;
    const key = JSON.stringify([r.path, r.tool]);
    return !seen.has(key) && !!seen.add(key);
  });
  const required = (await currentReceipt(env, pkg))?.receipt.requires ?? [];
  const paths = required.length ? required : all.map((f) => f.path);
  const passed = paths.filter((p) => current.some((r) => r.path === p && r.result === "passed"));
  const state: ValidationState = current.some((r) => r.result === "failed") ? "failed"
    : paths.length && passed.length === paths.length ? "validated" : passed.length ? "partial" : "not-yet";
  return {
    summary: { state, required: paths.length, passed: passed.length, tools: Array.from(new Set(current.map((r) => `${r.tool} ${r.tool_version}`))) },
    results: current.map((r) => ({
      /** Says at every level that a tool reported this. An owner's own statement says "owner". */
      source: "tool" as const, id: r.id, path: r.path, sha256: r.file_sha256, packageSha256: r.package_sha256, tool: r.tool, toolVersion: r.tool_version,
      result: r.result, checks: JSON.parse(r.checks) as ValidationCheck[], ranAt: r.ran_at, recordedAt: r.recorded_at,
    })),
    /** Results about bytes that are no longer stored. Counted, never shown as a result. */
    lapsed: rows.filter((r) => r.package_sha256 !== whole || r.file_sha256 !== digests.get(r.path)?.sha256).length,
  };
}

const unavailable = () => new ApiError(503, "No separate checker is set up here.");

export async function requestValidation(env: Env, pkg: PackageRow) {
  if (!runnerSecret(env)) throw unavailable();
  if (pkg.status !== "succeeded" || pkg.cancelled_at || (await packageExpiry(env, pkg)).expired)
    throw new ApiError(409, "Only a finished package can be checked.");
  const at = new Date(), requestedAt = at.toISOString(), expiresAt = new Date(at.getTime() + REQUEST_HOURS * 3_600_000).toISOString();
  await env.DB.prepare(
    `INSERT INTO export_validation_requests (package_id, requested_at, expires_at) VALUES (?, ?, ?)
     ON CONFLICT (package_id) DO UPDATE SET requested_at = excluded.requested_at, expires_at = excluded.expires_at`,
  ).bind(pkg.id, requestedAt, expiresAt).run();
  return { requestedAt, expiresAt };
}
export async function openRequest(env: Env, packageId: string) {
  return env.DB.prepare("SELECT requested_at AS requestedAt, expires_at AS expiresAt FROM export_validation_requests WHERE package_id = ? AND expires_at > ?")
    .bind(packageId, new Date().toISOString()).first<{ requestedAt: string; expiresAt: string }>();
}

/** A package as the runner may see it: only while its owner's request is open. */
export async function packageForRunner(env: Env, packageId: string) {
  const pkg = (await openRequest(env, packageId))
    && await env.DB.prepare(`SELECT * FROM export_packages WHERE id = ? AND status = 'succeeded' AND cancelled_at IS NULL AND ${liveScene("export_packages.scene_id")} AND ${stayingAccount("export_packages.user_id")}`).bind(packageId).first<PackageRow>();
  if (!pkg || (await packageExpiry(env, pkg)).expired) throw notFound("Package not found");
  const files = await packageFiles(env, pkg.id);
  if (files.length > MAX_FILES || files.reduce((n, f) => n + (f.size_bytes ?? 0), 0) > MAX_RECEIPT_BYTES)
    throw new ApiError(413, "The package is too large to check");
  const digests = await currentDigests(env, pkg, files), whole = await digestOf(files, digests);
  if (!whole) throw new ApiError(409, "A file of this package is no longer stored");
  return { pkg, files, digests, packageSha256: whole };
}

/** Store one result. The same report sent again answers with the first, so a lost answer can be retried. */
export async function recordValidation(env: Env, packageId: string, report: ValidationReport) {
  const { pkg, digests, packageSha256: whole } = await packageForRunner(env, packageId), now = digests.get(report.path);
  if (!now) throw badRequest("The package has no such file");
  if (now.sha256 !== report.sha256 || whole !== report.packageSha256)
    throw new ApiError(409, "This result is about other bytes than those stored now. Check the package again.");
  const names = report.checks.map((c) => c.name);
  if (new Set(names).size !== names.length) throw badRequest("Each check needs its own name");
  const result = checksPass(report.checks) ? "passed" : "failed", checks = JSON.stringify(report.checks);
  const id = `expv_${(await sha256Hex(canonicalJson([pkg.id, report.path, report.sha256, whole, report.tool, report.toolVersion, report.ranAt]))).slice(0, 32)}`;
  const reportKey = `${pkg.r2_prefix}validation/${id}.json`;
  await env.BUCKET.put(reportKey, JSON.stringify(report), { onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json" } });
  await env.DB.prepare(
    `INSERT INTO export_validations (id, package_id, path, file_sha256, package_sha256, tool, tool_version, result, checks, report_key, ran_at, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  ).bind(id, pkg.id, report.path, report.sha256, whole, report.tool, report.toolVersion, result, checks, reportKey, report.ranAt, new Date().toISOString()).run();
  const kept = await env.DB.prepare("SELECT result, checks FROM export_validations WHERE id = ?").bind(id).first<{ result: string; checks: string }>();
  if (kept?.checks !== checks) throw new ApiError(409, "This run already reported something else about the file");
  return { id, result };
}
