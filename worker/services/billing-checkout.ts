import { z } from "zod";
import { hashToken } from "../auth/session";
import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import type { PendingCheckout } from "../../shared/billing-status";
import { createCheckoutSession, getCheckoutSession, getSubscription, planCheckoutsOf, type CheckoutSession } from "./stripe";
import { checkoutRoot } from "../lib/storage-keys";

const CHECKOUT_LIFETIME_SECONDS = 60 * 60;
const attemptSchema = z.object({
  id: z.uuid(),
  priceId: z.string(),
  successUrl: z.string(),
  cancelUrl: z.string(),
  customerId: z.string().nullable(),
  email: z.string().nullable(),
  userId: z.string(),
  expiresAt: z.number().int(),
  credentialDigest: z.string(),
  session: z.object({ id: z.string(), url: z.string() }).nullable(),
}).strict();
type Attempt = z.infer<typeof attemptSchema>;
type Start = Pick<Attempt, "priceId" | "successUrl" | "cancelUrl" | "customerId" | "email" | "userId">;

const pending = () => new ApiError(409, "A previous checkout still needs to be resolved. Open the original checkout or use billing.");
const unreadable = () => new ApiError(503, "Payment is unavailable while the checkout status is being checked.");

/** Whether one payment page can no longer lead, or has not led, to a subscription that still bills. */
async function isOver(secret: string, remote: CheckoutSession, currentCustomerId: string | null) {
  if (remote.status === "expired") return true;
  if (remote.status !== "complete" || !remote.subscription || !currentCustomerId || remote.customer !== currentCustomerId) return false;
  const subscription = await getSubscription(secret, remote.subscription);
  return subscription.id === remote.subscription && subscription.customer === currentCustomerId
    && (subscription.status === "canceled" || subscription.status === "incomplete_expired");
}

/** Stripe's clock and ours may differ by this much. */
const CLOCK_MARGIN_SECONDS = 5 * 60;

/** Whether Stripe says that an attempt whose hour has passed was not a purchase. */
async function canReplace(secret: string, attempt: Attempt, currentCustomerId: string | null) {
  if (attempt.session) {
    const remote = await getCheckoutSession(secret, attempt.session.id);
    return remote?.id === attempt.session.id && await isOver(secret, remote, currentCustomerId);
  }
  // Stripe's reply was lost, so ask what it created in that hour. A page it did create was never
  // handed out: its address is only given to the buyer after it has been stored here.
  const remotes = await planCheckoutsOf(secret, {
    userId: attempt.userId, from: attempt.expiresAt - CHECKOUT_LIFETIME_SECONDS - CLOCK_MARGIN_SECONDS, to: attempt.expiresAt,
  });
  if (!remotes) return false;
  for (const remote of remotes) if (!await isOver(secret, remote, currentCustomerId)) return false;
  return true;
}

/**
 * Whether an attempt begun with another key can be judged with this one. A payment page has the
 * same id under every key of its Stripe account and mode, and is unknown to all others.
 * Without a page, the same request must not be sent again under another key while it can still count.
 */
async function sameAccount(secret: string, attempt: Attempt, clock: number) {
  if (!attempt.session) return attempt.expiresAt <= clock;
  return (await getCheckoutSession(secret, attempt.session.id))?.id === attempt.session.id;
}

/** At most one unresolved Checkout per account. Pending state precedes the remote request.
 * A lost reply is retried with the original provider idempotency key and body.
 */
export async function startBillingCheckout(
  bucket: Env["BUCKET"],
  secret: string,
  input: Start,
  validatePrice: () => Promise<void>,
) {
  const key = checkoutRoot(input.userId);
  const credentialDigest = await hashToken(secret);
  let attempt: Attempt | undefined;
  let validator: string | undefined;
  for (let retry = 0; retry < 4; retry++) {
    const object = await bucket.get(key);
    const previous = object && attemptSchema.safeParse(await object.json().catch(() => null));
    if (previous && !previous.success) throw unreadable();
    const clock = Math.floor(Date.now() / 1000);
    if (previous?.success) {
      if (previous.data.credentialDigest !== credentialDigest && !await sameAccount(secret, previous.data, clock)) throw unreadable();
      if (previous.data.expiresAt > clock) {
        if (previous.data.priceId !== input.priceId) throw pending();
        // The plan may have been withdrawn since: do not hand its payment page out again.
        await validatePrice();
        attempt = previous.data;
        validator = object!.etag;
        break;
      }
      // An uncertain or completed checkout cannot rotate based on the clock alone.
      if (!await canReplace(secret, previous.data, input.customerId)) throw pending();
    }
    await validatePrice();
    const candidate: Attempt = { ...input, id: crypto.randomUUID(), credentialDigest, expiresAt: clock + CHECKOUT_LIFETIME_SECONDS, session: null };
    const created = await bucket.put(key, JSON.stringify(candidate), {
      onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" },
    });
    if (!created) continue;
    attempt = candidate;
    validator = created.etag;
    break;
  }
  if (!attempt || !validator) throw pending();
  if (attempt.session) return attempt.session.url;
  const { id, expiresAt, priceId, successUrl, cancelUrl, customerId, email, userId } = attempt;
  const session = await createCheckoutSession(secret, {
    priceId, successUrl, cancelUrl, customerId, email, userId, expiresAt, idempotencyKey: `scenographist-checkout-${id}`,
  });
  if (!session.id || !session.url) throw unreadable();
  const saved = await bucket.put(key, JSON.stringify({ ...attempt, session }), {
    onlyIf: { etagMatches: validator },
    httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" },
  });
  if (!saved) {
    const current = await bucket.get(key);
    const winner = current && attemptSchema.safeParse(await current.json().catch(() => null));
    if (!winner?.success || winner.data.id !== id || winner.data.session?.id !== session.id) throw unreadable();
  }
  return session.url;
}

/**
 * Where the account's last checkout stands (#1082). Reads only.
 *
 * The stored attempt begins when Checkout is opened, not when it is paid, so only Stripe's
 * word that it is complete counts as "confirming". `recordedAt` is the last plan change the
 * webhook stored: one made since the attempt began has already settled it.
 */
export async function pendingCheckout(
  bucket: Env["BUCKET"],
  secret: string | undefined,
  account: { userId: string; recordedAt: number | null },
): Promise<PendingCheckout> {
  const object = await bucket.get(checkoutRoot(account.userId));
  if (!object) return "none";
  const attempt = attemptSchema.safeParse(await object.json().catch(() => null));
  if (!attempt.success) return "unknown";
  if (account.recordedAt !== null && account.recordedAt >= attempt.data.expiresAt - CHECKOUT_LIFETIME_SECONDS) return "none";
  // No page was ever handed out, so nothing can have been paid.
  if (!attempt.data.session) return "open";
  if (!secret?.trim() || attempt.data.credentialDigest !== await hashToken(secret)) return "unknown";
  try {
    const remote = await getCheckoutSession(secret, attempt.data.session.id);
    if (remote?.id !== attempt.data.session.id) return "unknown";
    return remote.status === "complete" ? "confirming" : remote.status === "open" ? "open" : remote.status === "expired" ? "none" : "unknown";
  } catch {
    return "unknown";
  }
}
