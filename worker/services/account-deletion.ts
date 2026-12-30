/**
 * Deleting an account (#1116, #1117). docs/account-deletion.md is the plain account of it.
 *
 * A request ends all access at once and starts a waiting period. Until it is
 * over the person can sign in to do one thing: cancel. After that the hourly
 * sweep deletes the account in steps. Each step can be repeated, so a sweep that
 * stops anywhere is taken up by the next one.
 *
 * Kept on purpose: the credit ledger, reservations and usage readings, and the
 * admin record. They hold the account's opaque id and no name or address.
 */
import type { Env } from "../env";
import { deletionGrace } from "../../shared/account-policy";
import { verifyPassword } from "../lib/password";
import { ApiError, capabilityRefused, notFound } from "../lib/errors";
import { checkoutRoot, estimateRoot, userRoot } from "../lib/storage-keys";
import { endAccessStatements } from "./access-end";
import { auditStatement, conditionalAuditStatement, type AuditAction } from "./admin/audit";
import { deleteForGood, disconnect, stopWork } from "./deletions";
import { quarantinePrefix } from "./project-quarantine";
import { cancelSubscriptionNow, listCustomerSubscriptions, setSubscriptionRenewal, usableStripeKey } from "./stripe";
import { withdraw } from "./withdrawals";
import { workspaceCreditBalance } from "./workspace-credits";
import { pausedBy, readSwitches } from "./switches";

const DAY = 86_400_000;
/** How recent a sign-in must be to delete an account that has no password to check. */
export const RECENT_SIGN_IN_SECONDS = 10 * 60;

interface DeletionRow { requested_at: string; delete_after: string; stage: "waiting" | "deleting" | "deleted"; stopped_subscriptions: string | null }
const find = (db: D1Database, userId: string) =>
  db.prepare("SELECT requested_at, delete_after, stage, stopped_subscriptions FROM account_deletions WHERE user_id = ?").bind(userId).first<DeletionRow>();

const stoppedIds = (row: DeletionRow | null): string[] => (JSON.parse(row?.stopped_subscriptions ?? "null") as { ids: string[] } | null)?.ids ?? [];

const facts = (db: D1Database, userId: string) => db.prepare(
  `SELECT password_hash, stripe_customer_id AS customer,
     EXISTS (SELECT 1 FROM admin_grants g WHERE g.user_id = u.id OR g.granted_by = u.id OR g.revoked_by = u.id) AS named
   FROM users u WHERE u.id = ?`,
).bind(userId).first<{ password_hash: string | null; customer: string | null; named: number }>();

const audit = (userId: string, action: AuditAction, reason: string) =>
  ({ actorUserId: userId, action, target: userId, reason, outcome: "success" as const });

/** What Settings needs to offer, explain or cancel a deletion. */
export async function deletionStatus(env: Env, userId: string) {
  const [row, user, credits] = await Promise.all([find(env.DB, userId), facts(env.DB, userId), workspaceCreditBalance(env.DB, userId)]);
  if (!user) throw notFound();
  const graceDays = deletionGrace();
  return {
    available: graceDays !== null && !user.named,
    /** Why it is not available. `admin_record`: the permanent admin record names this account. */
    reason: graceDays === null ? "not_configured" as const : user.named ? "admin_record" as const : null,
    graceDays,
    confirmWith: user.password_hash ? "password" as const : "recent-sign-in" as const,
    /** Microcredits that are lost with the account. The person must be told before they confirm. */
    unusedCredits: credits?.available ?? 0,
    pending: row && { requestedAt: row.requested_at, deleteAfter: row.delete_after, cancellable: row.stage === "waiting" },
  };
}

export async function requestDeletion(env: Env, userId: string, signedInAt: number, password: string | undefined, now = Date.now()) {
  const user = await facts(env.DB, userId);
  if (!user) throw notFound();
  const graceDays = deletionGrace();
  if (graceDays === null) throw capabilityRefused("Deleting an account is not available yet. Nothing was changed.", "account.deletion", "setting_missing");
  if (user.named)
    throw new ApiError(409, "This account is named in the permanent admin record, so it cannot be deleted here.", { reason: "admin_record" });
  if (user.password_hash) {
    if (!password) throw new ApiError(403, "Enter your password to delete the account.", { reason: "password_required" });
    if (!(await verifyPassword(password, user.password_hash))) throw new ApiError(403, "That password is not right. Nothing was changed.", { reason: "password_wrong" });
  } else if (now / 1000 - signedInAt > RECENT_SIGN_IN_SECONDS)
    throw new ApiError(403, "Sign out and in again, then delete the account within ten minutes.", { reason: "sign_in_again" });

  const at = new Date(now).toISOString();
  // The row and the end of access are one transaction. Asking twice keeps the first date.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO account_deletions (user_id, requested_at, delete_after)
       SELECT id, ?2, ?3 FROM users WHERE id = ?1 AND password_hash IS ?4 AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = ?1)`,
    ).bind(userId, at, new Date(now + graceDays * DAY).toISOString(), user.password_hash),
    conditionalAuditStatement(env.DB, audit(userId, "account.ask-deletion", `After ${graceDays} days`), "changes() > 0", [], at),
    ...endAccessStatements(env.DB, "SELECT user_id FROM account_deletions WHERE user_id = ?", [userId]),
  ]);
  const row = await find(env.DB, userId);
  if (!row) throw new ApiError(409, "Your password changed a moment ago. Try again.", { reason: "password_wrong" });
  // From here access has ended. What fails below is done by the hourly sweep.
  await stopEverything(env, userId).catch(() => console.error("Work of a leaving account is still open"));
  await stopRenewal(env, userId).catch(() => console.error("The subscription of a leaving account still renews"));
  return { requestedAt: row.requested_at, deleteAfter: row.delete_after };
}

/** Possible until the work has begun, also after the date: a deletion that is stuck must not lock its owner out. */
export async function cancelDeletion(env: Env, userId: string) {
  const row = await find(env.DB, userId);
  if (!row) return { subscription: "unchanged" as const };
  const [cancelled] = await env.DB.batch([
    env.DB.prepare("DELETE FROM account_deletions WHERE user_id = ? AND stage = 'waiting'").bind(userId),
    conditionalAuditStatement(env.DB, audit(userId, "account.cancel-deletion", "Cancelled by its owner"), "changes() > 0"),
  ]);
  if (!cancelled.meta.changes && await find(env.DB, userId)) throw new ApiError(410, "The waiting period is over, and the account is being deleted.", { reason: "too_late" });
  const stopped = stoppedIds(row);
  if (!stopped.length) return { subscription: "unchanged" as const };
  try {
    for (const id of stopped) await setSubscriptionRenewal(env.STRIPE_SECRET_KEY ?? "", id, true);
    return { subscription: "renews" as const };
  } catch {
    // The account is back. Its owner can start the plan again in Settings.
    return { subscription: "ends" as const };
  }
}

/** Close open scenes, and stop queued and running work so that nothing more is made or charged. */
async function stopEverything(env: Env, userId: string) {
  const { results } = await env.DB.prepare("SELECT id FROM scenes WHERE user_id = ?").bind(userId).all<{ id: string }>();
  for (let i = 0; i < results.length; i += 50) await disconnect(env, results.slice(i, i + 50).map((s) => s.id));
  await stopWork(env, userId, { account: userId });
}

/** Tell Stripe not to renew. A subscription its owner had already ended is left alone, so that cancelling does not start it again. */
async function stopRenewal(env: Env, userId: string) {
  const customer = (await facts(env.DB, userId))?.customer;
  if (!customer) return;
  const renewing = (await openSubscriptions(env, customer)).filter((s) => !s.cancel_at_period_end && !s.cancel_at);
  // Written before Stripe is told, and kept on a retry: a cancellation must know every one it has to renew.
  const ids = [...new Set([...stoppedIds(await find(env.DB, userId)), ...renewing.map((s) => s.id)])];
  const save = (done: boolean) => env.DB.prepare("UPDATE account_deletions SET stopped_subscriptions = ? WHERE user_id = ? AND stage = 'waiting'").bind(JSON.stringify({ ids, done }), userId).run();
  // Cancelled in the meantime: nothing to stop.
  if (!(await save(false)).meta.changes) return;
  for (const { id } of renewing) await setSubscriptionRenewal(env.STRIPE_SECRET_KEY!, id, false);
  // Cancelled while Stripe was being told: put it back.
  if (!(await save(true)).meta.changes) for (const id of ids) await setSubscriptionRenewal(env.STRIPE_SECRET_KEY!, id, true);
}

/** Projects one sweep deletes for one account. A large account takes several hours. */
const PROJECTS_PER_SWEEP = 20;
const ACCOUNTS_PER_SWEEP = 5;
/** Lists of 1,000 files. */
const FILE_PAGES = 20;

/** Hourly. Accounts are picked at random, so one that keeps failing does not hold up the others. */
export async function sweepAccountDeletions(env: Env, now: number): Promise<{ deleted: number; unfinished: number; failed: number }> {
  const outcome = { deleted: 0, unfinished: 0, failed: 0 };
  // Read-only mode may be there for a restore: a copy from before may still hold a request that was withdrawn since.
  if (pausedBy(await readSwitches(env), "changes")) return outcome;
  const at = new Date(now).toISOString();
  const waiting = await env.DB.prepare(
    `SELECT d.user_id AS id FROM account_deletions d JOIN users u ON u.id = d.user_id
      WHERE d.stage = 'waiting' AND d.delete_after > ? AND COALESCE(json_extract(d.stopped_subscriptions, '$.done'), 0) = 0 AND u.stripe_customer_id IS NOT NULL
      ORDER BY RANDOM() LIMIT ${ACCOUNTS_PER_SWEEP}`,
  ).bind(at).all<{ id: string }>();
  for (const { id } of waiting.results) await stopRenewal(env, id).catch(() => { outcome.failed += 1; });

  // Work that was still being started when access ended, or more than one pass could stop.
  const busy = await env.DB.prepare(
    `SELECT d.user_id AS id FROM account_deletions d WHERE d.stage = 'waiting' AND (
       EXISTS (SELECT 1 FROM generation_jobs g WHERE g.user_id = d.user_id AND g.status IN ('queued','running'))
       OR EXISTS (SELECT 1 FROM export_packages e WHERE e.user_id = d.user_id AND e.status IN ('queued','running') AND e.cancelled_at IS NULL))
      ORDER BY RANDOM() LIMIT ${ACCOUNTS_PER_SWEEP}`,
  ).all<{ id: string }>();
  for (const { id } of busy.results) await stopEverything(env, id).catch(() => { outcome.failed += 1; });

  const due = await env.DB.prepare(
    `SELECT user_id AS id FROM account_deletions WHERE stage <> 'deleted' AND delete_after <= ? ORDER BY RANDOM() LIMIT ${ACCOUNTS_PER_SWEEP}`,
  ).bind(at).all<{ id: string }>();
  for (const { id } of due.results) {
    try {
      outcome[await deleteAccount(env, id, at) ? "deleted" : "unfinished"] += 1;
    } catch (error) {
      outcome.failed += 1;
      console.error("An account deletion stopped and will be tried again", error instanceof Error ? error.name : "error");
    }
  }
  return outcome;
}

/** True once nothing is left. False: more to do next time. */
async function deleteAccount(env: Env, userId: string, at: string): Promise<boolean> {
  // What can stop a deletion is looked at first, so that a stuck one can still be cancelled.
  const user = await facts(env.DB, userId);
  if (user?.named) throw new Error("Named in the admin record");
  const paying = user?.customer ? await openSubscriptions(env, user.customer) : [];
  // After this it cannot be cancelled. A cancellation that came first leaves no row to change.
  const begun = await env.DB.prepare("UPDATE account_deletions SET stage = 'deleting' WHERE user_id = ? AND stage <> 'deleted' AND delete_after <= ?").bind(userId, at).run();
  if (!begun.meta.changes) return false;
  if (user) {
    // Nobody may go on paying for an account that is gone.
    for (const { id } of paying) await cancelSubscriptionNow(env.STRIPE_SECRET_KEY!, id);
    await stopEverything(env, userId);

    // Projects go through their own final deletion, which also clears live scenes and keeps the withdrawal record.
    const { results } = await env.DB.prepare(`SELECT id FROM projects WHERE user_id = ? LIMIT ${PROJECTS_PER_SWEEP + 1}`).bind(userId).all<{ id: string }>();
    for (const { id } of results.slice(0, PROJECTS_PER_SWEEP))
      if (!(await deleteForGood(env, "projects", id, userId))) throw new Error("A project could not be deleted");
    if (results.length > PROJECTS_PER_SWEEP) return false;
    if (!(await deleteFiles(env, userId))) return false;
    // Every other table of the account goes with this row (worker/test/account-deletion.test.ts checks each one).
    await withdraw(env, userId, { kind: "account", id: userId }, () => env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run());
  }
  // Once more: a render that was finishing may have stored a file after the first pass.
  if (!(await deleteFiles(env, userId))) return false;
  await env.DB.batch([
    env.DB.prepare("UPDATE account_deletions SET stage = 'deleted', finished_at = ?, stopped_subscriptions = NULL WHERE user_id = ?").bind(at, userId),
    auditStatement(env.DB, audit(userId, "account.deleted", "Nothing is left"), at),
  ]);
  return true;
}

/** A subscription that starts or renews again while its account waits: the hourly sweep tells Stripe once more. */
export const renewsWhileLeaving = (userId: string) => ({
  sql: "UPDATE account_deletions SET stopped_subscriptions = json_set(stopped_subscriptions, '$.done', json('false')) WHERE user_id = ? AND stage = 'waiting' AND stopped_subscriptions IS NOT NULL",
  args: [userId],
});

/** Accounts that are leaving, for an operator. `stuck`: the date passed a day ago and the account is still there. */
export async function listDeletions(env: Env, now = Date.now()) {
  const { results } = await env.DB.prepare(
    `SELECT d.user_id AS id, d.requested_at, d.delete_after, d.stage, d.delete_after < ? AS stuck,
       EXISTS (SELECT 1 FROM admin_grants g WHERE d.user_id IN (g.user_id, g.granted_by, g.revoked_by)) AS named, COUNT(*) OVER () AS total
     FROM account_deletions d WHERE d.stage <> 'deleted' ORDER BY d.delete_after, d.user_id LIMIT 100`,
  ).bind(new Date(now - DAY).toISOString()).all<{ id: string; requested_at: string; delete_after: string; stage: string; stuck: number; named: number; total: number }>();
  return {
    count: results[0]?.total ?? 0,
    items: results.map((r) => ({ userId: r.id, requestedAt: r.requested_at, deleteAfter: r.delete_after, stage: r.stage, stuck: !!r.stuck, reason: r.named ? "admin_record" as const : null })),
  };
}

async function openSubscriptions(env: Env, customer: string) {
  if (!usableStripeKey(env.STRIPE_SECRET_KEY)) throw new Error("No payment key");
  const { data, has_more } = await listCustomerSubscriptions(env.STRIPE_SECRET_KEY!, customer);
  if (has_more) throw new Error("Too many subscriptions to read");
  return data.filter((s) => !["canceled", "incomplete_expired"].includes(s.status));
}


/** True when no file is left under any of the account's folders, private copies of uploads included (#363). */
async function deleteFiles(env: Env, userId: string): Promise<boolean> {
  await env.BUCKET.delete(checkoutRoot(userId));
  for (const prefix of [userRoot(userId), estimateRoot(userId), await quarantinePrefix(userId)]) {
    for (let page = 0; ; page += 1) {
      // No cursor: what was listed before is gone.
      const { objects } = await env.BUCKET.list({ prefix });
      if (!objects.length) break;
      if (page === FILE_PAGES) return false;
      await env.BUCKET.delete(objects.map((o) => o.key));
    }
  }
  return true;
}
