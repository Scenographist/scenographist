import type { Env } from "../env";
import type { RestoreRecords } from "../../shared/withdrawal-history";
import { COVERAGE_OBJECT, witnessObject } from "../durable/WithdrawalLog";

/**
 * Ask the live objects for what a restore needs (#548). A database export can
 * miss their latest writes, so it is no substitute. Read only, and no route
 * calls it. Any failure is thrown: a partial answer must not look complete.
 *
 * Give `live` while the database being replaced can still be read. It is one more
 * witness: a coordinator below it has lost data. Without it the answer says so.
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
  };
}
