import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { badRequest, capabilityRefused, ApiError } from "../lib/errors";
import { parseBody } from "./projects";
import { now } from "../lib/ids";
import {
  createCheckoutSession,
  createPortalSession,
  listPrices,
  verifyWebhookSignature,
  tierFromLookupKey,
  type StripeEvent,
} from "../services/stripe";

const billing = new Hono<AppEnv>();

function requireStripe(secret: string | undefined): string {
  if (!secret) throw capabilityRefused("Billing is not configured", "billing.checkout", "setting_missing");
  return secret;
}

billing.get("/api/stripe/prices", async (c) => {
  const prices = await listPrices(requireStripe(c.env.STRIPE_SECRET_KEY));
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
  const prices = await listPrices(requireStripe(c.env.STRIPE_SECRET_KEY));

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
billing.post("/api/stripe/checkout", async (c) => {
  const secret = requireStripe(c.env.STRIPE_SECRET_KEY);
  const user = c.get("user");
  const body = await parseBody(await c.req.json().catch(() => null), checkoutSchema);
  // A second Checkout would start a second subscription and bill twice. Plan
  // changes, payment problems and cancellation go through the billing portal.
  if (user.subscriptionStatus && LIVE_SUBSCRIPTION_STATUSES.has(user.subscriptionStatus)) {
    throw new ApiError(409, "You already have a subscription. Change or cancel it in billing.");
  }

  const origin = new URL(c.req.url).origin;
  const session = await createCheckoutSession(secret, {
    priceId: body.priceId,
    successUrl: `${origin}/projects?checkout=success`,
    cancelUrl: `${origin}/projects?checkout=cancelled`,
    customerId: user.stripeCustomerId,
    email: user.email,
    userId: user.id,
  });

  return c.json({ url: session.url });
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
  const session = await createPortalSession(secret, user.stripeCustomerId, `${origin}/projects`);
  return c.json({ url: session.url });
});

/**
 * Stripe webhook.
 *
 * This is the only writer of subscription state. The tier a user gets is
 * whatever Stripe reports here — never what a client claims.
 */
billing.post("/api/stripe/webhook", async (c) => {
  const secret = c.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw capabilityRefused("Billing is not configured", "billing.webhook", "setting_missing");

  const signature = c.req.header("stripe-signature");
  if (!signature) throw badRequest("Missing stripe-signature header");

  // Read the raw body: any reserialization would change the bytes the
  // signature was computed over.
  const payload = await c.req.text();
  const event = await verifyWebhookSignature(payload, signature, secret);
  if (typeof event?.id !== "string" || typeof event.type !== "string") throw badRequest("Invalid event");

  // A redelivered or replayed event (same id) has already been acted on.
  const seen = await c.env.DB.prepare("SELECT 1 AS ok FROM stripe_events WHERE id = ?").bind(event.id).first();
  if (seen) return c.json({ received: true, duplicate: true });

  const mutation = await eventMutation(c.env.DB, event);
  // Claim and apply in one transaction. A failure rolls both back, and a
  // concurrent duplicate must win the unique receipt before it can mutate.
  const [claimed] = await c.env.DB.batch([
    c.env.DB.prepare("INSERT OR IGNORE INTO stripe_events (id, type, created, processed_at) VALUES (?, ?, ?, ?)").bind(
      event.id,
      event.type,
      Number.isSafeInteger(event.created) ? event.created : null,
      now(),
    ),
    ...(mutation ? [mutation] : []),
    c.env.DB.prepare("DELETE FROM stripe_events WHERE processed_at < ?").bind(
      new Date(Date.now() - STRIPE_EVENT_RETENTION_DAYS * 86_400_000).toISOString(),
    ),
  ]);
  return c.json(claimed.meta.changes ? { received: true } : { received: true, duplicate: true });
});

/** Stripe retries for up to three days; replays within this window are ignored. */
export const STRIPE_EVENT_RETENTION_DAYS = 30;

/** At most one mutation, executed immediately after the unique receipt claim. */
async function eventMutation(db: D1Database, event: StripeEvent): Promise<D1PreparedStatement | null> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as {
        customer?: string;
        subscription?: string;
        metadata?: { userId?: string };
      };
      const userId = session.metadata?.userId;
      if (!userId || !session.customer) return null;

      return db
        .prepare("UPDATE users SET stripe_customer_id = ?, updated_at = ? WHERE id = ? AND changes() > 0")
        .bind(session.customer, now(), userId);
    }

    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const subscription = event.data.object as {
        customer?: string;
        status?: string;
        metadata?: { userId?: string };
        items?: { data?: Array<{ price?: { lookup_key?: string | null } }> };
      };

      const lookupKey = subscription.items?.data?.[0]?.price?.lookup_key ?? null;
      // Only a subscription that is actually paying grants a tier; past_due,
      // unpaid and incomplete all fall back to free.
      const active = subscription.status === "active" || subscription.status === "trialing";
      const tier = active ? tierFromLookupKey(lookupKey) : "concept";

      return subscriptionMutation(db, subscription, tier, event.created);
    }

    case "customer.subscription.deleted": {
      const subscription = event.data.object as {
        customer?: string;
        metadata?: { userId?: string };
      };
      return subscriptionMutation(db, { ...subscription, status: "canceled" }, "concept", event.created);
    }

    default:
      // Unhandled event types are acknowledged, not errored: returning non-2xx
      // makes Stripe retry an event we will never act on.
      return null;
  }
}

async function subscriptionMutation(
  db: D1Database,
  subscription: { customer?: string; status?: string; metadata?: { userId?: string } },
  tier: "concept" | "studio" | "production",
  created?: number,
): Promise<D1PreparedStatement | null> {
  const { customer, status, metadata } = subscription;

  // Prefer the customer id, falling back to the userId carried in metadata for
  // the window before checkout.session.completed has linked the two.
  let user = customer
    ? await db.prepare("SELECT id FROM users WHERE stripe_customer_id = ?").bind(customer).first<{ id: string }>()
    : null;
  if (!user && metadata?.userId)
    user = await db.prepare("SELECT id FROM users WHERE id = ?").bind(metadata.userId).first<{ id: string }>();
  if (!user) {
    console.error("Subscription event could not be attributed to a user", { status });
    return null;
  }

  // An event older than the newest one already applied is stale: Stripe does
  // not deliver in order, and applying it would revert a newer plan.
  const at = Number.isSafeInteger(created) ? (created as number) : null;
  return db
    .prepare(
      `UPDATE users SET stripe_customer_id = COALESCE(stripe_customer_id, ?), subscription_tier = ?,
         subscription_status = ?, subscription_event_at = COALESCE(?, subscription_event_at), updated_at = ?
       WHERE id = ? AND changes() > 0 AND (? IS NULL OR subscription_event_at IS NULL OR subscription_event_at <= ?)`,
    )
    .bind(customer ?? null, tier, status ?? null, at, now(), user.id, at, at);
}

export default billing;
