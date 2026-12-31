/**
 * Minimal Stripe client for Workers.
 *
 * Uses the REST API directly rather than the Node SDK: the SDK pulls in a large
 * dependency tree and its synchronous crypto path does not work in Workers.
 * Signature verification here uses WebCrypto.
 */
import { planOf, type PlanId } from "../../shared/plans";
import { ApiError } from "../lib/errors";

const STRIPE_API = "https://api.stripe.com/v1";

type StripeSettings = { STRIPE_SECRET_KEY?: string; STRIPE_WEBHOOK_SECRET?: string; STRIPE_LIVE?: string };
const keyMode = (key?: string) => /^(?:sk|rk)_(test|live)_\S+$/.exec(key?.trim() ?? "")?.[1];
export const usableStripeKey = (key?: string) => !!keyMode(key);
export const usableWebhookSecret = (secret?: string) => /^whsec_\S+$/.test(secret?.trim() ?? "");
/**
 * Settings that keep payment off: absent, blank, swapped, or a key of the wrong
 * mode. Real payments need STRIPE_LIVE = "on" as well as a live key, and then a
 * test key is refused too: test cards must not buy a plan where people pay.
 * Read from the values alone, so checking never contacts Stripe.
 */
export function unusableCheckoutSettings(env: StripeSettings): string[] {
  const mode = keyMode(env.STRIPE_SECRET_KEY), unusable: string[] = [];
  if (!mode) unusable.push("STRIPE_SECRET_KEY");
  else if ((mode === "live") !== (env.STRIPE_LIVE === "on")) unusable.push("STRIPE_LIVE");
  if (!usableWebhookSecret(env.STRIPE_WEBHOOK_SECRET)) unusable.push("STRIPE_WEBHOOK_SECRET");
  return unusable;
}

export interface StripeSubscription {
  id: string;
  status: string;
  customer: string;
  /** Unix seconds when the subscription was created. */
  created?: number;
  /** Since the API of March 2025 the paid period is on each item instead. */
  current_period_start?: number;
  current_period_end?: number;
  cancel_at?: number | null;
  cancel_at_period_end?: boolean;
  /** Set when a later change of plan, or an end, is already planned. */
  schedule?: unknown;
  /** Set while no invoice is collected. */
  pause_collection?: unknown;
  discount?: unknown;
  discounts?: unknown[];
  automatic_tax?: { enabled?: boolean };
  items: {
    data: Array<{
      quantity?: number;
      current_period_start?: number;
      current_period_end?: number;
      price: {
        id: string; lookup_key?: string | null; product: string; unit_amount?: number | null; currency?: string;
        recurring?: { interval?: string; interval_count?: number } | null;
      };
    }>;
  };
}

export interface StripeEvent {
  id: string;
  type: string;
  /** Unix seconds when Stripe created the event; orders subscription changes. */
  created?: number;
  /** False for an event from Stripe's test mode. */
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

const STRIPE_TIMEOUT_MS = 15_000;

/**
 * One request to Stripe. A read is tried a second time when Stripe did not answer
 * or was at fault. A write is not: its caller repeats it with the same
 * idempotency key. Stripe's own message is never passed on: it can name the
 * customer. `missing` is the answer when Stripe has no such record.
 */
async function stripeRequest<T>(
  secretKey: string,
  path: string,
  init: { method?: string; body?: Record<string, string>; idempotencyKey?: string; missing?: T } = {},
): Promise<T> {
  const method = init.method ?? "GET";
  const attempts = method === "GET" ? 2 : 1;
  for (let attempt = 1; ; attempt++) {
    let response: Response | null = null;
    try {
      response = await fetch(`${STRIPE_API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
          ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
        },
        body: init.body ? new URLSearchParams(init.body).toString() : undefined,
        signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
      });
      if (response.ok) return (await response.json()) as T;
    } catch {
      // No answer, or one that broke off.
    }
    if (attempt < attempts && (!response || response.ok || response.status >= 500)) continue;
    if (!response || response.ok) {
      console.error("Stripe did not answer", { attempts: attempt });
      throw new ApiError(504, "The payment provider did not answer. Try again in a moment.");
    }
    if (response.status === 404 && init.missing !== undefined) return init.missing;
    const failure = (await response.json().catch(() => null)) as { error?: { type?: unknown; code?: unknown } } | null;
    const name = (value: unknown) => (typeof value === "string" && /^[a-z_]{1,60}$/.test(value) ? value : null);
    console.error("Stripe request failed", { status: response.status, type: name(failure?.error?.type), code: name(failure?.error?.code) });
    if (response.status === 429) throw new ApiError(503, "The payment provider is busy. Try again in a moment.");
    throw new ApiError(502, "Payment provider request failed");
  }
}

/**
 * Verify a webhook signature.
 *
 * Follows Stripe's scheme: the header carries a timestamp and one or more v1
 * HMAC-SHA256 signatures over "{timestamp}.{payload}". Rejecting old timestamps
 * is what stops a captured request being replayed later.
 */
export async function verifyWebhookSignature(
  payload: string,
  header: string,
  secret: string,
  toleranceSeconds = 300,
): Promise<StripeEvent> {
  // A header can carry several v1 signatures while a webhook secret is being
  // rolled; any one that matches is enough, as in Stripe's own libraries.
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === "t") timestamp = rest.join("=");
    else if (key === "v1") signatures.push(rest.join("="));
  }
  if (!timestamp || !signatures.length) {
    throw new ApiError(400, "Invalid signature header");
  }

  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(age) || age > toleranceSeconds) {
    throw new ApiError(400, "Signature timestamp outside tolerance");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  );
  const expected = [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  if (!signatures.some((signature) => timingSafeEqual(expected, signature))) {
    throw new ApiError(400, "Signature mismatch");
  }

  return JSON.parse(payload) as StripeEvent;
}

/** Constant-time comparison, so a wrong signature can't be probed byte by byte. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function createCheckoutSession(
  secretKey: string,
  params: {
    priceId: string;
    successUrl: string;
    cancelUrl: string;
    customerId?: string | null;
    email?: string | null;
    userId: string;
    expiresAt: number;
    idempotencyKey: string;
  },
): Promise<{ id: string; url: string }> {
  const body: Record<string, string> = {
    mode: "subscription",
    "line_items[0][price]": params.priceId,
    "line_items[0][quantity]": "1",
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    expires_at: String(params.expiresAt),
    // Carried through to the webhook so the subscription can be attributed to
    // a user without trusting anything the client sends back.
    "metadata[userId]": params.userId,
    "subscription_data[metadata][userId]": params.userId,
  };

  if (params.customerId) {
    body.customer = params.customerId;
  } else if (params.email) {
    body.customer_email = params.email;
  }

  return stripeRequest(secretKey, "/checkout/sessions", { method: "POST", body, idempotencyKey: params.idempotencyKey });
}

export interface CheckoutSession {
  id: string;
  status: "open" | "complete" | "expired" | null;
  customer: string | null;
  subscription: string | null;
}

/** Null when the account behind this key has no such page. */
export function getCheckoutSession(secretKey: string, id: string): Promise<CheckoutSession | null> {
  return stripeRequest<CheckoutSession | null>(secretKey, `/checkout/sessions/${encodeURIComponent(id)}`, { missing: null });
}

/**
 * The plan checkouts of one user that Stripe created in a period (Unix seconds).
 * Null when the list could not be read to its end: then nothing is known.
 */
export async function planCheckoutsOf(
  secretKey: string,
  params: { userId: string; from: number; to: number },
): Promise<CheckoutSession[] | null> {
  type Listed = CheckoutSession & { mode?: string; metadata?: Record<string, string> | null };
  const found: CheckoutSession[] = [];
  let after = "";
  for (let page = 0; page < 10; page++) {
    const next = await stripeRequest<{ data?: Listed[]; has_more?: boolean }>(
      secretKey, `/checkout/sessions?created[gte]=${params.from}&created[lte]=${params.to}&limit=100${after}`);
    if (!Array.isArray(next.data) || typeof next.has_more !== "boolean") return null;
    found.push(...next.data.filter((session) => session.mode === "subscription" && session.metadata?.userId === params.userId));
    if (!next.has_more) return found;
    const last = next.data[next.data.length - 1]?.id;
    if (typeof last !== "string") return null;
    after = `&starting_after=${encodeURIComponent(last)}`;
  }
  return null;
}

export async function createPortalSession(
  secretKey: string,
  customerId: string,
  returnUrl: string,
  /** Which switches and proration the portal allows (#1279). Without it, Stripe's default is used. */
  configuration?: string,
): Promise<{ id: string; url: string }> {
  return stripeRequest(secretKey, "/billing_portal/sessions", {
    method: "POST",
    body: { customer: customerId, return_url: returnUrl, ...(configuration ? { configuration } : {}) },
  });
}

/**
 * Every active price with its product. Stripe answers at most 100 at a time.
 * A list that cannot be read to its end is refused: a price missing from it would
 * make a plan look unavailable, or free, when it is not.
 */
export async function listPrices(secretKey: string): Promise<{ data: unknown[] }> {
  const data: unknown[] = [];
  const seen = new Set<unknown>();
  let after = "";
  for (let page = 0; page < 10; page++) {
    const next = await stripeRequest<{ data: Array<{ id?: unknown }>; has_more?: boolean }>(
      secretKey, `/prices?active=true&expand[]=data.product&limit=100${after}`);
    data.push(...next.data);
    if (!next.has_more) return { data };
    const last = next.data[next.data.length - 1]?.id;
    if (typeof last !== "string" || seen.has(last)) break;
    seen.add(last);
    after = `&starting_after=${encodeURIComponent(last)}`;
  }
  console.error("Stripe's price list could not be read to its end", { prices: data.length });
  throw new ApiError(502, "The price list could not be read. Try again in a moment.");
}

/** Stripe's own record of what happened between two times. Kept there for 30 days. */
export async function listEvents(secretKey: string, types: string[], from: number, to: number): Promise<{ data: StripeEvent[]; complete: boolean }> {
  const data: StripeEvent[] = [];
  const query = `${types.map((type) => `types[]=${encodeURIComponent(type)}`).join("&")}&created[gte]=${from}&created[lte]=${to}&limit=100`;
  let after = "";
  for (let page = 0; page < 20; page++) {
    const next = await stripeRequest<{ data: StripeEvent[]; has_more?: boolean }>(secretKey, `/events?${query}${after}`);
    data.push(...next.data);
    const last = next.data[next.data.length - 1]?.id;
    if (!next.has_more) return { data, complete: true };
    if (!last) break;
    after = `&starting_after=${encodeURIComponent(last)}`;
  }
  return { data, complete: false };
}

/** The lookup key of one price. Null for a price without one. */
export async function priceLookupKey(secretKey: string, priceId: string): Promise<string | null> {
  return (await stripeRequest<{ lookup_key?: string | null }>(secretKey, `/prices/${encodeURIComponent(priceId)}`)).lookup_key ?? null;
}

/** The payment that paid an invoice. Null when it was paid outside Stripe. */
export async function invoicePayment(secretKey: string, invoiceId: string): Promise<string | null> {
  type Payment = { status?: string; payment?: { payment_intent?: string | { id: string } } };
  const { payments } = await stripeRequest<{ payments?: { data: Payment[] } }>(secretKey, `/invoices/${encodeURIComponent(invoiceId)}?expand[]=payments`);
  const intent = payments?.data.find((p) => p.status === "paid" && p.payment?.payment_intent)?.payment?.payment_intent;
  return typeof intent === "string" ? intent : intent?.id ?? null;
}

/** A new customer record, for an account that has none. */
export async function createCustomer(secretKey: string, params: { userId: string; email: string | null; idempotencyKey: string }): Promise<string> {
  return (await stripeRequest<{ id: string }>(secretKey, "/customers", {
    method: "POST",
    idempotencyKey: params.idempotencyKey,
    body: { "metadata[userId]": params.userId, ...(params.email ? { email: params.email } : {}) },
  })).id;
}

/** A one-off purchase of credits. The operation id makes a repeated request the same session. */
export function createTopUpSession(
  secretKey: string,
  params: { userId: string; operationId: string; packId: string; priceId: string; customerId: string; successUrl: string; cancelUrl: string },
): Promise<{ id: string; url: string | null }> {
  const metadata = { userId: params.userId, packId: params.packId, purpose: "credit_top_up" };
  return stripeRequest(secretKey, "/checkout/sessions", {
    method: "POST",
    idempotencyKey: `scenographist-top-up-${params.userId}-${params.operationId}`,
    body: {
      mode: "payment",
      "line_items[0][price]": params.priceId,
      "line_items[0][quantity]": "1",
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
      client_reference_id: params.userId,
      customer: params.customerId,
      ...Object.fromEntries(Object.entries(metadata).flatMap(([key, value]) => [
        [`metadata[${key}]`, value], [`payment_intent_data[metadata][${key}]`, value],
      ])),
    },
  });
}

/** One payment page with its payment, to see how a purchase ended. Null when Stripe has no such page. */
export function getTopUpSession(secretKey: string, id: string): Promise<Record<string, unknown> | null> {
  return stripeRequest<Record<string, unknown> | null>(
    secretKey, `/checkout/sessions/${encodeURIComponent(id)}?expand[]=payment_intent`, { missing: null });
}

export async function getSubscription(
  secretKey: string,
  subscriptionId: string,
): Promise<StripeSubscription> {
  return stripeRequest(secretKey, `/subscriptions/${subscriptionId}`);
}

/** Whether a subscription renews at the end of the period already paid for. Repeating it changes nothing. */
export const setSubscriptionRenewal = (secretKey: string, subscriptionId: string, renews: boolean): Promise<StripeSubscription> =>
  stripeRequest(secretKey, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "POST", body: { cancel_at_period_end: String(!renews) } });

/** End a subscription at once, without a refund. */
export const cancelSubscriptionNow = (secretKey: string, subscriptionId: string): Promise<StripeSubscription> =>
  stripeRequest(secretKey, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "DELETE" });

/**
 * Every subscription of one customer, cancelled ones included, newest first.
 * One page only: the caller refuses a customer with more than 100.
 */
export async function listCustomerSubscriptions(
  secretKey: string,
  customerId: string,
): Promise<{ data: StripeSubscription[]; has_more?: boolean }> {
  return stripeRequest(secretKey, `/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=100`);
}

/**
 * Map a Stripe price to a plan tier.
 *
 * Price lookup keys are the mapping: set `concept`, `studio` or `production` as
 * the lookup key on each price in the Stripe dashboard. Anything unrecognised
 * falls back to the free tier rather than granting access by accident.
 */
export const tierFromLookupKey = (lookupKey: string | null | undefined): PlanId => planOf(lookupKey);
