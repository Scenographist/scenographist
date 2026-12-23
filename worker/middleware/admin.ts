/**
 * Super admin gate (#126), mounted on /api/admin/* directly after requireAuth.
 *
 * requireAuth has already refused anonymous callers (401). This refuses
 * everyone else who is not a super admin on a Google-authenticated session
 * (403), per request, so a revocation reaches an open session on its next
 * call. Bearer and review-link credentials cannot get here: their
 * authenticators only run on their own prefixes, and they never set
 * `sessionAuth`, which this check requires.
 */
import { createMiddleware } from "hono/factory";
import type { AppEnv, Env } from "../env";
import { ApiError, forbidden, unauthorized } from "../lib/errors";
import { isSuperAdminSession } from "../services/admin/grants";
import { conditionalAuditStatement } from "../services/admin/audit";
import { routePattern } from "./telemetry";

/** At most one 'admin.denied' row per user in this many seconds. */
export const DENIED_AUDIT_WINDOW_SECONDS = 60;

/**
 * Record a denied attempt, at most once per user per window so a refused
 * caller cannot flood the trail. The check and the insert are one statement,
 * so concurrent refusals cannot each see "no recent row" and all write one.
 * Never throws: the 403 stands either way.
 */
async function auditDenied(env: Env, userId: string, target: string, correlationId?: string) {
  try {
    const since = new Date(Date.now() - DENIED_AUDIT_WINDOW_SECONDS * 1000).toISOString();
    await conditionalAuditStatement(
      env.DB,
      { actorUserId: userId, action: "admin.denied", target, outcome: "denied", correlationId },
      `NOT EXISTS (SELECT 1 FROM admin_audit
                    WHERE actor_user_id = ? AND action = 'admin.denied' AND at > ?)`,
      [userId, since],
    ).run();
  } catch (err) {
    console.error("Admin denial audit failed:", (err as Error)?.message);
  }
}

export const requireSuperAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const userId = c.get("userId");
  if (!userId) throw unauthorized();

  // A request that also presents an Authorization header is refused even
  // with a valid admin cookie (ported from #165): an admin session is never
  // combined with another credential.
  const allowed =
    !c.req.header("Authorization") &&
    !c.get("apiToken") &&
    !c.get("review") &&
    (await isSuperAdminSession(c.env, userId, c.get("sessionAuth")));
  if (!allowed) {
    // The route pattern, not the path: a caller chooses the path, and the
    // trail should not store whatever they chose to put in it.
    const target = `${c.req.method.slice(0, 10)} ${routePattern(c)}`;
    await auditDenied(c.env, userId, target, c.get("correlationId"));
    throw forbidden("Super admin access required");
  }
  await next();
});

/**
 * Cross-site request forgery guard for /api/admin/*, mounted ahead of
 * requireSuperAdmin. The session cookie is sent on cross-site requests the
 * browser makes on an admin's behalf, so every state-changing request must
 * prove it came from this origin:
 *  - `Origin` must be present and equal the request's own origin (403);
 *  - the body must be declared `application/json` (415), which a plain HTML
 *    form cannot send and a cross-origin script cannot send without a CORS
 *    preflight this Worker never answers.
 * GET and HEAD change nothing and pass through.
 */
export const requireSameOriginJson = createMiddleware<AppEnv>(async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (method === "GET" || method === "HEAD") return next();
  const origin = c.req.header("Origin");
  if (!origin || origin !== new URL(c.req.url).origin)
    throw forbidden("Cross-origin request refused");
  const type = (c.req.header("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json")
    throw new ApiError(415, "Content-Type must be application/json");
  await next();
});
