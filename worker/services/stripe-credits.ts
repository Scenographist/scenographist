/**
 * Credits from Stripe events (#1077, #1078, #1191, #1198).
 *
 * Only a signed event can add credits. The page a buyer returns to after paying
 * changes nothing. Each event becomes at most one ledger row, named after the
 * invoice, payment, refund or dispute rather than the event, so a second event
 * about the same thing changes nothing either.
 *
 * An event that should add credits but does not add up (another amount, another
 * customer, no such pack) adds none and is logged for an operator.
 */
import { paidPlan, planMatrix } from "../../shared/plans";
import { createCustomer, invoicePayment, priceLookupKey, usableStripeKey, type StripeEvent } from "./stripe";
import { creditPolicy, expiryOf, wholeCredits, type CreditPack } from "./credit-policy";
import { creditEntry, type Fragment } from "./credit-ledger";
import { ApiError } from "../lib/errors";
import type { TopUpPurchase } from "../../shared/credit-account";

const MICRO = 1_000_000;

export interface CreditPlan {
  precondition: Fragment;
  effects: Fragment[];
  /** Why an event that should have moved credits moves none. An operator has to look. */
  problem?: string;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" ? value as Json : {});
const text = (value: unknown) => (typeof value === "string" && value.length > 0 && value.length <= 200 ? value : null);
const integer = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) ? value : null);
/** Stripe gives an id, or the object when expanded. */
const idOf = (value: unknown) => text(value) ?? text(object(value).id);

const NOTHING: CreditPlan = { precondition: { sql: "1", args: [] }, effects: [] };

/** Logged by name and Stripe id only: an operator looks the rest up in Stripe. */
function alert(problem: string, event: StripeEvent): CreditPlan {
  console.error(`Stripe credits: ${problem}`, { event: event.id, type: event.type });
  return { ...NOTHING, problem };
}

interface Account { id: string; stripe_customer_id: string | null }

/**
 * The account a payment belongs to: the one linked to its customer, or the one
 * our own checkout named, unless that account is linked to another customer.
 */
async function payer(db: D1Database, customer: string | null, userId: string | null): Promise<Account | null> {
  const linked = customer
    ? await db.prepare("SELECT id, stripe_customer_id FROM users WHERE stripe_customer_id = ?").bind(customer).first<Account>()
    : null;
  if (linked) return userId === null || userId === linked.id ? linked : null;
  const named = userId
    ? await db.prepare("SELECT id, stripe_customer_id FROM users WHERE id = ?").bind(userId).first<Account>()
    : null;
  return named && (named.stripe_customer_id === null || named.stripe_customer_id === customer) ? named : null;
}

/** The plan is written only if the account is still linked as it was when this was read. */
const stillLinked = (account: Account): Fragment => ({
  sql: "EXISTS (SELECT 1 FROM users WHERE id = ? AND stripe_customer_id IS ?)", args: [account.id, account.stripe_customer_id],
});

/** Not acknowledged, so Stripe sends the event again. */
function later(problem: string, event: StripeEvent): never {
  alert(problem, event);
  throw new ApiError(503, "This payment cannot be read yet");
}

/**
 * The plan a subscription invoice pays for, from the line that is not a
 * proration. Since the API of March 2025 an event names only the id of a price.
 */
async function invoiceLine(event: StripeEvent, secretKey: string) {
  const invoice = event.data.object;
  const lines = object(invoice.lines).data;
  for (const raw of Array.isArray(lines) ? lines : []) {
    const line = object(raw);
    const proration = line.proration === true || object(object(line.parent).subscription_item_details).proration === true;
    if (proration) continue;
    const price = object(line.price), priceId = idOf(object(object(line.pricing).price_details).price);
    if (!text(price.id) && !text(price.lookup_key) && !priceId) later("a line of a paid invoice names no price", event);
    const key = text(price.lookup_key) ?? (priceId ? await priceLookupKey(secretKey, priceId) : null);
    if (paidPlan(key)) return { tier: key, periodEnd: integer(object(line.period).end) } as const;
  }
  return null;
}

/**
 * A plan's monthly credits. The first invoice and each renewal bring them. A
 * change of plan in mid-month brings none: the new plan's credits come with its
 * next renewal, and those already received stay until they expire.
 */
async function monthly(db: D1Database, event: StripeEvent, secretKey: string): Promise<CreditPlan> {
  const policy = creditPolicy.monthly;
  if (!policy) return NOTHING;
  const invoice = event.data.object;
  if (invoice.billing_reason !== "subscription_create" && invoice.billing_reason !== "subscription_cycle") return NOTHING;
  const id = text(invoice.id), amount = integer(invoice.amount_paid), currency = text(invoice.currency);
  // A free trial's invoice is "paid" at zero. Nobody paid, so nothing is granted.
  if (amount === 0) return NOTHING;
  if (!id || amount === null || amount < 0 || !currency || invoice.status !== "paid") return alert("a paid invoice could not be read", event);
  const line = await invoiceLine(event, secretKey);
  if (!line) return alert("a paid subscription invoice names no known plan", event);
  const credits = planMatrix[line.tier]["credits.monthly"];
  if (credits === null || credits === 0) return NOTHING;
  const at = integer(event.created) ?? Math.floor(Date.now() / 1000);
  const expiresAt = expiryOf(policy.lifetime, at, line.periodEnd);
  if (!wholeCredits(credits) || expiresAt === undefined) return alert("the approved monthly credits are not usable", event);

  const details = object(object(invoice.parent).subscription_details).metadata ?? object(invoice.subscription_details).metadata;
  const account = await payer(db, idOf(invoice.customer), text(object(details).userId));
  // Not acknowledged, so Stripe sends it again: the account may be linked by then.
  if (!account) {
    alert("a paid invoice belongs to no account", event);
    throw new ApiError(503, "This payment cannot be matched to an account yet");
  }
  // A refund or dispute names the payment, so the credits must too. An older event has it, or says there was none.
  const payment = invoice.payment_intent === undefined ? await invoicePayment(secretKey, id) : idOf(invoice.payment_intent);
  return {
    precondition: stillLinked(account),
    effects: [creditEntry({
      userId: account.id, kind: "monthly_grant", microcredits: credits * MICRO, sourceId: `invoice:${id}`, expiresAt,
      payment: { ref: payment ?? id, amount, currency },
    }, at)],
  };
}

export const TOP_UP = "credit_top_up";

export const findPack = (id: unknown): CreditPack | undefined => creditPolicy.topUps?.packs.find((pack) => pack.id === id);

/** A one-off purchase. A delayed payment method is granted by its later success event. */
async function topUp(db: D1Database, event: StripeEvent): Promise<CreditPlan> {
  const session = event.data.object;
  const metadata = object(session.metadata);
  if (session.mode !== "payment" || metadata.purpose !== TOP_UP) return NOTHING;
  if (session.payment_status !== "paid") return NOTHING;
  const policy = creditPolicy.topUps;
  const pack = findPack(metadata.packId);
  const payment = idOf(session.payment_intent), customer = idOf(session.customer);
  const at = integer(event.created) ?? Math.floor(Date.now() / 1000);
  const expiresAt = policy ? expiryOf(policy.lifetime, at) : undefined;
  if (!policy || !pack || !wholeCredits(pack.credits) || expiresAt === undefined) return alert("a top-up was paid that is not in the catalogue", event);
  if (!payment || session.amount_subtotal !== pack.amount || session.currency !== pack.currency)
    return alert("a top-up was paid with another amount or currency", event);
  // What was paid, with tax: Stripe states a refund the same way, and a refund takes the same share of the credits.
  const total = integer(session.amount_total);
  if (total === null || total <= 0) return alert("a paid top-up does not say what was paid", event);
  if (session.client_reference_id !== metadata.userId) return alert("a top-up names two accounts", event);
  const account = await payer(db, customer, text(metadata.userId));
  if (!account) return alert("a paid top-up belongs to no account, or to another customer", event);
  return {
    precondition: stillLinked(account),
    effects: [
      creditEntry({
        userId: account.id, kind: "top_up", microcredits: pack.credits * MICRO, sourceId: `payment:${payment}`, expiresAt,
        payment: { ref: payment, amount: total, currency: pack.currency },
      }, at),
      ...(customer && account.stripe_customer_id === null
        ? [{ sql: "UPDATE users SET stripe_customer_id = ? WHERE id = ? AND stripe_customer_id IS NULL", args: [customer, account.id] }]
        : []),
    ],
  };
}

/**
 * The account's one customer record, made before its first purchase. If each payment
 * page made its own, paying two of them would leave the second payment with a customer
 * that is not the account's, and its credits would be refused.
 */
export async function topUpCustomer(db: D1Database, secretKey: string, user: { id: string; email?: string | null; stripeCustomerId?: string | null }, operationId: string) {
  if (user.stripeCustomerId) return user.stripeCustomerId;
  const created = await createCustomer(secretKey, {
    userId: user.id, email: user.email ?? null, idempotencyKey: `scenographist-top-up-customer-${user.id}-${operationId}`,
  });
  // Another tab may have been first: every purchase then uses the one that was stored.
  await db.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ? AND stripe_customer_id IS NULL").bind(created, user.id).run();
  return (await db.prepare("SELECT stripe_customer_id FROM users WHERE id = ?").bind(user.id).first<string>("stripe_customer_id")) ?? created;
}

/** Shaped like Stripe's id of a payment page, so that nothing else reaches Stripe's address. */
export const TOP_UP_SESSION_ID = /^cs_(test|live)_[A-Za-z0-9_]{1,200}$/;

/**
 * How one purchase stands, for the account that started it; null for anyone else.
 * Only the ledger says that credits were added. Stripe says the rest.
 */
export async function topUpPurchase(db: D1Database, userId: string, session: Json | null): Promise<TopUpPurchase | null> {
  if (!session || object(session.metadata).purpose !== TOP_UP || session.client_reference_id !== userId) return null;
  const payment = idOf(session.payment_intent);
  const added = payment
    ? await db.prepare("SELECT microcredits FROM credit_ledger WHERE source_id = ? AND user_id = ? AND kind = 'top_up'")
      .bind(`payment:${payment}`, userId).first<number>("microcredits")
    : null;
  if (added !== null) return { state: "added", microcredits: added };
  if (session.status !== "complete") return { state: "not_paid" };
  // A delayed payment that fails goes back to waiting for a payment method, on a page that is already closed.
  const outcome = object(session.payment_intent).status;
  if (session.payment_status === "unpaid" && (outcome === "requires_payment_method" || outcome === "canceled")) return { state: "failed" };
  return { state: "confirming", paid: session.payment_status === "paid" };
}

/**
 * Take back the credits a payment brought, in proportion to the money returned.
 * Never more than the payment brought, less what expired or was taken back
 * before. What was already spent becomes debt. Computed in the statement, so two
 * partial refunds at once cannot both use the same remainder. A refund that the
 * bank sent back does not count; the credits it gave back are a lot of their own,
 * and what expired of those does.
 */
const STANDS = `NOT EXISTS (SELECT 1 FROM credit_ledger f WHERE f.source_id = 'refund-failed:' || substr(e.source_id, 8))`;
const takeBack = (kind: "refund" | "dispute_lost", sourceId: string, paymentRef: string, amount: number, at: number): Fragment => ({
  sql: `INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, lot_id, payment_ref, payment_amount, payment_currency, created_at)
    SELECT user_id, ?, -MAX(0, MIN(granted - taken,
        CAST(granted * MIN(paid, returned + ?) / paid AS INTEGER) - CAST(granted * MIN(paid, returned) / paid AS INTEGER))),
      ?, id, payment_ref, ?, payment_currency, ?
    FROM (SELECT l.id, l.user_id, l.payment_ref, l.payment_currency, l.payment_amount AS paid, l.granted_microcredits AS granted,
        COALESCE((SELECT -SUM(e.microcredits) FROM credit_ledger e WHERE e.lot_id = l.id AND e.kind IN ('expiry', 'refund', 'dispute_lost') AND ${STANDS}), 0)
          + COALESCE((SELECT -SUM(x.microcredits) FROM credit_ledger e JOIN credit_ledger x ON x.kind = 'expiry' AND x.lot_id = 'refund-failed:' || substr(e.source_id, 8)
            WHERE e.lot_id = l.id AND e.kind = 'refund'), 0) AS taken,
        COALESCE((SELECT SUM(e.payment_amount) FROM credit_ledger e WHERE e.lot_id = l.id AND e.kind IN ('refund', 'dispute_lost') AND ${STANDS}), 0) AS returned
      FROM credit_lots l WHERE l.payment_ref = ? AND l.origin IN ('top_up', 'monthly_grant') AND l.payment_amount > 0)
    WHERE NOT EXISTS (SELECT 1 FROM credit_ledger WHERE source_id = ?)`,
  args: [kind, amount, sourceId, amount, at, paymentRef, sourceId],
});

const lotOf = (db: D1Database, paymentRef: string) =>
  db.prepare("SELECT user_id FROM credit_lots WHERE payment_ref = ? AND origin IN ('top_up', 'monthly_grant')").bind(paymentRef).first<{ user_id: string }>();

/** Whether credits have been sold or granted for money at all. If not, a refund has nothing to take back. */
const sold = () => creditPolicy.monthly !== null || creditPolicy.topUps !== null;

/**
 * The payment's credits may not have arrived yet: Stripe does not send events in
 * order. The event is refused, so that it comes again, for as long as Stripe
 * retries; it is logged every time.
 */
async function requireLot(db: D1Database, event: StripeEvent, ref: string | null) {
  const lot = ref ? await lotOf(db, ref) : null;
  if (lot || !sold()) return lot;
  alert("a refund or dispute matches no credits", event);
  // The first day only: after that the payment never brought credits.
  if (Math.floor(Date.now() / 1000) - (integer(event.created) ?? 0) < 86_400) throw new ApiError(503, "This payment has brought no credits yet");
  return null;
}

async function refund(db: D1Database, event: StripeEvent): Promise<CreditPlan> {
  const item = event.data.object;
  const id = text(item.id), amount = integer(item.amount), ref = idOf(item.payment_intent);
  if (!id || amount === null || amount <= 0) return alert("a refund could not be read", event);
  const at = integer(event.created) ?? Math.floor(Date.now() / 1000);
  if (item.status === "succeeded") {
    if (!(await requireLot(db, event, ref))) return NOTHING;
    return { precondition: NOTHING.precondition, effects: [takeBack("refund", `refund:${id}`, ref!, amount, at)] };
  }
  // The bank returned the refund: the person has neither the money nor the credits.
  if (item.status === "failed" || item.status === "canceled") {
    const taken = await db.prepare("SELECT 1 FROM credit_ledger WHERE source_id = ?").bind(`refund:${id}`).first();
    if (!taken && !(await requireLot(db, event, ref))) return NOTHING;
    return { precondition: NOTHING.precondition, effects: [{
      sql: `INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, expires_at, created_at)
        SELECT e.user_id, 'restored', -e.microcredits, ?, l.expires_at, ? FROM credit_ledger e JOIN credit_lots l ON l.id = e.lot_id
        WHERE e.source_id = ? AND e.microcredits < 0 AND NOT EXISTS (SELECT 1 FROM credit_ledger WHERE source_id = ?)`,
      args: [`refund-failed:${id}`, at, `refund:${id}`, `refund-failed:${id}`],
    }, {
      // It was never taken back. The empty row uses up the refund's id, so that a
      // late "succeeded" cannot take the credits after the bank rejected it.
      sql: `INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, lot_id, payment_ref, payment_amount, payment_currency, created_at)
        SELECT user_id, 'refund', 0, ?, id, payment_ref, 0, payment_currency, ? FROM credit_lots
        WHERE payment_ref = ? AND origin IN ('top_up', 'monthly_grant') AND NOT EXISTS (SELECT 1 FROM credit_ledger WHERE source_id = ?)`,
      args: [`refund:${id}`, at, ref, `refund:${id}`],
    }] };
  }
  return NOTHING;
}

/**
 * An open dispute stops new paid work. A lost one takes the credits back; a won
 * one changes nothing. A dispute that ends any other way, such as `prevented`,
 * must not leave the account stopped for good. It is recorded like a won one:
 * decided, nothing taken here. If the money went back to the buyer, a refund
 * event takes the credits; the log line lets an operator check that it came.
 */
async function dispute(db: D1Database, event: StripeEvent): Promise<CreditPlan> {
  const item = event.data.object;
  const id = text(item.id), status = text(item.status), amount = integer(item.amount), ref = idOf(item.payment_intent);
  if (!id || !status || amount === null || amount <= 0) return alert("a dispute could not be read", event);
  // The bank only asks a question; no money has moved. If one ever followed a dispute, its end ends that too.
  if (status.startsWith("warning") && status !== "warning_closed") return NOTHING;
  if (status === "warning_closed" && !(await db.prepare("SELECT 1 FROM credit_disputes WHERE id = ? AND status = 'open'").bind(id).first())) return NOTHING;
  const lot = await requireLot(db, event, ref);
  if (!lot) return NOTHING;
  const at = integer(event.created) ?? Math.floor(Date.now() / 1000);
  const ended = event.type === "charge.dispute.closed" || status === "prevented" || status === "warning_closed";
  const state = status === "won" || status === "lost" ? status : ended ? "won" : "open";
  alert(state === "won" && status !== "won" ? "a payment dispute ended without a decision; check whether the money was returned" : `a payment dispute is ${state}`, event);
  const closed = state === "open" ? null : at;
  return {
    precondition: NOTHING.precondition,
    effects: [
      // The closing event can come first. A late "created" then changes nothing.
      {
        sql: `INSERT INTO credit_disputes (id, user_id, payment_ref, status, opened_at, closed_at)
          SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM credit_disputes WHERE id = ?)`,
        args: [id, lot.user_id, ref, state, at, closed, id],
      },
      ...(closed === null ? [] : [{
        sql: "UPDATE credit_disputes SET status = ?, closed_at = ? WHERE id = ? AND user_id = ? AND status = 'open'", args: [state, closed, id, lot.user_id],
      }]),
      ...(state === "lost" ? [takeBack("dispute_lost", `dispute:${id}`, ref!, amount, at)] : []),
    ],
  };
}

/** Null for an event that has nothing to do with credits. */
export async function planCreditEvent(db: D1Database, event: StripeEvent, secretKey: string): Promise<CreditPlan | null> {
  switch (event.type) {
    case "invoice.paid":
      return monthly(db, event, secretKey);
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return object(event.data.object).mode === "payment" ? topUp(db, event) : null;
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      return refund(db, event);
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
      return dispute(db, event);
    default:
      return null;
  }
}

/**
 * Refuse an event from Stripe's test mode when this Worker holds a live key, and
 * the reverse. A test payment must never become credits a person can spend. A
 * key or an event that does not say its mode is refused as well.
 */
export function assertSameMode(event: StripeEvent, secretKey: string | undefined) {
  if (!usableStripeKey(secretKey)) throw new ApiError(503, "Billing is not configured");
  if (event.livemode !== /^(sk|rk)_live_/.test(secretKey!.trim()))
    throw new ApiError(400, "This event is from another Stripe mode");
}
