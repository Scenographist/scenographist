/**
 * Files of attempts that ended without an accepted result (#450): a node
 * crashed, lost its lease or was refused. Nobody can open them. Local fleet fixture only.
 */
import type { Env } from "../../env";
import { ApiError } from "../../lib/errors";
import { endedAttempts, type AttemptPlace } from "./attempt-log";
import { requireLocalFleet } from "./registry";
import { attemptRoot } from "./transfer";

/** How many days such files are kept. No value until the owner records D20, and nothing is deleted before that. */
export const ATTEMPT_FILE_DAYS: number | null = null;

/**
 * Finds the files of rejected attempts that ended more than `days` ago, and deletes them
 * only with `remove`. Without a recorded number of days it does neither. A trusted caller
 * runs it, and calls again with `next` until that is null. Accepted results are never touched.
 */
export async function expireAttemptFiles(env: Env, { after = null, limit = 50, days = ATTEMPT_FILE_DAYS, remove = false, now = Date.now() }: { after?: AttemptPlace | null; limit?: number; days?: number | null; remove?: boolean; now?: number } = {}) {
  requireLocalFleet(env);
  if (days === null) throw new ApiError(409, "How long files of rejected attempts are kept is not decided (D20)");
  if (!Number.isInteger(days) || days < 1) throw new ApiError(422, "Files are kept for whole days");
  const { rows, next } = await endedAttempts(env, after, limit, { before: now - days * 86_400_000, rejected: true });
  // One attempt holds at most eight outputs and a result record, so one listing shows them all.
  const found = (await Promise.all(rows.map(row => env.BUCKET.list({ prefix: attemptRoot(env, { tenant_id: row.tenant_id, job_id: row.job_id, attempt_id: row.id }) })))).flatMap(page => page.objects);
  if (remove && found.length) await env.BUCKET.delete(found.map(o => o.key));
  return { attempts: rows.length, files: found.length, bytes: found.reduce((n, o) => n + o.size, 0), removed: remove ? found.length : 0, next };
}
