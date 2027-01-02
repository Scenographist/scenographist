/**
 * The D1 index of project files (#1101). It makes listing, paging and origins
 * cheap; the bytes and their metadata stay in R2, which wins on any difference.
 */
import type { Env } from "../env";
import { FILE_ORIGINS, MAX_FILE_PAGE, type FileOrigin, type ProjectFile } from "../../shared/files";
import { badRequest } from "../lib/errors";
import { PROJECT_FILE_SOURCE } from "./file-scan";
import { projectFilePrefix, projectThumbnailKey, soundPreviewKey, toProjectFile } from "./projectFiles";

interface Row {
  id: string; name: string; content_type: string; size: number; origin: FileOrigin;
  source_file_id: string | null; thumbnail: number; created_at: string; withdrawn?: number;
}

const insert = (env: Pick<Env, "DB">, userId: string, file: ProjectFile) => env.DB.prepare(`
  INSERT INTO project_files (project_id, id, user_id, name, content_type, size, origin, source_file_id, created_at)
  SELECT id, ?3, user_id, ?4, ?5, ?6, ?7, ?8, ?9 FROM projects WHERE id = ?1 AND user_id = ?2
  ON CONFLICT(project_id, id) DO NOTHING
`).bind(file.projectId, userId, file.id, file.name, file.contentType, file.size, file.origin ?? "upload", file.sourceFileId ?? null, file.createdAt);

/** Safe to repeat. A file stored but not listed here is found by the next reconcile. */
export async function indexProjectFile(env: Pick<Env, "DB">, userId: string, file: ProjectFile): Promise<void> {
  await insert(env, userId, file).run();
}

export async function forgetProjectFile(env: Pick<Env, "DB" | "BUCKET">, userId: string, projectId: string, fileId: string): Promise<void> {
  await env.BUCKET.delete([projectThumbnailKey(userId, projectId, fileId), soundPreviewKey(userId, projectId, fileId)]);
  await env.DB.prepare("DELETE FROM project_files WHERE project_id = ? AND user_id = ? AND id = ?").bind(projectId, userId, fileId).run();
}

/** Make the index match R2. Files that arrive or go while it runs are left alone. */
export async function reconcileProjectFiles(env: Pick<Env, "DB" | "BUCKET">, userId: string, projectId: string): Promise<{ added: number; removed: number }> {
  const at = new Date().toISOString(), seen = new Set<string>();
  const before = (await env.DB.prepare("SELECT id FROM project_files WHERE project_id = ? AND user_id = ?").bind(projectId, userId).all<{ id: string }>()).results;
  let added = 0, removed = 0, cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix: projectFilePrefix(userId, projectId), cursor, include: ["customMetadata", "httpMetadata"] });
    const files = page.objects.map((object) => toProjectFile(projectId, object));
    files.forEach((file) => seen.add(file.id));
    for (let i = 0; i < files.length; i += 50)
      for (const { meta } of await env.DB.batch(files.slice(i, i + 50).map((file) => insert(env, userId, file)))) added += meta.changes;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (const { id } of before) {
    if (seen.has(id) || (await env.BUCKET.head(projectFilePrefix(userId, projectId) + id))) continue;
    await forgetProjectFile(env, userId, projectId, id);
    removed++;
  }
  await env.DB.prepare("UPDATE projects SET files_indexed_at = ? WHERE id = ? AND user_id = ?").bind(at, projectId, userId).run();
  return { added, removed };
}

const RECHECK_MS = 7 * 24 * 3_600_000;
/** Hourly: recheck the projects whose index is oldest. New ones are done by their first list. */
export async function sweepProjectFileIndex(env: Pick<Env, "DB" | "BUCKET">, nowMs: number, limit = 20): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT id, user_id FROM projects WHERE files_indexed_at < ? ORDER BY files_indexed_at LIMIT ?",
  ).bind(new Date(nowMs - RECHECK_MS).toISOString(), limit).all<{ id: string; user_id: string }>();
  for (const project of results) await reconcileProjectFiles(env, project.user_id, project.id);
  return results.length;
}

export interface FilePage { files: ProjectFile[]; next: string | null }

/** Newest first. The caller has checked that the user owns the project. */
export async function listProjectFiles(
  env: Pick<Env, "DB" | "BUCKET">, userId: string, projectId: string,
  query: { origin?: string; cursor?: string; limit?: string } = {},
): Promise<FilePage> {
  if (query.origin !== undefined && !(FILE_ORIGINS as readonly string[]).includes(query.origin)) throw badRequest("Unknown file origin");
  const limit = query.limit === undefined ? null : Number(query.limit);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > MAX_FILE_PAGE)) throw badRequest(`A page holds 1 to ${MAX_FILE_PAGE} files`);
  const after = query.cursor === undefined ? null : /^(\d{4}-[0-9T:.Z-]{5,30})~([0-9a-f]{64})$/.exec(query.cursor);
  if (query.cursor !== undefined && !after) throw badRequest("This page link is not valid. Reload the list.");
  const project = await env.DB.prepare("SELECT files_indexed_at AS at FROM projects WHERE id = ? AND user_id = ?").bind(projectId, userId).first<{ at: string | null }>();
  if (project && !project.at) await reconcileProjectFiles(env, userId, projectId);
  const { results } = await env.DB.prepare(`
    SELECT f.*, EXISTS (SELECT 1 FROM project_media_versions v WHERE v.project_id = f.project_id AND v.tenant_id = f.user_id
        AND v.revision = f.id AND v.state = 'revoked' AND substr(v.source_id, 1, ?6) = ?7) AS withdrawn
    FROM project_files f WHERE f.project_id = ?1 AND f.user_id = ?2 AND (?3 IS NULL OR f.origin = ?3)
      AND (?4 IS NULL OR f.created_at < ?4 OR (f.created_at = ?4 AND f.id > ?5))
    ORDER BY f.created_at DESC, f.id LIMIT ?8
  `).bind(projectId, userId, query.origin ?? null, after?.[1] ?? null, after?.[2] ?? null,
    PROJECT_FILE_SOURCE.length, PROJECT_FILE_SOURCE, limit === null ? -1 : limit + 1).all<Row>();
  const more = limit !== null && results.length > limit;
  const rows = more ? results.slice(0, limit) : results;
  const last = rows.at(-1);
  return { files: rows.map((row) => fromRow(projectId, row)), next: more && last ? `${last.created_at}~${last.id}` : null };
}

const fromRow = (projectId: string, row: Row): ProjectFile => {
  const url = `/api/projects/${projectId}/files/${row.id}`;
  return {
    id: row.id, projectId, name: row.name, contentType: row.content_type, size: row.size, createdAt: row.created_at, url,
    origin: row.origin, status: row.withdrawn ? "withdrawn" : "ready",
    ...(row.source_file_id ? { sourceFileId: row.source_file_id } : {}),
    ...(row.thumbnail && !row.withdrawn ? { thumbnailUrl: `${url}?variant=thumb` } : {}),
  };
};
