/**
 * Signed, expiring URLs for a self-hosted GPU worker (#31). The host reads the
 * job's input image and writes its output files through the Worker, so it is
 * never given R2 credentials, a session or an API key of ours.
 *
 * A token names one R2 key to GET, or one key prefix to PUT under, and an
 * expiry. It is an HMAC-SHA-256 over the payload, keyed by SESSION_SECRET with
 * a purpose label, so it cannot be used as or confused with a session.
 */
const PURPOSE = "host-files:v1:";
/** Long enough for a queued GPU job and its uploads; short enough to be useless after. */
export const HOST_URL_TTL_MS = 2 * 60 * 60 * 1000;

export type HostGrant =
  | { m: "GET"; k: string; e: number }
  | { m: "PUT"; p: string; e: number };

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

async function mac(secret: string, payload: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(PURPOSE + secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
}

export async function signHostGrant(secret: string, grant: HostGrant) {
  const payload = b64url(enc.encode(JSON.stringify(grant)));
  return `${payload}.${b64url(await mac(secret, payload))}`;
}

/** The grant, or null when the token is malformed, forged or expired. */
export async function verifyHostGrant(secret: string, token: string, now = Date.now()): Promise<HostGrant | null> {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  let given: Uint8Array;
  try {
    given = fromB64url(signature);
  } catch {
    return null;
  }
  const expected = await mac(secret, payload);
  if (given.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given[i] ^ expected[i];
  if (diff) return null;
  try {
    const grant = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as HostGrant;
    if (typeof grant.e !== "number" || grant.e < now) return null;
    if (grant.m === "GET" && typeof grant.k === "string") return grant;
    if (grant.m === "PUT" && typeof grant.p === "string" && grant.p.endsWith("/")) return grant;
    return null;
  } catch {
    return null;
  }
}

/** URLs for one host job: read the input image, write files under the prefix. */
export async function hostAccess(
  secret: string,
  origin: string,
  input: { imageKey: string; uploadPrefix: string },
  now = Date.now(),
) {
  const e = now + HOST_URL_TTL_MS;
  const base = origin.replace(/\/+$/, "");
  return {
    imageUrl: `${base}/api/host-files/${await signHostGrant(secret, { m: "GET", k: input.imageKey, e })}`,
    uploadUrl: `${base}/api/host-files/${await signHostGrant(secret, { m: "PUT", p: input.uploadPrefix, e })}`,
    expiresAt: new Date(e).toISOString(),
  };
}
