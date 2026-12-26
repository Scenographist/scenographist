/**
 * Minimal Stripe client for Workers.
 *
 * Uses the REST API directly rather than the Node SDK: the SDK pulls in a large
 * dependency tree and its synchronous crypto path does not work in Workers.
 * Signature verification here uses WebCrypto.
 */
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
  items: { data: Array<{ price: { id: string; lookup_key?: string | null; product: string } }> };
}

export interface StripeEvent {
  id: string;
  type: string;
  /** Unix seconds when Stripe created the event; orders subscription changes. */
  created?: number;
  data: { object: Record<string, unknown> };
}

async function stripeRequest<T>(
  secretKey: string,
  path: string,
  init: { method?: string; body?: Record<string, string>; idempotencyKey?: string } = {},
): Promise<T> {
  const response = await fetch(`${STRIPE_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
      ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
    },
    body: init.body ? new URLSearchParams(init.body).toString() : undefined,
  });

  if (!response.ok) {
    console.error("Stripe request failed", { status: response.status });
    throw new ApiError(502, "Payment provider request failed");
  }

  return (await response.json()) as T;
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

export function getCheckoutSession(secretKey: string, id: string) {
  return stripeRequest<{ id: string; status: "open" | "complete" | "expired" | null; customer: string | null; subscription: string | null }>(
    secretKey, `/checkout/sessions/${encodeURIComponent(id)}`,
  );
}

export async function createPortalSession(
  secretKey: string,
  customerId: string,
  returnUrl: string,
): Promise<{ id: string; url: string }> {
  return stripeRequest(secretKey, "/billing_portal/sessions", {
    method: "POST",
    body: { customer: customerId, return_url: returnUrl },
  });
}

export async function listPrices(secretKey: string): Promise<{ data: unknown[] }> {
  return stripeRequest(secretKey, "/prices?active=true&expand[]=data.product&limit=20");
}

export async function getSubscription(
  secretKey: string,
  subscriptionId: string,
): Promise<StripeSubscription> {
  return stripeRequest(secretKey, `/subscriptions/${subscriptionId}`);
}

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
export function tierFromLookupKey(
  lookupKey: string | null | undefined,
): "concept" | "studio" | "production" {
  switch (lookupKey) {
    case "production":
      return "production";
    case "studio":
      return "studio";
    default:
      return "concept";
  }
}
