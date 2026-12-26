import { hashToken } from "../auth/session";
import type { Env } from "../env";
import { projectMediaDigest, verifyProjectMedia, type FileVerifier, type MediaScope, type MediaVersion, type Verification } from "./project-media-policy";

export type MediaIntake = MediaScope & Pick<MediaVersion, "sourceId" | "revision">;
interface PreparedProjectMedia { version: MediaVersion; bytes: Uint8Array }

export const QUARANTINE_PREFIX = "quarantine/project-media/";
/** Every private copy of one account, or of one of its projects. Neither id shows in the path. */
export const quarantinePrefix = async (tenantId: string, projectId?: string) =>
  `${QUARANTINE_PREFIX}${await hashToken(tenantId)}/${projectId === undefined ? "" : `${await hashToken(projectId)}/`}`;

export const stagedMediaKey = async (version: MediaVersion) => {
  const { tenantId, projectId, sourceId, revision, digest } = version;
  return `${await quarantinePrefix(tenantId, projectId)}${await hashToken(JSON.stringify([sourceId, revision, digest]))}`;
};

export async function prepareProjectMedia(
  scope: MediaIntake,
  incoming: Uint8Array,
  maxBytes: number,
): Promise<PreparedProjectMedia | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !incoming.length || incoming.length > maxBytes
    || !scope.tenantId || !scope.projectId || !scope.sourceId || !scope.revision) return null;
  const bytes = incoming.slice();
  const digest = await projectMediaDigest(bytes);
  const version: MediaVersion = { tenantId: scope.tenantId, projectId: scope.projectId,
    sourceId: scope.sourceId, revision: scope.revision, digest };
  return { version, bytes };
}

export async function writeStagedProjectMedia(env: Pick<Env, "BUCKET">, prepared: PreparedProjectMedia) {
  const { tenantId, projectId, sourceId, revision, digest } = prepared.version;
  await env.BUCKET.put(await stagedMediaKey(prepared.version), prepared.bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    sha256: digest,
    httpMetadata: { contentType: "application/octet-stream", cacheControl: "private, no-store" },
    // Lets the hourly sweep find the version this copy belongs to.
    customMetadata: { tenantId, projectId, sourceId, revision, digest },
  });
}

/** Remove every private copy of a project that is being deleted. */
export async function deleteQuarantinedProject(env: Pick<Env, "BUCKET">, tenantId: string, projectId: string): Promise<void> {
  const prefix = await quarantinePrefix(tenantId, projectId);
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/** All callers must resolve scope while authenticated. No delivery route accepts this location. */
export async function stageProjectMedia(env: Pick<Env, "BUCKET">, scope: MediaIntake, incoming: Uint8Array, maxBytes: number) {
  const prepared = await prepareProjectMedia(scope, incoming, maxBytes);
  if (!prepared) return null;
  await writeStagedProjectMedia(env, prepared);
  return prepared.version;
}

/** Remove the private copy. Only for a caller that keeps the verified bytes elsewhere. */
export async function deleteStagedProjectMedia(env: Pick<Env, "BUCKET">, version: MediaVersion) {
  await env.BUCKET.delete(await stagedMediaKey(version));
}

/** These bytes are still private. The release caller must check current policy and authority. */
export async function readStagedProjectMedia(env: Pick<Env, "BUCKET">, version: MediaVersion, maxBytes: number) {
  const object = await env.BUCKET.get(await stagedMediaKey(version));
  if (!object) return { state: "missing" as const };
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || object.size > maxBytes) {
    await object.body.cancel();
    return { state: "invalid" as const };
  }
  return { state: "present" as const, bytes: new Uint8Array(await object.arrayBuffer()) };
}

/** Read immutable quarantine bytes by their trusted scope. A verdict is not a delivery grant. */
export async function inspectStagedProjectMedia(
  env: Pick<Env, "BUCKET">,
  version: MediaVersion,
  options: { maxBytes: number; requiredVerifier: string; scanner?: FileVerifier; timeoutMs: number },
): Promise<Verification> {
  const object = await readStagedProjectMedia(env, version, options.maxBytes);
  if (object.state !== "present")
    return { ...version, verifier: options.requiredVerifier, verdict: object.state === "missing" ? "unavailable" : "rejected" };
  return verifyProjectMedia({ ...options, version, bytes: object.bytes });
}
