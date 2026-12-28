/**
 * Receipts and claims as rows (#1097), so a project can list who received what
 * and a receipt can be found by its digest without reading a package. The
 * files beside each package stay the record (receipts.ts); the rows only ever
 * gain what those files say, so building them twice, or at once, is harmless.
 */
import type { Env } from "../../env";
import { liveScene } from "../../db/deleted";
import { claims, readReceipt, revocation, sequences, type PackageRow } from "./receipts";

/** Packages one hourly run looks at. */
const HOURLY = 50;
const ON_LIST = 20;

export async function indexReceipts(env: Env, pkg: PackageRow) {
  const statements: D1PreparedStatement[] = [];
  for (const n of await sequences(env, pkg)) {
    const [read, revoked, made] = await Promise.all([readReceipt(env, pkg, n), revocation(env, pkg, n), claims(env, pkg, n)]);
    if (!read) continue;
    const { receipt, digest } = read;
    statements.push(env.DB.prepare(
      `INSERT INTO package_receipts (package_id, sequence, digest, recipient, purpose, issued_at, file_digests, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (package_id, sequence) DO UPDATE SET revoked_at = COALESCE(package_receipts.revoked_at, excluded.revoked_at)`,
    ).bind(pkg.id, n, digest, receipt.recipient, receipt.purpose, receipt.issuedAt, JSON.stringify(receipt.files.map((f) => f.sha256)), revoked?.at ?? null));
    made.forEach((claim, i) => statements.push(env.DB.prepare(
      `INSERT INTO package_receipt_claims (package_id, sequence, number, source, aspect, result, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (package_id, sequence, number) DO NOTHING`,
    ).bind(pkg.id, n, i + 1, claim.source, claim.request.aspect, claim.request.result, claim.recordedAt)));
  }
  statements.push(env.DB.prepare("UPDATE export_packages SET receipts_indexed_at = ? WHERE id = ?").bind(new Date().toISOString(), pkg.id));
  await env.DB.batch(statements);
}

/**
 * Write a receipt, a claim or a revocation, then its rows. The package counts
 * as not indexed from before the write, so if the rows fail the hourly job
 * makes them.
 */
export async function recorded<T>(env: Env, pkg: PackageRow, write: () => Promise<T>): Promise<T> {
  await env.DB.prepare("UPDATE export_packages SET receipts_indexed_at = NULL WHERE id = ?").bind(pkg.id).run();
  const result = await write();
  try {
    await indexReceipts(env, pkg);
  } catch (error) {
    console.error(`Export ${pkg.id}: receipts not indexed yet:`, error);
  }
  return result;
}

/** Index packages that are not: those from before 0085, new ones, and any whose rows failed. True when none is left. */
export async function indexPending(env: Env, projectId?: string): Promise<boolean> {
  const limit = projectId ? ON_LIST : HOURLY;
  const { results } = await env.DB.prepare(
    `SELECT p.* FROM export_packages p ${projectId ? "JOIN scenes s ON s.id = p.scene_id AND s.project_id = ?" : ""}
     WHERE p.receipts_indexed_at IS NULL AND p.status = 'succeeded' ORDER BY ${projectId ? "p.created_at DESC" : "RANDOM()"} LIMIT ?`,
  ).bind(...(projectId ? [projectId] : []), limit + 1).all<PackageRow>();
  let failed = false;
  for (const pkg of results.slice(0, limit)) {
    try {
      await indexReceipts(env, pkg);
    } catch (error) {
      failed = true;
      console.error(`Export ${pkg.id}: receipts not indexed yet:`, error);
    }
  }
  return !failed && results.length <= limit;
}

/** Whether a digest is that of a receipt made here, and the digests of its files. Nothing else about it. */
export async function verifyDigest(env: Env, digest: string) {
  const row = await env.DB.prepare(
    `SELECT r.file_digests, r.revoked_at FROM package_receipts r JOIN export_packages p ON p.id = r.package_id
     WHERE r.digest = ? AND ${liveScene("p.scene_id")} LIMIT 1`,
  ).bind(digest).first<{ file_digests: string; revoked_at: string | null }>();
  return row && { digest, revoked: !!row.revoked_at, files: JSON.parse(row.file_digests) as string[] };
}

const PAGE = 50;
/** Who received what from a project, newest first. The project is the caller's: checked by the route. */
export async function projectDeliveries(env: Env, userId: string, projectId: string, before?: { issuedAt: string; packageId: string; sequence: number }) {
  const complete = await indexPending(env, projectId);
  const { results } = await env.DB.prepare(
    `SELECT r.package_id, r.sequence, r.digest, r.recipient, r.purpose, r.issued_at, r.revoked_at, p.kind, s.id AS scene_id, s.title
     FROM package_receipts r JOIN export_packages p ON p.id = r.package_id AND p.user_id = ?1 JOIN scenes s ON s.id = p.scene_id AND s.project_id = ?2
     WHERE ${liveScene("s.id")} AND (?3 IS NULL OR (r.issued_at, r.package_id, r.sequence) < (?3, ?4, ?5))
     ORDER BY r.issued_at DESC, r.package_id DESC, r.sequence DESC LIMIT ${PAGE + 1}`,
  ).bind(userId, projectId, before?.issuedAt ?? null, before?.packageId ?? null, before?.sequence ?? null).all<{
    package_id: string; sequence: number; digest: string; recipient: string; purpose: string; issued_at: string; revoked_at: string | null; kind: string; scene_id: string; title: string;
  }>();
  const page = results.slice(0, PAGE), ids = Array.from(new Set(page.map((r) => r.package_id))), marks = ids.map(() => "?").join(",");
  const [links, made] = ids.length ? await env.DB.batch([
    env.DB.prepare(`SELECT package_id, receipt, recipient, expires_at, revoked_at, download_count, last_download_at FROM package_share_grants WHERE package_id IN (${marks}) ORDER BY created_at DESC`).bind(...ids),
    env.DB.prepare(`SELECT package_id, sequence, source, aspect, result, recorded_at FROM package_receipt_claims WHERE package_id IN (${marks}) ORDER BY recorded_at DESC`).bind(...ids),
  ]) : [{ results: [] }, { results: [] }];
  const now = Date.now(), last = results.length > PAGE ? page[page.length - 1] : null;
  return {
    /** False while some packages' receipts are still being added to the list. */
    complete,
    next: last && `${last.issued_at}~${last.package_id}~${last.sequence}`,
    receipts: page.map((r) => ({
      packageId: r.package_id, sequence: r.sequence, digest: r.digest, recipient: r.recipient, purpose: r.purpose, issuedAt: r.issued_at, revokedAt: r.revoked_at,
      kind: r.kind, scene: { id: r.scene_id, title: r.title },
      links: (links.results as { package_id: string; receipt: number; recipient: string; expires_at: string; revoked_at: string | null; download_count: number; last_download_at: string | null }[])
        .filter((l) => l.package_id === r.package_id && l.receipt === r.sequence)
        .map((l) => ({ recipient: l.recipient, state: l.revoked_at ? "revoked" : Date.parse(l.expires_at) <= now ? "expired" : "active", downloads: l.download_count, lastDownloadAt: l.last_download_at })),
      claims: (made.results as { package_id: string; sequence: number; source: string; aspect: string; result: string; recorded_at: string }[])
        .filter((c) => c.package_id === r.package_id && c.sequence === r.sequence)
        .map((c) => ({ source: c.source, aspect: c.aspect, result: c.result, recordedAt: c.recorded_at })),
    })),
  };
}
