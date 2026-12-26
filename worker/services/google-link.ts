import { now } from "../lib/ids";
import { endAccessStatements } from "./access-end";

/**
 * Bind a Google identity to the account that holds its verified address (#1259).
 *
 * Registering with a password never proved who owns the address, so whoever did it may not
 * be the person Google just vouched for. Everything opened before the link therefore ends
 * with it: the password, sessions, connector codes, refresh tokens and API tokens. The
 * link is written last, so in the same transaction each statement still sees an unlinked
 * account; a second link for the account finds it linked and changes nothing.
 *
 * Returns false when the account already has a Google identity.
 */
export async function linkGoogle(db: D1Database, userId: string, googleSub: string, picture: string | null): Promise<boolean> {
  const results = await db.batch([
    ...endAccessStatements(db, "SELECT id FROM users WHERE id = ? AND google_id IS NULL", [userId]),
    db.prepare(
      `UPDATE users SET google_id = ?, password_hash = NULL, profile_image_url = COALESCE(?, profile_image_url), updated_at = ?
        WHERE id = ? AND google_id IS NULL`,
    ).bind(googleSub, picture, now(), userId),
  ]);
  return results[results.length - 1].meta.changes > 0;
}
