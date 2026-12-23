/**
 * Unfinished cleanup of stored export objects (#489).
 *
 * A file that ends failed while its object is being stored (its package was
 * cancelled, recovery gave the file up, or a duplicate delivery failed it)
 * must leave no object behind. The
 * delete can fail, and the consumer can stop before it runs, so the intent is
 * written first as an export_repairs row (reason 'cleanup', target
 * 'cleanup:' + file id) and resolved only once the object is known to be
 * gone. A redelivered message of a failed file deletes its object again, with
 * or without a record; the recovery alarm and the hourly sweep (dispatch.ts)
 * finish open records when no delivery comes.
 */
import type { Env } from "../../env";
import { id } from "../../lib/ids";
import { registerExportRecovery } from "./dispatch";

export const CLEANUP_REASON = "cleanup";
const PREFIX = "cleanup:";
export const cleanupTarget = (fileId: string) => PREFIX + fileId;

/**
 * Cleanup records finishCleanup works through in one invocation. Each costs an
 * R2 delete (and a head when it fails) and a D1 write; the rest are left for
 * the next alarm or sweep, least recently tried first.
 */
export const CLEANUP_BATCH = 25;

const now = () => new Date().toISOString();

/**
 * Record that the file's stored object still has to be deleted, and arm the
 * package's recovery alarm so the record is finished without a redelivery.
 * Throws when the record cannot be written.
 */
export async function recordCleanup(env: Env, packageId: string, fileId: string) {
  const time = now();
  const written = await cleanupIntent(env, packageId, fileId, time).run();
  if (written.meta.changes) await armCleanup(env, packageId);
}

function cleanupIntent(env: Env, packageId: string, fileId: string, time: string) {
  return env.DB.prepare(
    `INSERT INTO export_repairs (id, package_id, target, reason, created_at, updated_at)
     SELECT ?, package_id, ?, ?, ?, ? FROM export_files
     WHERE package_id = ? AND id = ? AND status = 'failed'
     ON CONFLICT (package_id, target) DO UPDATE SET updated_at = excluded.updated_at, resolved_at = NULL`,
  ).bind(id("exprep"), cleanupTarget(fileId), CLEANUP_REASON, time, time, packageId, fileId);
}

async function armCleanup(env: Env, packageId: string) {
  await registerExportRecovery(env, packageId).catch(() => {
    // The hourly cron also sweeps open cleanup records.
    console.error(`Export cleanup alarm deferred for ${packageId}`);
  });
}

/** A lost PUT acknowledgement and unavailable HEAD leave an unknown object.
 * Make the terminal transition and the cleanup intent one D1 transaction. */
export async function failUnconfirmedStorage(env: Env, packageId: string, fileId: string, cause: string) {
  const [, intent] = await env.DB.batch([
    env.DB.prepare("UPDATE export_files SET status = 'failed', error = ? WHERE package_id = ? AND id = ? AND status = 'running'")
      .bind(cause, packageId, fileId),
    cleanupIntent(env, packageId, fileId, now()),
  ]);
  if (intent.meta.changes) await armCleanup(env, packageId);
}

/** Delete one object. Returns the fault when it may still be stored; a missing object is not one. */
async function remove(env: Env, key: string): Promise<unknown> {
  try {
    await env.BUCKET.delete(key);
  } catch (error) {
    // Not an error when there is nothing left to delete.
    const left = await env.BUCKET.head(key).catch(() => undefined);
    if (left !== null) return error ?? new Error("delete failed");
  }
  return undefined;
}

const detail = (fault: unknown) => (fault instanceof Error ? fault.message : String(fault)).slice(0, 500);

/**
 * Delete the stored object of a file the caller has just read as 'failed'
 * (see finishCleanup for why that is safe). With `intent`, the cleanup record
 * is written before the delete, so a consumer that stops in between leaves
 * it; otherwise it is written only when the delete fails. Throws while the
 * object may still be stored.
 */
export async function discardObject(env: Env, packageId: string, file: { id: string; r2_key: string }, intent: boolean) {
  if (intent) await recordCleanup(env, packageId, file.id);
  const fault = await remove(env, file.r2_key);
  const time = now();
  if (fault === undefined) {
    await env.DB.prepare("UPDATE export_repairs SET resolved_at = ?, updated_at = ? WHERE package_id = ? AND target = ? AND resolved_at IS NULL")
      .bind(time, time, packageId, cleanupTarget(file.id))
      .run();
    return;
  }
  if (!intent) await recordCleanup(env, packageId, file.id);
  await env.DB.prepare("UPDATE export_repairs SET attempts = attempts + 1, detail = ?, updated_at = ? WHERE package_id = ? AND target = ?")
    .bind(detail(fault), time, packageId, cleanupTarget(file.id))
    .run();
  throw new Error(`The stored object of ${file.id}, a file that was not kept, could not be deleted yet: ${detail(fault)}`);
}

/**
 * Work through at most CLEANUP_BATCH of the package's open cleanup records,
 * least recently tried first, and return a nonzero count while any record is
 * still open.
 *
 * An object is deleted only when its file row is 'failed'. That state is
 * terminal and no writer can have finished the file, so no download, archive
 * or publication reads the object; a file a writer completed (before a cancel,
 * or by a duplicate delivery) is 'succeeded' and its record is closed without
 * touching storage. An object that is already gone counts as cleaned.
 */
export async function finishCleanup(env: Env, packageId: string): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT r.id, f.r2_key, f.status FROM export_repairs r
     LEFT JOIN export_files f ON f.package_id = r.package_id AND f.id = substr(r.target, ${PREFIX.length + 1})
     WHERE r.package_id = ? AND r.reason = ? AND r.resolved_at IS NULL
     ORDER BY r.updated_at, r.id LIMIT ?`,
  )
    .bind(packageId, CLEANUP_REASON, CLEANUP_BATCH + 1)
    .all<{ id: string; r2_key: string | null; status: string | null }>();
  // Records past the batch are left open for the next pass.
  let unfinished = Math.max(results.length - CLEANUP_BATCH, 0);
  for (const record of results.slice(0, CLEANUP_BATCH)) {
    const fault = record.r2_key && record.status === "failed" ? await remove(env, record.r2_key) : undefined;
    const time = now();
    if (fault === undefined)
      await env.DB.prepare("UPDATE export_repairs SET resolved_at = ?, updated_at = ? WHERE id = ?").bind(time, time, record.id).run();
    else {
      unfinished++;
      console.error(`Export ${packageId} cleanup of ${record.r2_key} is unfinished:`, fault);
      await env.DB.prepare("UPDATE export_repairs SET attempts = attempts + 1, detail = ?, updated_at = ? WHERE id = ?")
        .bind(detail(fault), time, record.id)
        .run();
    }
  }
  return unfinished;
}
