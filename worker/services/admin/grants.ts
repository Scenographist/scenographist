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
import type { Env, SessionAuth } from "../../env";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { secureId, now } from "../../lib/ids";
import { auditStatement, writeAudit } from "./audit";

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

  const at = now();
  const inserted = await env.DB.prepare(
    `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
     SELECT ?, ?, ?, NULL, ?, 'bootstrap'
      WHERE NOT EXISTS (SELECT 1 FROM admin_grants)`,
  )
    .bind(secureId(), input.userId, input.googleSub, at)
    .run();
  if (!inserted.meta.changes) return false;

  await writeAudit(env, {
    actorUserId: input.userId,
    action: "admin.bootstrap",
    target: input.userId,
    reason: "bootstrap",
    outcome: "success",
    correlationId: input.correlationId,
  });
  return true;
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
  reason: r.reason,
});

const GRANT_COLUMNS = "user_id, granted_at, granted_by, revoked_at, revoked_by, reason";

export async function listGrants(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT ${GRANT_COLUMNS} FROM admin_grants ORDER BY granted_at DESC, id DESC`,
  ).all<GrantRow>();
  return results.map(toGrant);
}

interface Actor {
  userId: string;
  correlationId?: string;
}

/**
 * Grant admin to an existing user. The target must already have a linked
 * Google identity, because the grant binds to it. The grant row and its audit
 * row are written in one batch, so neither exists without the other.
 */
export async function grantAdmin(env: Env, actor: Actor, targetUserId: string, reason: string) {
  // `known` is the target once it has resolved to a real user id; free text
  // that named nobody is not copied into the trail.
  const refuse = async (error: ApiError, known: string | null) => {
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
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(secureId(), target.id, target.google_id, actor.userId, at, reason),
      auditStatement(
        env.DB,
        {
          actorUserId: actor.userId,
          action: "admin.grant",
          target: target.id,
          reason,
          outcome: "success",
          correlationId: actor.correlationId,
        },
        at,
      ),
    ]);
  } catch (err) {
    // The partial unique index refused a concurrent second grant.
    if (/UNIQUE/i.test(String((err as Error)?.message)))
      throw await refuse(new ApiError(409, "This user already has an active grant"), target.id);
    throw err;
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
 * Revoke a user's active grant. The last active grant cannot be revoked; the
 * check lives inside the UPDATE itself, so two admins revoking each other at
 * the same moment cannot leave the platform with none.
 */
export async function revokeAdmin(env: Env, actor: Actor, targetUserId: string, reason: string) {
  const at = now();
  const updated = await env.DB.prepare(
    `UPDATE admin_grants SET revoked_at = ?, revoked_by = ?, revoke_reason = ?
      WHERE user_id = ? AND revoked_at IS NULL
        AND (SELECT COUNT(*) FROM admin_grants WHERE revoked_at IS NULL) > 1
      RETURNING ${GRANT_COLUMNS}`,
  )
    .bind(at, actor.userId, reason, targetUserId)
    .first<GrantRow>();

  if (!updated) {
    const active = await env.DB.prepare(
      "SELECT 1 AS ok FROM admin_grants WHERE user_id = ? AND revoked_at IS NULL",
    )
      .bind(targetUserId)
      .first();
    if (!active) throw notFound("No active grant for this user");
    await writeAudit(env, {
      actorUserId: actor.userId,
      action: "admin.revoke",
      target: targetUserId,
      reason,
      outcome: "refused",
      correlationId: actor.correlationId,
    });
    throw new ApiError(409, "The last active grant cannot be revoked");
  }

  await writeAudit(env, {
    actorUserId: actor.userId,
    action: "admin.revoke",
    target: targetUserId,
    reason,
    outcome: "success",
    correlationId: actor.correlationId,
  });
  return toGrant(updated);
}
