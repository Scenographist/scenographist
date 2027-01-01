/**
 * Hold uploads until an approved scanner has passed them (#363).
 *
 * Off unless FILE_SCANNING is set. Any value except "off" turns it on, so a
 * typing mistake closes the gate. There is no approved scanner yet, and with
 * none bound every upload is refused: nothing is stored where it can be read.
 *
 * A project file goes to private quarantine first and is copied to the project
 * only after a clean answer for those exact bytes. Sending the same file again
 * continues where the last attempt stopped.
 */
import type { Env } from "../env";
import { ApiError, serviceUnavailable } from "../lib/errors";
import { userRoot } from "../lib/storage-keys";
import { MAX_PROJECT_FILE_BYTES } from "../../shared/files";
import { projectMediaDigest, verifyProjectMedia, type FileVerifier } from "./project-media-policy";
import { deleteStagedProjectMedia, stagedMediaKey } from "./project-quarantine";
import { MAX_ATTEMPTS, stageProjectMediaVersion, verifyProjectMediaVersion, type ProjectMediaPolicy } from "./project-media-versions";
import { recordRevoked, type WithdrawalEnv } from "./withdrawals";

type ScanEnv = Pick<Env, "DB" | "BUCKET" | "FILE_SCANNING" | "FILE_SCANNER" | "FILE_SCANNER_ID">;
const TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 4096;

export const scanningRequired = (env: Pick<Env, "FILE_SCANNING">) => !!env.FILE_SCANNING && env.FILE_SCANNING !== "off";

const notChecked = () => serviceUnavailable("This file could not be checked for safety, so it was not added. Please try again later.");

const rejected = () => new ApiError(422, "This file did not pass the safety check, so it was not added.", { reason: "file_rejected" });

/** Upload routes that have no quarantine yet stay closed while scanning is on. */
export function refuseUnscannedUpload(env: Pick<Env, "FILE_SCANNING">): void {
  if (scanningRequired(env)) throw notChecked();
}

/**
 * The scanner is a private Worker binding: bytes in, one small JSON answer out.
 * It never receives a name, a project or an account.
 */
function scannerFrom(env: ScanEnv): FileVerifier | undefined {
  const service = env.FILE_SCANNER;
  if (!service) return undefined;
  return {
    async verify(bytes, signal) {
      const res = await service.fetch("https://scanner.internal/v1/scan", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes,
        signal,
      });
      const text = await res.text();
      if (!res.ok || text.length > MAX_ANSWER_BYTES) throw new Error("Scanner did not answer");
      const answer = JSON.parse(text) as Record<string, unknown>;
      // An answer that is not a plain yes or no is an outage, not a rejection.
      if (typeof answer.contentValid !== "boolean" || typeof answer.clean !== "boolean" || typeof answer.verifier !== "string")
        throw new Error("Scanner answer was not understood");
      if (answer.contentValid && answer.clean && typeof answer.detectedMediaType !== "string") throw new Error("Scanner did not name the type");
      return {
        contentValid: answer.contentValid,
        clean: answer.clean,
        verifier: answer.verifier,
        ...(typeof answer.detectedMediaType === "string" ? { detectedMediaType: answer.detectedMediaType } : {}),
      };
    },
  };
}

/**
 * For an upload that belongs to no project yet (POST /api/assets): scan it in
 * memory and return only after a clean answer. Nothing is kept on any other
 * answer, so there is no copy to sweep and no count of tries.
 */
export async function requireCleanUpload(env: ScanEnv, body: ArrayBuffer | Uint8Array, contentType: string): Promise<void> {
  if (!scanningRequired(env)) return;
  const requiredVerifier = env.FILE_SCANNER_ID;
  const scanner = scannerFrom(env);
  if (!requiredVerifier || !scanner) throw notChecked();
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  const digest = await projectMediaDigest(bytes);
  const { verdict, detectedMediaType } = await verifyProjectMedia({
    version: { tenantId: "", projectId: "", sourceId: "upload", revision: digest, digest },
    bytes, maxBytes: MAX_PROJECT_FILE_BYTES, requiredVerifier, timeoutMs: TIMEOUT_MS, scanner,
  });
  if (verdict === "clean" && detectedMediaType === contentType) return;
  if (verdict === "clean" || verdict === "rejected") throw rejected();
  throw notChecked();
}

type ScannedFile = { userId: string; projectId: string; digest: string; contentType: string };
/** Sources whose clean bytes are kept in the project, so the private copy has no further use. */
export const PROJECT_FILE_SOURCE = "project-file:";
// The scanner and the declared type are part of the identity: an answer from
// another scanner, or about another type, is never reused.
const fileScope = (file: ScannedFile, verifier: string) =>
  ({ tenantId: file.userId, projectId: file.projectId, sourceId: `${PROJECT_FILE_SOURCE}${verifier}:${file.contentType}`, revision: file.digest });

/**
 * Whether a check of this project file was withdrawn after it passed. The
 * project keeps its copy, so every reader asks here before using it.
 */
export async function projectFileRevoked(env: Pick<Env, "DB">, userId: string, projectId: string, digest: string): Promise<boolean> {
  return !!(await env.DB.prepare(`
    SELECT 1 FROM project_media_versions
    WHERE project_id = ? AND tenant_id = ? AND revision = ? AND state = 'revoked' AND substr(source_id, 1, ?) = ?
    LIMIT 1
  `).bind(projectId, userId, digest, PROJECT_FILE_SOURCE.length, PROJECT_FILE_SOURCE).first());
}

/** The same answer for a whole project at once: the digests whose check was withdrawn. */
export async function revokedProjectFiles(env: Pick<Env, "DB">, userId: string, projectId: string): Promise<Set<string>> {
  const { results } = await env.DB.prepare(`
    SELECT DISTINCT revision FROM project_media_versions
    WHERE project_id = ? AND tenant_id = ? AND state = 'revoked' AND substr(source_id, 1, ?) = ?
  `).bind(projectId, userId, PROJECT_FILE_SOURCE.length, PROJECT_FILE_SOURCE).all<{ revision: string }>();
  return new Set(results.map((r) => r.revision));
}

/** Every stored file a job asks the provider to read. */
export function filesNamed(job: object): string[] {
  const { referenceKey, modelKey, request } = job as { referenceKey?: unknown; modelKey?: unknown; request?: { assetKey?: unknown } | null };
  return [referenceKey, modelKey, request?.assetKey].filter((key): key is string => typeof key === "string" && key !== "");
}

/** The same question for a storage key. Only project files have a check that can be withdrawn. */
export async function storedFileRevoked(env: Pick<Env, "DB">, userId: string, key: string): Promise<boolean> {
  const file = key.startsWith(userRoot(userId)) && /^projects\/([^/]+)\/files\/([0-9a-f]{64})$/.exec(key.slice(userRoot(userId).length));
  return !!file && projectFileRevoked(env, userId, file[1], file[2]);
}

/** Refuse work that would send a withdrawn file to a provider. `object` says which of several objects it is for. */
export async function requireUsableFiles(env: Pick<Env, "DB">, userId: string, keys: string[], object?: { id: string; name: string }): Promise<void> {
  for (const key of new Set(keys))
    if (await storedFileRevoked(env, userId, key))
      throw new ApiError(422, `The safety check of ${object ? `the file for "${object.name}"` : "this file"} was withdrawn, so it cannot be used. Choose another file.`,
        { reason: "file_rejected", ...(object ? { objectId: object.id } : {}) });
}

/** Withdraw every passed or pending check of one project file. Internal: no route calls it yet. */
export async function revokeProjectFile(env: WithdrawalEnv, userId: string, projectId: string, digest: string): Promise<number> {
  const { meta } = await env.DB.prepare(`
    UPDATE project_media_versions SET state = 'revoked', lease_until = NULL, updated_at = ?
    WHERE project_id = ? AND tenant_id = ? AND revision = ? AND state <> 'revoked' AND substr(source_id, 1, ?) = ?
  `).bind(Date.now(), projectId, userId, digest, PROJECT_FILE_SOURCE.length, PROJECT_FILE_SOURCE).run();
  // A restore from an older backup must not make the file available again (#548).
  if (meta.changes) await recordRevoked(env, userId, { kind: "file-check", id: digest, projectId });
  return meta.changes;
}

/** Where an earlier try at this same upload is held, so it is not counted twice against the storage limit. */
export const heldCopyKey = async (env: ScanEnv, file: ScannedFile) =>
  scanningRequired(env) && env.FILE_SCANNER_ID ? stagedMediaKey({ ...fileScope(file, env.FILE_SCANNER_ID), digest: file.digest }) : undefined;

/**
 * Returns only when these exact bytes may be stored in the project. Call the
 * result once they are: it removes the private copy.
 */
export async function requireCleanProjectFile(
  env: ScanEnv,
  file: ScannedFile & { bytes: Uint8Array },
): Promise<() => Promise<void>> {
  if (!scanningRequired(env)) return async () => {};
  const verifier = env.FILE_SCANNER_ID;
  const scanner = scannerFrom(env);
  if (!verifier || !scanner) throw notChecked();
  const policy: ProjectMediaPolicy = {
    version: "project-file-v1",
    verifier,
    maxBytes: MAX_PROJECT_FILE_BYTES,
    mediaTypes: [file.contentType],
    timeoutMs: TIMEOUT_MS,
  };
  const scope = fileScope(file, verifier);
  const staged = await stageProjectMediaVersion(env, scope, file.bytes, policy, file.digest);
  const { state, attempts } = staged.state === "released" ? staged : await verifyProjectMediaVersion(env, staged.version, policy, scanner);
  if (state === "released")
    return async () => {
      // The file is safely in the project either way; the hourly sweep takes a copy left behind.
      await deleteStagedProjectMedia(env, staged.version).catch(() => console.error("A quarantined copy was not removed"));
    };
  if (state === "rejected" || state === "revoked")
    throw rejected();
  if (state === "unavailable" && attempts >= MAX_ATTEMPTS)
    throw new ApiError(503, "This file could not be checked for safety after several tries, so it was not added. Trying again will not help. Contact support.", {
      reason: "scan_attempts_used",
    });
  throw notChecked();
}
