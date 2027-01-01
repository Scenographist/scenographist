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
import { signValue, verifyValue, type VerifySecrets } from "./signingSecrets";
import { userRoot } from "./storage-keys";

const PURPOSE = "host-files:v1:";
/** Long enough for a queued GPU job and its uploads; short enough to be useless after. */
export const HOST_URL_TTL_MS = 2 * 60 * 60 * 1000;

export type HostGrant =
  | { m: "GET"; k: string; e: number; u: string; j: string }
  | { m: "PUT"; p: string; e: number; u: string; j: string };

export const signHostGrant = (secret: string, grant: HostGrant) => signValue(PURPOSE, secret, grant);

/** The grant, or null when the token is malformed, forged or expired. */
export async function verifyHostGrant(
  secrets: VerifySecrets,
  token: string,
  now = Date.now(),
): Promise<HostGrant | null> {
  const grant = (await verifyValue(PURPOSE, secrets, token)) as HostGrant | null;
  if (!grant) return null;
  try {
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
