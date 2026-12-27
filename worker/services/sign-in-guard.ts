/**
 * Slows down guessing one account's password from many addresses (#1265). The
 * limiter on the route counts per address; this counts per account.
 *
 * The first attempts are free. After that each failure starts a wait, twice as
 * long as the last one, and nothing is checked while it runs. A stranger who
 * keeps trying can therefore keep the owner from signing in with a password for
 * as long as they like. Open sessions, Google sign-in and a password reset are not affected.
 * An address without an account is treated the same, so the answer says nothing
 * about which addresses exist.
 */
import type { Env } from "../env";
import { hashToken } from "../auth/session";

const FREE_ATTEMPTS = 10;
const FIRST_WAIT = 30;
export const LONGEST_WAIT = 15 * 60;
/** Failures are forgotten this long after the last one. */
const FORGET_AFTER = 24 * 60 * 60;

export const signInKey = (email: string) => hashToken(`sign-in:${email.toLowerCase()}`);

/**
 * Count an attempt before its password is checked, so that many at once cannot
 * all pass. Returns the seconds to wait, or 0 when this one may be checked.
 */
export async function beginSignIn(db: D1Database, email: string, at = Date.now()): Promise<number> {
  const account = await signInKey(email), now = Math.floor(at / 1000);
  const counted = await db.prepare(
    `INSERT INTO sign_in_failures (account_hash, failures, wait_until, last_at) VALUES (?1, 1, 0, ?2)
     ON CONFLICT (account_hash) DO UPDATE SET
       failures = IIF(last_at <= ?2 - ${FORGET_AFTER}, 1, failures + 1),
       wait_until = IIF(last_at <= ?2 - ${FORGET_AFTER} OR failures + 1 < ${FREE_ATTEMPTS}, 0,
         ?2 + MIN(${LONGEST_WAIT}, ${FIRST_WAIT} << MIN(failures + 1 - ${FREE_ATTEMPTS}, 10))),
       last_at = ?2
     WHERE wait_until <= ?2
     RETURNING failures`,
  ).bind(account, now).first();
  if (counted) return 0;
  const until = await db.prepare("SELECT wait_until FROM sign_in_failures WHERE account_hash = ?").bind(account).first<number>("wait_until");
  return Math.max(1, (until ?? now) - now);
}

/** The password was right: the failures before it no longer count. */
export const signInSucceeded = async (db: D1Database, email: string) =>
  db.prepare("DELETE FROM sign_in_failures WHERE account_hash = ?").bind(await signInKey(email)).run();

export const pruneSignInFailures = async (env: Env, at: number) =>
  env.DB.prepare("DELETE FROM sign_in_failures WHERE last_at <= ?").bind(Math.floor(at / 1000) - FORGET_AFTER).run();
