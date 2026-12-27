/**
 * Compare what Stripe says was paid, refunded and disputed with the credit ledger (#1199).
 *
 * It reads Stripe's own list of events, so it finds a webhook that never arrived. It only
 * reads and reports. Nothing is corrected, and no credits come from here.
 */
import { creditPolicy } from "./credit-policy";
import { planCreditEvent } from "./stripe-credits";
import { listEvents, usableStripeKey, type StripeEvent } from "./stripe";

const TYPES = ["invoice.paid", "checkout.session.completed", "checkout.session.async_payment_succeeded",
  "refund.created", "refund.updated", "refund.failed", "charge.dispute.created", "charge.dispute.closed"];
const HOUR = 3600;
/** Stripe keeps events for 30 days. */
export const COMPARE_DAYS = 29;
const SAMPLE = 10;

export type StripeDifference =
  /** Stripe has it, and it should have changed credits, but the ledger has no row. */
  | "not-in-ledger"
  /** The ledger names a payment, refund or dispute that Stripe does not list. */
  | "not-in-stripe"
  /** Paid, and the webhook gave no credits for it: another amount, no such pack, or paid before credits were on. */
  | "paid-without-credits"
  | "other-amount";

export interface StripeComparison {
  from: string;
  to: string;
  events: number;
  /** False when Stripe had more events than were read. Rows missing in Stripe are then not reported. */
  complete: boolean;
  /** `sample` holds the ledger's names, such as `payment:pi_1`. */
  differences: { check: StripeDifference; count: number; sample: string[] }[];
}

/** The ledger row an event is recorded under, and the money it moved. Null when it moves no credits. */
function recordOf(event: StripeEvent): { id: string; amount: number | null } | null {
  const item = event.data.object as Record<string, any>;
  const ref = typeof item.payment_intent === "string" ? item.payment_intent : item.payment_intent?.id;
  switch (event.type) {
    case "invoice.paid": return { id: `invoice:${item.id}`, amount: item.amount_paid };
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": return item.mode === "payment" ? { id: `payment:${ref}`, amount: item.amount_subtotal } : null;
    case "charge.dispute.created": return null;
    case "charge.dispute.closed": return item.status === "lost" ? { id: `dispute:${item.id}`, amount: item.amount } : null;
    // A rejected refund keeps its own amount, or an empty row when nothing was taken back.
    default: return item.status === "succeeded" || item.status === "failed" || item.status === "canceled"
      ? { id: `refund:${item.id}`, amount: item.status === "succeeded" ? item.amount : null } : null;
  }
}

const paidIn = (event: StripeEvent) => {
  const item = event.data.object as Record<string, any>;
  return event.type === "invoice.paid" ? item.amount_paid > 0 : event.type.startsWith("checkout.session.") && item.payment_status === "paid";
};

/**
 * Events that change a record made by an earlier one, and are lost without a
 * missing row: a refund the bank sent back, and the start and end of a dispute.
 */
async function lostChange(db: D1Database, event: StripeEvent): Promise<string | null> {
  const item = event.data.object as Record<string, any>, id = String(item.id);
  if (event.type.startsWith("refund.") && ["failed", "canceled"].includes(item.status))
    return (await db.prepare(`SELECT 1 FROM credit_ledger WHERE source_id = ? AND microcredits < 0
      AND NOT EXISTS (SELECT 1 FROM credit_ledger WHERE source_id = ?)`).bind(`refund:${id}`, `refund-failed:${id}`).first()) ? `refund-failed:${id}` : null;
  if (!event.type.startsWith("charge.dispute.")) return null;
  const status = await db.prepare("SELECT status FROM credit_disputes WHERE id = ?").bind(id).first<string>("status");
  if (event.type === "charge.dispute.closed") return status === "open" && item.status !== "lost" ? `dispute-closed:${id}` : null;
  // Without this record a disputed account can go on starting paid work.
  return status === null ? `dispute-opened:${id}` : null;
}

export const comparable = (secret: string | undefined): secret is string =>
  usableStripeKey(secret) && (creditPolicy.monthly !== null || creditPolicy.topUps !== null);

/** The last hour is left out: its webhooks can still be on their way. */
export async function compareWithStripe(db: D1Database, secret: string, days: number, nowMs = Date.now()): Promise<StripeComparison> {
  const to = Math.floor(nowMs / 1000) - HOUR, from = to - days * 86_400;
  const { data, complete } = await listEvents(secret, TYPES, from, to);
  const { results } = await db.prepare(`SELECT source_id AS id, payment_amount AS amount, created_at >= ?1 + ${HOUR} AND created_at <= ?2 - ${HOUR} AS inside
      FROM credit_ledger WHERE created_at >= ?1 - 86400
        AND (source_id LIKE 'invoice:%' OR source_id LIKE 'payment:%' OR source_id LIKE 'refund:%' OR source_id LIKE 'dispute:%')`)
    .bind(from, to).all<{ id: string; amount: number | null; inside: number }>();
  const ledger = new Map(results.map((row) => [row.id, row]));
  const found: Record<StripeDifference, Set<string>> = { "not-in-ledger": new Set(), "not-in-stripe": new Set(), "paid-without-credits": new Set(), "other-amount": new Set() };
  const listed = new Set<string>(), rejected = new Set<string>();
  for (const event of data) if (event.type === "refund.failed" || ["failed", "canceled"].includes(String(event.data.object.status))) rejected.add(`refund:${event.data.object.id}`);
  // Asks the webhook's own rules, which only read here. It throws when they cannot place the payment.
  const plan = (event: StripeEvent) => planCreditEvent(db, event, secret).catch(() => ({ effects: [null], problem: undefined }));
  for (const event of data) {
    const lost = await lostChange(db, event);
    if (lost && (event.type !== "charge.dispute.created" || (await plan(event))?.effects.length)) found["not-in-ledger"].add(lost);
    const record = recordOf(event);
    if (!record) continue;
    listed.add(record.id);
    // A later event about a refund can be in this period and its row in an earlier one.
    const row = ledger.get(record.id)
      ?? await db.prepare("SELECT payment_amount AS amount FROM credit_ledger WHERE source_id = ?").bind(record.id).first<{ amount: number | null }>();
    if (row) {
      if (record.amount !== null && !rejected.has(record.id) && row.amount !== record.amount) found["other-amount"].add(record.id);
      continue;
    }
    const wanted = await plan(event), expected = (wanted?.effects.length ?? 0) > 0;
    if (!expected && !wanted?.problem) continue;
    // Received and still without credits: sending it again would change nothing, so a person has to decide.
    const received = paidIn(event) && (await db.prepare("SELECT 1 FROM stripe_events WHERE id = ?").bind(event.id).first());
    if (paidIn(event) && (received || !expected)) found["paid-without-credits"].add(record.id);
    else if (expected) found["not-in-ledger"].add(record.id);
  }
  if (complete) for (const row of results) if (row.inside && !listed.has(row.id)) found["not-in-stripe"].add(row.id);
  return {
    from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString(), events: data.length, complete,
    differences: (Object.keys(found) as StripeDifference[]).filter((check) => found[check].size)
      .map((check) => ({ check, count: found[check].size, sample: [...found[check]].sort().slice(0, SAMPLE) })),
  };
}

/** Once a day, the last two days. Logs names and counts. Does nothing until credits are granted for money. */
export async function sweepStripeComparison(env: { DB: D1Database; STRIPE_SECRET_KEY?: string }, nowMs: number) {
  if (new Date(nowMs).getUTCHours() !== 4 || !comparable(env.STRIPE_SECRET_KEY)) return null;
  const report = await compareWithStripe(env.DB, env.STRIPE_SECRET_KEY, 2, nowMs);
  for (const { check, count } of report.differences) console.error(`Stripe comparison: ${check}`, { count });
  if (!report.complete) console.error("Stripe comparison: not every event was read");
  return report;
}
