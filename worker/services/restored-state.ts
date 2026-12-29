import type { Env } from "../env";
import type { RestoredScene } from "../../scripts/drills/recovery-records";
import type { RestoredState } from "../../scripts/drills/recovery-reopen";
import { ALL_USERS, userRoot } from "../lib/storage-keys";
import { readRecentlyDeleted } from "./restore-records";
import { sha256Hex } from "../../shared/export/take-publication";

/**
 * What a restored, closed environment holds for one project (#548). Read only,
 * and no route calls it. Tokens and admin grants belong to the account, so every
 * project of that account sees the same ones.
 */
export async function readRestoredState(
  env: Pick<Env, "DB" | "BUCKET">, userId: string, projectId: string,
): Promise<RestoredState & { scenes: RestoredScene[]; recentlyDeleted: string[] }> {
  const all = async <T>(sql: string, ...values: string[]) => (await env.DB.prepare(sql).bind(...values).all<T>()).results;
  const ids = async (sql: string, ...values: string[]) => (await all<{ id: string }>(sql, ...values)).map(r => r.id);
  const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
  const prefix = `${userRoot(userId)}projects/${projectId}/`, draftKey = `${prefix}brief-draft.json`;
  const media: Record<string, string> = {};
  for (let cursor: string | undefined, more = true; more;) {
    const page = await env.BUCKET.list({ prefix, cursor });
    for (const { key } of page.objects) {
      if (key === draftKey) continue;
      const object = await env.BUCKET.get(key);
      if (!object) throw new Error(`${key} went away while the environment was closed`);
      media[key] = await sha256Hex(new Uint8Array(await object.arrayBuffer()));
    }
    more = page.truncated;
    cursor = page.truncated ? page.cursor : undefined;
  }
  const draft = await env.BUCKET.get(draftKey);
  const stored = draft ? await draft.json<{ version: number; discarded?: true }>() : null;
  const owned = "SELECT id FROM scenes WHERE project_id = ? AND user_id = ?";
  return {
    scenes: await all<RestoredScene>(`SELECT id, revision, (SELECT json_extract(entry, '$.time') FROM scene_operations
      WHERE scene_id = scenes.id ORDER BY revision DESC LIMIT 1) AS editedAt FROM scenes WHERE project_id = ? AND user_id = ?`, projectId, userId),
    chats: await ids("SELECT id FROM project_chats WHERE project_id = ?", projectId),
    // One without a project belongs to the account, so every project of that account sees it.
    tasks: await ids("SELECT id FROM tasks WHERE project_id = ? OR (project_id IS NULL AND user_id = ?)", projectId, userId),
    media,
    grants: [
      ...(await ids(`SELECT id FROM review_links WHERE revoked_at IS NULL AND scene_id IN (${owned})`, projectId, userId)).map(id => `review-link:${id}`),
      ...(await ids("SELECT id FROM api_tokens WHERE revoked_at IS NULL AND user_id = ?", userId)).map(id => `api-token:${id}`),
    ],
    unfinishedJobs: await ids("SELECT id FROM generation_jobs WHERE project_id = ? AND status IN ('queued','running')", projectId),
    unfinishedExports: await ids(`SELECT id FROM export_packages WHERE status IN ('queued','running') AND cancelled_at IS NULL AND scene_id IN (${owned})`, projectId, userId),
    adminGrants: await ids("SELECT id FROM admin_grants WHERE revoked_at IS NULL AND user_id = ?", userId),
    fileChecks: await ids("SELECT DISTINCT revision AS id FROM project_media_versions WHERE project_id = ? AND state <> 'revoked'", projectId),
    proposals: await ids(`SELECT id FROM mcp_proposals WHERE status = 'pending' AND scene_id IN (${owned})`, projectId, userId),
    sessions: await count("sessions"),
    recoveryLinks: await count("password_resets"),
    recentlyDeleted: await readRecentlyDeleted(env.DB, userId),
    briefDraft: stored && { version: stored.version, discarded: !!stored.discarded },
  };
}

/** The folders directly under one place in the file store. */
async function folders(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const found: string[] = [];
  for (let cursor: string | undefined, more = true; more;) {
    const page = await bucket.list({ prefix, delimiter: "/", cursor });
    found.push(...page.delimitedPrefixes.map(p => p.slice(prefix.length, -1)));
    more = page.truncated;
    cursor = page.truncated ? page.cursor : undefined;
  }
  return found;
}
/** Files of an account or a project that the restored database does not know: created after the backup, or deleted before it. */
async function ownerlessFiles(bucket: R2Bucket, projects: { id: string; userId: string }[], users: Set<string>): Promise<string[]> {
  const known = new Set(projects.map(p => `${p.userId}/${p.id}`)), items: string[] = [];
  for (const user of await folders(bucket, ALL_USERS)) {
    if (!users.has(user)) items.push(`the files of account ${user}`);
    else for (const id of await folders(bucket, `${userRoot(user)}projects/`)) if (!known.has(`${user}/${id}`)) items.push(`the files of project ${id}`);
  }
  return items;
}

/**
 * Every project in the restored copy, what works, can still run or is still stored
 * outside all of them, the accounts whose credits went back in time with the
 * database, and the last migration the copy has.
 */
export async function readRestoredScope(
  env: Pick<Env, "DB" | "BUCKET">,
): Promise<{ projects: { id: string; userId: string }[]; outside: string[]; creditAccounts: string[]; migration: string | null }> {
  const { results: projects } = await env.DB.prepare("SELECT id, user_id AS userId FROM projects ORDER BY id").all<{ id: string; userId: string }>();
  const { results } = await env.DB.prepare(
    `SELECT 'generation job ' || id AS item FROM generation_jobs WHERE project_id IS NULL AND status IN ('queued','running')
     UNION ALL SELECT 'API token ' || id FROM api_tokens WHERE revoked_at IS NULL AND user_id NOT IN (SELECT user_id FROM projects)
     UNION ALL SELECT 'admin grant ' || id FROM admin_grants WHERE revoked_at IS NULL AND user_id NOT IN (SELECT user_id FROM projects)`,
  ).all<{ item: string }>();
  const { results: wallets } = await env.DB.prepare("SELECT user_id FROM workspace_credit_wallets ORDER BY user_id").all<{ user_id: string }>();
  const { results: users } = await env.DB.prepare("SELECT id FROM users").all<{ id: string }>();
  return {
    projects, creditAccounts: wallets.map(r => r.user_id),
    outside: [...results.map(r => r.item), ...await ownerlessFiles(env.BUCKET, projects, new Set(users.map(u => u.id)))],
    migration: await env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1").first<string>("name"),
  };
}
