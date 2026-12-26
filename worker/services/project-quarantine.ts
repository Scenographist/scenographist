import { hashToken } from "../auth/session";
import type { Env } from "../env";
import { verifyProjectMedia, type FileVerifier, type MediaScope, type MediaVersion, type Verification } from "./project-media-policy";
import { quarantineKey } from "../lib/storage-keys";

type Intake = MediaScope & Pick<MediaVersion, "sourceId" | "revision">;

const stageKey = async (version: MediaVersion) => {
  const { tenantId, projectId, sourceId, revision, digest } = version;
  return quarantineKey(await hashToken(JSON.stringify([tenantId, projectId, sourceId, revision, digest])));
};

/** All callers must resolve scope while authenticated. No delivery route accepts this location. */
export async function stageProjectMedia(
  env: Pick<Env, "BUCKET">,
  scope: Intake,
  incoming: Uint8Array,
  maxBytes: number,
): Promise<MediaVersion | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !incoming.length || incoming.length > maxBytes
    || !scope.tenantId || !scope.projectId || !scope.sourceId || !scope.revision) return null;
  const bytes = incoming.slice();
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  const version: MediaVersion = { tenantId: scope.tenantId, projectId: scope.projectId,
    sourceId: scope.sourceId, revision: scope.revision, digest };
  await env.BUCKET.put(await stageKey(version), bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "application/octet-stream", cacheControl: "private, no-store" },
  });
  return version;
}

/** Read immutable quarantine bytes by their trusted scope. A verdict is not a delivery grant. */
export async function inspectStagedProjectMedia(
  env: Pick<Env, "BUCKET">,
  version: MediaVersion,
  options: { maxBytes: number; requiredVerifier: string; scanner?: FileVerifier; timeoutMs: number },
): Promise<Verification> {
  const object = await env.BUCKET.get(await stageKey(version));
  if (!object) return { ...version, verifier: options.requiredVerifier, verdict: "unavailable" };
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0 || object.size > options.maxBytes) {
    await object.body.cancel();
    return { ...version, verifier: options.requiredVerifier, verdict: "rejected" };
  }
  return verifyProjectMedia({ ...options, version, bytes: new Uint8Array(await object.arrayBuffer()) });
}
