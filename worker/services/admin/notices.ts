/**
 * Service notices (#1323). An operator posts and ends them; each change and
 * its audit row are one batch, and both need a grant that is still active.
 */
import type { Env } from "../../env";
import { ApiError, forbidden, notFound } from "../../lib/errors";
import { now, secureId } from "../../lib/ids";
import {
  MAINTENANCE_LEAD_MS,
  NOTICES_SHOWN,
  type AdminNotice,
  type NoticeSeverity,
  type PublicNotice,
} from "../../../shared/service-notice";
import { conditionalAuditStatement } from "./audit";
import { ACTOR_AUTHORIZED, type Actor } from "./grants";

interface Row {
  id: string;
  severity: NoticeSeverity;
  area: string;
  body: string;
  starts_at: string;
  ends_at: string | null;
  created_at: string;
  created_by: string;
  ended_at: string | null;
  ended_by: string | null;
}

const toPublic = (r: Row): PublicNotice => ({
  id: r.id,
  severity: r.severity,
  area: r.area,
  body: r.body,
  startsAt: r.starts_at,
  endsAt: r.ends_at,
});
const toAdmin = (r: Row): AdminNotice => ({
  ...toPublic(r),
  createdAt: r.created_at,
  createdBy: r.created_by,
  endedAt: r.ended_at,
  endedBy: r.ended_by,
});

/** Notices in force, and planned maintenance that starts soon; most severe first. */
export async function currentNotices(env: Pick<Env, "DB">, nowMs = Date.now()): Promise<PublicNotice[]> {
  const at = new Date(nowMs).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT * FROM service_notices
      WHERE ended_at IS NULL AND (ends_at IS NULL OR ends_at > ?1)
        AND (starts_at <= ?1 OR (severity = 'maintenance' AND starts_at <= ?2))
      ORDER BY CASE severity WHEN 'outage' THEN 0 WHEN 'degraded' THEN 1 WHEN 'maintenance' THEN 2 ELSE 3 END,
               starts_at DESC, id
      LIMIT ?3`,
  ).bind(at, new Date(nowMs + MAINTENANCE_LEAD_MS).toISOString(), NOTICES_SHOWN).all<Row>();
  return results.map(toPublic);
}

/** The newest 50, ended ones included. */
export async function listNotices(env: Env): Promise<AdminNotice[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM service_notices ORDER BY created_at DESC, id DESC LIMIT 50",
  ).all<Row>();
  return results.map(toAdmin);
}

export interface NoticeInput {
  severity: NoticeSeverity;
  area: string;
  body: string;
  startsAt: string;
  endsAt: string | null;
}

const read = (env: Env, id: string) =>
  env.DB.prepare("SELECT * FROM service_notices WHERE id = ?").bind(id).first<Row>();

export async function postNotice(env: Env, actor: Actor, input: NoticeInput): Promise<AdminNotice> {
  const id = secureId();
  const at = now();
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO service_notices (id, severity, area, body, starts_at, ends_at, created_at, created_by)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${ACTOR_AUTHORIZED}`,
    ).bind(id, input.severity, input.area, input.body, input.startsAt, input.endsAt, at, actor.userId, actor.userId, actor.googleSub),
    conditionalAuditStatement(env.DB, {
      actorUserId: actor.userId,
      action: "notice.post",
      target: id,
      reason: `${input.severity}: ${input.body}`,
      outcome: "success",
      correlationId: actor.correlationId,
    }, "changes() > 0", [], at),
  ]);
  if (!inserted.meta.changes) throw forbidden("Super admin access required");
  return toAdmin((await read(env, id))!);
}

/** Ending twice is refused, so the trail holds one end per notice. */
export async function endNotice(env: Env, actor: Actor, id: string): Promise<AdminNotice> {
  const at = now();
  const [ended] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE service_notices SET ended_at = ?, ended_by = ?
        WHERE id = ? AND ended_at IS NULL AND ${ACTOR_AUTHORIZED}`,
    ).bind(at, actor.userId, id, actor.userId, actor.googleSub),
    conditionalAuditStatement(env.DB, {
      actorUserId: actor.userId,
      action: "notice.end",
      target: id,
      outcome: "success",
      correlationId: actor.correlationId,
    }, "changes() > 0", [], at),
  ]);
  const row = await read(env, id);
  if (!row) throw notFound("Notice not found");
  if (!ended.meta.changes) {
    if (row.ended_at) throw new ApiError(409, "This notice has already ended");
    throw forbidden("Super admin access required");
  }
  return toAdmin(row);
}
