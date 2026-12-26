/**
 * Short-lived download links for one package (#1287). A connector asks for the
 * link through its token; the link then works in anything that can fetch a URL,
 * without the token.
 *
 * A link names one account, one package and the connection that asked. It is
 * signed with SESSION_SECRET and a purpose of its own, so it opens nothing
 * else. routes/packageDownloads.ts checks again, on every use, that the connection
 * is still allowed to export and the package is still the owner's.
 */
import { signValue, verifyValue, type VerifySecrets } from "./signingSecrets";

const PURPOSE = "package-download:v1:";
export const PACKAGE_LINK_TTL_MS = 10 * 60 * 1000;

export interface PackageLink {
  /** An export package, or the publication of a take. */
  kind: "export" | "publication";
  /** Package id, or take id for a publication. */
  id: string;
  userId: string;
  /** The connection (api_tokens.id) that asked for the link. */
  tokenId: string;
  expires: number;
}
const ID = /^[A-Za-z0-9_-]{1,200}$/;

export async function packageLink(
  secret: string,
  origin: string,
  grant: Omit<PackageLink, "expires">,
  now = Date.now(),
): Promise<{ url: string; expiresAt: string }> {
  const expires = now + PACKAGE_LINK_TTL_MS;
  const { kind, id, userId, tokenId } = grant;
  const token = await signValue(PURPOSE, secret, { kind, id, userId, tokenId, expires } satisfies PackageLink);
  return { url: `${origin}/api/package-downloads/${token}`, expiresAt: new Date(expires).toISOString() };
}

/** What the link names, or null when it is malformed, forged or expired. */
export async function readPackageLink(secrets: VerifySecrets, token: string, now = Date.now()): Promise<PackageLink | null> {
  const link = (await verifyValue(PURPOSE, secrets, token)) as PackageLink | null;
  if (!link || typeof link !== "object") return null;
  if (link.kind !== "export" && link.kind !== "publication") return null;
  if (![link.id, link.userId, link.tokenId].every((v) => typeof v === "string" && ID.test(v))) return null;
  if (!Number.isSafeInteger(link.expires) || link.expires <= now || link.expires > now + PACKAGE_LINK_TTL_MS) return null;
  return link;
}
