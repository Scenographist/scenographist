import { storeFile } from "./withdrawals";
import type { Env } from "../env";
import { FILE_ORIGINS, type FileOrigin, type ProjectFile } from "../../shared/files";
import { now } from "../lib/ids";
import { requireUploadType } from "../lib/uploadContent";
import { heldCopyKey, projectFileRevoked, requireCleanProjectFile, revokeProjectFile, scanningRequired } from "./file-scan";
import { ApiError } from "../lib/errors";
import { indexProjectFile } from "./project-file-index";
import { deleteQuarantinedProject } from "./project-quarantine";
import { withStorageRoom } from "./storage-limit";
import { userRoot } from "../lib/storage-keys";

/** R2 prefix of a project's uploaded files (#152). */
export const projectFilePrefix = (userId: string, projectId: string) =>
  `${userRoot(userId)}projects/${projectId}/files/`;

/** The small picture of a file, outside the Files prefix so no listing counts it as a file. */
export const projectThumbnailKey = (userId: string, projectId: string, fileId: string) =>
  `${projectThumbnailPrefix(userId, projectId)}${fileId}`;
const projectThumbnailPrefix = (userId: string, projectId: string) => `${userRoot(userId)}projects/${projectId}/thumbs/`;

/** A project file that may be used now, or null when it is absent or its check was withdrawn (#363). */
export async function usableProjectFile(env: Env, userId: string, projectId: string, fileId: string): Promise<R2Object | null> {
  const file = await env.BUCKET.head(projectFilePrefix(userId, projectId) + fileId);
  return file && !(await projectFileRevoked(env, userId, projectId, fileId)) ? file : null;
}

/** R2 key of a project's brief draft (#134), outside the Files listing. */
export const briefDraftKey = (userId: string, projectId: string) =>
  `${userRoot(userId)}projects/${projectId}/brief-draft.json`;

export const nativeTakeProjectPrefix = (userId: string, projectId: string) =>
  `${userRoot(userId)}projects/${projectId}/takes/`;

/** Remove project uploads, native take files and private copies held for a scan, page by page. */
export async function deleteProjectFiles(env: Env, userId: string, projectId: string): Promise<void> {
  for (const prefix of [projectFilePrefix(userId, projectId), projectThumbnailPrefix(userId, projectId), nativeTakeProjectPrefix(userId, projectId)]) {
    let cursor: string | undefined;
    do {
      const page = await env.BUCKET.list({ prefix, cursor });
      if (page.objects.length) await env.BUCKET.delete(page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  await deleteQuarantinedProject(env, userId, projectId);
}

/** A display name safe for R2 metadata and headers: no control characters or path separators. */
export function cleanFileName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 200) || "Untitled";
}

const originOf = (value: string | undefined): FileOrigin =>
  (FILE_ORIGINS as readonly string[]).includes(value ?? "") ? (value as FileOrigin) : "upload";

export function toProjectFile(projectId: string, object: R2Object): ProjectFile {
  const id = object.key.slice(object.key.lastIndexOf("/") + 1);
  return {
    id,
    projectId,
    name: object.customMetadata?.filename ?? id,
    contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
    size: object.size,
    createdAt: object.customMetadata?.createdAt ?? object.uploaded.toISOString(),
    url: `/api/projects/${projectId}/files/${id}`,
    origin: originOf(object.customMetadata?.origin),
    status: "ready",
    ...(object.customMetadata?.sourceFileId ? { sourceFileId: object.customMetadata.sourceFileId } : {}),
  };
}

/**
 * Store bytes as a project file (#152). The id is the SHA-256 of the bytes, so
 * the same bytes in the same project are one object: a repeat returns the
 * existing file with created false. The caller checks project ownership and
 * the content type first. Used by POST /api/projects/:id/files and the Drive
 * import (#146).
 */
export async function putProjectFile(
  env: Env,
  input: { userId: string; projectId: string; bytes: ArrayBuffer | Uint8Array; contentType: string; name: string; origin?: FileOrigin; sourceFileId?: string },
): Promise<{ file: ProjectFile; created: boolean }> {
  requireUploadType(input.bytes, input.contentType);
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", input.bytes))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = projectFilePrefix(input.userId, input.projectId) + digest;
  if (await projectFileRevoked(env, input.userId, input.projectId, digest))
    throw new ApiError(422, "The safety check of this file was withdrawn, so it was not added.", { reason: "file_rejected" });
  const existing = await env.BUCKET.head(key);
  if (existing && !scanningRequired(env)) {
    const file = toProjectFile(input.projectId, existing);
    // An earlier try may have stored the bytes and stopped before the index.
    await indexProjectFile(env, input.userId, file);
    return { file, created: false };
  }
  const file = { userId: input.userId, projectId: input.projectId, digest, contentType: input.contentType };
  const checked = () => requireCleanProjectFile(env, { ...file,
    bytes: input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes) })
    .catch(async (error: unknown) => {
      if (error instanceof ApiError && error.status === 422 && existing?.httpMetadata?.contentType === input.contentType)
        await revokeProjectFile(env, input.userId, input.projectId, digest);
      throw error;
    });
  // A file stored while scanning was off has never been checked. Adding it again
  // checks it now, once; if it fails, the stored copy is no longer served either.
  if (existing) {
    await (await checked())();
    const file = toProjectFile(input.projectId, existing);
    await indexProjectFile(env, input.userId, file);
    return { file, created: false };
  }
  // The room is held through the safety check, which first stores a private copy.
  const stored = await withStorageRoom(env, input.userId, input.bytes.byteLength, async () => {
    const copied = await checked();
    const kept = await storeFile(env, input.userId, input.projectId, digest, () => env.BUCKET.put(key, input.bytes, {
      httpMetadata: { contentType: input.contentType, cacheControl: "private, no-store" },
      customMetadata: { userId: input.userId, projectId: input.projectId, filename: cleanFileName(input.name), createdAt: now(),
        origin: input.origin ?? "upload", ...(input.sourceFileId ? { sourceFileId: input.sourceFileId } : {}) },
    }));
    await copied();
    return kept;
  }, await heldCopyKey(env, file)).catch(async (error: unknown) => {
    // The same file sent twice at once: the other one took the room and stored it.
    const same = error instanceof ApiError && error.status === 413 ? await env.BUCKET.head(key) : null;
    if (same && !(await projectFileRevoked(env, input.userId, input.projectId, digest))) return { same };
    throw error;
  });
  const same = "same" in stored!;
  const saved = toProjectFile(input.projectId, same ? stored.same : stored!);
  await indexProjectFile(env, input.userId, saved);
  return { file: saved, created: !same };
}
