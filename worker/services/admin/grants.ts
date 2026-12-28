/**
 * Super admin grants (#126).
 *
 * A grant is keyed by the immutable user id and bound to the Google subject
 * that held the account when it was granted. Being an admin is a property of
 * a *session*, not of an account: the session must have been authenticated by
 * Google as that same subject. A password or X session of the same account is
 * an ordinary user, which closes the hole where an account first registered
 * with a password is later linked to Google while the password still works.
 */
import { endAccessStatements } from "../access-end";
import { recordRevoked } from "../withdrawals";
import type { Env, SessionAuth } from "../../env";
import { ApiError, badRequest, forbidden, notFound } from "../../lib/errors";
import { secureId, now } from "../../lib/ids";
import { conditionalAuditStatement, writeAudit } from "./audit";
import { redactPrivate } from "../../../shared/admin";

/**
 * True only when all of these hold, evaluated on every request so a
 * revocation reaches sessions that are already open:
 *  - the session was authenticated by Google and recorded its subject;
 *  - the user has an active grant bound to exactly that subject;
 *  - the user's current Google identity is still that subject.
 */
export async function isSuperAdminSession(
  env: Env,
  userId: string | undefined,
  auth: SessionAuth | undefined,
): Promise<boolean> {
  if (!userId || !auth || auth.method !== "google" || !auth.subject) return false;
  const row = await env.DB.prepare(
    `SELECT 1 AS ok
       FROM admin_grants g JOIN users u ON u.id = g.user_id
      WHERE g.user_id = ? AND g.revoked_at IS NULL
        AND g.google_sub = ? AND u.google_id = g.google_sub`,
  )
    .bind(userId, auth.subject)
    .first<{ ok: number }>();
  return !!row;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares two equal-length hex digests without an early exit. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * First-operator bootstrap. Called from the Google callback only, with the
 * address Google itself reported as verified. Grants once: the insert is
 * conditional on admin_grants never having held a row, so it cannot fire
 * again after any grant (active or revoked) exists, and two racing callbacks
 * cannot both win. Neither the address nor the hash is logged or stored.
 */
export async function bootstrapSuperAdmin(
  env: Env,
  input: { userId: string; googleSub: string; verifiedEmail: string; correlationId?: string },
): Promise<boolean> {
  const expected = env.SUPER_ADMIN_BOOTSTRAP_SHA256?.trim().toLowerCase();
  if (!expected || !/^[0-9a-f]{64}$/.test(expected)) return false;
  const actual = await sha256Hex(input.verifiedEmail.trim().toLowerCase());
  if (!constantTimeEqual(actual, expected)) return false;

  // The grant and its audit row commit together or not at all: the audit
  // insert runs only when the grant insert changed a row, in the same batch.
  const at = now();
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
       SELECT ?, ?, ?, NULL, ?, 'bootstrap'
        WHERE NOT EXISTS (SELECT 1 FROM admin_grants)`,
    ).bind(secureId(), input.userId, input.googleSub, at),
    conditionalAuditStatement(
      env.DB,
      {
        actorUserId: input.userId,
        action: "admin.bootstrap",
        target: input.userId,
        reason: "bootstrap",
        outcome: "success",
        correlationId: input.correlationId,
      },
      "changes() > 0",
      [],
      at,
    ),
  ]);
  return !!inserted.meta.changes;
}

interface GrantRow {
  user_id: string;
  granted_at: string;
  granted_by: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  reason: string;
}

/** User ids only: a grant never carries an address or a name. */
const toGrant = (r: GrantRow) => ({
  userId: r.user_id,
  grantedAt: r.granted_at,
  grantedBy: r.granted_by,
  revokedAt: r.revoked_at,
  revokedBy: r.revoked_by,
  // Redacted on readback as well as refused at input (shared/admin.ts).
  reason: redactPrivate(r.reason),
});

const GRANT_COLUMNS = "user_id, granted_at, granted_by, revoked_at, revoked_by, reason";

export async function listGrants(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT ${GRANT_COLUMNS} FROM admin_grants ORDER BY granted_at DESC, id DESC`,
  ).all<GrantRow>();
  return results.map(toGrant);
}

export interface Actor {
  userId: string;
  /** The Google subject the actor's session was authenticated as. */
  googleSub: string;
  /** The stored id of the session the request came with. */
  sessionId: string | null;
  correlationId?: string;
}

/**
 * The actor still holds a usable grant bound to the subject their session was
 * authenticated as, and that session has not ended. requireSuperAdmin checked this before the handler ran; it
 * is repeated *inside* each mutating statement (ported from #165) so that an
 * actor revoked or signed out between that check and the write cannot grant,
 * revoke or end anyone's access. The
 * database triggers in 0013_admin.sql enforce the same rule for any writer.
 */
export const ACTOR_AUTHORIZED = `EXISTS (
  SELECT 1 FROM admin_grants ag JOIN users au ON au.id = ag.user_id
   WHERE ag.user_id = ? AND ag.google_sub = ? AND ag.revoked_at IS NULL
     AND au.google_id = ag.google_sub)
  AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = ? AND s.user_id = ? AND s.expires_at > unixepoch())`;
/** What ACTOR_AUTHORIZED needs, in its order. */
export const actorBinds = (actor: Actor) => [actor.userId, actor.googleSub, actor.sessionId, actor.userId];

export async function actorAuthorized(env: Env, actor: Actor): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT ${ACTOR_AUTHORIZED} AS ok`)
    .bind(...actorBinds(actor))
    .first<{ ok: number }>();
  return !!row?.ok;
}

/** The actor lost authority mid-request: refuse it as the gate would have. */
export const actorRevoked = () => forbidden("Super admin access required");

/**
 * Grant admin to an existing user. The target must already have a linked
 * Google identity, because the grant binds to it. The grant row and its audit
 * row are written in one batch, so neither exists without the other.
 */
export async function grantAdmin(env: Env, actor: Actor, targetUserId: string, reason: string) {
  // `known` is the target once it has resolved to a real user id; free text
  // that named nobody is not copied into the trail. Authority is decided
  // first: an actor revoked after the gate let the request in gets 403 for
  // every refusal, whatever the target turned out to be.
  const refuse = async (error: ApiError, known: string | null) => {
    if (error.status !== 403 && !(await actorAuthorized(env, actor))) error = actorRevoked();
    await writeAudit(env, {
      actorUserId: actor.userId,
      action: "admin.grant",
      target: known ?? "(unknown user)",
      reason,
      outcome: "refused",
      correlationId: actor.correlationId,
    });
    return error;
  };

  const target = await env.DB.prepare("SELECT id, google_id FROM users WHERE id = ?")
    .bind(targetUserId)
    .first<{ id: string; google_id: string | null }>();
  if (!target?.google_id)
    throw await refuse(
      badRequest("The user must exist and have a linked Google identity"),
      target?.id ?? null,
    );

  const active = await env.DB.prepare(
    "SELECT 1 AS ok FROM admin_grants WHERE user_id = ? AND revoked_at IS NULL",
  )
    .bind(target.id)
    .first();
  if (active)
    throw await refuse(new ApiError(409, "This user already has an active grant"), target.id);

  const at = now();
  let inserted: D1Result;
  try {
    // The subject is read from the user row in the same statement, and the
    // insert happens only while the actor is still authorized.
    [inserted] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
         SELECT ?, u.id, u.google_id, ?, ?, ? FROM users u
          WHERE u.id = ? AND u.google_id IS NOT NULL AND ${ACTOR_AUTHORIZED}`,
      ).bind(secureId(), actor.userId, at, reason, target.id, ...actorBinds(actor)),
      conditionalAuditStatement(
        env.DB,
        {
          actorUserId: actor.userId,
          action: "admin.grant",
          target: target.id,
          reason,
          outcome: "success",
          correlationId: actor.correlationId,
        },
        "changes() > 0",
        [],
        at,
      ),
    ]);
  } catch (err) {
    // The partial unique index refused a concurrent second grant.
    if (/UNIQUE/i.test(String((err as Error)?.message)))
      throw await refuse(new ApiError(409, "This user already has an active grant"), target.id);
    throw err;
  }
  if (!inserted.meta.changes) {
    if (!(await actorAuthorized(env, actor))) throw await refuse(actorRevoked(), target.id);
    // The target lost its Google identity between the read and the write.
    throw await refuse(
      badRequest("The user must exist and have a linked Google identity"),
      target.id,
    );
  }
  return toGrant({
    user_id: target.id,
    granted_at: at,
    granted_by: actor.userId,
    revoked_at: null,
    revoked_by: null,
    reason,
  });
}

/**
 * End everything another person is signed in with: sessions and connected apps.
 * One batch with its audit row, all conditional on the actor still being an
 * admin. It is not a ban: the account stays, and its owner can sign in again.
 */
export async function endUserAccess(env: Env, actor: Actor, targetUserId: string, reason: string) {
  const entry = { actorUserId: actor.userId, action: "admin.end-access" as const, reason, correlationId: actor.correlationId };
  const allowed = `SELECT id FROM users WHERE id = ? AND ${ACTOR_AUTHORIZED}`;
  const binds = [targetUserId, ...actorBinds(actor)];
  // The audit row goes first and the sessions last: an admin can end their own
  // access, and every other statement needs their session to be there.
  const [endSessions, ...endApps] = endAccessStatements(env.DB, allowed, binds);
  const [audited, , , apps, sessions] = await env.DB.batch([
    conditionalAuditStatement(env.DB, { ...entry, target: targetUserId, outcome: "success" }, `EXISTS (${allowed})`, binds),
    ...endApps,
    endSessions,
  ]);
  if (audited.meta.changes) return { userId: targetUserId, sessionsEnded: sessions.meta.changes, appsEnded: apps.meta.changes };
  const authorized = await actorAuthorized(env, actor);
  const known = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(targetUserId).first();
  await writeAudit(env, { ...entry, target: known ? targetUserId : "(unknown user)", outcome: "refused" });
  throw authorized ? notFound("No such user") : actorRevoked();
}

/**
 * A grant that can actually open an admin session: active, and bound to the
 * Google subject its user still holds. A grant whose user has since changed
 * Google identity counts for nothing.
 */
const USABLE_GRANT = `admin_grants g JOIN users u ON u.id = g.user_id
  WHERE g.revoked_at IS NULL AND u.google_id = g.google_sub`;

/**
 * Revoke a user's active grant. Revoking is refused when no other *usable*
 * grant would remain, so the platform cannot be left without an admin who can
 * sign in. The check lives inside the UPDATE itself, so two admins revoking
 * each other at the same moment cannot leave none. The UPDATE and its audit
 * row are one batch; the audit insert runs only when the UPDATE changed a row,
 * and if it fails the revocation is rolled back with it.
 *
 * The same batch ends the rest of the person's access: every session, every
 * connector and API token, and any app connection still being authorized. The
 * account itself stays, and its owner can sign in again as an ordinary user.
 */
export async function revokeAdmin(env: Env, actor: Actor, targetUserId: string, reason: string) {
  const at = now();
  const revokedNow = "SELECT user_id FROM admin_grants WHERE user_id = ? AND revoked_at = ? AND revoked_by = ?";
  const results = await env.DB.batch<GrantRow & { id: string }>([
    env.DB.prepare(
      `UPDATE admin_grants SET revoked_at = ?, revoked_by = ?, revoke_reason = ?
        WHERE user_id = ? AND revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM ${USABLE_GRANT} AND g.user_id <> ?)
          AND ${ACTOR_AUTHORIZED}
        RETURNING id, ${GRANT_COLUMNS}`,
    ).bind(at, actor.userId, reason, targetUserId, targetUserId, ...actorBinds(actor)),
    conditionalAuditStatement(
      env.DB,
      {
        actorUserId: actor.userId,
        action: "admin.revoke",
        target: targetUserId,
        reason,
        outcome: "success",
        correlationId: actor.correlationId,
      },
      "changes() > 0",
      [],
      at,
    ),
    ...endAccessStatements(env.DB, revokedNow, [targetUserId, at, actor.userId]),
  ]);
  const row = results[0].results[0];
  if (row) {
    await recordRevoked(
      env,
      row.user_id,
      { kind: "admin-grant", id: row.id },
      ...results[results.length - 1].results.map((t) => ({ kind: "api-token" as const, id: t.id })),
    );
    return toGrant(row);
  }

  // Authority is decided before the target: a revoked actor gets 403 (and a
  // refused audit row) even when there was nothing to revoke.
  const authorized = await actorAuthorized(env, actor);
  const active = await env.DB.prepare(
    "SELECT 1 AS ok FROM admin_grants WHERE user_id = ? AND revoked_at IS NULL",
  )
    .bind(targetUserId)
    .first();
  if (!active && authorized) throw notFound("No active grant for this user");
  // As for a grant, a path segment that names no user is not copied into the trail.
  const known =
    active ||
    (await env.DB.prepare("SELECT 1 AS ok FROM users WHERE id = ?").bind(targetUserId).first());
  await writeAudit(env, {
    actorUserId: actor.userId,
    action: "admin.revoke",
    target: known ? targetUserId : "(unknown user)",
    reason,
    outcome: "refused",
    correlationId: actor.correlationId,
  });
  if (!authorized) throw actorRevoked();
  throw new ApiError(409, "The last usable grant cannot be revoked");
}
