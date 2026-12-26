import type { Env } from "../env";
import type { RestoreRecords } from "../../shared/withdrawal-history";
import { COVERAGE_OBJECT } from "../durable/WithdrawalLog";

/**
 * Ask the live objects for what a restore needs (#548). A database export can
 * miss their latest writes, so it is no substitute. Read only, and no route
 * calls it. Any failure is thrown: a partial answer must not look complete.
 */
export async function readRestoreRecords(
  env: Pick<Env, "WITHDRAWAL_LOG" | "SCENE_GRAPH">, userId: string, sceneIds: string[],
): Promise<RestoreRecords> {
  const readAt = new Date().toISOString();
  const log = (name: string) => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(name));
  const issuedRevisions: RestoreRecords["issuedRevisions"] = {};
  for (const id of sceneIds) {
    const res = await env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(id)).fetch("https://scene/issued-revision");
    if (!res.ok) throw new Error(`The coordinator of scene ${id} did not answer`);
    issuedRevisions[id] = ((await res.json()) as { revision: number | null }).revision;
  }
  return { readAt, history: await log(userId).history(), coverage: await log(COVERAGE_OBJECT).covered(), issuedRevisions };
}
