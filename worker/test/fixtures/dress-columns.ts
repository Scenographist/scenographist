// Stand-in for #9's generation_jobs columns, used by the #13 and #14 tests
// until that migration lands. Adds only columns that are missing, so it is a
// no-op once #9's migration is applied.
import { env } from "cloudflare:test";

const columns: [string, string][] = [
  ["kind", "TEXT"],
  ["scene_id", "TEXT"],
  ["object_id", "TEXT"],
  ["quality", "TEXT"],
  ["cost_credits", "REAL"],
  ["superseded_by", "TEXT"],
  ["progress", "REAL"],
  ["triangle_count", "INTEGER"],
  ["bbox_width", "REAL"],
  ["bbox_depth", "REAL"],
  ["bbox_height", "REAL"],
  ["started_at", "TEXT"],
  ["finished_at", "TEXT"],
  ["request_json", "TEXT"],
  ["output_keys", "TEXT"],
];
export async function ensureDressColumns() {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info('generation_jobs')").all<{ name: string }>();
  const have = new Set(results.map((r) => r.name));
  for (const [name, type] of columns)
    if (!have.has(name)) await env.DB.prepare(`ALTER TABLE generation_jobs ADD COLUMN ${name} ${type}`).run();
}
export interface JobFixture {
  id: string;
  userId: string;
  sceneId?: string | null;
  objectId?: string | null;
  kind?: string;
  status?: "queued" | "running" | "succeeded" | "failed" | "blocked" | "interrupted" | "cancelled";
  provider?: string | null;
  quality?: string | null;
  cost?: number | null;
  supersededBy?: string | null;
  error?: string | null;
  createdAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  request?: unknown;
  outputs?: string[];
  r2Key?: string | null;
  triangles?: number | null;
  providerJobId?: string | null;
}
export async function insertJobRow(j: JobFixture) {
  const created = j.createdAt ?? new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO generation_jobs (id,user_id,mode,status,prompt,provider,error,r2_key,created_at,updated_at,
      kind,scene_id,object_id,quality,cost_credits,superseded_by,started_at,finished_at,request_json,output_keys,triangle_count)
     VALUES (?,?,'3D',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
    .bind(
      j.id, j.userId, j.status ?? "succeeded", "prompt", j.provider ?? "meshy", j.error ?? null, j.r2Key ?? null,
      created, created, j.kind ?? "object", j.sceneId ?? null, j.objectId ?? null, j.quality ?? "draft",
      j.cost ?? null, j.supersededBy ?? null, j.startedAt ?? null, j.finishedAt ?? null,
      j.request === undefined ? null : JSON.stringify(j.request), JSON.stringify(j.outputs ?? []), j.triangles ?? null,
    )
    .run();
  if (j.providerJobId)
    await env.DB.prepare("UPDATE generation_jobs SET provider_job_id = ? WHERE id = ?").bind(j.providerJobId, j.id).run();
}
