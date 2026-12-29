import type { Env } from "../env";
import type { RestoreRecords } from "../../shared/withdrawal-history";
import { COVERAGE_OBJECT, witnessObject } from "../durable/WithdrawalLog";

/**
 * An account's Recently deleted (#353). `deleted_at` comes with migration 0041. Until
 * then the inner name is no column of the table, SQLite takes the outer NULL, and nothing
 * is deleted: one text works on both schemas.
 */
export async function readRecentlyDeleted(db: D1Database, userId: string): Promise<string[]> {
  const of = (kind: string, table: string) => `SELECT '${kind} ' || t.id AS item FROM ${table} t WHERE t.user_id = ?1
    AND (SELECT (SELECT deleted_at FROM ${table} r WHERE r.id = t.id) FROM (SELECT NULL AS deleted_at)) IS NOT NULL`;
  const { results } = await db.prepare(`${of("project", "projects")} UNION ALL ${of("scene", "scenes")} ORDER BY item`).bind(userId).all<{ item: string }>();
  return results.map(r => r.item);
}

/** See `liveNewest` in shared/withdrawal-history.ts. Times are compared as times: SQLite's own format differs from ISO. */
async function readNewest(db: D1Database, userId: string): Promise<string | null> {
  const of = (table: string) => `SELECT t.updated_at AS at, (SELECT (SELECT deleted_at FROM ${table} r WHERE r.id = t.id) FROM (SELECT NULL AS deleted_at)) AS gone
    FROM ${table} t WHERE t.user_id = ?1`;
  const row = await db.prepare(`SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(julianday(at), COALESCE(julianday(gone), 0))) AS newest
    FROM (${of("projects")} UNION ALL ${of("scenes")}) ORDER BY newest DESC LIMIT 1`).bind(userId).first<{ newest: string | null }>();
  return row?.newest ?? null;
}

/**
 * Tell each coordinator the revision its restored scene reopens at (#548), before the
 * scene gets it. A later restore then opens above this one. It only ever raises a number,
 * so an interrupted restore leaves one that is too high, which is safe.
 */
export async function raiseIssuedRevisions(env: Pick<Env, "SCENE_GRAPH">, revisions: Record<string, number>): Promise<void> {
  for (const [id, revision] of Object.entries(revisions)) {
    const res = await env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(id))
      .fetch("https://scene/raise-issued-revision", { method: "POST", body: JSON.stringify({ revision }) });
    const kept = res.ok ? ((await res.json()) as { revision: number }).revision : null;
    if (kept !== revision) throw new Error(`The coordinator of scene ${id} is at ${kept}, not ${revision}`);
  }
}

/**
 * Ask the live objects for what a restore needs (#548). A database export can
 * miss their latest writes, so it is no substitute. Read only, and no route
 * calls it. Any failure is thrown: a partial answer must not look complete.
 *
 * Give `live` while the database being replaced can still be read. It is one more
 * witness: a coordinator below it has lost data, and only it knows what is in Recently
 * deleted. Without it the answer says so.
 */
export async function readRestoreRecords(
  env: Pick<Env, "WITHDRAWAL_LOG" | "SCENE_GRAPH">, userId: string, sceneIds: string[], live?: D1Database,
): Promise<RestoreRecords> {
  const readAt = new Date().toISOString();
  const log = (name: string) => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(name));
  const issuedRevisions: RestoreRecords["issuedRevisions"] = {}, registeredScenes: string[] = [];
  for (const id of sceneIds) {
    const res = await env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(id)).fetch("https://scene/issued-revision");
    if (!res.ok) throw new Error(`The coordinator of scene ${id} did not answer`);
    const answer = (await res.json()) as { revision: number | null; registered?: boolean };
    // An older coordinator does not say. Guessing here would hide lost data.
    if (typeof answer.registered !== "boolean") throw new Error(`The coordinator of scene ${id} is older than this check`);
    issuedRevisions[id] = answer.revision;
    if (answer.registered) registeredScenes.push(id);
  }
  const rows = live && (await live.prepare(
    "SELECT id, revision FROM scenes WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))",
  ).bind(userId, JSON.stringify(sceneIds)).all<{ id: string; revision: number }>()).results;
  return {
    readAt, history: await log(userId).history(), coverage: await log(COVERAGE_OBJECT).covered(),
    witnessedThrough: await log(witnessObject(userId)).witnessed(),
    issuedRevisions, registeredScenes, editedScenes: await log(userId).editedScenes(),
    liveRevisions: rows ? Object.fromEntries(rows.map(r => [r.id, r.revision])) : null,
    liveNewest: live ? await readNewest(live, userId) : null,
    recentlyDeleted: live ? await readRecentlyDeleted(live, userId) : null,
  };
}
