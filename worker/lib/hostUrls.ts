/**
 * Signed, expiring URLs for a self-hosted GPU worker (#31). The host reads the
 * job's input image and writes its output files through the Worker, so it is
 * never given R2 credentials, a session or an API key of ours.
 *
 * A token names one R2 key to GET, or one key prefix to PUT under, and an
 * expiry. It is an HMAC-SHA-256 over the payload, keyed by SESSION_SECRET with
 * a purpose label, so it cannot be used as or confused with a session.
 * Checking also accepts the previous secret while one is configured, so a
 * rotation does not strand a GPU job that is already running.
 */
import { sameBytes, secretList, type VerifySecrets } from "./signingSecrets";
import { userRoot } from "./storage-keys";

const PURPOSE = "host-files:v1:";
/** Long enough for a queued GPU job and its uploads; short enough to be useless after. */
export const HOST_URL_TTL_MS = 2 * 60 * 60 * 1000;

export type HostGrant =
  | { m: "GET"; k: string; e: number; u: string; j: string }
  | { m: "PUT"; p: string; e: number; u: string; j: string };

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

async function mac(secret: string, payload: string) {
  if(typeof secret!=="string" || !secret.length)throw new Error("Host signing is not configured");
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(PURPOSE + secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(payload)),
  );
}

export async function signHostGrant(secret: string, grant: HostGrant) {
  const payload = b64url(enc.encode(JSON.stringify(grant)));
  return `${payload}.${b64url(await mac(secret, payload))}`;
}

/** The grant, or null when the token is malformed, forged or expired. */
export async function verifyHostGrant(
  secrets: VerifySecrets,
  token: string,
  now = Date.now(),
): Promise<HostGrant | null> {
  const accepted = secretList(secrets);
  if(!accepted.length || accepted.some((secret)=>typeof secret!=="string" || !secret.length))return null;
  if (token.length > 4096) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  let given: Uint8Array;
  try {
    given = fromB64url(signature);
  } catch {
    return null;
  }
  // Every accepted secret is checked in full, with no early exit, so timing
  // does not show which one matched.
  let ok = 0;
  for (const secret of accepted)
    ok |= sameBytes(given, await mac(secret, payload)) ? 1 : 0;
  if (!ok) return null;
  try {
    const grant = JSON.parse(
      new TextDecoder().decode(fromB64url(payload)),
    ) as HostGrant;
    if (
      !Number.isSafeInteger(grant.e) ||
      grant.e <= now ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(grant.u ?? "") ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(grant.j ?? "")
    )
      return null;
    if (
      grant.m === "GET" &&
      (typeof grant.k !== "string" ||
        !grant.k.startsWith(userRoot(grant.u)) ||
        grant.k.includes(".."))
    )
      return null;
    if (grant.m === "PUT" && grant.p !== `${userRoot(grant.u)}layouts/${grant.j}/`)
      return null;
    if (grant.m === "GET" && typeof grant.k === "string") return grant;
    if (
      grant.m === "PUT" &&
      typeof grant.p === "string" &&
      grant.p.endsWith("/")
    )
      return grant;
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
  const match =
    /^users\/([A-Za-z0-9_-]{1,100})\/layouts\/([A-Za-z0-9_-]{1,100})\/$/.exec(
      input.uploadPrefix,
    );
  if (
    !match ||
    !input.imageKey.startsWith(userRoot(match[1])) ||
    input.imageKey.includes("..")
  )
    throw new Error("Invalid host asset scope");
  const [, u, j] = match;
  const url = new URL(origin);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("PUBLIC_ORIGIN must be an HTTPS origin");
  const e = now + HOST_URL_TTL_MS;
  const base = origin.replace(/\/+$/, "");
  return {
    imageUrl: `${base}/api/host-files/${await signHostGrant(secret, { m: "GET", k: input.imageKey, e, u, j })}`,
    uploadUrl: `${base}/api/host-files/${await signHostGrant(secret, { m: "PUT", p: input.uploadPrefix, e, u, j })}`,
    expiresAt: new Date(e).toISOString(),
  };
}
