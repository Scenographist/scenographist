import { renewsWhileLeaving } from "../services/account-deletion";
import { heldReservations } from "../services/workspace-credits";
import { creditAccount, creditHistory } from "../services/credit-ledger";
import { creditStatement } from "../services/credit-statement";
import { planOffer, planOnSale } from "../../shared/billing-sale";
import { FREE_PLAN, paidPlan, planRank, type PlanId } from "../../shared/plans";
import { pendingCheckout, startBillingCheckout } from "../services/billing-checkout";
import type { BillingStatus, PlanRenewal } from "../../shared/billing-status";
import type { CreditOffers } from "../../shared/credit-account";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { badRequest, capabilityRefused, notFound, ApiError } from "../lib/errors";
import { parseBody } from "./projects";
import { now } from "../lib/ids";
import {
  createPortalSession,
  createTopUpSession,
  getTopUpSession,
  listPrices,
  listCustomerSubscriptions,
  verifyWebhookSignature,
  unusableCheckoutSettings,
  usableStripeKey,
  usableWebhookSecret,
  tierFromLookupKey,
  type StripeEvent,
  type StripeSubscription,
} from "../services/stripe";

import { rateLimit } from "../middleware/rateLimit";
import { creditPolicy } from "../services/credit-policy";
import { assertSameMode, findPack, planCreditEvent, topUpCustomer, topUpPurchase, TOP_UP_SESSION_ID } from "../services/stripe-credits";
import { paymentFailedNotice } from "../services/notifications";

const billing = new Hono<AppEnv>();

function requireStripe(secret: string | undefined): string {
  if (!usableStripeKey(secret)) throw capabilityRefused("Billing is not configured", "billing.checkout", "setting_missing");
  return secret!.trim();
}

function checkoutSecret(env: AppEnv["Bindings"]) {
  const key = requireStripe(env.STRIPE_SECRET_KEY);
  if (!usableWebhookSecret(env.STRIPE_WEBHOOK_SECRET))
    throw capabilityRefused("Payment confirmation is not configured", "billing.checkout", "setting_missing");
  if (unusableCheckoutSettings(env).length)
    throw capabilityRefused("Billing is not configured", "billing.checkout", "setting_missing");
  return key;
}

billing.get("/api/billing/credits", async c => {
  c.header("Cache-Control", "private, no-store");
  const balance = await creditAccount(c.env.DB, c.get("userId"));
  return c.json(balance
    ? { status: "funded", unit: "microcredits", ...balance, held: await heldReservations(c.env.DB, c.get("userId")) }
    : { status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null });
});

/** Every grant, charge, refund and expiry, newest first (#1078). */
billing.get("/api/billing/credits/history", async c => {
  c.header("Cache-Control", "private, no-store");
  const raw = c.req.query("before");
  const before = raw === undefined ? undefined : Number(raw);
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw badRequest("Invalid cursor");
  return c.json(await creditHistory(c.env.DB, c.get("userId"), before));
});

/** One month (UTC) from the ledger: `?month=2026-12`, and `&format=csv` for a file (#1201). */
billing.get("/api/billing/credits/statement", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const { statement, csv } = await creditStatement(c.env.DB, c.get("userId"), c.req.query("month"));
  if (c.req.query("format") !== "csv") return c.json(statement);
  return c.body(csv(), 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="scenographist-credits-${statement.month}.csv"`,
  });
});

const topUpUnavailable = () => capabilityRefused("Credits are not for sale yet. Nothing was charged.", "billing.top-up", "price_missing");

/** What can be bought. An empty list means credits are not for sale. */
billing.get("/api/billing/credits/top-ups", (c) => {
  c.header("Cache-Control", "private, no-store");
  const policy = creditPolicy.topUps;
  // The same rule as the purchase itself: never offer what it would refuse.
  const configured = !unusableCheckoutSettings(c.env).length;
  return c.json({
    offered: !!policy && configured,
    reason: !policy ? "price_missing" : configured ? "ok" : "setting_missing",
    packs: policy && configured
      ? policy.packs.filter((pack) => !pack.retired).map(({ id, credits, amount, currency }) => ({ id, credits, amount, currency }))
      : [],
    expiresAfterDays: policy && policy.lifetime !== "never" ? policy.lifetime.days : null,
  } satisfies CreditOffers);
});

const topUpSchema = z.object({
  packId: z.string().min(1).max(100),
  operationId: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/),
}).strict();

/**
 * Start a one-off purchase. It grants nothing: the signed payment event does
 * (services/stripe-credits.ts). Leaving the payment page buys nothing.
 */
billing.post("/api/billing/credits/top-up", rateLimit("RL_GENERATION"), async (c) => {
  const policy = creditPolicy.topUps;
  if (!policy) throw topUpUnavailable();
  const secret = checkoutSecret(c.env);
  const { packId, operationId } = await parseBody(await c.req.json().catch(() => null), topUpSchema);
  const pack = findPack(packId);
  if (!pack || pack.retired) throw badRequest("Choose an available amount of credits");
  const user = c.get("user");
  const [account, today] = await Promise.all([
    creditAccount(c.env.DB, user.id),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE user_id = ? AND kind = 'top_up' AND created_at > unixepoch() - 86400").bind(user.id).first<number>("n"),
  ]);
  const refuse = (message: string, reason: string) => new ApiError(409, `${message} Nothing was charged.`, { reason });
  if (account?.frozen) throw refuse("A payment on this account is disputed.", "frozen");
  if ((today ?? 0) >= policy.perDay) throw refuse(`You can buy credits ${policy.perDay === 1 ? "once" : `${policy.perDay} times`} in 24 hours.`, "top_up_count");
  if ((account?.available ?? 0) / 1_000_000 + pack.credits > policy.maxBalanceCredits)
    throw refuse(`An account can hold at most ${policy.maxBalanceCredits} credits, and this amount would pass that.`, "max_balance");
  const origin = new URL(c.req.url).origin;
  const session = await createTopUpSession(secret, {
    userId: user.id, operationId, packId: pack.id, priceId: pack.priceId,
    customerId: await topUpCustomer(c.env.DB, secret, user, operationId),
    // Stripe puts the id of this purchase in place of the braces.
    successUrl: `${origin}/settings?purchase={CHECKOUT_SESSION_ID}`, cancelUrl: `${origin}/settings?purchase=cancelled`,
  });
  if (!session.url) throw new ApiError(409, "This purchase was already completed or has expired. Start a new one.");
  c.header("Cache-Control", "private, no-store");
  return c.json({ url: session.url });
});

/**
 * How one purchase stands, for the person who started it. It grants nothing and
 * writes nothing. An id that is not theirs is answered like one that does not exist.
 */
billing.get("/api/billing/credits/purchases/:sessionId", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const id = c.req.param("sessionId");
  if (!TOP_UP_SESSION_ID.test(id)) throw notFound();
  const secret = requireStripe(c.env.STRIPE_SECRET_KEY);
  const purchase = await topUpPurchase(c.env.DB, c.get("userId"), await getTopUpSession(secret, id));
  if (!purchase) throw notFound();
  return c.json(purchase);
});

/** The recorded plan, and whether a payment still waits for the webhook, the same on every device. */
billing.get("/api/billing/status", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const userId = c.get("userId");
  const row = (await c.env.DB.prepare("SELECT subscription_tier, subscription_status, subscription_event_at FROM users WHERE id = ?")
    .bind(userId)
    .first<Pick<AccountRow, "subscription_tier" | "subscription_status" | "subscription_event_at">>())!;
  return c.json({
    tier: row.subscription_tier,
    status: row.subscription_status,
    pendingCheckout: await pendingCheckout(c.env.BUCKET, c.env.STRIPE_SECRET_KEY, { userId, recordedAt: row.subscription_event_at }),
  } satisfies BillingStatus);
});

const NO_RENEWAL: PlanRenewal = { renewsAt: null, endsAt: null, amount: null, currency: null };

/** Only what Stripe says plainly. A planned change or a pause can move or stop the renewal, so then there is no date. */
function renewalOf(subscription: StripeSubscription): PlanRenewal {
  const [item, ...others] = subscription.items.data;
  const periodEnd = item?.current_period_end ?? subscription.current_period_end;
  const later = (at: unknown) => (typeof at === "number" && Number.isSafeInteger(at) && at * 1000 > Date.now() ? new Date(at * 1000).toISOString() : null);
  const cancelAt = subscription.cancel_at ?? (subscription.cancel_at_period_end ? periodEnd : null);
  // An end after this month is no reason to say that the plan does not renew: it is charged until then.
  const renewsFirst = !!cancelAt && !(periodEnd && cancelAt <= periodEnd);
  if (!renewsFirst && (cancelAt || subscription.cancel_at_period_end)) return { ...NO_RENEWAL, endsAt: later(cancelAt) };
  const renewsAt = subscription.schedule || subscription.pause_collection ? null : later(periodEnd);
  if (!renewsAt) return NO_RENEWAL;
  // Without an amount: the last month can be a short one.
  if (renewsFirst) return { ...NO_RENEWAL, renewsAt, endsAt: later(cancelAt) };
  const { unit_amount: amount, currency, recurring } = item.price;
  const plain = !others.length && (item.quantity ?? 1) === 1 && recurring?.interval === "month" && (recurring.interval_count ?? 1) === 1
    && !subscription.discount && !subscription.discounts?.length && !subscription.automatic_tax?.enabled;
  return plain && Number.isSafeInteger(amount) && currency ? { ...NO_RENEWAL, renewsAt, amount: amount!, currency } : { ...NO_RENEWAL, renewsAt };
}

/** When the caller's plan renews or ends. Read from Stripe each time: nothing of it is stored, and the credits' expiry is not it. */
billing.get("/api/billing/plan", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const { stripeCustomerId: customer, subscriptionTier } = c.get("user");
  const secret = c.env.STRIPE_SECRET_KEY?.trim();
  if (!paidPlan(subscriptionTier) || !customer || !CUSTOMER_ID.test(customer) || !secret || !usableStripeKey(secret)) return c.json(NO_RENEWAL);
  try {
    const { tier, subscription } = await leadingSubscription(secret, customer);
    // Stripe is ahead of the plan recorded here: its date would stand beside the wrong plan.
    return c.json(tier === subscriptionTier ? renewalOf(subscription) : NO_RENEWAL);
  } catch {
    return c.json(NO_RENEWAL);
  }
});

billing.get("/api/stripe/prices", async (c) => {
  const prices = await listPrices(checkoutSecret(c.env));
  return c.json(prices);
});

/**
 * Products with their prices, in the shape the pricing UI already expects.
 *
 * Stripe returns prices with an expanded product, so one call covers both;
 * the Express version made two and stitched them together from a synced
 * database copy.
 */
billing.get("/api/stripe/products", async (c) => {
  const prices = await listPrices(checkoutSecret(c.env));

  const products = new Map<string, {
    id: string;
    name: string;
    description: string | null;
    active: boolean;
    metadata: Record<string, string>;
    prices: Array<{
      id: string;
      unit_amount: number | null;
      currency: string;
      recurring: unknown;
      active: boolean;
      lookup_key: string | null;
    }>;
  }>();

  for (const raw of prices.data as Array<Record<string, any>>) {
    const product = raw.product;
    if (!product || typeof product !== "object") continue;

    if (!products.has(product.id)) {
      products.set(product.id, {
        id: product.id,
        name: product.name,
        description: product.description ?? null,
        active: Boolean(product.active),
        metadata: product.metadata ?? {},
        prices: [],
      });
    }

    products.get(product.id)!.prices.push({
      id: raw.id,
      unit_amount: raw.unit_amount ?? null,
      currency: raw.currency,
      recurring: raw.recurring ?? null,
      active: Boolean(raw.active),
      lookup_key: raw.lookup_key ?? null,
    });
  }

  return c.json({ data: [...products.values()] });
});

const checkoutSchema = z.object({ priceId: z.string().min(1).max(200) }).strict();

/** Stripe statuses in which a subscription still exists and can bill. */
const LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]);

/**
 * Start a checkout session for the signed-in user.
 *
 * The customer and email come from the session, never the request body. The
 * Express version took an arbitrary email from the client.
 */
billing.post("/api/stripe/checkout", rateLimit("RL_GENERATION"), async (c) => {
  const secret = checkoutSecret(c.env);
  const user = c.get("user");
  const body = await parseBody(await c.req.json().catch(() => null), checkoutSchema);
  // A second Checkout would start a second subscription and bill twice. Plan
  // changes, payment problems and cancellation go through the billing portal.
  if (user.subscriptionStatus && LIVE_SUBSCRIPTION_STATUSES.has(user.subscriptionStatus)) {
    throw new ApiError(409, "You already have a subscription. Change or cancel it in billing.");
  }

  const origin = new URL(c.req.url).origin;
  const url = await startBillingCheckout(c.env.BUCKET, secret, {
    priceId: body.priceId,
    successUrl: `${origin}/dashboard?checkout=success`,
    cancelUrl: `${origin}/dashboard?checkout=cancelled`,
    customerId: user.stripeCustomerId ?? null,
    email: user.email ?? null,
    userId: user.id,
  }, async () => {
    const prices = await listPrices(secret);
    const sold = (prices.data as Array<Record<string, any>>).filter(price => price.product?.active === true);
    const tier = sold.find(price => price.id === body.priceId)?.product.metadata?.tier;
    // The same rule as the pages: of several prices for one plan, none is sold.
    const allowed = planOnSale(tier) && planOffer(sold.filter(price => price.product.metadata?.tier === tier), tier)?.id === body.priceId;
    if (!allowed) throw badRequest("Choose an available monthly plan price");
  });

  c.header("Cache-Control", "private, no-store");
  return c.json({ url });
});

/**
 * Open the billing portal for the signed-in user's own customer record.
 *
 * The Express version read `customerId` from the request body and passed it
 * straight to Stripe, so anyone holding a cus_… id could manage that
 * customer's payment methods and cancel their subscription. The id is now read
 * from the session; the body is ignored entirely.
 */
billing.post("/api/stripe/portal", async (c) => {
  const secret = requireStripe(c.env.STRIPE_SECRET_KEY);
  const user = c.get("user");

  if (!user.stripeCustomerId) {
    throw badRequest("No billing account yet. Subscribe to a plan first.");
  }

  const origin = new URL(c.req.url).origin;
  const configuration = c.env.STRIPE_PORTAL_CONFIGURATION?.trim();
  if (configuration && !/^bpc_[A-Za-z0-9]+$/.test(configuration))
    throw capabilityRefused("The billing portal is not configured", "billing.portal", "setting_missing");
  const session = await createPortalSession(secret, user.stripeCustomerId, `${origin}/dashboard`, configuration);
  return c.json({ url: session.url });
});

/**
 * Stripe webhook.
 *
 * This is the only writer of subscription state. The tier a user gets is
 * whatever Stripe reports here — never what a client claims.
 *
 * Each delivery is planned from the stored state, then committed in one D1
 * transaction whose first statement writes the event's receipt only if that
 * state is still what the plan was made from. A delivery that loses a race
 * writes nothing and is planned again; a delivery whose receipt already exists
 * is a duplicate and has no effect.
 */
billing.post("/api/stripe/webhook", async (c) => {
  const secret = c.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret || !usableWebhookSecret(secret)) throw capabilityRefused("Billing is not configured", "billing.webhook", "setting_missing");

  const signature = c.req.header("stripe-signature");
  if (!signature) throw badRequest("Missing stripe-signature header");

  // Read the raw body: any reserialization would change the bytes the
  // signature was computed over.
  const payload = await c.req.text();
  const event = await verifyWebhookSignature(payload, signature, secret);
  if (typeof event?.id !== "string" || typeof event.type !== "string") throw badRequest("Invalid event");
  assertSameMode(event, c.env.STRIPE_SECRET_KEY);

  const db = c.env.DB;
  // One Stripe read per customer per delivery, however often it is re-planned.
  const readPlan = authoritativeReader(c.env.STRIPE_SECRET_KEY);
  for (let attempt = 0; attempt < WEBHOOK_PLAN_ATTEMPTS; attempt++) {
    // A redelivered or replayed event (same id) has already been acted on.
    const seen = await db.prepare("SELECT 1 AS ok FROM stripe_events WHERE id = ?").bind(event.id).first();
    if (seen) return c.json({ received: true, duplicate: true });

    const plan: EventPlan = (await planCreditEvent(db, event, c.env.STRIPE_SECRET_KEY!)) ?? (await planEvent(db, event, readPlan));
    const claim = crypto.randomUUID();
    const cutoff = new Date(Date.now() - STRIPE_EVENT_RETENTION_DAYS * 86_400_000).toISOString();
    // Claim and apply in one transaction. A failure rolls everything back, and
    // every effect is conditional on this delivery having written the receipt.
    const [claimed] = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO stripe_events (id, type, created, processed_at, claim)
           SELECT ?, ?, ?, ?, ? WHERE ${plan.precondition.sql}`,
        )
        .bind(
          event.id,
          event.type,
          Number.isSafeInteger(event.created) ? event.created : null,
          now(),
          claim,
          ...plan.precondition.args,
        ),
      ...plan.effects.map((effect) =>
        db
          .prepare(`${effect.sql} AND EXISTS (SELECT 1 FROM stripe_events WHERE id = ? AND claim = ?)`)
          .bind(...effect.args, event.id, claim),
      ),
      db.prepare("DELETE FROM stripe_events WHERE processed_at < ?").bind(cutoff),
      db.prepare("DELETE FROM stripe_pending_events WHERE received_at < ?").bind(cutoff),
    ]);
    if (claimed.meta.changes) return c.json(plan.pending ? { received: true, pending: true } : { received: true });
    // Nothing was written: either a concurrent duplicate holds the receipt
    // (seen on the next pass) or the account changed under the plan.
  }
  // Not claimed, so Stripe's retry is processed from scratch.
  throw new ApiError(503, "Subscription state is changing; retry the event");
});

/** Stripe retries for up to three days; replays within this window are ignored. */
export const STRIPE_EVENT_RETENTION_DAYS = 30;

const WEBHOOK_PLAN_ATTEMPTS = 4;

type Tier = PlanId;

interface Fragment {
  sql: string;
  args: unknown[];
}

interface EventPlan {
  /** Must still hold when the receipt is written, or nothing is. */
  precondition: Fragment;
  /** Each ends inside a WHERE clause; the receipt-claim guard is appended. */
  effects: Fragment[];
  /** The event was stored for an account that is not linked yet. */
  pending?: boolean;
}

/** What one subscription event says the plan is. */
interface SubscriptionState extends PlanState {
  subscriptionId: string | null;
}

interface PlanState {
  tier: Tier;
  status: string | null;
  at: number | null;
  /** The plan the price is for, also while it is not being paid. */
  plan: Tier | null;
  periodStart: number | null;
  periodEnd: number | null;
  /** When the subscription will end, 0 when it is not ending, null when the event does not say. */
  endsAt: number | null;
}

interface AccountRow {
  id: string;
  stripe_customer_id: string | null;
  subscription_tier: string;
  subscription_status: string | null;
  subscription_event_at: number | null;
  plan_period_start: number | null;
  plan_period_end: number | null;
  plan_ends_at: number | null;
  past_due_since: number | null;
  past_due_tier: string | null;
}

interface PendingRow {
  seq: number;
  subscription_id: string | null;
  created: number | null;
  tier: Tier;
  status: string | null;
  plan: Tier | null;
  period_start: number | null;
  period_end: number | null;
  ends_at: number | null;
}

const ALWAYS: Fragment = { sql: "1", args: [] };
const ACCOUNT_COLUMNS = "id, stripe_customer_id, subscription_tier, subscription_status, subscription_event_at, plan_period_start, plan_period_end, plan_ends_at, past_due_since, past_due_tier";

/** Only a subscription that is actually paying grants a tier. */
function tierFor(status: string | null | undefined, lookupKey: string | null | undefined): Tier {
  return status === "active" || status === "trialing" ? tierFromLookupKey(lookupKey) : FREE_PLAN;
}

const DATES = ["periodStart", "periodEnd", "endsAt"] as const;
const seconds = (value: unknown) => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : null);

/** The billing period and the end date, wherever this Stripe version puts them. */
function subscriptionDates(subscription: Partial<StripeSubscription>, ended: boolean) {
  const item = subscription.items?.data?.[0];
  const periodEnd = seconds(subscription.current_period_end) ?? seconds(item?.current_period_end);
  const ends = seconds(subscription.cancel_at) ?? (subscription.cancel_at_period_end ? periodEnd : null);
  return {
    plan: item?.price?.lookup_key ? tierFromLookupKey(item.price.lookup_key) : null,
    periodStart: seconds(subscription.current_period_start) ?? seconds(item?.current_period_start),
    periodEnd,
    endsAt: ended ? 0 : ends ?? (subscription.cancel_at_period_end === undefined && subscription.cancel_at === undefined ? null : 0),
  };
}

async function planEvent(db: D1Database, event: StripeEvent, readPlan: AuthoritativeReader): Promise<EventPlan> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as { customer?: string; metadata?: { userId?: string } };
      const userId = session.metadata?.userId;
      if (!userId || !session.customer) return { precondition: ALWAYS, effects: [] };
      const user = await db.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ?`).bind(userId).first<AccountRow>();
      if (!user) return { precondition: ALWAYS, effects: [] };
      // Checkout is what links the customer, so it replaces any earlier id.
      return planAccount(db, user, session.customer, "replace", [], readPlan);
    }

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const subscription = event.data.object as {
        id?: string;
        customer?: string;
        status?: string;
        metadata?: { userId?: string };
      } & Partial<StripeSubscription>;
      const deleted = event.type === "customer.subscription.deleted";
      const status = deleted ? "canceled" : (subscription.status ?? null);
      const state: SubscriptionState = {
        subscriptionId: typeof subscription.id === "string" ? subscription.id : null,
        // past_due, unpaid, incomplete and canceled all fall back to free.
        tier: deleted ? FREE_PLAN : tierFor(status, subscription.items?.data?.[0]?.price?.lookup_key),
        status,
        at: Number.isSafeInteger(event.created) ? (event.created as number) : null,
        ...subscriptionDates(subscription, deleted),
      };
      const customer = subscription.customer;

      // Prefer the customer id, falling back to the userId carried in metadata
      // for the window before checkout.session.completed has linked the two.
      let user = customer
        ? await db.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE stripe_customer_id = ?`).bind(customer).first<AccountRow>()
        : null;
      if (!user && subscription.metadata?.userId)
        user = await db.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ?`).bind(subscription.metadata.userId).first<AccountRow>();

      if (user) return planAccount(db, user, customer ?? null, "keep", [state], readPlan);

      if (!customer) {
        console.error("Subscription event could not be attributed to a user", { status });
        return { precondition: ALWAYS, effects: [] };
      }
      // No account holds this customer yet. Keep the event until one does:
      // acknowledging it without a trace would lose it, since a replay of the
      // same id is then a duplicate. The receipt is refused if the customer is
      // linked meanwhile, and the event is planned again against that account.
      return {
        pending: true,
        precondition: { sql: "NOT EXISTS (SELECT 1 FROM users WHERE stripe_customer_id = ?)", args: [customer] },
        effects: [
          {
            sql: `INSERT OR IGNORE INTO stripe_pending_events
                    (event_id, customer_id, subscription_id, created, tier, status, plan, period_start, period_end, ends_at, received_at)
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE 1`,
            args: [event.id, customer, state.subscriptionId, state.at, state.tier, state.status, state.plan, state.periodStart, state.periodEnd, state.endsAt, now()],
          },
        ],
      };
    }

    default:
      // Unhandled event types are acknowledged, not errored: returning non-2xx
      // makes Stripe retry an event we will never act on.
      return { precondition: ALWAYS, effects: [] };
  }
}

/**
 * Plan the one account write for an event attributed to `user`.
 *
 * `incoming` is the event's own subscription state, if it carries one. Events
 * kept pending for the same customer are folded in when this write is the one
 * that links (or already holds) that customer, and are removed with it.
 */
async function planAccount(
  db: D1Database,
  user: AccountRow,
  customer: string | null,
  link: "replace" | "keep",
  incoming: SubscriptionState[],
  readPlan: AuthoritativeReader,
): Promise<EventPlan> {
  const linked = customer === null ? user.stripe_customer_id : link === "replace" ? customer : (user.stripe_customer_id ?? customer);

  // Pending events are watched only when this account holds, or is about to
  // hold, the customer they were stored under.
  const watched = customer !== null && linked === customer ? customer : null;
  const pending =
    watched !== null
      ? (
          await db
            .prepare("SELECT seq, subscription_id, created, tier, status, plan, period_start, period_end, ends_at FROM stripe_pending_events WHERE customer_id = ? ORDER BY seq")
            .bind(watched)
            .all<PendingRow>()
        ).results
      : [];
  const lastPending = pending.length ? pending[pending.length - 1].seq : null;

  const stored: PlanState = {
    tier: user.subscription_tier as Tier, status: user.subscription_status, at: user.subscription_event_at, plan: null,
    periodStart: user.plan_period_start, periodEnd: user.plan_period_end, endsAt: user.plan_ends_at,
  };
  const next = await resolveState(
    stored,
    [...pending.map((row) => ({ subscriptionId: row.subscription_id, tier: row.tier, status: row.status, at: row.created, plan: row.plan, periodStart: row.period_start, periodEnd: row.period_end, endsAt: row.ends_at })), ...incoming],
    linked,
    readPlan,
  );

  const effects: Fragment[] = [];
  if (next) {
    // The first failed payment starts the grace period; the next one does not restart it.
    const late = next.status === "past_due";
    const lateSince = !late ? null : (user.subscription_status === "past_due" ? user.past_due_since : null) ?? next.at;
    effects.push({
      sql: `UPDATE users SET stripe_customer_id = ?, subscription_tier = ?, subscription_status = ?,
              subscription_event_at = ?, plan_period_start = ?, plan_period_end = ?, plan_ends_at = ?,
              past_due_since = ?, past_due_tier = ?, updated_at = ? WHERE id = ?`,
      args: [linked, next.tier, next.status, next.at, next.periodStart, next.periodEnd, next.endsAt,
        lateSince, late ? next.plan ?? user.past_due_tier : null, now(), user.id],
    });
    if (late && user.subscription_status !== "past_due") effects.push(paymentFailedNotice(user.id, lateSince));
    // Paid for in a checkout page that was still open when the account was asked to be deleted.
    if (next.endsAt === 0 && next.status !== "canceled") effects.push(renewsWhileLeaving(user.id));
  } else if (linked !== user.stripe_customer_id) {
    effects.push({
      sql: "UPDATE users SET stripe_customer_id = ?, updated_at = ? WHERE id = ?",
      args: [linked, now(), user.id],
    });
  }
  if (lastPending !== null) {
    effects.push({
      sql: "DELETE FROM stripe_pending_events WHERE customer_id = ? AND seq <= ?",
      args: [watched, lastPending],
    });
  }

  return {
    // The plan was made from this account row and these pending events. If
    // another delivery changed either first, write nothing and plan again.
    precondition: {
      sql: `EXISTS (SELECT 1 FROM users WHERE id = ? AND subscription_event_at IS ? AND stripe_customer_id IS ?
                      AND subscription_tier = ? AND subscription_status IS ? AND plan_period_end IS ? AND plan_ends_at IS ?)
            AND (SELECT MAX(seq) FROM stripe_pending_events WHERE customer_id IS ?) IS ?`,
      args: [
        user.id,
        user.subscription_event_at,
        user.stripe_customer_id,
        user.subscription_tier,
        user.subscription_status,
        user.plan_period_end,
        user.plan_ends_at,
        watched,
        lastPending,
      ],
    },
    effects,
  };
}

/** Stripe's own account of a customer's plan. */
type AuthoritativeReader = (customer: string) => Promise<Omit<PlanState, "at">>;

const CUSTOMER_ID = /^cus_[A-Za-z0-9_]+$/;

/**
 * Read a customer's plan from all of their subscriptions, not only the one an
 * event names: two events that tie can be about different subscriptions (one
 * cancelled, one started). A paying subscription wins over one that is not,
 * then the higher tier, then the newer subscription.
 */
async function leadingSubscription(stripeKey: string, customer: string): Promise<{ tier: Tier; status: string; subscription: StripeSubscription }> {
  const list = await listCustomerSubscriptions(stripeKey, customer);
  const subscriptions = Array.isArray(list?.data) ? list.data : [];
  if (
    !subscriptions.length ||
    list.has_more ||
    subscriptions.some((subscription) => typeof subscription?.status !== "string" || subscription.customer !== customer)
  ) {
    throw new ApiError(502, "Payment provider returned unexpected subscriptions");
  }
  const ranked = subscriptions.map((subscription) => {
    const paying = subscription.status === "active" || subscription.status === "trialing";
    const tier = tierFor(subscription.status, subscription.items?.data?.[0]?.price?.lookup_key);
    const created = Number.isSafeInteger(subscription.created) ? (subscription.created as number) : 0;
    return { tier, status: subscription.status, paying, created, id: String(subscription.id), subscription };
  });
  // A total order, so the answer does not depend on the order of the list.
  ranked.sort(
    (a, b) =>
      Number(b.paying) - Number(a.paying) ||
      planRank(b.tier) - planRank(a.tier) ||
      b.created - a.created ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return ranked[0];
}

/** The result is remembered for the delivery, so re-planning does not read Stripe again. */
function authoritativeReader(stripeKey: string | undefined): AuthoritativeReader {
  const reads = new Map<string, Promise<Omit<PlanState, "at">>>();
  return (customer) => {
    let read = reads.get(customer);
    if (!read) {
      read = (async () => {
        if (!stripeKey) throw capabilityRefused("Billing is not configured", "billing.webhook", "setting_missing");
        const { tier, status, subscription } = await leadingSubscription(stripeKey, customer);
        return { tier, status, ...subscriptionDates(subscription, status === "canceled") };
      })();
      reads.set(customer, read);
    }
    return read;
  };
}

/**
 * Decide what the account's plan becomes, or null to leave it as stored.
 *
 * Stripe does not deliver in order, and `created` has one-second resolution,
 * so two different changes can carry the same timestamp. A strictly newer
 * event wins and a strictly older one is stale. Anything else — events that
 * tie with each other or with the stored state while saying different things,
 * or an event with no timestamp against a dated account — is not decided by
 * delivery order: the customer's subscriptions are read back from Stripe and
 * that is applied. Both delivery orders therefore end on the same plan.
 *
 * Not covered: an event with no timestamp against an account that has never
 * stored one is applied on arrival. Stripe always sends `created`.
 */
async function resolveState(
  stored: PlanState,
  candidates: SubscriptionState[],
  customer: string | null,
  readPlan: AuthoritativeReader,
): Promise<PlanState | null> {
  if (!candidates.length) return null;
  // A date that one of them does not give is no disagreement.
  const same = (a: PlanState, b: PlanState) =>
    a.tier === b.tier && a.status === b.status && DATES.every((key) => a[key] === null || b[key] === null || a[key] === b[key]);
  /** The first, with any date it lacks taken from the second. */
  const fill = (a: PlanState, b: PlanState): PlanState => ({ ...a, ...Object.fromEntries(DATES.map((key) => [key, a[key] ?? b[key]])) });

  let at: number | null;
  if (candidates.some((candidate) => candidate.at === null)) {
    // Nothing to order an undated event against but a never-dated account.
    if (candidates.length === 1 && stored.at === null) return candidates[0];
    at = candidates.reduce<number | null>((max, c) => (c.at !== null && (max === null || c.at > max) ? c.at : max), stored.at);
  } else {
    const newest = Math.max(...candidates.map((candidate) => candidate.at as number));
    if (stored.at !== null && newest < stored.at) return null;
    const contenders = candidates.filter((candidate) => candidate.at === newest);
    at = newest;
    const agree = contenders.every((candidate) => same(candidate, contenders[0]));
    const tiesStored = stored.at !== null && newest === stored.at;
    const merged = contenders.reduce<PlanState>(fill, contenders[0]);
    if (agree && !tiesStored) return merged;
    if (agree && same(merged, stored)) return DATES.some((key) => stored[key] === null && merged[key] !== null) ? fill(merged, stored) : null;
  }

  // Left unclaimed (non-2xx), so the event is retried rather than guessed at.
  // The id goes into a Stripe URL, so it must look like one.
  if (!customer || !CUSTOMER_ID.test(customer)) {
    throw badRequest("Subscription event order is ambiguous and it names no usable customer");
  }
  return { ...(await readPlan(customer)), at };
}

export default billing;
