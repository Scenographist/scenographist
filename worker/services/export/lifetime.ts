/**
 * How long a handoff package is kept, and deleting one (#1098).
 *
 * EXPORT_PACKAGE_LIFETIME_DAYS is a plain setting. Unset, no package expires,
 * as before: how long to keep them is an owner decision. A value that is not a
 * whole number of days counts as unset, so a typing mistake deletes nothing.
 * It dates packages made while it is set, never older ones.
 *
 * A package with an open link, or with a receipt that has not been revoked, is held: somebody was
 * told these exact files exist. It does not expire, and deleting it needs an
 * explicit confirmation.
 */
import type { Env } from "../../env";
import { liveScene } from "../../db/deleted";
import { ApiError, notFound } from "../../lib/errors";
import { withdraw } from "../withdrawals";

const DAY = 86_400_000;
/** Packages one hourly run ends. The rest wait an hour. */
export const EXPIRY_BATCH = 25;

export interface LifetimeRow {
  id: string;
  r2_prefix: string;
  /** Absent before migration 0060. */
  expires_at?: string | null;
  expired_at?: string | null;
}

export function packageLifetimeDays(env: Pick<Env, "EXPORT_PACKAGE_LIFETIME_DAYS">): number | null {
  const setting = env.EXPORT_PACKAGE_LIFETIME_DAYS;
  if (setting === undefined || !/^[1-9]\d{0,4}$/.test(setting)) return null;
  return Number(setting);
}

/** Batched with the package's own insert. Nothing while no lifetime is set. */
export function expiryStatements(env: Env, packageId: string, createdAt: string): D1PreparedStatement[] {
  const days = packageLifetimeDays(env);
  if (days === null) return [];
  return [env.DB.prepare("UPDATE export_packages SET expires_at = ? WHERE id = ?")
    .bind(new Date(Date.parse(createdAt) + days * DAY).toISOString(), packageId)];
}

async function keysUnder(env: Env, prefix: string) {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}
async function remove(env: Env, keys: string[]) {
  // R2 deletes at most 1000 keys in one call.
  for (let i = 0; i < keys.length; i += 1000) await env.BUCKET.delete(keys.slice(i, i + 1000));
}
const receiptsFolder = (pkg: Pick<LifetimeRow, "r2_prefix">) => `${pkg.r2_prefix}receipts/`;

export interface PackageHolds { receipts: number; links: number }
/** What makes a package worth keeping: receipts nobody revoked, and links that still open it. */
export async function packageHolds(env: Env, pkg: LifetimeRow): Promise<PackageHolds> {
  const names = (await keysUnder(env, receiptsFolder(pkg))).map((k) => k.slice(receiptsFolder(pkg).length));
  const revoked = new Set(names.flatMap((n) => /^(\d{6})\/revoked\.json$/.exec(n)?.[1] ?? []));
  const links = await env.DB.prepare("SELECT COUNT(*) AS n FROM package_share_grants WHERE package_id = ? AND revoked_at IS NULL AND expires_at > ?")
    .bind(pkg.id, new Date().toISOString()).first<number>("n");
  return { receipts: names.filter((n) => /^\d{6}\.json$/.test(n) && !revoked.has(n.slice(0, 6))).length, links: links ?? 0 };
}
const held = (holds: PackageHolds) => holds.receipts + holds.links > 0;

export interface PackageExpiry {
  /** The date it was given, or null when it is kept for ever. */
  at: string | null;
  expired: boolean;
  /** Past its date and kept all the same. */
  held: boolean;
}
export async function packageExpiry(env: Env, pkg: LifetimeRow, nowMs = Date.now()): Promise<PackageExpiry> {
  const at = pkg.expires_at ?? null;
  if (pkg.expired_at) return { at, expired: true, held: false };
  if (!at || Date.parse(at) > nowMs) return { at, expired: false, held: false };
  // Past its date and not swept yet: it reads as what the sweep will make of it.
  const kept = held(await packageHolds(env, pkg));
  return { at, expired: !kept, held: kept };
}
export const expiredMessage = (expiry: PackageExpiry) =>
  `This package expired on ${expiry.at!.slice(0, 10)} and its files are gone. Export again.`;

/** Delete the package's files, rows and records. The caller's own packages only. */
export async function deletePackage(env: Env, userId: string, packageId: string, confirmed: boolean) {
  const pkg = await env.DB.prepare("SELECT * FROM export_packages WHERE id = ? AND user_id = ?")
    .bind(packageId, userId).first<LifetimeRow & { status: string }>();
  if (!pkg) throw notFound("Package not found");
  if (pkg.status === "queued" || pkg.status === "running")
    throw new ApiError(409, "This package is still being written. Cancel it first, then delete it.", { reason: "package_running" });
  if (!confirmed) {
    const holds = await packageHolds(env, pkg);
    if (held(holds)) throw new ApiError(409, holdMessage(holds), { reason: "package_in_use", ...holds });
  }
  await withdraw(env, userId, { kind: "export-package", id: pkg.id }, async () => {
    // Files first: if this stops half way the package is still listed, and
    // deleting it again finishes the work.
    await remove(env, await keysUnder(env, pkg.r2_prefix));
    const gone = await env.DB.prepare("DELETE FROM export_packages WHERE id = ? AND user_id = ?").bind(pkg.id, userId).run();
    if (!gone.meta.changes) throw notFound("Package not found");
    // Anything written while the list above was read. The rows are gone, so
    // nothing serves it and nothing new can be written.
    await env.BUCKET.list({ prefix: pkg.r2_prefix }).then((left) => remove(env, left.objects.map((o) => o.key)))
      .catch((error) => console.error(`Export ${pkg.id}: could not check for late files:`, error));
  });
}
function holdMessage({ receipts, links }: PackageHolds) {
  const parts = [receipts && `${receipts} current ${receipts === 1 ? "receipt" : "receipts"}`, links && `${links} open ${links === 1 ? "link" : "links"}`].filter(Boolean);
  return `This package has ${parts.join(" and ")}. Deleting it removes them too. Confirm to delete it.`;
}

/**
 * Hourly. Ends packages past their date and removes their files. The row stays,
 * so its history still says what it was and when it expired. Safe to run twice
 * or to stop half way: a package whose files may still be stored has no
 * cleared_at and is taken again. A scene in Recently deleted is left alone,
 * because restoring it promises everything back.
 */
export async function sweepExpiredPackages(env: Env, nowMs: number): Promise<{ expired: number; held: number; failed: number }> {
  const now = new Date(nowMs).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT id, r2_prefix, expires_at, expired_at FROM export_packages p
     WHERE expires_at <= ? AND cleared_at IS NULL AND status IN ('succeeded','failed') AND ${liveScene("p.scene_id")}
     ORDER BY RANDOM() LIMIT ?`,
  ).bind(now, EXPIRY_BATCH).all<LifetimeRow>();
  const outcome = { expired: 0, held: 0, failed: 0 };
  for (const pkg of results) {
    try {
      if (!pkg.expired_at) {
        if (held(await packageHolds(env, pkg))) { outcome.held++; continue; }
        // Marked before anything is removed, so no download starts on a package losing its files.
        await env.DB.prepare("UPDATE export_packages SET expired_at = ? WHERE id = ? AND expired_at IS NULL").bind(now, pkg.id).run();
      }
      // Revoked receipts stay readable: they are the record of what was once handed over.
      await remove(env, (await keysUnder(env, pkg.r2_prefix)).filter((k) => !k.startsWith(receiptsFolder(pkg))));
      await env.DB.prepare("UPDATE export_packages SET cleared_at = ? WHERE id = ?").bind(now, pkg.id).run();
      outcome.expired++;
    } catch (error) {
      outcome.failed++;
      console.error(`Export ${pkg.id} could not be expired:`, error);
    }
  }
  return outcome;
}
