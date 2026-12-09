/**
 * Server-side sessions backed by D1.
 *
 * The cookie carries a random 256-bit token; the database stores only its
 * SHA-256 hash. A leaked database dump therefore cannot be replayed as a
 * cookie, and session lookup is still a single indexed primary-key read.
 */
import { z } from "zod";
import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv, SessionUser } from "../env";
import { toSessionUser, type UserRow } from "../db/rows";

const authenticationSchema = z.discriminatedUnion("method", [
  z.object({method:z.literal("password")}).strict(),
  z.object({method:z.literal("google"),subject:z.string().min(1).max(255),emailVerified:z.boolean()}).strict(),
  z.object({method:z.literal("twitter"),subject:z.string().min(1).max(255)}).strict(),
]);
export type SessionAuthentication = z.infer<typeof authenticationSchema>;

/** Never expose a privileged identity's address/profile through account probes. */
export async function publicSessionUser(c: Context<AppEnv>, row: UserRow) {
  const user=toSessionUser(row);
  const privileged=await c.env.DB.prepare("SELECT 1 FROM admin_grants WHERE user_id=? LIMIT 1").bind(row.id).first();
  return privileged ? {...user,email:null,firstName:null,lastName:null,profileImageUrl:null} : user;
}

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

/** Create a session for a user and set the cookie on the response. */
export async function createSession(c: Context<AppEnv>, userId: string, authentication: SessionAuthentication = {method:"password"}): Promise<void> {
  const token = generateToken();
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;

  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, auth_context) VALUES (?, ?, ?, ?)")
    .bind(await hashToken(token), userId, expiresAt, JSON.stringify(authenticationSchema.parse(authentication)))
    .run();

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    // Workers only serves over HTTPS in production; the local dev server is
    // plain HTTP, so a hard-coded `secure: true` would break local login.
    secure: c.env.ENVIRONMENT === "production",
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

/**
 * Resolve the current session to a user, or null. Expired rows are deleted on
 * encounter, so the table self-cleans along the read path.
 */
export async function getSessionIdentity(c: Context<AppEnv>): Promise<{user:SessionUser;authentication:SessionAuthentication|null}|null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;

  const sessionId = await hashToken(token);

  const row = await c.env.DB.prepare(
    `SELECT u.*, s.expires_at AS session_expires_at, s.auth_context AS session_auth_context
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
  )
    .bind(sessionId)
    .first<UserRow & { session_expires_at: number; session_auth_context: string|null }>();

  if (!row) return null;

  if (row.session_expires_at <= Math.floor(Date.now() / 1000)) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
    return null;
  }

  let authentication: SessionAuthentication|null=null;
  try { authentication=authenticationSchema.parse(JSON.parse(row.session_auth_context ?? "null")); } catch { /* Legacy/malformed metadata grants no platform authority. */ }
  return {user:await publicSessionUser(c,row),authentication};
}

export async function getSessionUser(c: Context<AppEnv>): Promise<SessionUser|null> {
  return (await getSessionIdentity(c))?.user ?? null;
}

/** Destroy the current session and clear the cookie. */
export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await hashToken(token)).run();
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}
