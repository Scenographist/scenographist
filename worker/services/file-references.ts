/**
 * What still uses a stored file or image (#1101, #1103).
 *
 * A project file is named by the SHA-256 of its bytes and an image by a random
 * key, so either name appears in saved JSON only where the file is used. The
 * search covers every table that can hold one; file-references.test.ts fails
 * when a new table is neither searched nor listed as unable to.
 */
import type { Env } from "../env";
import type { FileReference } from "../../shared/files";
import { briefDraftKey } from "./projectFiles";

const PER_KIND = 20;
type Kind = FileReference["kind"];
interface Search { table: string; kind: Kind; columns: string[]; name?: string; id?: string; join?: string; project?: string; deleted?: string; owner?: string }

const scene = "JOIN scenes s ON s.id = t.scene_id";
const planScene = `LEFT ${scene}`;
export const SEARCHES: readonly Search[] = [
  { table: "scenes", kind: "scene", columns: ["graph", "stage"], name: "t.title", project: "t.project_id", deleted: "t.deleted_at" },
  // Undo can bring back what an earlier edit removed.
  { table: "scene_operations", kind: "scene", columns: ["entry"], id: "s.id", name: "s.title", join: scene, project: "s.project_id", deleted: "s.deleted_at", owner: "s.user_id" },
  { table: "scene_creations", kind: "scene", columns: ["request"], id: "t.scene_id", project: "t.project_id" },
  { table: "cad_operations", kind: "scene", columns: ["receipt"], id: "s.id", name: "s.title", join: scene, project: "s.project_id", deleted: "s.deleted_at", owner: "s.user_id" },
  { table: "mcp_proposals", kind: "scene", columns: ["calls", "rows"], id: "s.id", name: "s.title", join: scene, project: "s.project_id", deleted: "s.deleted_at" },
  { table: "build_pieces", kind: "scene", columns: ["source_text", "params", "step_r2_key"], id: "s.id", name: "s.title", join: scene, project: "s.project_id", deleted: "s.deleted_at" },
  { table: "takes", kind: "take", columns: ["snapshot", "thumbnail_r2_key"], name: "t.name", join: scene, project: "s.project_id", deleted: "s.deleted_at" },
  { table: "take_publications", kind: "publication", columns: ["manifest"], id: "t.publication_id", join: scene, project: "s.project_id", deleted: "s.deleted_at" },
  { table: "export_packages", kind: "package", columns: ["snapshot", "options"], join: scene, project: "s.project_id", deleted: "s.deleted_at" },
  { table: "breakdowns", kind: "breakdown", columns: ["reference_keys", "rows", "proposal", "creation_request", "brief"], project: "t.project_id" },
  { table: "chat_messages", kind: "message", columns: ["attachments", "outputs"], project: "t.project_id" },
  { table: "generation_jobs", kind: "job", columns: ["r2_key", "output_keys", "thumbnail_key", "request_json"], project: "t.project_id" },
  // A step names the files it was given and the files it made.
  { table: "generation_plans", kind: "plan", columns: ["plan_json"], join: planScene, project: "COALESCE(t.project_id, s.project_id)" },
  { table: "generation_plan_steps", kind: "plan", columns: ["outputs_json"], id: "p.id", join: "JOIN generation_plans p ON p.id = t.plan_id LEFT JOIN scenes s ON s.id = p.scene_id", project: "COALESCE(p.project_id, s.project_id)" },
  // Every sound version records the digest of its project file, even when withdrawn.
  { table: "sound_stem_versions", kind: "sound", columns: ["sha256"], id: "t.asset_id || ':' || t.version", name: "t.name", project: "t.project_id" },
  { table: "project_files", kind: "file", columns: ["source_file_id"], name: "t.name", project: "t.project_id" },
  { table: "evidence_versions", kind: "source", columns: ["file_id"], id: "o.id", name: "o.name", join: "JOIN evidence_sources o ON o.id = t.source_id", project: "o.project_id", owner: "o.user_id" },
  { table: "projects", kind: "other", columns: ["design_intent", "instructions"], name: "t.title", project: "t.id", deleted: "t.deleted_at" },
  { table: "users", kind: "other", columns: ["profile_image_url"], owner: "t.id" },
];

/**
 * Up to 20 uses of each kind. With a project, only that project is searched;
 * without one, everything the account owns. Recently deleted work counts,
 * because it can be restored.
 */
export async function findFileReferences(env: Pick<Env, "DB" | "BUCKET">, userId: string, name: string, projectId?: string): Promise<FileReference[]> {
  if (name.length < 20) throw new Error("A file name this short would match unrelated text");
  const searches = SEARCHES.filter((s) => projectId === undefined || s.project);
  const results = await env.DB.batch<{ id: string; name: string | null; deleted: number }>(searches.map((s) => {
    const uses = s.columns.map((column) => `instr(COALESCE(t.${column}, ''), ?1) > 0`).join(" OR ");
    const sql = `SELECT DISTINCT ${s.id ?? "t.id"} AS id, ${s.name ?? "NULL"} AS name, ${s.deleted ? `${s.deleted} IS NOT NULL` : "0"} AS deleted
      FROM ${s.table} t ${s.join ?? ""} WHERE ${s.owner ?? "t.user_id"} = ?2 AND (${uses})
      ${projectId === undefined ? "" : `AND ${s.project} = ?3`} LIMIT ${PER_KIND}`;
    return env.DB.prepare(sql).bind(name, userId, ...(projectId === undefined ? [] : [projectId]));
  }));
  const found = new Map<string, FileReference>();
  results.forEach(({ results: rows }, i) => rows.forEach((row) => {
    const { kind } = searches[i];
    found.set(`${kind}:${row.id}`, { kind, id: row.id, name: row.name, deleted: !!row.deleted });
  }));
  const projects = projectId !== undefined ? [projectId]
    : (await env.DB.prepare("SELECT id FROM projects WHERE user_id = ?").bind(userId).all<{ id: string }>()).results.map((p) => p.id);
  for (const id of projects) {
    const draft = await env.BUCKET.get(briefDraftKey(userId, id));
    if (draft && (await draft.text()).includes(name)) found.set(`draft:${id}`, { kind: "draft", id, name: null, deleted: false });
  }
  return [...found.values()];
}
