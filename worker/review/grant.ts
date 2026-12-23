/**
 * Short-lived access grants for password-protected review links (#19).
 *
 * The password is checked once (bcrypt, on the strict limiter) by the unlock
 * route; later requests carry an HMAC grant instead, so no anonymous request
 * after unlock spends bcrypt CPU. A grant names one link and an expiry and is
 * signed with SESSION_SECRET.
 */
export const GRANT_TTL_SECONDS = 12 * 60 * 60;

function b64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function key(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`review-grant:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signGrant(secret: string, linkId: string, now = Date.now()) {
  const expires = Math.floor(now / 1000) + GRANT_TTL_SECONDS;
  const payload = `${linkId}.${expires}`;
  const sig = await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(payload));
  return { grant: `${payload}.${b64url(new Uint8Array(sig))}`, expiresAt: new Date(expires * 1000).toISOString() };
}

export async function verifyGrant(secret: string, linkId: string, grant: string | undefined | null) {
  if (!grant) return false;
  const parts = grant.split(".");
  if (parts.length !== 3 || parts[0] !== linkId) return false;
  const expires = Number(parts[1]);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000)) return false;
  const expected = await crypto.subtle.sign(
    "HMAC",
    await key(secret),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  const a = b64url(new Uint8Array(expected)),
    b = parts[2];
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
