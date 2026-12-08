import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import { mutationError } from "../auth/admin";

const admin=new Hono<AppEnv>();
const identifier=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const reason=z.string().trim().min(1).max(500);
const grantBody=z.object({userId:identifier,reason}).strict();
const revokeBody=z.object({reason}).strict();
const fields="id,user_id AS userId,google_subject AS googleSubject,granted_at AS grantedAt,revoked_at AS revokedAt";

admin.get("/api/admin",c=>c.json({userId:c.get("superAdmin").userId}));
admin.get("/api/admin/session",c=>c.json({userId:c.get("superAdmin").userId}));
admin.get("/api/admin/grants",async c=>{
  const {results}=await c.env.DB.prepare(`SELECT ${fields} FROM admin_grants ORDER BY granted_at,id`).all();
  return c.json({grants:results});
});
admin.post("/api/admin/grants",async c=>{
  c.get("adminAudit").action="admin.grant";
  const input=grantBody.safeParse(await c.req.json().catch(()=>null));
  if (!input.success) throw new ApiError(400,"A user id and reason are required");
  const actor=c.get("superAdmin"), id=crypto.randomUUID(), time=new Date().toISOString();
  c.get("adminAudit").target=input.data.userId;
  let row;
  try {
    row=await c.env.DB.prepare(`INSERT INTO admin_grants
      (id,user_id,google_subject,granted_by,granted_at,reason,grant_request_id,grant_correlation_id)
      SELECT ?,u.id,u.google_id,?,?,?,?,? FROM users u
      WHERE u.id=? AND u.google_id IS NOT NULL
      AND EXISTS(SELECT 1 FROM admin_grants WHERE id=? AND user_id=? AND google_subject=? AND revoked_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM admin_grants WHERE user_id=u.id AND revoked_at IS NULL)
      RETURNING ${fields}`)
      .bind(id,actor.userId,time,input.data.reason,actor.requestId,actor.correlationId,input.data.userId,
        actor.grantId,actor.userId,actor.googleSubject).first();
  } catch(error) { mutationError(error); }
  if (!row) throw new ApiError(409,"Active actor and an ungranted Google identity are required");
  return c.json(row,201);
});
admin.post("/api/admin/grants/:id/revoke",async c=>{
  c.get("adminAudit").action="admin.revoke";
  const input=revokeBody.safeParse(await c.req.json().catch(()=>null));
  const id=identifier.safeParse(c.req.param("id"));
  if (!input.success || !id.success) throw new ApiError(400,"A grant id and reason are required");
  const actor=c.get("superAdmin");
  c.get("adminAudit").target=id.data;
  let row;
  try {
    row=await c.env.DB.prepare(`UPDATE admin_grants SET revoked_at=?,revoked_by=?,revoke_reason=?,revoke_request_id=?,revoke_correlation_id=?
      WHERE id=? AND revoked_at IS NULL
      AND EXISTS(SELECT 1 FROM admin_grants WHERE id=? AND user_id=? AND google_subject=? AND revoked_at IS NULL)
      RETURNING ${fields}`)
      .bind(new Date().toISOString(),actor.userId,input.data.reason,actor.requestId,actor.correlationId,id.data,
        actor.grantId,actor.userId,actor.googleSubject).first();
  } catch(error) { mutationError(error); }
  if (!row) throw new ApiError(409,"Active actor and active target grant are required");
  return c.json(row);
});
export default admin;
