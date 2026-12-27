/**
 * Server-side sessions backed by D1.
 *
 * The cookie carries a random 256-bit token; the database stores only its
 * SHA-256 hash. A leaked database dump therefore cannot be replayed as a
 * cookie, and session lookup is still a single indexed primary-key read.
 */
import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv, SessionAuth, SessionUser } from "../env";
import { PRIVILEGED_COLUMN, redactPrivileged, toSessionUser, type UserRow } from "../db/rows";

export const SESSION_COOKIE = "scenographist_session";

/** One week, matching the TTL the Express build used. */
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 256 bits of CSPRNG output, base64url encoded. */
export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** How a session was authenticated; recorded on the row, never changed. */
export type AuthMethod = "password" | "google" | "twitter";

/**
 * Create a session for a user and set the cookie on the response.
 *
 * The method (and, for Google, the subject) is stored with the session so the
 * super admin check (#126) can require a Google-authenticated session rather
 * than trusting whichever credential happens to open the account.
 */
export async function createSession(
  c: Context<AppEnv>,
  userId: string,
  method: AuthMethod,
  subject?: string,
  /** The password hash that was checked. If it is no longer the account's, no session is opened. */
  checkedHash?: string,
): Promise<boolean> {
  const token = generateToken();
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;

  const inserted = await c.env.DB.prepare(
    `INSERT INTO sessions (id, user_id, expires_at, auth_method, auth_subject)
     SELECT ?1, ?2, ?3, ?4, ?5
      WHERE ?6 IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = ?2 AND password_hash = ?6)`,
  )
    .bind(await hashToken(token), userId, expiresAt, method, subject ?? null, checkedHash ?? null)
    .run();
  if (!inserted.meta.changes) return false;

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    // Workers only serves over HTTPS in production; the local dev server is
    // plain HTTP, so a hard-coded `secure: true` would break local login.
    secure: c.env.ENVIRONMENT === "production",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
  return true;
}

/**
 * Resolve the current session to a user and how it was authenticated, or
 * null. Expired rows are deleted on encounter, so the table self-cleans along
 * the read path.
 *
 * An account that is being deleted (#1116) has no session here unless the caller
 * asks with `leaving` and limits what it may do.
 */
export async function getSession(
  c: Context<AppEnv>,
  options: { leaving?: boolean } = {},
): Promise<{ user: SessionUser; auth: SessionAuth; deleteAfter: string | null; deleting: boolean } | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;

  const sessionId = await hashToken(token);

  const row = await c.env.DB.prepare(
    `SELECT u.*, s.expires_at AS session_expires_at,
            (SELECT d.delete_after FROM account_deletions d WHERE d.user_id = u.id) AS delete_after,
            EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id AND d.stage <> 'waiting') AS deleting,
            s.auth_method AS session_auth_method, s.auth_subject AS session_auth_subject,
            ${PRIVILEGED_COLUMN}
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
  )
    .bind(sessionId)
    .first<
      UserRow & {
        session_expires_at: number;
        delete_after: string | null;
        deleting: number;
        session_auth_method: string | null;
        session_auth_subject: string | null;
        privileged: number;
      }
    >();

  if (!row) return null;

  if (row.session_expires_at <= Math.floor(Date.now() / 1000)) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
    return null;
  }

  if (row.delete_after && !options.leaving) return null;

  return {
    deleteAfter: row.delete_after,
    deleting: !!row.deleting,
    user: redactPrivileged(toSessionUser(row), row.privileged),
    auth: { method: row.session_auth_method, subject: row.session_auth_subject },
  };
}

/** When the session this request came with began, in unix seconds. */
export async function sessionStartedAt(c: Context<AppEnv>): Promise<number> {
  const id = await currentSessionId(c);
  const expires = id && await c.env.DB.prepare("SELECT expires_at FROM sessions WHERE id = ?").bind(id).first<number>("expires_at");
  return expires ? expires - SESSION_TTL_SECONDS : 0;
}

/** The stored id of the session this request came with, or null. */
export async function currentSessionId(c: Context<AppEnv>): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  return token ? hashToken(token) : null;
}

/** Resolve the current session to a user, or null. */
export async function getSessionUser(c: Context<AppEnv>): Promise<SessionUser | null> {
  return (await getSession(c))?.user ?? null;
}

/** Destroy the current session and clear the cookie. */
export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await hashToken(token)).run();
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}
