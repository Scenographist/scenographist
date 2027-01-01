/**
 * Links that let a recipient download one package without an account (#1096).
 *
 * Whether packages may be opened without an account is an owner decision, so
 * this is off until PACKAGE_SHARING is "on": no link can be made and none
 * opens. Listing and revoking still work, so a link can always be ended.
 *
 * Every request through a link checks it again: the setting, the link, the
 * scene, the package, the receipt it stands on, and the digest of every file.
 * Whatever fails, the answer is the same 404.
 */
import type { Env } from "../../env";
import { generateToken, hashToken } from "../../auth/session";
import { liveScene, stayingAccount } from "../../db/deleted";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { id as newId } from "../../lib/ids";
import { hashPassword } from "../../lib/password";
import type { PackageReceipt } from "../../../shared/export/package-receipt";
import { currentDigests, type Digests } from "./digests";
import { packageExpiry } from "./lifetime";
import { packageFiles, readReceipt, receiptProblems, revocation, sequences, type FileRow, type PackageRow } from "./receipts";

export const MAX_LINK_HOURS = 24 * 365;
/** Links one package can have open at once. */
export const MAX_OPEN_LINKS = 50;
export const sharingOn = (env: Pick<Env, "PACKAGE_SHARING">) => env.PACKAGE_SHARING === "on";

export interface LinkRow {
  id: string; package_id: string; user_id: string; receipt: number; receipt_digest: string; recipient: string; token_hash: string;
  password_hash: string | null; expires_at: string; revoked_at: string | null; download_count: number; last_download_at: string | null; created_at: string;
}
export const linkSummary = (r: LinkRow, now = Date.now()) => ({
  id: r.id, receipt: r.receipt, recipient: r.recipient, passwordProtected: !!r.password_hash, expiresAt: r.expires_at, revokedAt: r.revoked_at,
  downloads: r.download_count, lastDownloadAt: r.last_download_at, createdAt: r.created_at,
  state: r.revoked_at ? "revoked" as const : Date.parse(r.expires_at) <= now ? "expired" as const : "active" as const,
});

/** The receipt a link stands on, as long as it is current and the stored files are the ones it names. */
async function standing(env: Env, pkg: PackageRow, sequence: number) {
  const read = await readReceipt(env, pkg, sequence);
  if (!read || (await revocation(env, pkg, sequence))) return null;
  const files = await packageFiles(env, pkg.id), digests = await currentDigests(env, pkg, files);
  return receiptProblems(read.receipt, digests).length ? null : { ...read, files, digests };
}

export interface NewLink { receipt?: number; recipient?: string; expiresInHours: number; password?: string }
export async function createLink(env: Env, pkg: PackageRow, body: NewLink) {
  if (!sharingOn(env)) throw new ApiError(503, "Links to packages are not turned on here.");
  if (pkg.status !== "succeeded" || pkg.cancelled_at || (await packageExpiry(env, pkg)).expired) throw new ApiError(409, "Only a finished package can be shared.");
  const issued = await sequences(env, pkg);
  let sequence = body.receipt;
  if (sequence === undefined)
    for (const n of issued.reverse()) if (!(await revocation(env, pkg, n))) { sequence = n; break; }
  if (sequence === undefined) throw new ApiError(409, "Issue a receipt first. A link stands on a receipt.", { reason: "no_receipt" });
  const on = await standing(env, pkg, sequence);
  if (!on) throw badRequest("That receipt is not current");
  const at = new Date(), now = at.toISOString(), token = generateToken(), id = newId("pln");
  const made = await env.DB.prepare(
    `INSERT INTO package_share_grants (id, package_id, user_id, receipt, receipt_digest, recipient, token_hash, password_hash, expires_at, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE
       (SELECT COUNT(*) FROM package_share_grants WHERE package_id = ? AND revoked_at IS NULL AND expires_at > ?) < ?`,
  ).bind(id, pkg.id, pkg.user_id, sequence, on.digest, body.recipient ?? on.receipt.recipient, await hashToken(token),
    body.password ? await hashPassword(body.password) : null, new Date(at.getTime() + body.expiresInHours * 3_600_000).toISOString(), now,
    pkg.id, now, MAX_OPEN_LINKS).run();
  if (!made.meta.changes) throw new ApiError(409, `A package can have ${MAX_OPEN_LINKS} open links. Revoke one first.`);
  const row = await env.DB.prepare("SELECT * FROM package_share_grants WHERE id = ?").bind(id).first<LinkRow>();
  return { link: linkSummary(row!), token, path: `/package/${token}` };
}
export async function listLinks(env: Env, packageId: string) {
  const { results } = await env.DB.prepare("SELECT * FROM package_share_grants WHERE package_id = ? ORDER BY created_at DESC, id LIMIT 500").bind(packageId).all<LinkRow>();
  return results.map((r) => linkSummary(r));
}
export async function revokeLink(env: Env, packageId: string, linkId: string) {
  // The first time stands; a repeat answers the same.
  await env.DB.prepare("UPDATE package_share_grants SET revoked_at = ? WHERE id = ? AND package_id = ? AND revoked_at IS NULL")
    .bind(new Date().toISOString(), linkId, packageId).run();
  const row = await env.DB.prepare("SELECT * FROM package_share_grants WHERE id = ? AND package_id = ?").bind(linkId, packageId).first<LinkRow>();
  if (!row) throw notFound("Link not found");
  return linkSummary(row);
}

/** The one answer for a link that is unknown, revoked, expired, deleted or turned off. */
export const noLink = () => notFound("This link does not work.");

/** The link itself, before anything about its package is read. */
export async function openLink(env: Env, token: string): Promise<LinkRow> {
  if (!sharingOn(env) || !token || token.length > 200) throw noLink();
  const row = await env.DB.prepare(
    `SELECT g.* FROM package_share_grants g JOIN export_packages p ON p.id = g.package_id
     WHERE g.token_hash = ? AND g.revoked_at IS NULL AND g.expires_at > ? AND ${liveScene("p.scene_id")} AND ${stayingAccount("g.user_id")}`,
  ).bind(await hashToken(token), new Date().toISOString()).first<LinkRow>();
  if (!row) throw noLink();
  return row;
}
export interface SharedPackage { pkg: PackageRow; receipt: PackageReceipt; digest: string; files: FileRow[]; digests: Digests }
/** What the link opens, checked against storage now. */
export async function sharedPackage(env: Env, link: LinkRow): Promise<SharedPackage> {
  const pkg = await env.DB.prepare("SELECT * FROM export_packages WHERE id = ? AND status = 'succeeded' AND cancelled_at IS NULL").bind(link.package_id).first<PackageRow>();
  if (!pkg || (await packageExpiry(env, pkg)).expired) throw noLink();
  const on = await standing(env, pkg, link.receipt);
  if (!on || on.digest !== link.receipt_digest) throw noLink();
  return { pkg, ...on };
}

/** Count and record one download. Refuses when the link ended since it was read. */
export async function recordDownload(env: Env, link: LinkRow, path: string | null) {
  const now = new Date().toISOString(), open = `id = ? AND revoked_at IS NULL AND expires_at > ? AND ${stayingAccount("package_share_grants.user_id")}`;
  const [, counted] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO package_downloads (id, grant_id, package_id, path, at) SELECT ?, id, package_id, ?, ? FROM package_share_grants WHERE ${open}`)
      .bind(newId("pdl"), path, now, link.id, now),
    env.DB.prepare(`UPDATE package_share_grants SET download_count = download_count + 1, last_download_at = ? WHERE ${open}`).bind(now, link.id, now),
  ]);
  if (!counted.meta.changes) throw noLink();
}
export async function downloads(env: Env, linkId: string) {
  return (await env.DB.prepare("SELECT path, at FROM package_downloads WHERE grant_id = ? ORDER BY at DESC, id LIMIT 200").bind(linkId).all<{ path: string | null; at: string }>()).results;
}
