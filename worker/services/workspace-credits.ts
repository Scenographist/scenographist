import { quoteProblem, type UsageLimits } from '../../shared/pricing/tariff';
import { creditAccount, expireCredits, openCaps } from './credit-ledger';

/** Proposed F7 accounting boundary. Units are integer millionths of one credit. */
export interface WorkspaceCreditQuote {
  id: string;
  version: string;
  capMicrocredits: number;
  /** The price list or tariff the amount came from. */
  rateVersion?: string;
  /** Metered work only: the most one attempt may use of each priced unit (shared/pricing/tariff.ts). */
  usageLimits?: UsageLimits;
  projectId?: string;
}

interface Reservation {
  quote_id: string;
  quote_version: string;
  cap_microcredits: number;
  rate_version: string | null;
  usage_scope: string | null;
  settlement_event_id: string | null;
  settled_microcredits: number | null;
}

export type ReservationStatus = 'reserved' | 'unchanged' | 'finalized' | 'insufficient' | 'ceiling' | 'unfunded' | 'debt' | 'frozen' | 'conflict';
export type SettlementStatus = 'settled' | 'unchanged' | 'missing' | 'conflict';

/** Most that may be reserved or spent since `since` (Unix seconds), by this account and by everyone. */
export interface SpendLimit {
  accountMicrocredits: number;
  totalMicrocredits: number;
  since: number;
}

const counted = (incurred: string) => `SELECT COALESCE(SUM(MAX(COALESCE(s.settled_microcredits, s.cap_microcredits), ${incurred})), 0)
  FROM workspace_credit_reservations s
  WHERE (s.created_at > ?`;
/**
 * The account's own unresolved credits always count, however old. For everyone
 * together they count in their own period, like all others: one account's must
 * not stop the rest for good. Without a time that period is not known, so they
 * count for everyone only once they are settled.
 * Work that cost more than was agreed is the operator's: it counts in full for
 * everyone together, and for the person only up to what was reserved.
 */
const ACCOUNT = `${counted('MIN(s.incurred_microcredits, s.cap_microcredits)')} OR s.created_at IS NULL OR s.settlement_event_id IS NULL)`,
  TOTAL = `${counted('s.incurred_microcredits')} OR (s.created_at IS NULL AND s.settlement_event_id IS NOT NULL))`;

/** Whether `microcredits` more would pass a ceiling. For checking a whole run first; the reservation checks again. */
export async function passesSpendLimit(db: D1Database, userId: string, microcredits: number, limit: SpendLimit): Promise<boolean> {
  const row = await db.prepare(`SELECT (${ACCOUNT} AND s.user_id = ?) AS account, (${TOTAL}) AS total`)
    .bind(limit.since, userId, limit.since).first<{ account: number; total: number }>();
  return row!.account + microcredits > limit.accountMicrocredits || row!.total + microcredits > limit.totalMicrocredits;
}

/** The account cannot pay, whatever the price or the spend limits. */
export const isCannotPay = (status: string): status is 'unfunded' | 'insufficient' | 'debt' | 'frozen' =>
  status === 'unfunded' || status === 'insufficient' || status === 'debt' || status === 'frozen';

export const cannotPay = (reason: string) =>
  reason === 'frozen' ? 'A payment on this account is disputed, so new paid work is paused.'
    : reason === 'debt' ? 'A refunded payment had already been spent. New credits cover that first.'
      : 'There are not enough credits for this.';

function reservation(db: D1Database, userId: string, jobId: string) {
  return db.prepare(`
    SELECT quote_id, quote_version, cap_microcredits, rate_version, usage_scope, settlement_event_id, settled_microcredits
    FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?
  `).bind(userId, jobId);
}

/**
 * Admission and quote readback share one D1 transaction. A pending reservation
 * encumbers its cap. A settled reservation encumbers only the recorded charge.
 * The calling job must have one stable ID shared by every delivery and retry.
 *
 * With `limit`, the same statement also checks both spend ceilings, so requests
 * at the same moment cannot pass them together. Work the provider delivered but
 * the account was not charged for counts too.
 */
export async function reserveWorkspaceCredits(
  db: D1Database,
  userId: string,
  jobId: string,
  quote: WorkspaceCreditQuote,
  limit?: SpendLimit,
  /** This amount and what is reserved right after it. Refused when they do not fit together. */
  together = quote.capMicrocredits,
): Promise<ReservationStatus> {
  if (!Number.isSafeInteger(quote.capMicrocredits) || quote.capMicrocredits <= 0) throw new RangeError('Invalid credit cap');
  if (limit && ![limit.accountMicrocredits, limit.totalMicrocredits, limit.since].every(Number.isSafeInteger)) throw new RangeError('Invalid spend limit');
  if (!Number.isSafeInteger(together) || together < quote.capMicrocredits) throw new RangeError('Invalid credit total');
  const problem = quote.usageLimits && quoteProblem(quote.rateVersion, quote.usageLimits, quote.capMicrocredits);
  if (problem) throw new RangeError(problem);
  const scope = quote.usageLimits ? JSON.stringify(quote.usageLimits) : null;
  const withinLimit = limit ? `AND (${ACCOUNT} AND s.user_id = w.user_id) + ? <= ? AND (${TOTAL}) + ? <= ?` : '';
  const limitBinds = limit
    ? [limit.since, together, limit.accountMicrocredits, limit.since, together, limit.totalMicrocredits]
    : [];
  // The wallet keeps running totals, so this reads only what is reserved now.
  const available = `w.funded_microcredits - w.spent_microcredits - ${openCaps('w.user_id')}`;
  const disputed = "EXISTS (SELECT 1 FROM credit_disputes d WHERE d.user_id = w.user_id AND d.status = 'open')";
  const [, inserted, saved, funded] = await db.batch<Reservation & { enough: number; debt: number; disputed: number }>([
    expireCredits(db, userId) as D1PreparedStatement,
    db.prepare(`
      INSERT INTO workspace_credit_reservations
        (user_id, job_id, quote_id, quote_version, cap_microcredits, created_at, rate_version, usage_scope, project_id)
      SELECT w.user_id, ?, ?, ?, ?, ?, ?, ?, ?
      FROM workspace_credit_wallets w
      WHERE w.user_id = ? AND ${available} >= ? AND w.debt_microcredits = 0 AND NOT ${disputed} ${withinLimit}
      ON CONFLICT(user_id, job_id) DO NOTHING
    `).bind(jobId, quote.id, quote.version, quote.capMicrocredits, Math.floor(Date.now() / 1000),
      quote.rateVersion ?? null, scope, quote.projectId ?? null, userId, together, ...limitBinds),
    reservation(db, userId, jobId),
    db.prepare(`SELECT ${available} >= ? AS enough, w.debt_microcredits AS debt, ${disputed} AS disputed
      FROM workspace_credit_wallets w WHERE w.user_id = ?`).bind(together, userId),
  ]);
  if (inserted.meta.changes > 0) return 'reserved';
  const row = saved.results[0];
  const wallet = funded.results[0];
  if (!row) {
    if (!wallet) return 'unfunded';
    if (wallet.disputed) return 'frozen';
    if (wallet.debt > 0) return 'debt';
    return wallet.enough ? 'ceiling' : 'insufficient';
  }
  if (row.quote_id !== quote.id || row.quote_version !== quote.version || row.cap_microcredits !== quote.capMicrocredits
    || (scope !== null && (row.usage_scope !== scope || row.rate_version !== quote.rateVersion))) return 'conflict';
  return row.settlement_event_id === null ? 'unchanged' : 'finalized';
}

/**
 * A cancellation with no usable output settles zero and frees the entire cap.
 * `incurred` is what the provider delivered anyway; it counts towards the spend
 * ceiling and is never charged.
 */
export async function settleWorkspaceCredits(
  db: D1Database,
  userId: string,
  jobId: string,
  eventId: string,
  actualMicrocredits: number,
  incurred = actualMicrocredits,
): Promise<SettlementStatus> {
  if (![actualMicrocredits, incurred].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new RangeError('Invalid credit charge');
  const [updated, saved] = await db.batch<Reservation>([
    db.prepare(`
      UPDATE workspace_credit_reservations
      SET settlement_event_id = ?, settled_microcredits = ?, incurred_microcredits = ?
      WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL AND cap_microcredits >= ?
        AND NOT EXISTS (
          SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND settlement_event_id = ?
        )
    `).bind(eventId, actualMicrocredits, incurred, userId, jobId, actualMicrocredits, userId, eventId),
    reservation(db, userId, jobId),
  ]);
  if (updated.meta.changes > 0) return 'settled';
  const row = saved.results[0];
  if (!row) return 'missing';
  return row.settlement_event_id === eventId && row.settled_microcredits === actualMicrocredits ? 'unchanged' : 'conflict';
}

export type TerminalEvidence =
  | { kind: "usage-pending" }
  | { kind: "accepted"; providerOperationId: string; finishedAt: string; actualMicrocredits: number }
  | { kind: "cancelled-before-start"; finishedAt: string }
  /** The provider refused it, or it was never sent. */
  | { kind: "failed-before-start"; finishedAt: string }
  /** The provider's final answer was a failure, or its result could not be stored. */
  | { kind: "ended-without-result"; providerOperationId: string; finishedAt: string };

/**
 * Reconcile a funded reservation against the existing job's terminal decision.
 * This is a Worker-side adapter. A browser does not supply metered charges.
 * Do not release a running or ambiguously billed job on a cancellation request.
 */
export async function reconcileWorkspaceJob(
  db: D1Database, userId: string, jobId: string, eventId: string, quote: WorkspaceCreditQuote, evidence: TerminalEvidence,
): Promise<SettlementStatus | "pending" | "stale-evidence"> {
  if (evidence.kind === "usage-pending") return "pending";
  const actual = evidence.kind === "accepted" ? evidence.actualMicrocredits : 0;
  if (!Number.isSafeInteger(actual) || actual < 0) throw new RangeError("Invalid credit charge");
  const operation = "providerOperationId" in evidence ? [evidence.providerOperationId] : [];
  if (!eventId || !evidence.finishedAt || operation.includes("")) return "stale-evidence";
  // Not charged, but the provider may have done the work: it counts towards the ceiling.
  const incurred = evidence.kind === "ended-without-result" ? quote.capMicrocredits : actual;

  const terminalCondition = evidence.kind === "accepted"
    ? "g.status = 'succeeded' AND g.provider_job_id = ? AND g.r2_key IS NOT NULL AND g.r2_key <> ''"
    : evidence.kind === "ended-without-result"
    ? "g.status = 'failed' AND g.provider_job_id = ? AND g.status_reason IS NULL AND g.error IS NOT 'Cancelled'"
    : evidence.kind === "failed-before-start"
    ? `g.status = 'failed' AND g.status_reason IS NULL AND g.error IS NOT 'Cancelled'
       AND g.started_at IS NULL AND g.provider_job_id IS NULL AND g.r2_key IS NULL AND g.output_keys = '[]'`
    : `g.status = 'cancelled' AND g.cancellation_disposition IN ('before-dispatch', 'provider-refused')
       AND g.started_at IS NULL AND g.provider_job_id IS NULL AND g.r2_key IS NULL AND g.output_keys = '[]'`;
  const [updated, saved] = await db.batch<Reservation>([
    db.prepare(`
      UPDATE workspace_credit_reservations
      SET settlement_event_id = ?, settled_microcredits = ?, incurred_microcredits = ?
      WHERE user_id = ? AND job_id = ? AND settlement_event_id IS NULL
        AND quote_id = ? AND quote_version = ? AND cap_microcredits = ? AND cap_microcredits >= ?
        AND NOT EXISTS (
          SELECT 1 FROM workspace_credit_reservations WHERE user_id = ? AND settlement_event_id = ?
        )
        AND EXISTS (
          SELECT 1 FROM generation_jobs g WHERE g.user_id = ? AND g.id = ? AND g.finished_at = ? AND ${terminalCondition}
        )
    `).bind(eventId, actual, incurred, userId, jobId, quote.id, quote.version, quote.capMicrocredits, actual, userId, eventId,
      userId, jobId, evidence.finishedAt, ...operation),
    reservation(db, userId, jobId),
  ]);
  if (updated.meta.changes > 0) return "settled";
  const row = saved.results[0];
  if (!row) return "missing";
  if (row.quote_id !== quote.id || row.quote_version !== quote.version || row.cap_microcredits !== quote.capMicrocredits) return "conflict";
  if (row.settlement_event_id !== null)
    return row.settlement_event_id === eventId && row.settled_microcredits === actual ? "unchanged" : "conflict";
  return "stale-evidence";
}

export async function workspaceCreditBalance(db: D1Database, userId: string) {
  const account = await creditAccount(db, userId);
  return account && { available: account.available, reserved: account.reserved, spent: account.spent };
}

/** After this long an unsettled reservation is no longer a request in progress. */
export const HELD_AFTER_SECONDS = 15 * 60;

/**
 * An unsettled reservation, bound with the time above, that no running work
 * explains. A Studio job or a job on our own machines can wait or run for
 * longer; until it ends it is not held.
 */
export const HELD = `settlement_event_id IS NULL AND (created_at IS NULL OR created_at <= ?)
  AND NOT EXISTS (SELECT 1 FROM generation_jobs g WHERE g.id = workspace_credit_reservations.job_id
    AND g.user_id = workspace_credit_reservations.user_id AND g.status IN ('queued','running'))
  AND NOT EXISTS (SELECT 1 FROM fleet_fixture_jobs f WHERE f.id = workspace_credit_reservations.job_id
    AND f.tenant_id = workspace_credit_reservations.user_id AND f.status IN ('queued','leased'))`;

/**
 * Reservations nobody settled (#547): the Worker stopped midway, or settling
 * failed. The outcome is unknown, so they are shown, never released here.
 */
export async function heldReservations(db: D1Database, userId: string, limit = 20) {
  const { results } = await db.prepare(`
    SELECT quote_id AS capability, cap_microcredits AS reserved, created_at AS at, COUNT(*) OVER () AS total
    FROM workspace_credit_reservations
    WHERE user_id = ? AND ${HELD}
    ORDER BY created_at, job_id LIMIT ?
  `).bind(userId, Math.floor(Date.now() / 1000) - HELD_AFTER_SECONDS, limit)
    .all<{ capability: string; reserved: number; at: number | null; total: number }>();
  return {
    count: results[0]?.total ?? 0,
    items: results.map(({ capability, reserved, at }) => ({ capability, reserved, since: at === null ? null : new Date(at * 1000).toISOString() })),
  };
}
