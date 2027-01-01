/**
 * The credit ledger (#1077, #1078, #1195, #1198, #1199).
 *
 * `credit_ledger` holds one row per event and is never changed. Triggers in
 * migration 0073 keep lots, postings and the wallet's totals in step with it, so
 * writing the ledger row is all a caller does. Settling a reservation writes its
 * row by itself. Amounts are millionths of a credit (microcredits); money is
 * kept beside them in the currency's smallest unit and never converted.
 *
 * Every credit names the one event that caused it (an invoice, a payment). A
 * repeat of that event changes nothing.
 */

export type CreditKind = "signup_grant" | "monthly_grant" | "top_up" | "adjustment" | "restored" | "refund" | "dispute_lost";

export interface CreditEntry {
  userId: string;
  kind: CreditKind;
  /** Positive adds, negative takes. */
  microcredits: number;
  /** The event, for example `invoice:in_123`. Used once, for all accounts. */
  sourceId: string;
  /** A debit takes from this lot first. */
  lotId?: string;
  /** Unix seconds. Null never expires. */
  expiresAt?: number | null;
  payment?: { ref: string; amount: number; currency: string };
  actorUserId?: string;
  reason?: string;
}

export interface Fragment {
  sql: string;
  args: unknown[];
}

/**
 * What an account has reserved now, as a subquery. The index is named because the
 * planner otherwise reads every reservation the account ever made (#1196).
 */
export const openCaps = (userId: string, extra = "") => `COALESCE((SELECT SUM(r.cap_microcredits)
  FROM workspace_credit_reservations r INDEXED BY idx_workspace_credit_reservations_account_open
  WHERE r.user_id = ${userId} AND r.settlement_event_id IS NULL ${extra}), 0)`;

const seconds = (ms = Date.now()) => Math.floor(ms / 1000);

/**
 * The INSERT for one event. It ends inside a WHERE clause, so a caller can add
 * its own condition in the same statement. It writes nothing for an event that
 * is already recorded or an account that does not exist.
 * Taking credits back must also work after the account is deleted, so a refund
 * writes its row from the lot instead.
 */
export function creditEntry(entry: CreditEntry, at = seconds()): Fragment {
  if (!Number.isSafeInteger(entry.microcredits)) throw new RangeError("Invalid credit amount");
  if (entry.expiresAt !== undefined && entry.expiresAt !== null && !Number.isSafeInteger(entry.expiresAt)) throw new RangeError("Invalid expiry");
  return {
    sql: `INSERT INTO credit_ledger
        (user_id, kind, microcredits, source_id, lot_id, expires_at, payment_ref, payment_amount, payment_currency, actor_user_id, reason, created_at)
      SELECT u.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM users u
      WHERE u.id = ? AND NOT EXISTS (SELECT 1 FROM credit_ledger WHERE source_id = ?)`,
    args: [entry.kind, entry.microcredits, entry.sourceId, entry.lotId ?? null, entry.expiresAt ?? null,
      entry.payment?.ref ?? null, entry.payment?.amount ?? null, entry.payment?.currency ?? null,
      entry.actorUserId ?? null, entry.reason ?? null, at, entry.userId, entry.sourceId],
  };
}

/** Record one event. False when it was already recorded. */
export async function recordCredit(db: D1Database, entry: CreditEntry): Promise<boolean> {
  const { sql, args } = creditEntry(entry);
  return (await db.prepare(sql).bind(...args).run()).meta.changes > 0;
}

/**
 * Take back what expired. Credits that an unsettled reservation may still need
 * stay: a job that started before the month ended is paid from that month. They
 * expire here once the job is settled.
 *
 * Lots are taken in the order they expire. `gap` is what the reservations made
 * before a lot expired need, less that lot and all before it. Its lowest value so
 * far, when negative, is what can go up to that lot; the step from one lot to the
 * next is what goes from that lot. Counting each lot alone is not enough: credits
 * that expired before a reservation was made cannot pay for it.
 *
 * Bound: the time; then the user id when `forUser`.
 */
export const EXPIRE_SQL = (forUser: boolean) => `
  INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, lot_id, created_at)
  SELECT user_id, 'expiry', -due, 'expiry:' || id || ':' || remaining || ':' || ?1, id, ?1 FROM (
    SELECT id, user_id, remaining, LAG(low, 1, 0) OVER (PARTITION BY user_id ORDER BY expires_at, created_at, id) - low AS due FROM (
      SELECT *, MIN(0, MIN(gap) OVER (PARTITION BY user_id ORDER BY expires_at, created_at, id ROWS UNBOUNDED PRECEDING)) AS low FROM (
        SELECT l.id, l.user_id, l.expires_at, l.created_at, l.remaining_microcredits AS remaining,
          ${openCaps("l.user_id", "AND (r.created_at IS NULL OR r.created_at <= l.expires_at)")}
            - SUM(l.remaining_microcredits) OVER (PARTITION BY l.user_id ORDER BY l.expires_at, l.created_at, l.id ROWS UNBOUNDED PRECEDING) AS gap
        FROM credit_lots l
        WHERE l.remaining_microcredits > 0 AND l.expires_at <= ?1 ${forUser ? "AND l.user_id = ?2" : ""}
      )
    )
  ) WHERE due > 0`;

export function expireCredits(db: D1Database, userId: string | null, at = seconds()) {
  return userId === null ? db.prepare(EXPIRE_SQL(false)).bind(at) : db.prepare(EXPIRE_SQL(true)).bind(at, userId);
}

export interface CreditLot {
  origin: string;
  remaining: number;
  expiresAt: string | null;
}

const iso = (at: number) => new Date(at * 1000).toISOString();

/** What an account holds, for its owner. Null when it never received credits. */
export async function creditAccount(db: D1Database, userId: string) {
  const [, wallets, lots, disputes] = await db.batch([
    expireCredits(db, userId),
    db.prepare(`SELECT w.funded_microcredits - w.spent_microcredits AS balance, w.spent_microcredits AS spent, w.debt_microcredits AS debt,
        ${openCaps("w.user_id")} AS reserved
      FROM workspace_credit_wallets w WHERE w.user_id = ?`).bind(userId),
    db.prepare(`SELECT origin, remaining_microcredits AS remaining, expires_at FROM credit_lots
      WHERE user_id = ? AND remaining_microcredits > 0 ORDER BY expires_at IS NULL, expires_at, created_at, id LIMIT 100`).bind(userId),
    db.prepare("SELECT COUNT(*) AS open FROM credit_disputes WHERE user_id = ? AND status = 'open'").bind(userId),
  ]);
  const wallet = wallets.results[0] as { balance: number; spent: number; debt: number; reserved: number } | undefined;
  if (!wallet) return null;
  return {
    available: Math.max(0, wallet.balance - wallet.reserved),
    reserved: wallet.reserved,
    spent: wallet.spent,
    debt: wallet.debt,
    /** A payment is disputed: nothing new can be paid for until the bank decides. */
    frozen: (disputes.results[0] as { open: number }).open > 0,
    lots: (lots.results as { origin: string; remaining: number; expires_at: number | null }[])
      .map((lot): CreditLot => ({ origin: lot.origin, remaining: lot.remaining, expiresAt: lot.expires_at === null ? null : iso(lot.expires_at) })),
  };
}

export const HISTORY_PAGE = 50;

/** Newest first. `before` is the id of the last item of the page before. */
export async function creditHistory(db: D1Database, userId: string, before?: number) {
  const { results } = await db.prepare(
    `SELECT seq, kind, microcredits, job_id, expires_at, created_at FROM credit_ledger
      WHERE user_id = ? AND seq < ? AND NOT (kind = 'refund' AND microcredits = 0 AND payment_amount = 0) -- rejected before anything was taken
      ORDER BY seq DESC LIMIT ?`,
  ).bind(userId, before ?? Number.MAX_SAFE_INTEGER, HISTORY_PAGE + 1)
    .all<{ seq: number; kind: string; microcredits: number; job_id: string | null; expires_at: number | null; created_at: number }>();
  const page = results.slice(0, HISTORY_PAGE);
  return {
    unit: "microcredits" as const,
    items: page.map((row) => ({
      id: row.seq, kind: row.kind, microcredits: row.microcredits, at: iso(row.created_at),
      jobId: row.job_id, expiresAt: row.expires_at === null ? null : iso(row.expires_at),
    })),
    nextBefore: results.length > HISTORY_PAGE ? page[page.length - 1].seq : null,
  };
}

/** Each finds rows that should not exist. `id` is a user id, "user job" for a reservation, or a dispute. */
const CHECKS: Record<string, string> = {
  /** The wallet's running totals are not the sum of the ledger. */
  "wallet-differs-from-ledger": `SELECT w.user_id AS id FROM workspace_credit_wallets w
    WHERE w.funded_microcredits - w.spent_microcredits <> COALESCE((SELECT SUM(l.microcredits) FROM credit_ledger l WHERE l.user_id = w.user_id), 0)
      OR w.spent_microcredits <> -COALESCE((SELECT SUM(l.microcredits) FROM credit_ledger l WHERE l.user_id = w.user_id AND l.kind = 'settlement'), 0)`,
  "lots-differ-from-wallet": `SELECT w.user_id AS id FROM workspace_credit_wallets w
    WHERE w.funded_microcredits - w.spent_microcredits + w.debt_microcredits
      <> COALESCE((SELECT SUM(l.remaining_microcredits) FROM credit_lots l WHERE l.user_id = w.user_id), 0)`,
  "ledger-without-wallet": `SELECT DISTINCT l.user_id AS id FROM credit_ledger l
    WHERE NOT EXISTS (SELECT 1 FROM workspace_credit_wallets w WHERE w.user_id = l.user_id)`,
  "settlement-without-ledger-row": `SELECT r.user_id || ' ' || r.job_id AS id FROM workspace_credit_reservations r
    WHERE r.settlement_event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM credit_ledger l
      WHERE l.source_id = 'job:' || r.user_id || ':' || r.job_id AND l.microcredits = -r.settled_microcredits)`,
  "charge-without-reservation": `SELECT l.user_id || ' ' || l.job_id AS id FROM credit_ledger l
    WHERE l.kind IN ('settlement', 'release') AND NOT EXISTS (SELECT 1 FROM workspace_credit_reservations r
      WHERE r.user_id = l.user_id AND r.job_id = l.job_id AND r.settlement_event_id IS NOT NULL)`,
  /** Someone was charged for a job that is recorded as not having succeeded. */
  "charged-job-did-not-succeed": `SELECT r.user_id || ' ' || r.job_id AS id FROM workspace_credit_reservations r
    JOIN generation_jobs g ON g.id = r.job_id AND g.user_id = r.user_id
    WHERE r.settled_microcredits > 0 AND g.status <> 'succeeded'`,
  "finished-job-not-settled": `SELECT r.user_id || ' ' || r.job_id AS id FROM workspace_credit_reservations r
    JOIN generation_jobs g ON g.id = r.job_id AND g.user_id = r.user_id
    WHERE r.settlement_event_id IS NULL AND g.status = 'succeeded' AND unixepoch(g.finished_at) <= ?1 - ${2 * 3600}`,
  "lost-dispute-without-ledger-row": `SELECT d.id AS id FROM credit_disputes d
    WHERE d.status = 'lost' AND NOT EXISTS (SELECT 1 FROM credit_ledger l WHERE l.source_id = 'dispute:' || d.id AND l.user_id = d.user_id)`,
  "ledger-row-without-lost-dispute": `SELECT l.source_id AS id FROM credit_ledger l
    WHERE l.kind = 'dispute_lost' AND NOT EXISTS (SELECT 1 FROM credit_disputes d
      WHERE 'dispute:' || d.id = l.source_id AND d.user_id = l.user_id AND d.status = 'lost')`,
  "reserved-for-over-a-day": `SELECT user_id || ' ' || job_id AS id FROM workspace_credit_reservations
    WHERE settlement_event_id IS NULL AND (created_at IS NULL OR created_at <= ?1 - 86400)`,
};

/**
 * Compare the ledger with the totals, the reservations and the jobs. It reports
 * and never corrects: a difference means a mistake somebody must understand.
 */
export async function reconcileCredits(db: D1Database, at = seconds(), sample = 10) {
  const names = Object.keys(CHECKS);
  const results = await db.batch<{ id: string; total: number }>(names.map((name) => {
    const statement = db.prepare(`SELECT id, COUNT(*) OVER () AS total FROM (${CHECKS[name]}) ORDER BY id LIMIT ${sample}`);
    return CHECKS[name].includes("?1") ? statement.bind(at) : statement;
  }));
  const differences = names.flatMap((check, i) => {
    const rows = results[i].results;
    return rows.length ? [{ check, count: rows[0].total, sample: rows.map((row) => row.id) }] : [];
  });
  return { checkedAt: iso(at), checks: names, differences };
}

/** Once a day, with the hourly timer: expire everywhere, then report differences by name and count only. */
export async function sweepCredits(db: D1Database, nowMs: number) {
  await expireCredits(db, null, seconds(nowMs)).run();
  if (new Date(nowMs).getUTCHours() !== 3) return null;
  const report = await reconcileCredits(db, seconds(nowMs));
  for (const { check, count } of report.differences) console.error(`Credit reconciliation: ${check}`, { count });
  return report;
}

