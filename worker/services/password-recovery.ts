/**
 * Password recovery by email (#844).
 *
 * A link carries a random token in its fragment, so it never reaches a server
 * log or a Referer header; the database keeps the token's hash. A link works
 * once, for 30 minutes, and using one ends every session and every other link of
 * the account. Only accounts that already have a password get a link: an account
 * made with Google or X is never given a second way in.
 */
import { endAccessStatements } from "./access-end";
import type { Env } from "../env";
import { generateToken, hashToken } from "../auth/session";
import { hashPassword } from "../lib/password";
import { signInKey } from "./sign-in-guard";
import { now } from "../lib/ids";
import { loginPath, type SignInReturn } from "../../shared/sign-in-return";
import { evaluateCapabilities } from "./capabilities";
import { serverOrigin } from "./oauth";

export const RESET_TTL_SECONDS = 30 * 60;
/** Usable links an account may have at once. Expired and used links do not count, so nobody can block an account for longer than one link lasts. */
export const RESET_LIMIT = 3;
const HOUR = 60 * 60;
const NO_ORIGIN = "https://unset.invalid";

const seconds = () => Math.floor(Date.now() / 1000);

/**
 * The origin links are built from, or null when recovery is not set up. It is
 * only ever the configured one: a link built from the request's own host could
 * be pointed at someone else's server.
 */
export function recoveryOrigin(env: Env): string | null {
  const row = evaluateCapabilities(env).capabilities.find((c) => c.id === "sign-in.recovery");
  if (row?.state !== "available") return null;
  const origin = serverOrigin(env, NO_ORIGIN);
  return origin === NO_ORIGIN ? null : origin;
}

/**
 * Send a link if the address has a password account that is under its limit.
 * The caller answers before this runs, so neither the answer nor its timing
 * says whether the account exists.
 */
export async function sendRecoveryLink(env: Env, origin: string, email: string, to?: SignInReturn): Promise<void> {
  const at = seconds();
  const token = generateToken();
  const id = await hashToken(token);
  const [, created] = await env.DB.batch<{ id: string }>([
    env.DB.prepare("DELETE FROM password_resets WHERE created_at <= ?").bind(at - HOUR),
    env.DB.prepare(
      `INSERT INTO password_resets (id, user_id, created_at, expires_at)
       SELECT ?1, u.id, ?2, ?3 FROM users u
        WHERE u.email = ?4 AND u.password_hash IS NOT NULL
          AND (SELECT COUNT(*) FROM password_resets r WHERE r.user_id = u.id AND r.used_at IS NULL AND r.expires_at > ?2) < ?5
       RETURNING id`,
    ).bind(id, at, at + RESET_TTL_SECONDS, email.toLowerCase(), RESET_LIMIT),
  ]);
  if (!created.results.length) return;
  try {
    await env.AUTH_EMAIL!.send({
      to: email.toLowerCase(),
      from: env.AUTH_EMAIL_FROM!,
      subject: "Reset your Scenographist password",
      text: [
        "Someone asked to reset the password of the Scenographist account with this email address.",
        "",
        "To choose a new password, open this link within 30 minutes. It works once.",
        `${origin}${loginPath(to)}#reset=${token}`,
        "",
        "If this was not you, ignore this email. Your password has not changed.",
      ].join("\n"),
    });
  } catch {
    // Nothing was delivered, so it does not count against the limit. The error is
    // not logged: a mail service may repeat the address or the message in it.
    await env.DB.prepare("DELETE FROM password_resets WHERE id = ?").bind(id).run();
    console.error("Password recovery email was not sent");
  }
}

/** Set a new password with a link's token. Returns the account's address, or null when the link is unknown, used or expired. */
export async function resetPassword(env: Env, token: string, password: string): Promise<string | null> {
  const id = await hashToken(token);
  const usable = "SELECT user_id FROM password_resets WHERE id = ? AND used_at IS NULL AND expires_at > ?";
  // Checked first only to spare the hashing; the batch below decides.
  const owner = await env.DB.prepare(`SELECT email FROM users WHERE id = (${usable})`).bind(id, seconds()).first<{ email: string }>();
  if (!owner) return null;
  const passwordHash = await hashPassword(password);
  const at = seconds();
  // One transaction, with the link marked used last, so of two requests with the
  // same link the second finds it used in every statement and changes nothing.
  const [updated] = await env.DB.batch<{ email: string }>([
    env.DB.prepare(
      `UPDATE users SET password_hash = ?, updated_at = ? WHERE password_hash IS NOT NULL AND id = (${usable}) RETURNING email`,
    ).bind(passwordHash, now(), id, at),
    ...endAccessStatements(env.DB, usable, [id, at]),
    // The new password works at once, also when wrong ones had started a wait.
    env.DB.prepare(`DELETE FROM sign_in_failures WHERE account_hash = ? AND EXISTS (${usable})`).bind(await signInKey(owner.email), id, at),
    env.DB.prepare(`UPDATE password_resets SET used_at = ? WHERE used_at IS NULL AND user_id = (${usable})`).bind(at, id, at),
  ]);
  return updated.results[0]?.email ?? null;
}

/** Tell the account that its password changed. A failure changes nothing: the reset is already done. */
export async function sendPasswordChangedNotice(env: Env, email: string): Promise<void> {
  if (!env.AUTH_EMAIL || !env.AUTH_EMAIL_FROM) return;
  try {
    await env.AUTH_EMAIL.send({
      to: email,
      from: env.AUTH_EMAIL_FROM,
      subject: "Your Scenographist password was changed",
      text: [
        "The password of your Scenographist account was just changed with a recovery link sent to this address.",
        "You were signed out everywhere and your connected apps were disconnected.",
        "",
        "If this was not you, someone else can read your email. Secure your mailbox first, then ask for a new recovery link on the login page.",
      ].join("\n"),
    });
  } catch {
    console.error("Password change notice was not sent");
  }
}

/** Tell the account that linking Google removed its password (#1259). A failure changes nothing: the link is already made. */
export async function sendGoogleLinkedNotice(env: Env, email: string): Promise<void> {
  if (!env.AUTH_EMAIL || !env.AUTH_EMAIL_FROM) return;
  try {
    await env.AUTH_EMAIL.send({
      to: email,
      from: env.AUTH_EMAIL_FROM,
      subject: "Your Scenographist account now signs in with Google",
      text: [
        "Someone signed in to Scenographist with the Google account for this address, and it is now linked to your Scenographist account.",
        "The earlier password no longer works, other devices were signed out and connected apps were disconnected. Your projects are unchanged.",
        "",
        "If this was not you, someone else can use your Google account. Secure it first.",
      ].join("\n"),
    });
  } catch {
    console.error("Google link notice was not sent");
  }
}
