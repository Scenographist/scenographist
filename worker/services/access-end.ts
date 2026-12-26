import { now } from "../lib/ids";

/**
 * Everything that ends one account's access (#580): sessions, unused connector
 * codes, refresh tokens and API tokens. `userSql` is trusted SQL from this
 * codebase that yields the user id, or nothing; run the statements in one batch.
 * It does not stop the person signing in again. The last statement returns the
 * ids of the tokens it revoked.
 */
export function endAccessStatements(db: D1Database, userSql: string, binds: unknown[]): D1PreparedStatement[] {
  const at = now();
  return [
    db.prepare(`DELETE FROM sessions WHERE user_id = (${userSql})`).bind(...binds),
    db.prepare(`DELETE FROM oauth_codes WHERE user_id = (${userSql})`).bind(...binds),
    db.prepare(
      `UPDATE oauth_refresh_tokens SET used_at = ?
        WHERE used_at IS NULL AND token_id IN (SELECT id FROM api_tokens WHERE user_id = (${userSql}))`,
    ).bind(at, ...binds),
    db.prepare(`UPDATE api_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND user_id = (${userSql}) RETURNING id`).bind(at, ...binds),
  ];
}
