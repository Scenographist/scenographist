/**
 * Everything a project holds, in one paged list (#1084): its files, the images
 * its briefs used, what was generated for it, and its packages and publications.
 * It reads rows only. No stored object is opened to make the list.
 */
import type { Env } from "../env";
import { MAX_RESOURCE_PAGE, RESOURCE_KINDS, type ProjectResource, type ResourceKind } from "../../shared/project-resources";
import { liveScene } from "../db/deleted";
import { badRequest } from "../lib/errors";
import { ownsKey, userRoot } from "../lib/storage-keys";
import { PROJECT_FILE_SOURCE } from "./file-scan";
import { approvedUses } from "./project-evidence";
import { reconcileProjectFiles } from "./project-file-index";

interface Row {
  kind: ResourceKind; id: string; name: string | null; origin: ProjectResource["origin"]; type: string | null; size: number | null;
  digest: string | null; version: string | null; state: string; at: string; thumb: string | null; locator: string | null;
}

const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", glb: "model/gltf-binary", stl: "model/stl", pdf: "application/pdf",
};
const typeOf = (key: string | null) => TYPES[key?.split(".").pop()?.toLowerCase() ?? ""] ?? null;

// ?1 project, ?2 user. Each part has the same columns, so one ORDER BY pages them all.
const PARTS: Record<ResourceKind, string> = {
  file: `SELECT 'file' AS kind, f.id, f.name, f.origin, f.content_type AS type, f.size, f.id AS digest, f.id AS version,
      CASE WHEN EXISTS (SELECT 1 FROM project_media_versions v WHERE v.project_id = f.project_id AND v.tenant_id = f.user_id AND v.revision = f.id
        AND v.state = 'revoked' AND substr(v.source_id, 1, ${PROJECT_FILE_SOURCE.length}) = '${PROJECT_FILE_SOURCE}') THEN 'withdrawn' ELSE 'ready' END AS state,
      f.created_at AS at, CASE WHEN f.thumbnail THEN f.id END AS thumb, NULL AS locator
    FROM project_files f WHERE f.project_id = ?1 AND f.user_id = ?2`,
  // Project files a brief used are already listed as files.
  reference: `SELECT 'reference', r.value, 'Reference image', 'reference', NULL, NULL, NULL, NULL, 'ready', MIN(b.created_at), NULL, r.value
    FROM breakdowns b, json_each(b.reference_keys) r WHERE b.project_id = ?1 AND b.user_id = ?2 AND r.value NOT LIKE '%/files/%'
      AND substr(r.value, 1, (SELECT length(root) FROM account)) = (SELECT root FROM account) GROUP BY r.value`,
  generated: `SELECT 'generated', j.id, substr(j.prompt, 1, 120), 'generated', NULL, NULL, NULL, NULL,
      CASE WHEN j.status = 'succeeded' THEN 'ready' WHEN j.status IN ('failed','cancelled') THEN 'failed' ELSE 'working' END, j.created_at, j.thumbnail_key, j.r2_key
    FROM generation_jobs j WHERE j.project_id = ?1 AND j.user_id = ?2 AND ${liveScene("j.scene_id")}`,
  package: `SELECT 'package', p.id, s.title || ' (' || p.kind || ')', 'export', NULL, (SELECT SUM(size_bytes) FROM export_files e WHERE e.package_id = p.id), NULL,
      NULL, CASE WHEN p.status = 'succeeded' THEN 'ready' WHEN p.status IN ('queued','running') THEN 'working' ELSE 'failed' END, p.created_at, NULL, NULL
    FROM export_packages p JOIN scenes s ON s.id = p.scene_id WHERE s.project_id = ?1 AND p.user_id = ?2 AND s.deleted_at IS NULL`,
  publication: `SELECT 'publication', t.take_id, k.name, 'export', NULL, NULL, t.digest, CAST(k.scene_revision AS TEXT), 'ready', t.created_at, NULL, NULL
    FROM take_publications t JOIN takes k ON k.id = t.take_id JOIN scenes s ON s.id = t.scene_id
    WHERE s.project_id = ?1 AND t.user_id = ?2 AND s.deleted_at IS NULL`,
};

const asset = (userId: string, key: string | null) => (key && ownsKey(userId, key) ? `/api/assets/${key}` : null);

function toResource(projectId: string, userId: string, row: Row, approvedUses: ProjectResource["approvedUses"]): ProjectResource {
  const ready = row.state === "ready", file = `/api/projects/${projectId}/files/${row.id}`;
  const url = !ready ? null : row.kind === "file" ? file
    : row.kind === "package" ? `/api/exports/${row.id}` : row.kind === "publication" ? `/api/takes/${row.id}/publication` : asset(userId, row.locator);
  // The images of a brief are named by their storage key, which the list does not show as an ID.
  const id = row.kind === "reference" ? row.id.slice(row.id.lastIndexOf("/") + 1) : row.id;
  return {
    kind: row.kind, id, name: row.name || "Untitled", origin: row.origin, contentType: row.type ?? typeOf(row.locator), size: row.size,
    digest: row.digest, version: row.version, status: row.state as ProjectResource["status"], approvedUses, createdAt: row.at, url,
    thumbnailUrl: !ready ? null : row.kind === "file" ? (row.thumb ? `${file}?variant=thumb` : null) : asset(userId, row.thumb),
    actions: row.kind === "file" ? (ready ? ["open", "download", "uses", "delete"] : ["uses", "delete"]) : url ? ["open"] : [],
  };
}

/** Newest first. The caller has checked that the user owns the project. */
export async function listProjectResources(
  env: Pick<Env, "DB" | "BUCKET">, userId: string, projectId: string, query: { kind?: string; cursor?: string; limit?: string },
): Promise<{ resources: ProjectResource[]; next: string | null }> {
  if (query.kind !== undefined && !(RESOURCE_KINDS as readonly string[]).includes(query.kind)) throw badRequest("Unknown kind of resource");
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESOURCE_PAGE) throw badRequest(`A page holds 1 to ${MAX_RESOURCE_PAGE} items`);
  let after: [string, string] | null = null;
  if (query.cursor !== undefined) {
    const parts = /^(\d{4}-[0-9T:.Z-]{5,30})~([a-z]+:.{1,1100})$/.exec(query.cursor);
    if (!parts) throw badRequest("This page link is not valid. Reload the list.");
    after = [parts[1], parts[2]];
  }
  const project = await env.DB.prepare("SELECT files_indexed_at AS at FROM projects WHERE id = ? AND user_id = ?").bind(projectId, userId).first<{ at: string | null }>();
  if (project && !project.at) await reconcileProjectFiles(env, userId, projectId);
  const parts = query.kind ? [PARTS[query.kind as ResourceKind]] : RESOURCE_KINDS.map((kind) => PARTS[kind]);
  const columns = "kind, id, name, origin, type, size, digest, version, state, at, thumb, locator";
  const { results } = await env.DB.prepare(`
    WITH account(root) AS (SELECT ?6), everything(${columns}) AS (${parts.join("\nUNION ALL\n")})
    SELECT * FROM everything WHERE ?3 IS NULL OR at < ?3 OR (at = ?3 AND kind || ':' || id > ?4)
    ORDER BY at DESC, kind || ':' || id LIMIT ?5
  `).bind(projectId, userId, after?.[0] ?? null, after?.[1] ?? null, limit + 1, userRoot(userId)).all<Row>();
  const rows = results.slice(0, limit), last = rows.at(-1);
  const uses = await approvedUses(env, { userId, projectId }, rows.filter((row) => row.kind === "file" && row.state === "ready").map((row) => row.id));
  return {
    resources: rows.map((row) => toResource(projectId, userId, row, (row.kind === "file" && uses.get(row.id)) || [])),
    next: results.length > limit && last ? `${last.at}~${last.kind}:${last.id}` : null,
  };
}
