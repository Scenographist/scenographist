/**
 * Reads the two records a restore needs from the live objects (#548), and raises the
 * highest revision of restored scenes. A separate Worker, so that it can run while the
 * main one is closed to people. It changes nothing else and has no other route.
 *
 * Switched off, and never deployed. deployment/maintenance.wrangler.toml gives it
 * no address, RESTORE_READS and RESTORE_RAISES are "off", and without MAINTENANCE_TOKEN_SHA256 every
 * request is refused. Turning it on needs the owner: docs/restore-maintenance.md.
 */
import { z } from "zod";
import type { Env } from "../env";
import { sha256Hex } from "../../shared/export/take-publication";
import { raiseIssuedRevisions, readRestoreRecords } from "../services/restore-records";

export interface MaintenanceEnv extends Pick<Env, "WITHDRAWAL_LOG" | "SCENE_GRAPH"> {
  /** The database being replaced, while it can still be read. */
  LIVE_DB?: D1Database;
  RESTORE_READS?: string;
  /** Also needed for the one route that changes something. */
  RESTORE_RAISES?: string;
  MAINTENANCE_TOKEN_SHA256?: string;
}
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const question = z.object({ userId: id, sceneIds: z.array(id).max(500) }).strict();
const raise = z.object({ sceneRevisions: z.record(id, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).refine(r => Object.keys(r).length <= 500) }).strict();
const answer = (status: number, body: unknown) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function allowed(request: Request, env: MaintenanceEnv): Promise<boolean> {
  const expected = env.MAINTENANCE_TOKEN_SHA256 ?? "", token = /^Bearer (\S{32,256})$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!/^[a-f0-9]{64}$/.test(expected) || !token) return false;
  const given = await sha256Hex(token);
  let different = 0;
  for (let i = 0; i < 64; i++) different |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return different === 0;
}

export default {
  async fetch(request: Request, env: MaintenanceEnv): Promise<Response> {
    if (env.RESTORE_READS !== "on") return answer(404, { error: "Not found" });
    if (!(await allowed(request, env))) return answer(401, { error: "Not allowed" });
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && path === "/raise-revisions" && env.RESTORE_RAISES === "on") {
      const asked = raise.safeParse(await request.json().catch(() => null));
      if (!asked.success) return answer(400, { error: "Send up to 500 sceneRevisions" });
      try {
        await raiseIssuedRevisions(env, asked.data.sceneRevisions);
        return answer(200, { raised: Object.keys(asked.data.sceneRevisions).length });
      } catch (e) {
        console.error("Highest revisions could not be raised", e);
        return answer(503, { error: "Not every scene could be raised. Keep the restore closed." });
      }
    }
    if (request.method !== "POST" || path !== "/restore-records") return answer(404, { error: "Not found" });
    const asked = question.safeParse(await request.json().catch(() => null));
    if (!asked.success) return answer(400, { error: "Send a userId and up to 500 sceneIds" });
    try {
      return answer(200, await readRestoreRecords(env, asked.data.userId, asked.data.sceneIds, env.LIVE_DB));
    } catch (e) {
      // A partial answer must not look complete.
      console.error("Restore records could not be read", e);
      return answer(503, { error: "The records could not be read in full. Keep the restore closed." });
    }
  },
};
