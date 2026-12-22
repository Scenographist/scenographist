import { z } from "zod";
import { hashToken } from "../auth/session";
import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { createCheckoutSession, getCheckoutSession, getSubscription } from "./stripe";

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

async function canReplace(secret: string, attempt: Attempt, currentCustomerId: string | null) {
  if (!attempt.session) return false;
  const remote = await getCheckoutSession(secret, attempt.session.id);
  if (remote.id !== attempt.session.id) return false;
  if (remote.status === "expired") return true;
  if (remote.status !== "complete" || !remote.subscription || !currentCustomerId || remote.customer !== currentCustomerId) return false;
  const subscription = await getSubscription(secret, remote.subscription);
  return subscription.id === remote.subscription && subscription.customer === currentCustomerId
    && (subscription.status === "canceled" || subscription.status === "incomplete_expired");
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
  const key = `billing-checkouts/${input.userId}`;
  const credentialDigest = await hashToken(secret);
  let attempt: Attempt | undefined;
  let validator: string | undefined;
  for (let retry = 0; retry < 4; retry++) {
    const object = await bucket.get(key);
    const previous = object && attemptSchema.safeParse(await object.json().catch(() => null));
    if (previous && !previous.success) throw unreadable();
    const clock = Math.floor(Date.now() / 1000);
    if (previous?.success) {
      if (previous.data.credentialDigest !== credentialDigest) throw unreadable();
      if (previous.data.expiresAt > clock) {
        if (previous.data.priceId !== input.priceId) throw pending();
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
