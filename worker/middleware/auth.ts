/**
 * Authentication middleware.
 *
 * The Express build defined an equivalent and never mounted it on a single
 * route, leaving every project, chat, task and generation endpoint open. Here
 * it is applied once to the whole /api surface in worker/index.ts, and routes
 * opt *out* explicitly (auth, health, Stripe webhook) rather than opting in —
 * so a newly added route is protected by default rather than exposed by
 * default.
 */
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { getSessionUser } from "../auth/session";
import { unauthorized, forbidden } from "../lib/errors";

/** Paths reachable without a session. Everything else under /api requires one. */
const PUBLIC_PATHS = new Set([
  "/api/health",
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/user",
  "/api/auth/google",
  "/api/auth/google/callback",
  "/api/auth/twitter",
  "/api/auth/twitter/callback",
  "/api/stripe/webhook",
  "/api/stripe/publishable-key",
  "/api/stripe/products",
  "/api/stripe/prices",
]);

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  if (PUBLIC_PATHS.has(new URL(c.req.url).pathname)) {
    return next();
  }

  const user = await getSessionUser(c);
  if (!user) {
    throw unauthorized();
  }

  c.set("user", user);
  c.set("userId", user.id);
  await next();
});

/**
 * Tier gate. The Express build accepted whatever tier the client claimed, so
 * Production was free for the asking; this reads the tier persisted by the
 * Stripe webhook instead.
 */
const TIER_RANK: Record<string, number> = { concept: 0, studio: 1, production: 2 };

export function requireTier(minimum: "concept" | "studio" | "production") {
  return createMiddleware<AppEnv>(async (c, next) => {
    const user = c.get("user");
    if (!user) throw unauthorized();

    if ((TIER_RANK[user.subscriptionTier] ?? 0) < TIER_RANK[minimum]) {
      throw forbidden(
        `This feature requires the ${minimum} plan. Your current plan is ${user.subscriptionTier}.`,
      );
    }
    await next();
  });
}
