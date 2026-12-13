/**
 * Durable dispatch and repair for handoff packages (#469, #470).
 *
 * The producer writes an export_dispatches row in the same batch as the
 * package and its file rows, then sends the queue messages in batches and
 * advances `sent` after each accepted batch. A fault on any send leaves the
 * row pending; a per-package alarm (registered before the rows are written,
 * as generation jobs do) and the hourly cron resume from `sent`. Sends are at
 * least once: the consumer skips finished files and R2 keeps the first object.
 *
 * The consumer writes an export_repairs row instead of acknowledging a message
 * that still fails on its last attempt. Recovery sends such messages again, at
 * most MAX_REPAIR_ATTEMPTS times, then marks the file lost and settles the
 * package, so every package ends in one terminal state.
 */
import type { Env } from "../../env";
import { id } from "../../lib/ids";
import { ApiError } from "../../lib/errors";
import { settlePackage, type ExportMessage } from "./handler";

/** Queue sendBatch limit. */
export const DISPATCH_BATCH = 100;
/** Times a repair record's message is sent again before its file is lost. */
export const MAX_REPAIR_ATTEMPTS = 3;
/** The repair target of the final message; file messages use the file id. */
export const FINAL_TARGET = "final";
export const LOST_FILE =
  "Lost before it was written: the queue did not finish this file within the recovery budget. Export again.";
export const UNDISPATCHED_FILE =
  "Lost before it was written: the file could not be sent to the queue within the recovery budget. Export again.";

export type RepairReason = "lost_file" | "lost_finaliser" | "waiting_finaliser";
export type RecoveryOutcome = "done" | "pending" | "missing";

interface DispatchRow {
  package_id: string;
  state: "pending" | "dispatched" | "abandoned";
  total: number;
  sent: number;
}
interface RepairRow {
  id: string;
  target: string;
  attempts: number;
}

const now = () => new Date().toISOString();
const text = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

/** The name of the per-package recovery object; never collides with a job id. */
const recoveryStub = (env: Env, packageId: string) =>
  env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(`export:${packageId}`));

/**
 * Register the recovery alarm for a package. The producer calls this before
 * it writes any row and refuses the request when it fails.
 */
export async function registerExportRecovery(env: Env, packageId: string) {
  const res = await recoveryStub(env, packageId).fetch("https://do/export-recover", {
    method: "POST",
    body: JSON.stringify({ packageId }),
  });
  if (!res.ok) throw new ApiError(503, "Could not register export recovery");
}

/** The statement that records dispatch intent; batch it with the file rows. */
export function dispatchIntent(
  db: D1Database,
  input: { packageId: string; userId: string; requestId: string; files: number; time: string },
) {
  return db
    .prepare(
      "INSERT INTO export_dispatches (package_id, user_id, request_id, state, total, sent, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, 0, ?, ?)",
    )
    .bind(input.packageId, input.userId, input.requestId, input.files + 1, input.time, input.time);
}

/** The package a caller already created with this request id, if any. */
export async function packageForRequest(db: D1Database, userId: string, requestId: string) {
  return db
    .prepare(
      "SELECT p.id, p.status, p.cancelled_at FROM export_dispatches d JOIN export_packages p ON p.id = d.package_id WHERE d.user_id = ? AND d.request_id = ?",
    )
    .bind(userId, requestId)
    .first<{ id: string; status: string; cancelled_at: string | null }>();
}

async function sendAll(env: Env, messages: ExportMessage[], from = 0, sent?: (count: number) => Promise<void>) {
  for (let i = from; i < messages.length; i += DISPATCH_BATCH) {
    await env.GENERATION_QUEUE.sendBatch(messages.slice(i, i + DISPATCH_BATCH).map((body) => ({ body })));
    await sent?.(Math.min(i + DISPATCH_BATCH, messages.length));
  }
}

/**
 * Send what the dispatch record says is still unsent: one message per file in
 * insertion order, then the final message. Throws when a send or the cursor
 * update fails; the record stays pending and the next call resumes from the
 * last confirmed batch.
 */
export async function dispatchPackage(env: Env, packageId: string): Promise<"dispatched" | "none"> {
  const dispatch = await env.DB.prepare("SELECT package_id, state, total, sent FROM export_dispatches WHERE package_id = ?")
    .bind(packageId)
    .first<DispatchRow>();
  if (!dispatch) return "none";
  if (dispatch.state !== "pending") return "dispatched";
  const pkg = await env.DB.prepare("SELECT cancelled_at FROM export_packages WHERE id = ?")
    .bind(packageId)
    .first<{ cancelled_at: string | null }>();
  if (!pkg || pkg.cancelled_at) {
    // A cancelled package writes nothing more, so nothing more is sent (#160).
    await env.DB.prepare("UPDATE export_dispatches SET state = 'abandoned', updated_at = ? WHERE package_id = ? AND state = 'pending'")
      .bind(now(), packageId)
      .run();
    return "dispatched";
  }
  const { results } = await env.DB.prepare("SELECT id FROM export_files WHERE package_id = ? ORDER BY rowid")
    .bind(packageId)
    .all<{ id: string }>();
  const messages: ExportMessage[] = [
    ...results.map((f) => ({ kind: "export" as const, packageId, fileId: f.id })),
    { kind: "export" as const, packageId, final: true as const },
  ];
  try {
    await sendAll(env, messages, Math.min(Math.max(dispatch.sent, 0), messages.length), async (count) => {
      await env.DB.prepare("UPDATE export_dispatches SET sent = MAX(sent, ?), updated_at = ? WHERE package_id = ?")
        .bind(count, now(), packageId)
        .run();
    });
    await env.DB.prepare("UPDATE export_dispatches SET state = 'dispatched', last_error = NULL, updated_at = ? WHERE package_id = ? AND state = 'pending'")
      .bind(now(), packageId)
      .run();
  } catch (error) {
    await env.DB.prepare("UPDATE export_dispatches SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE package_id = ?")
      .bind(text(error), now(), packageId)
      .run()
      .catch(() => undefined);
    throw error;
  }
  return "dispatched";
}

/**
 * Record that a message could not be processed on its last attempt. Throws
 * when the record cannot be written, so the caller leaves the message to the
 * queue's dead-letter policy instead of acknowledging it.
 */
export async function recordExportRepair(env: Env, body: ExportMessage, reason: RepairReason, detail?: unknown) {
  const time = now();
  // No row is written for a package that no longer exists: nothing to repair.
  const written = await env.DB.prepare(
    `INSERT INTO export_repairs (id, package_id, target, reason, detail, created_at, updated_at)
     SELECT ?, id, ?, ?, ?, ?, ? FROM export_packages WHERE id = ?
     ON CONFLICT (package_id, target) DO UPDATE SET reason = excluded.reason, detail = excluded.detail, updated_at = excluded.updated_at, resolved_at = NULL`,
  )
    .bind(id("exprep"), "final" in body ? FINAL_TARGET : body.fileId, reason, detail === undefined ? null : text(detail), time, time, body.packageId)
    .run();
  if (written.meta.changes)
    await registerExportRecovery(env, body.packageId).catch(() => {
      // The hourly cron also sweeps open repair records.
      console.error(`Export repair alarm deferred for ${body.packageId}`);
    });
}

/** Mark unfinished files failed with a cause, then settle the package. */
export async function abandonFiles(env: Env, packageId: string, cause: string, fileIds?: string[]) {
  if (fileIds && !fileIds.length) return;
  const update = "UPDATE export_files SET status = 'failed', error = ? WHERE package_id = ? AND status IN ('queued','running')";
  if (!fileIds) await env.DB.prepare(update).bind(cause, packageId).run();
  // D1 binds at most 100 values per statement.
  else
    for (let i = 0; i < fileIds.length; i += 90) {
      const part = fileIds.slice(i, i + 90);
      await env.DB.prepare(`${update} AND id IN (${part.map(() => "?").join(",")})`)
        .bind(cause, packageId, ...part)
        .run();
    }
  await settlePackage(env, packageId);
}

/** Give up on a package whose recovery budget is spent: one terminal outcome. */
export async function abandonExportPackage(env: Env, packageId: string) {
  const dispatch = await env.DB.prepare("SELECT state FROM export_dispatches WHERE package_id = ?")
    .bind(packageId)
    .first<{ state: string }>();
  const time = now();
  await env.DB.prepare("UPDATE export_dispatches SET state = 'abandoned', updated_at = ? WHERE package_id = ? AND state = 'pending'")
    .bind(time, packageId)
    .run();
  await abandonFiles(env, packageId, dispatch?.state === "pending" ? UNDISPATCHED_FILE : LOST_FILE);
  await env.DB.prepare("UPDATE export_repairs SET resolved_at = ?, updated_at = ? WHERE package_id = ? AND resolved_at IS NULL")
    .bind(time, time, packageId)
    .run();
}

/**
 * Resume an incomplete dispatch and work through the package's open repair
 * records. "pending" means call again later; "missing" means the package row
 * does not exist (not yet, or no longer).
 */
export async function recoverExportPackage(env: Env, packageId: string): Promise<RecoveryOutcome> {
  const exists = await env.DB.prepare("SELECT id FROM export_packages WHERE id = ?").bind(packageId).first();
  if (!exists) return "missing";
  try {
    await dispatchPackage(env, packageId);
  } catch (error) {
    console.error(`Export dispatch for ${packageId} is still pending:`, error);
    return "pending";
  }
  const { results: repairs } = await env.DB.prepare(
    "SELECT id, target, attempts FROM export_repairs WHERE package_id = ? AND resolved_at IS NULL",
  )
    .bind(packageId)
    .all<RepairRow>();
  if (!repairs.length) return "done";
  const resolve = async (rows: RepairRow[]) => {
    const time = now();
    // D1 binds at most 100 values per statement.
    for (let i = 0; i < rows.length; i += 90) {
      const part = rows.slice(i, i + 90);
      await env.DB.prepare(`UPDATE export_repairs SET resolved_at = ?, updated_at = ? WHERE id IN (${part.map(() => "?").join(",")})`)
        .bind(time, time, ...part.map((r) => r.id))
        .run();
    }
  };
  const pkg = await env.DB.prepare("SELECT status, cancelled_at FROM export_packages WHERE id = ?")
    .bind(packageId)
    .first<{ status: string; cancelled_at: string | null }>();
  if (!pkg) return "missing";
  if (pkg.cancelled_at || pkg.status === "succeeded" || pkg.status === "failed") {
    await resolve(repairs);
    return "done";
  }
  const unfinished = async () =>
    (
      await env.DB.prepare("SELECT id FROM export_files WHERE package_id = ? AND status IN ('queued','running') ORDER BY rowid")
        .bind(packageId)
        .all<{ id: string }>()
    ).results.map((f) => f.id);
  let pending = await unfinished();
  if (!pending.length) {
    // Every file finished but the package was never settled: a lost finaliser.
    await settlePackage(env, packageId);
    await resolve(repairs);
    return "done";
  }
  // A file repair whose file has finished since needs nothing more.
  await resolve(repairs.filter((r) => r.target !== FINAL_TARGET && !pending.includes(r.target)));
  let open = repairs.filter((r) => r.target === FINAL_TARGET || pending.includes(r.target));
  const spent = open.filter((r) => r.attempts >= MAX_REPAIR_ATTEMPTS);
  if (spent.length) {
    // The budget is spent: the file is lost, not waiting.
    if (spent.some((r) => r.target === FINAL_TARGET)) await abandonFiles(env, packageId, LOST_FILE);
    else await abandonFiles(env, packageId, LOST_FILE, spent.map((r) => r.target));
    await resolve(spent);
    pending = await unfinished();
    open = open.filter((r) => !spent.includes(r) && (r.target === FINAL_TARGET ? pending.length > 0 : pending.includes(r.target)));
    if (!pending.length) {
      await resolve(repairs);
      return "done";
    }
    if (!open.length) return "done";
  }
  const targets = open.some((r) => r.target === FINAL_TARGET) ? pending : open.map((r) => r.target);
  try {
    await sendAll(env, [
      ...targets.map((fileId) => ({ kind: "export" as const, packageId, fileId })),
      { kind: "export" as const, packageId, final: true as const },
    ]);
  } catch (error) {
    console.error(`Export repair for ${packageId} could not be sent:`, error);
    return "pending";
  }
  for (let i = 0; i < open.length; i += 90) {
    const part = open.slice(i, i + 90);
    await env.DB.prepare(`UPDATE export_repairs SET attempts = attempts + 1, updated_at = ? WHERE id IN (${part.map(() => "?").join(",")})`)
      .bind(now(), ...part.map((r) => r.id))
      .run();
  }
  return "pending";
}

/** Cron sweep: every package with a pending dispatch or an open repair. */
export async function recoverExports(env: Env, limit = 50) {
  const { results } = await env.DB.prepare(
    `SELECT package_id FROM export_dispatches WHERE state = 'pending'
     UNION SELECT package_id FROM export_repairs WHERE resolved_at IS NULL LIMIT ?`,
  )
    .bind(limit)
    .all<{ package_id: string }>();
  for (const row of results) {
    // The alarm owns the retry budget; the sweep only re-arms it and tries once.
    await registerExportRecovery(env, row.package_id).catch(() => undefined);
    await recoverExportPackage(env, row.package_id).catch((error) =>
      console.error(`Export recovery failed for ${row.package_id}:`, error),
    );
  }
  return results.length;
}
