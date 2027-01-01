/**
 * Secrets accepted when checking a signed token, for rotating SESSION_SECRET
 * without breaking tokens that are still open (docs/deployment.md, "Rotating
 * SESSION_SECRET").
 *
 * New tokens are always signed with SESSION_SECRET. While
 * SESSION_SECRET_PREVIOUS is set, tokens signed with that older value are
 * still accepted. Removing it ends the window.
 */
export type VerifySecrets = string | readonly string[];

export function verifySecrets(env: {
  SESSION_SECRET: string;
  SESSION_SECRET_PREVIOUS?: string;
}): string[] {
  const current = env.SESSION_SECRET;
  const previous = env.SESSION_SECRET_PREVIOUS;
  // Without a current secret nothing is accepted: an old key must not keep
  // working on its own.
  if (typeof current !== "string" || !current.length) return [current];
  return typeof previous === "string" && previous.length && previous !== current
    ? [current, previous]
    : [current];
}

export const secretList = (secrets: VerifySecrets): readonly string[] =>
  typeof secrets === "string" ? [secrets] : secrets;

/** Byte comparison that takes the same time wherever the first difference is. */
export function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const fromB64url = (s: string) => {
  const b = atob(
    s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4),
  );
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

async function mac(purpose: string, secret: string, payload: string) {
  if (typeof secret !== "string" || !secret.length) throw new Error("Link signing is not configured");
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(purpose + secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
}

/**
 * A signed value for a URL: HMAC-SHA-256 over the payload, keyed by the secret
 * with a purpose label, so a token made for one purpose is refused for another
 * and none can be used as a session.
 */
export async function signValue(purpose: string, secret: string, value: unknown) {
  const payload = b64url(enc.encode(JSON.stringify(value)));
  return `${payload}.${b64url(await mac(purpose, secret, payload))}`;
}

/** The signed value, or null when the token is malformed or forged. The caller checks its fields and expiry. */
export async function verifyValue(purpose: string, secrets: VerifySecrets, token: string): Promise<unknown> {
  const accepted = secretList(secrets);
  if (!accepted.length || accepted.some((secret) => typeof secret !== "string" || !secret.length)) return null;
  if (token.length > 4096) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  try {
    const given = fromB64url(signature);
    // Every accepted secret is checked in full, with no early exit, so timing
    // does not show which one matched.
    let ok = 0;
    for (const secret of accepted) ok |= sameBytes(given, await mac(purpose, secret, payload)) ? 1 : 0;
    return ok ? JSON.parse(new TextDecoder().decode(fromB64url(payload))) : null;
  } catch {
    return null;
  }
}
