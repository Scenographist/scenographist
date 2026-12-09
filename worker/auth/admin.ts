import type { Context } from "hono";
import type { AppEnv, Env } from "../env";
import { hashToken } from "./session";
import { ApiError } from "../lib/errors";

export interface SuperAdmin {
  userId: string;
  googleSubject: string;
  grantId: string;
  requestId: string;
  correlationId: string;
}
export interface AdminAuditContext {
  requestId: string;
  correlationId: string;
  action: string;
  target: string | null;
  reason: string;
}

/** One request correlation, including failures. Never stores credentials or raw URLs. */
export async function auditAdmin(c: Context<AppEnv>, outcome: "succeeded" | "refused") {
  const audit = c.get("adminAudit");
  try {
    await c.env.DB.prepare(`INSERT INTO admin_audit
      (id,actor_user_id,action,target,reason,outcome,correlation_id,created_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
      .bind(audit.requestId,c.get("userId") ?? null,audit.action,audit.target,
        audit.reason,outcome,audit.correlationId,new Date().toISOString()).run();
  } catch {
    throw new ApiError(503,"Administrator audit is unavailable");
  }
}

/** Only a matching, explicitly verified Google callback can attempt bootstrap. */
export async function bootstrapAdmin(env: Env, userId: string, subject: string, email: string | null, verified: boolean, publicCorrelation?: string) {
  const expected = env.ADMIN_BOOTSTRAP_EMAIL_SHA256;
  if (!expected || !/^[a-fA-F0-9]{64}$/.test(expected) || !verified || !email) return;
  // The secret is a digest, not an address. Compare fixed-size digests without an early exit.
  const actual = await hashToken(email.trim().toLowerCase());
  let difference = 0;
  for (let i=0;i<64;i++) difference |= actual.charCodeAt(i) ^ expected.toLowerCase().charCodeAt(i);
  if (difference) return;
  const id=crypto.randomUUID(), requestId=crypto.randomUUID(), correlation=publicCorrelation ?? requestId, time=new Date().toISOString();
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO admin_grants
        (id,user_id,google_subject,granted_by,granted_at,reason,grant_request_id,grant_correlation_id)
        SELECT ?,?,?,NULL,?,'verified_google_bootstrap',?,?
        WHERE NOT EXISTS(SELECT 1 FROM admin_grants)`)
        .bind(id,userId,subject,time,requestId,correlation),
      // The insert trigger wrote success; otherwise record exactly one matching refusal.
      env.DB.prepare(`INSERT INTO admin_audit
        (id,actor_user_id,action,target,reason,outcome,correlation_id,created_at)
        SELECT ?,?,'admin.bootstrap',?,'bootstrap_already_used','refused',?,?
        WHERE NOT EXISTS(SELECT 1 FROM admin_audit WHERE id=?)`)
        .bind(requestId,userId,userId,correlation,time,requestId),
    ]);
  } catch {
    throw new ApiError(503,"Administrator bootstrap is unavailable");
  }
}

export function mutationError(error: unknown): never {
  if (error instanceof Error && error.message.includes("admin_last_grant"))
    throw new ApiError(409,"Cannot revoke the last active administrator");
  throw new ApiError(503,"Administrator grant storage is unavailable");
}
