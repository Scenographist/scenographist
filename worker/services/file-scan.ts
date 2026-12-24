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
import { MAX_PROJECT_FILE_BYTES } from "../../shared/files";
import type { FileVerifier } from "./project-media-policy";
import { deleteStagedProjectMedia } from "./project-quarantine";
import { MAX_ATTEMPTS, stageProjectMediaVersion, verifyProjectMediaVersion, type ProjectMediaPolicy } from "./project-media-versions";

type ScanEnv = Pick<Env, "DB" | "BUCKET" | "FILE_SCANNING" | "FILE_SCANNER" | "FILE_SCANNER_ID">;
const TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 4096;

export const scanningRequired = (env: Pick<Env, "FILE_SCANNING">) => !!env.FILE_SCANNING && env.FILE_SCANNING !== "off";

const notChecked = () => serviceUnavailable("This file could not be checked for safety, so it was not added. Please try again later.");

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
 * Returns only when these exact bytes may be stored in the project. Call the
 * result once they are: it removes the private copy.
 */
export async function requireCleanProjectFile(
  env: ScanEnv,
  file: { userId: string; projectId: string; bytes: Uint8Array; digest: string; contentType: string },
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
  // The scanner and the declared type are part of the identity: an answer from
  // another scanner, or about another type, is never reused.
  const scope = { tenantId: file.userId, projectId: file.projectId, sourceId: `project-file:${verifier}:${file.contentType}`, revision: file.digest };
  const staged = await stageProjectMediaVersion(env, scope, file.bytes, policy, file.digest);
  const { state, attempts } = staged.state === "released" ? staged : await verifyProjectMediaVersion(env, staged.version, policy, scanner);
  if (state === "released")
    return async () => {
      // The file is safely in the project either way; a copy left behind is only untidy.
      await deleteStagedProjectMedia(env, staged.version).catch(() => console.error("A quarantined copy was not removed"));
    };
  if (state === "rejected" || state === "revoked")
    throw new ApiError(422, "This file did not pass the safety check, so it was not added.", { reason: "file_rejected" });
  if (state === "unavailable" && attempts >= MAX_ATTEMPTS)
    throw new ApiError(503, "This file could not be checked for safety after several tries, so it was not added. Trying again will not help. Contact support.", {
      reason: "scan_attempts_used",
    });
  throw notChecked();
}
