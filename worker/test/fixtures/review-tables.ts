// Stand-ins for #19's review tables and #20's export_packages, with the
// columns the dashboard reads, named as on those issues' branches. Created
// for one test and dropped after it, so the other tests still see them absent.
import { env } from "cloudflare:test";

const tables = {
  review_links: `id TEXT PRIMARY KEY, user_id TEXT NOT NULL, scene_id TEXT NOT NULL,
    expires_at TEXT, revoked_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))`,
  review_comments: `id TEXT PRIMARY KEY, link_id TEXT NOT NULL, user_id TEXT NOT NULL, scene_id TEXT NOT NULL,
    parent_id TEXT, body TEXT NOT NULL DEFAULT '', resolved_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))`,
  review_decisions: `id TEXT PRIMARY KEY, link_id TEXT NOT NULL, user_id TEXT NOT NULL, scene_id TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('approved','changes_requested')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))`,
  export_packages: `id TEXT PRIMARY KEY, user_id TEXT NOT NULL, scene_id TEXT NOT NULL, kind TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued', created_at TEXT NOT NULL DEFAULT (datetime('now'))`,
};
export async function createReviewTables() {
  for (const [name, cols] of Object.entries(tables))
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${name} (${cols})`).run();
}
export async function dropReviewTables() {
  for (const name of Object.keys(tables)) await env.DB.prepare(`DROP TABLE IF EXISTS ${name}`).run();
}
export async function insertRow(table: keyof typeof tables, row: Record<string, string | null>) {
  const keys = Object.keys(row);
  await env.DB.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`)
    .bind(...keys.map((k) => row[k]))
    .run();
}
