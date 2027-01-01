/**
 * Admin audit trail (#126). Append-only: this module only ever inserts, and
 * the admin_audit triggers in migrations/0013_admin.sql abort any UPDATE or
 * DELETE, so no route can rewrite it even by mistake.
 */
import type { Env } from "../../env";
import { secureId, now } from "../../lib/ids";
import { redactPrivate } from "../../../shared/admin";
import type { FleetAction } from "../../../shared/fleet";

export type AuditAction =
  | "admin.bootstrap"
  | "admin.grant"
  | "admin.revoke"
  | "admin.settle-credits"
  | "admin.adjust-credits"
  | "admin.give-plan"
  | "admin.remove-plan"
  | "admin.end-access"
  | "admin.denied"
  | "account.ask-deletion"
  | "account.cancel-deletion"
  | "account.deleted"
  | "world.copy"
  | "notice.post"
  | "notice.end"
  | "switch.set"
  | `fleet.${FleetAction}`;

export interface AuditInput {
  actorUserId: string | null;
  action: AuditAction;
  target?: string | null;
  reason?: string | null;
  outcome: "success" | "refused" | "denied";
  correlationId?: string | null;
}

const auditValues = (entry: AuditInput, at: string) => [
  secureId(),
  at,
  entry.actorUserId,
  entry.action,
  entry.target ?? null,
  entry.reason ?? null,
  entry.outcome,
  entry.correlationId ?? null,
];

const AUDIT_INSERT =
  "INSERT INTO admin_audit (id, at, actor_user_id, action, target, reason, outcome, correlation_id)";

/** The INSERT for one audit row, for use on its own or inside a batch. */
export function auditStatement(db: D1Database, entry: AuditInput, at = now()) {
  return db
    .prepare(`${AUDIT_INSERT} VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(...auditValues(entry, at));
}

/**
 * The INSERT for one audit row that is written only when `condition` holds
 * at the moment the statement runs. `condition` is trusted SQL from this
 * codebase (never user input); its own parameters follow the row's.
 *
 * Inside a D1 batch the statements share one transaction, so a condition of
 * `changes() > 0` ties the row to the statement directly before it: the audit
 * row exists exactly when that change happened, and a failing audit insert
 * rolls the change back with it.
 */
export function conditionalAuditStatement(
  db: D1Database,
  entry: AuditInput,
  condition: string,
  conditionBinds: unknown[] = [],
  at = now(),
) {
  return db
    .prepare(`${AUDIT_INSERT} SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${condition}`)
    .bind(...auditValues(entry, at), ...conditionBinds);
}

export async function writeAudit(env: Env, entry: AuditInput): Promise<void> {
  await auditStatement(env.DB, entry).run();
}

interface AuditRow {
  id: string;
  at: string;
  actor_user_id: string | null;
  action: string;
  target: string | null;
  reason: string | null;
  outcome: string;
  correlation_id: string | null;
}

export interface AuditFilters {
  actor?: string;
  action?: string;
  /** ISO timestamps, inclusive lower and exclusive upper bound. */
  from?: string;
  to?: string;
  cursor?: { at: string; id: string };
}

export const AUDIT_PAGE_SIZE = 50;

/** Newest first; the cursor is the (at, id) of the last row of the previous page. */
export async function listAudit(env: Env, filters: AuditFilters) {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (filters.actor) {
    where.push("actor_user_id = ?");
    binds.push(filters.actor);
  }
  if (filters.action) {
    where.push("action = ?");
    binds.push(filters.action);
  }
  if (filters.from) {
    where.push("at >= ?");
    binds.push(filters.from);
  }
  if (filters.to) {
    where.push("at < ?");
    binds.push(filters.to);
  }
  if (filters.cursor) {
    where.push("(at < ? OR (at = ? AND id < ?))");
    binds.push(filters.cursor.at, filters.cursor.at, filters.cursor.id);
  }
  const { results } = await env.DB.prepare(
    `SELECT id, at, actor_user_id, action, target, reason, outcome, correlation_id
       FROM admin_audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY at DESC, id DESC LIMIT ?`,
  )
    .bind(...binds, AUDIT_PAGE_SIZE + 1)
    .all<AuditRow>();
  const page = results.slice(0, AUDIT_PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    entries: page.map((r) => ({
      id: r.id,
      at: r.at,
      actorUserId: r.actor_user_id,
      action: r.action,
      // Defense in depth: rows written before the input check, or by the
      // manual recovery SQL, are redacted on the way out (shared/admin.ts).
      target: redactPrivate(r.target),
      reason: redactPrivate(r.reason),
      outcome: r.outcome,
      correlationId: r.correlation_id,
    })),
    nextCursor: results.length > AUDIT_PAGE_SIZE && last ? encodeCursor(last.at, last.id) : null,
  };
}

export function encodeCursor(at: string, id: string): string {
  return btoa(`${at}|${id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(cursor: string): { at: string; id: string } | null {
  try {
    const raw = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const split = raw.indexOf("|");
    if (split <= 0 || split === raw.length - 1) return null;
    const at = raw.slice(0, split);
    return Number.isNaN(Date.parse(at)) ? null : { at, id: raw.slice(split + 1) };
  } catch {
    return null;
  }
}
