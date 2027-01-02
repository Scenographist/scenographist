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
import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { bearerAuth } from "../auth/bearer";
import { reviewLinkAuth } from "../review/auth";
import { getSession } from "../auth/session";
import { ApiError, unauthorized, forbidden } from "../lib/errors";

/** Paths reachable without a session. Everything else under /api requires one. */
const PUBLIC_PATHS = new Set([
  "/api/health",
  // Deep readiness checks its own shared secret, and is a 404 until one is set.
  "/api/ready",
  // Fleet fixture routes perform their own one-use enrollment or node authentication.
  "/api/fleet/v1/enroll",
  "/api/fleet/v1/rotate",
  "/api/fleet/v1/heartbeat",
  "/api/fleet/v1/claim",
  "/api/fleet/v1/renew",
  "/api/fleet/v1/complete",
  "/api/release",
  // Digests of a receipt whose digest the caller already has (#1097).
  "/api/receipt-verification",
  "/api/capabilities",
  "/api/notices",
  "/api/pricing",
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/password/forgot",
  "/api/auth/password/reset",
  "/api/auth/user",
  "/api/auth/google",
  "/api/auth/google/callback",
  "/api/auth/twitter",
  "/api/auth/twitter/callback",
  "/api/stripe/webhook",
  "/api/stripe/publishable-key",
  "/api/stripe/products",
  "/api/stripe/prices",
  // #142 OAuth: authorize reads the session itself; the others authenticate
  // by what they are sent (a code and PKCE verifier, a refresh token).
  "/api/oauth/authorize",
  "/api/oauth/resume",
  "/api/oauth/token",
  "/api/oauth/revoke",
  "/api/oauth/register",
]);

/**
 * Path prefix to authenticator. A request whose path starts with a prefix here
 * is authenticated only by that authenticator; the session cookie is never
 * consulted for it, and its credential is never accepted anywhere else.
 * Everything not listed stays deny-by-default on the session check.
 *
 *  - /api/review/ : review-link token (#19), sets `review` instead of userId.
 *  - /api/mcp     : API bearer token (#21), sets `user` and `userId`.
 *  - /api/host-files/ : signed URL (#31); the route verifies the token in its
 *    path and sets nothing. Only the GPU host's file reads and uploads.
 *  - /api/package-downloads/ : signed URL (#1287); the route verifies the token in
 *    its path and sets nothing. One package's ZIP, for ten minutes.
 *  - /api/package-links/ : package-link token (#1096); the route limits, then
 *    checks it, and sets nothing.
 *  - /api/fleet/v1/attempts/ : node credential (#381); the route checks it and
 *    the attempt's lease, and sets nothing.
 *  - /api/validation-runner/ : the package checker's secret (#1099); the route
 *    checks it, and that the package's owner asked for a check.
 */
export const AUTHENTICATORS: ReadonlyArray<{
  prefix: string;
  name: "link-token" | "bearer" | "signed-url" | "node-key" | "runner-key";
  authenticate: MiddlewareHandler<AppEnv>;
}> = [
  { prefix: "/api/review/", name: "link-token", authenticate: reviewLinkAuth },
  { prefix: "/api/mcp", name: "bearer", authenticate: bearerAuth },
  { prefix: "/api/host-files/", name: "signed-url", authenticate: (_c, next) => next() },
  { prefix: "/api/package-downloads/", name: "signed-url", authenticate: (_c, next) => next() },
  { prefix: "/api/validation-runner/", name: "runner-key", authenticate: (_c, next) => next() },
  { prefix: "/api/package-links/", name: "link-token", authenticate: (_c, next) => next() },
  { prefix: "/api/fleet/v1/attempts/", name: "node-key", authenticate: (_c, next) => next() },
];

export function authenticatorFor(pathname: string) {
  return AUTHENTICATORS.find(
    (a) =>
      pathname.startsWith(a.prefix) &&
      // "/api/mcp" must not also match "/api/mcpfoo".
      (a.prefix.endsWith("/") ||
        pathname.length === a.prefix.length ||
        pathname[a.prefix.length] === "/"),
  );
}

/** All that an account may still do while it waits to be deleted (#1116). */
const LEAVING_PATHS = new Set(["/api/account/deletion", "/api/account/deletion/cancel", "/api/logout"]);

/** Public paths that create a session, so another site must not submit them either. */
const SIGN_IN_PATHS = new Set(["/api/auth/login", "/api/auth/register"]);

/**
 * Refuse a change that says it comes from another site (#580). Browsers put
 * `Origin` on every such request, so this holds even where SameSite=Lax does
 * not, as on a sibling subdomain. No header means no browser sent it.
 * /api/admin is stricter: there the header is required.
 */
function refuseOtherOrigins(c: Context<AppEnv>) {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method.toUpperCase())) return;
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) throw forbidden("Cross-origin request refused");
}

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  // Classify the same canonical (percent-decoded) path Hono routes on, so an
  // encoded segment such as /api/%61dmin cannot select a different
  // authenticator from the handler it reaches (ported from #165).
  const pathname = c.req.path;
  if (PUBLIC_PATHS.has(pathname)) {
    if (SIGN_IN_PATHS.has(pathname)) refuseOtherOrigins(c);
    return next();
  }
  const special = authenticatorFor(pathname);
  if (special) return special.authenticate(c, next);
  refuseOtherOrigins(c);

  const session = await getSession(c, { leaving: true });
  if (!session) {
    throw unauthorized();
  }
  if (session.deleteAfter && !LEAVING_PATHS.has(pathname))
    throw new ApiError(403, `This account is being deleted.${session.deleting ? "" : " Cancel the deletion to use it again."}`, { reason: "account_deleting", deleteAfter: session.deleteAfter });

  c.set("user", session.user);
  c.set("userId", session.user.id);
  c.set("sessionAuth", session.auth);
  await next();
});
