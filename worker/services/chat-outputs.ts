/**
 * Images a chat generated (#1373). A message names them in `outputs`; nothing
 * else points at the stored file, so deleting the message rows alone would
 * leave files nobody can find or remove.
 */
import type { Env } from "../env";

/** The messages that are going: one chat's, or all of a project's. */
export type ChatScope = { chat: string } | { project: string };
type Bound = Pick<Env, "DB" | "BUCKET">;

const column = (scope: ChatScope) => ("chat" in scope ? "chat_id" : "project_id");
const value = (scope: ChatScope) => ("chat" in scope ? scope.chat : scope.project);

/** Run in the same batch as the deletion, it also sees a reply saved a moment before. */
export const selectOutputs = (db: D1Database, userId: string, scope: ChatScope) =>
  db.prepare(`SELECT outputs FROM chat_messages WHERE user_id = ? AND ${column(scope)} = ? AND outputs IS NOT NULL`).bind(userId, value(scope));

/** Only names storeAsset gives (services/generation.ts), and only this user's. Anything else a row says is ignored. */
function storedKeys(userId: string, rows: { outputs?: unknown }[]): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    let outputs: unknown;
    try { outputs = JSON.parse(String(row.outputs)); } catch { continue; }
    if (!Array.isArray(outputs)) continue;
    for (const output of outputs) {
      const url = (output as { url?: unknown } | null)?.url;
      const found = typeof url === "string" ? /^\/api\/assets\/(users\/([^/]+)\/\d{4}-\d{2}-\d{2}\/asset-[\w-]+\.\w+)$/.exec(url) : null;
      if (found?.[2] === userId) keys.add(found[1]);
    }
  }
  return [...keys];
}

/** The API lets a person use the same image in a scene, a render or another chat. Those keep it. */
async function unused(db: D1Database, userId: string, scope: ChatScope, keys: string[]): Promise<string[]> {
  if (!keys.length) return [];
  const going = "project" in scope ? "AND s.project_id <> ?3" : "AND ?3 IS NOT NULL";
  const { results } = await db.prepare(
    `SELECT k.value AS key FROM json_each(?2) k WHERE NOT EXISTS (
       SELECT 1 FROM chat_messages m WHERE m.user_id = ?1 AND m.${column(scope)} <> ?3
         AND (instr(COALESCE(m.outputs, ''), k.value) OR instr(COALESCE(m.attachments, ''), k.value)))
     AND NOT EXISTS (SELECT 1 FROM scenes s WHERE s.user_id = ?1 ${going} AND instr(s.graph, k.value))
     AND NOT EXISTS (SELECT 1 FROM takes t JOIN scenes s ON s.id = t.scene_id WHERE t.user_id = ?1 ${going} AND instr(t.snapshot, k.value))
     AND NOT EXISTS (SELECT 1 FROM generation_jobs j LEFT JOIN scenes s ON s.id = j.scene_id
       WHERE j.user_id = ?1 AND instr(COALESCE(j.request_json, ''), k.value)
         ${"project" in scope ? "AND COALESCE(j.project_id, s.project_id, '') <> ?3" : ""})`,
  ).bind(userId, JSON.stringify(keys), value(scope)).all<{ key: string }>();
  return results.map((row) => row.key);
}

/** Delete the files these rows name. Safe to repeat: a file already gone is not an error. */
export async function removeOutputs(env: Bound, userId: string, scope: ChatScope, rows: { outputs?: unknown }[]): Promise<void> {
  const keys = await unused(env.DB, userId, scope, storedKeys(userId, rows));
  if (!keys.length) return;
  // Queue keeps the line and its charge, but no longer names a file that is going.
  await env.DB.prepare(
    "UPDATE generation_jobs SET r2_key = NULL, output_keys = '[]' WHERE user_id = ? AND kind = 'image' AND r2_key IN (SELECT value FROM json_each(?))",
  ).bind(userId, JSON.stringify(keys)).run();
  for (let i = 0; i < keys.length; i += 1000) await env.BUCKET.delete(keys.slice(i, i + 1000));
}

/**
 * Files first, then rows: if a file cannot be deleted the rows still name it,
 * and deleting again finishes the work. `remove` deletes the rows; a reply saved
 * while the files were going is read in the same batch and cleared after it.
 */
export async function deleteWithOutputs(env: Bound, userId: string, scope: ChatScope, remove: D1PreparedStatement[]): Promise<D1Result[]> {
  await removeOutputs(env, userId, scope, (await selectOutputs(env.DB, userId, scope).all()).results);
  const [late, ...done] = await env.DB.batch<{ outputs?: unknown }>([selectOutputs(env.DB, userId, scope), ...remove]);
  await removeOutputs(env, userId, scope, late.results)
    .catch((e) => console.error("A deleted chat's last image was not removed:", e));
  return done;
}
