/** One account's credits in one calendar month (UTC), from the ledger (#1201). */
import { ApiError, badRequest } from "../lib/errors";
import { csvRows } from "./export/csv";

/** More than this in one month is refused, not cut off. */
export const STATEMENT_ROWS = 20_000;

interface Row { kind: string; microcredits: number; job_id: string | null; expires_at: number | null; created_at: number; quote_id: string | null }

export interface CreditStatement {
  month: string;
  /** False while the month is running. A payment Stripe reports late still joins its own month. */
  ended: boolean;
  unit: "microcredits";
  opening: number;
  closing: number;
  /** By kind of movement: `monthly_grant`, `top_up`, `settlement`, `refund`, `expiry` and so on. */
  movements: { kind: string; count: number; microcredits: number }[];
  /** What was charged, by the kind of work, for example `generation.image`. Null: the work is no longer known. */
  work: { capability: string | null; count: number; microcredits: number }[];
}

const seconds = (year: number, month: number) => Date.UTC(year, month, 1) / 1000;

export async function creditStatement(db: D1Database, userId: string, month: string | undefined, nowMs = Date.now()) {
  const match = /^(20\d\d)-(0[1-9]|1[0-2])$/.exec(month ?? "");
  if (!match) throw badRequest("Give the month as YYYY-MM");
  const from = seconds(Number(match[1]), Number(match[2]) - 1), to = seconds(Number(match[1]), Number(match[2]));
  if (from * 1000 > nowMs) throw badRequest("That month has not started");
  const [before, during] = await db.batch([
    db.prepare("SELECT COALESCE(SUM(microcredits), 0) AS n FROM credit_ledger WHERE user_id = ? AND created_at < ?").bind(userId, from),
    db.prepare(`SELECT l.kind, l.microcredits, l.job_id, l.expires_at, l.created_at, r.quote_id
      FROM credit_ledger l LEFT JOIN workspace_credit_reservations r ON r.user_id = l.user_id AND r.job_id = l.job_id
      WHERE l.user_id = ? AND l.created_at >= ? AND l.created_at < ? AND l.kind <> 'release'
        AND NOT (l.kind = 'refund' AND l.microcredits = 0 AND l.payment_amount = 0) -- the bank rejected it before anything was taken
      ORDER BY l.created_at, l.seq LIMIT ?`).bind(userId, from, to, STATEMENT_ROWS + 1),
  ]);
  const rows = during.results as Row[], opening = (before.results[0] as { n: number }).n;
  if (rows.length > STATEMENT_ROWS) throw new ApiError(413, "This month has too many movements for one statement", { reason: "statement_too_long" });
  const capability = (row: Row) => row.quote_id?.split(":")[0] ?? null;
  const add = <K extends string | null>(totals: Map<K, { count: number; microcredits: number }>, key: K, amount: number) => {
    const sum = totals.get(key) ?? { count: 0, microcredits: 0 };
    totals.set(key, { count: sum.count + 1, microcredits: sum.microcredits + amount });
  };
  const movements = new Map<string, { count: number; microcredits: number }>(), work = new Map<string | null, { count: number; microcredits: number }>();
  for (const row of rows) {
    add(movements, row.kind, row.microcredits);
    if (row.kind === "settlement") add(work, capability(row), -row.microcredits);
  }
  const statement: CreditStatement = {
    month: month!, ended: to * 1000 <= nowMs, unit: "microcredits", opening,
    closing: rows.reduce((sum, row) => sum + row.microcredits, opening),
    movements: [...movements].map(([kind, sum]) => ({ kind, ...sum })),
    work: [...work].map(([name, sum]) => ({ capability: name, ...sum })),
  };
  return { statement, csv: () => toCsv(statement, rows, capability) };
}

const credits = (microcredits: number) => (microcredits / 1_000_000).toFixed(6).replace(/\.?0+$/, "");
const at = (unix: number | null) => (unix === null ? "" : new Date(unix * 1000).toISOString());

function toCsv(statement: CreditStatement, rows: Row[], capability: (row: Row) => string | null) {
  let balance = statement.opening;
  return csvRows([
    ["Date (UTC)", "Movement", "Work", "Credits", "Balance", "Expires (UTC)", "Job"],
    ["", "opening_balance", "", "", credits(statement.opening), "", ""],
    ...rows.map((row) => [at(row.created_at), row.kind, capability(row) ?? "", credits(row.microcredits), credits(balance += row.microcredits), at(row.expires_at), row.job_id ?? ""]),
    ["", "closing_balance", "", "", credits(statement.closing), "", ""],
  ]);
}
