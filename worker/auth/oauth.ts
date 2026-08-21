/**
 * OAuth helpers shared by the Google and X flows.
 *
 * X requires OAuth 2.0 with PKCE. Using it here also drops passport-twitter,
 * which was unmaintained and pulled in xmldom — the source of the only critical
 * advisory in the dependency tree (CVE-2021-21366), with no fix available short
 * of removing the library.
 */
import type { Context } from "hono";
import { setCookie, getCookie, deleteCookie } from "hono/cookie";
import type { AppEnv } from "../env";

const STATE_COOKIE = "oauth_state";
const VERIFIER_COOKIE = "oauth_verifier";

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Random URL-safe string for state and PKCE verifiers. */
export function randomToken(byteLength = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

/** S256 challenge for PKCE. */
export async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function cookieOptions(c: Context<AppEnv>) {
  return {
    httpOnly: true,
    secure: c.env.ENVIRONMENT === "production",
    sameSite: "Lax" as const,
    path: "/",
    maxAge: 600,
  };
}

/** Store the CSRF state and (optionally) the PKCE verifier for the round trip. */
export function storeOAuthState(c: Context<AppEnv>, state: string, verifier?: string): void {
  setCookie(c, STATE_COOKIE, state, cookieOptions(c));
  if (verifier) setCookie(c, VERIFIER_COOKIE, verifier, cookieOptions(c));
}

/**
 * Read back and clear the stored values, verifying the returned state matches.
 * A mismatch means the callback did not originate from a flow this browser
 * started, so it is refused.
 */
export function takeOAuthState(
  c: Context<AppEnv>,
  returnedState: string | undefined,
): { ok: boolean; verifier?: string } {
  const expected = getCookie(c, STATE_COOKIE);
  const verifier = getCookie(c, VERIFIER_COOKIE);

  deleteCookie(c, STATE_COOKIE, { path: "/" });
  deleteCookie(c, VERIFIER_COOKIE, { path: "/" });

  if (!returnedState || !expected || returnedState !== expected) {
    return { ok: false };
  }
  return { ok: true, verifier };
}
