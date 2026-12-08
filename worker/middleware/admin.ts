import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { getSessionIdentity } from "../auth/session";
import { auditAdmin } from "../auth/admin";
import { ApiError } from "../lib/errors";

export function isAdminPath(path: string) {
  return path === "/api/admin" || path.startsWith("/api/admin/");
}

/** Re-evaluated against D1 on every request, never inferred from users.auth_provider. */
export const requireSuperAdmin = createMiddleware<AppEnv>(async(c,next) => {
  const requestId=crypto.randomUUID();
  c.set("adminAudit",{requestId,correlationId:c.res.headers.get("X-Correlation-Id") ?? requestId,action:"admin.access",target:null,reason:"session_required"});
  c.header("X-Correlation-Id",c.get("adminAudit").correlationId);
  try {
    const session=await getSessionIdentity(c);
    if (session) { c.set("user",session.user); c.set("userId",session.user.id); }
    if (!session) throw new ApiError(401,"Administrator Google session required");
    c.get("adminAudit").reason="google_session_required";
    if (c.req.header("Authorization") || session.authentication?.method !== "google" || !session.authentication.emailVerified)
      throw new ApiError(403,"Administrator Google session required");
    const grant=await c.env.DB.prepare(`SELECT id,google_subject FROM admin_grants
      WHERE user_id=? AND revoked_at IS NULL`).bind(session.user.id).first<{id:string;google_subject:string}>();
    c.get("adminAudit").reason="active_bound_grant_required";
    if (!grant || grant.google_subject !== session.authentication.subject)
      throw new ApiError(403,"Administrator grant required");
    c.set("superAdmin",{userId:session.user.id,googleSubject:grant.google_subject,
      grantId:grant.id,requestId,correlationId:c.get("adminAudit").correlationId});
    c.get("adminAudit").reason="origin_not_allowed";
    const origin=c.req.header("Origin");
    if (!["GET","HEAD","OPTIONS"].includes(c.req.method) && origin && origin !== new URL(c.req.url).origin)
      throw new ApiError(403,"Administrator request origin not allowed");
    c.get("adminAudit").reason="authorized_request";
    await next();
  } catch (error) {
    await auditAdmin(c,"refused");
    if (error instanceof ApiError) throw error;
    throw new ApiError(503,"Administrator authorization is unavailable");
  }
  if (c.res.status >= 400)
    c.get("adminAudit").reason=c.error instanceof ApiError ? c.error.message : `http_${c.res.status}`;
  await auditAdmin(c,c.res.status < 400 ? "succeeded" : "refused");
});
