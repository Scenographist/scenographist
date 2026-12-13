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
 * that still fails on its last attempt. Recovery sends a file message the
 * consumer gave up on again at once. Anything that may still be in the queue
 * (a file behind a waiting finaliser, or a message already sent again) is left
 * alone until no file of the package has changed state for
 * EXPORT_RECOVERY.stallMs; only such a stall is counted, at most
 * MAX_REPAIR_ATTEMPTS times, before the file is marked lost and the package
 * settled. A package that is merely slow is never failed.
 *
 * Cleanup records (#489, cleanup.ts) share the table, the alarm and the sweep
 * but not the budget: each pass works through a bounded batch of them, an open
 * one never counts toward the budget or hides a stall, and they stay open,
 * whatever state the package is in, until the object is gone.
 */
import type { Env } from "../../env";
import { id } from "../../lib/ids";
import { ApiError } from "../../lib/errors";
import { LOST_FILE, settlePackage, UNDISPATCHED_FILE, type ExportMessage } from "./handler";
import { CLEANUP_REASON, finishCleanup } from "./cleanup";

export { LOST_FILE, UNDISPATCHED_FILE };

/** Queue sendBatch limit. */
export const DISPATCH_BATCH = 100;
/** Stalled resends of a repair record's message before its file is lost. */
export const MAX_REPAIR_ATTEMPTS = 3;
/**
 * How long a package may show no file changing state before recovery treats
 * its outstanding messages as lost rather than slow. A consumer invocation
 * cannot run longer than 15 minutes, so nothing is in flight after this.
 * Tests shorten it.
 */
export const EXPORT_RECOVERY = { stallMs: 30 * 60_000 };
/** The repair target of the final message; file messages use the file id. */
export const FINAL_TARGET = "final";

/** Reasons recordExportRepair writes; 'cleanup' rows are written by cleanup.ts. */
export type RepairReason = "lost_file" | "lost_finaliser" | "waiting_finaliser" | "stalled";
/** "waiting": nothing to do yet and nothing counted; call again later. */
export type RecoveryOutcome = "done" | "pending" | "waiting" | "missing";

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
  progress: string | null;
  waiting_since: string | null;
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
      "SELECT p.id, p.status, p.cancelled_at, p.scene_id, p.kind, p.options FROM export_dispatches d JOIN export_packages p ON p.id = d.package_id WHERE d.user_id = ? AND d.request_id = ?",
    )
    .bind(userId, requestId)
    .first<{ id: string; status: string; cancelled_at: string | null; scene_id: string; kind: string; options: string }>();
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
  // On a repeat, waiting_since is cleared (the message is known to be out of
  // the queue again) and a record that had been resolved starts afresh.
  const written = await env.DB.prepare(
    `INSERT INTO export_repairs (id, package_id, target, reason, detail, created_at, updated_at)
     SELECT ?, id, ?, ?, ?, ?, ? FROM export_packages WHERE id = ?
     ON CONFLICT (package_id, target) DO UPDATE SET reason = excluded.reason, detail = excluded.detail, updated_at = excluded.updated_at,
       waiting_since = NULL,
       attempts = CASE WHEN export_repairs.resolved_at IS NULL THEN export_repairs.attempts ELSE 0 END,
       progress = CASE WHEN export_repairs.resolved_at IS NULL THEN export_repairs.progress ELSE NULL END,
       resolved_at = NULL`,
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
  // An unfinished cleanup outlives the package's budget: the sweep keeps it.
  await env.DB.prepare("UPDATE export_repairs SET resolved_at = ?, updated_at = ? WHERE package_id = ? AND resolved_at IS NULL AND reason != ?")
    .bind(time, time, packageId, CLEANUP_REASON)
    .run();
}

/**
 * Resume an incomplete dispatch and work through the package's open repair
 * records. "pending" means work was sent or is still unsent; "waiting" means
 * the queue may still hold the package's messages and nothing was counted;
 * both mean call again later. "missing" means the package row does not exist
 * (not yet, or no longer).
 */
export async function recoverExportPackage(env: Env, packageId: string): Promise<RecoveryOutcome> {
  const outcome = await recoverRepairs(env, packageId);
  if (outcome === "missing") return outcome;
  // Objects of failed files still to be deleted (#489): "waiting" until gone.
  // Only an outstanding delete is left, so nothing is counted toward the
  // package's recovery budget, which would otherwise end its live files lost.
  const unfinished = await finishCleanup(env, packageId);
  return unfinished && outcome === "done" ? "waiting" : outcome;
}

async function recoverRepairs(env: Env, packageId: string): Promise<RecoveryOutcome> {
  const exists = await env.DB.prepare("SELECT id FROM export_packages WHERE id = ?").bind(packageId).first();
  if (!exists) return "missing";
  try {
    await dispatchPackage(env, packageId);
  } catch (error) {
    console.error(`Export dispatch for ${packageId} is still pending:`, error);
    return "pending";
  }
  const { results: repairs } = await env.DB.prepare(
    "SELECT id, target, attempts, progress, waiting_since FROM export_repairs WHERE package_id = ? AND resolved_at IS NULL AND reason != ?",
  )
    .bind(packageId, CLEANUP_REASON)
    .all<RepairRow>();
  if (!repairs.length) return "done";
  // D1 binds at most 100 values per statement.
  const update = async (rows: RepairRow[], set: string, ...values: unknown[]) => {
    for (let i = 0; i < rows.length; i += 90) {
      const part = rows.slice(i, i + 90);
      await env.DB.prepare(`UPDATE export_repairs SET ${set} WHERE id IN (${part.map(() => "?").join(",")})`)
        .bind(...values, ...part.map((r) => r.id))
        .run();
    }
  };
  const resolve = (rows: RepairRow[]) => {
    const time = now();
    return update(rows, "resolved_at = ?, updated_at = ?", time, time);
  };
  const pkg = await env.DB.prepare("SELECT status, cancelled_at FROM export_packages WHERE id = ?")
    .bind(packageId)
    .first<{ status: string; cancelled_at: string | null }>();
  if (!pkg) return "missing";
  if (pkg.cancelled_at || pkg.status === "succeeded" || pkg.status === "failed") {
    await resolve(repairs);
    return "done";
  }
  const files = async () =>
    (
      await env.DB.prepare("SELECT id, status FROM export_files WHERE package_id = ? ORDER BY rowid")
        .bind(packageId)
        .all<{ id: string; status: string }>()
    ).results;
  const unfinished = (rows: { id: string; status: string }[]) =>
    rows.filter((f) => f.status === "queued" || f.status === "running").map((f) => f.id);
  const rows = await files();
  let pending = unfinished(rows);
  if (!pending.length) {
    // Every file finished but the package was never settled: a lost finaliser.
    await settlePackage(env, packageId);
    await resolve(repairs);
    return "done";
  }
  // A file repair whose file has finished since needs nothing more.
  await resolve(repairs.filter((r) => r.target !== FINAL_TARGET && !pending.includes(r.target)));
  const time = Date.now();
  // A message sent again may still be queued. It counts as lost only once it
  // has been out for the stall budget; until then it is waited for.
  const stalled = (r: RepairRow) => time - Date.parse(r.waiting_since!) >= EXPORT_RECOVERY.stallMs;
  const lost: RepairRow[] = [];
  const resend: RepairRow[] = [];
  let waiting = false;
  for (const r of repairs) {
    if (r.target === FINAL_TARGET || !pending.includes(r.target)) continue;
    // waiting_since NULL: the consumer gave the message up, so it is not queued.
    if (r.waiting_since !== null && !stalled(r)) waiting = true;
    else (r.attempts >= MAX_REPAIR_ATTEMPTS ? lost : resend).push(r);
  }
  // The final record watches the whole package. Its files' messages were sent
  // and may simply be slow, so they are sent again only after a stall: no file
  // changing state for the budget. Any change starts the count again.
  const final = repairs.find((r) => r.target === FINAL_TARGET);
  let everyFile: "resend" | "lost" | undefined;
  if (final) {
    const count = (status: string) => rows.filter((f) => f.status === status).length;
    const progress = ["queued", "running", "succeeded", "failed"].map(count).join(":");
    if (final.progress !== progress) {
      await update([final], "progress = ?, waiting_since = ?, attempts = 0, updated_at = ?", progress, now(), now());
      waiting = true;
    } else if (final.waiting_since === null) {
      await update([final], "waiting_since = ?, updated_at = ?", now(), now());
      waiting = true;
    } else if (!stalled(final)) waiting = true;
    else everyFile = final.attempts >= MAX_REPAIR_ATTEMPTS ? "lost" : "resend";
  }
  if (everyFile === "lost") {
    // The stall budget is spent: the files are lost, not waiting.
    await abandonFiles(env, packageId, LOST_FILE);
    await resolve(repairs);
    return "done";
  }
  if (lost.length) {
    await abandonFiles(env, packageId, LOST_FILE, lost.map((r) => r.target));
    await resolve(lost);
    pending = unfinished(await files());
    if (!pending.length) {
      // abandonFiles settled the package.
      await resolve(repairs);
      return "done";
    }
  }
  const sending = everyFile === "resend" ? [...resend, final!] : resend;
  if (sending.length) {
    const targets = everyFile === "resend" ? pending : resend.map((r) => r.target);
    try {
      await sendAll(env, [
        ...targets.map((fileId) => ({ kind: "export" as const, packageId, fileId })),
        { kind: "export" as const, packageId, final: true as const },
      ]);
    } catch (error) {
      console.error(`Export repair for ${packageId} could not be sent:`, error);
      return "pending";
    }
    await update(sending, "attempts = attempts + 1, waiting_since = ?, updated_at = ?", now(), now());
    return "pending";
  }
  // With no record left to work through, the last file message settles the
  // package and the sweep watches for a stall.
  return waiting ? "waiting" : "done";
}

/**
 * Cron sweep: every package with a pending dispatch or an open repair, least
 * recently swept first, then packages left unfinished with no record at all
 * (their messages went to the dead-letter queue, or were lost), which get a
 * 'stalled' record so the stall budget applies to them too.
 */
export async function recoverExports(env: Env, limit = 50) {
  const { results } = await env.DB.prepare(
    `SELECT package_id FROM (
       SELECT package_id, updated_at FROM export_dispatches WHERE state = 'pending'
       UNION ALL SELECT package_id, updated_at FROM export_repairs WHERE resolved_at IS NULL
     ) GROUP BY package_id ORDER BY MIN(updated_at), package_id LIMIT ?`,
  )
    .bind(limit)
    .all<{ package_id: string }>();
  for (const row of results) {
    // The alarm owns the retry budget; the sweep only re-arms it and tries once.
    await registerExportRecovery(env, row.package_id).catch(() => undefined);
    await recoverExportPackage(env, row.package_id).catch((error) =>
      console.error(`Export recovery failed for ${row.package_id}:`, error),
    );
    // Swept rows go to the back of the order, so a long list rotates.
    const time = now();
    await env.DB.batch([
      env.DB.prepare("UPDATE export_dispatches SET updated_at = ? WHERE package_id = ? AND state = 'pending'").bind(time, row.package_id),
      env.DB.prepare("UPDATE export_repairs SET updated_at = ? WHERE package_id = ? AND resolved_at IS NULL").bind(time, row.package_id),
    ]).catch(() => undefined);
  }
  const { results: stale } = await env.DB.prepare(
    `SELECT p.id FROM export_packages p JOIN export_dispatches d ON d.package_id = p.id
     WHERE p.status IN ('queued','running') AND p.cancelled_at IS NULL AND d.state = 'dispatched' AND p.updated_at < ?
       AND NOT EXISTS (SELECT 1 FROM export_repairs r WHERE r.package_id = p.id AND r.resolved_at IS NULL AND r.reason != ?)
     ORDER BY p.updated_at, p.id LIMIT ?`,
  )
    // An open cleanup record watches one object, not the package's messages.
    .bind(new Date(Date.now() - EXPORT_RECOVERY.stallMs).toISOString(), CLEANUP_REASON, limit)
    .all<{ id: string }>();
  for (const row of stale)
    await recordExportRepair(env, { kind: "export", packageId: row.id, final: true }, "stalled").catch((error) =>
      console.error(`Export stall record failed for ${row.id}:`, error),
    );
  return results.length + stale.length;
}
