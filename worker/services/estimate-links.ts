/**
 * Links that let a recipient open the client copy of one saved estimate
 * without an account (#1097). They follow the rules of package links
 * (export/links.ts) and open on the same page: off until PACKAGE_SHARING is
 * "on", checked again on every request, and one 404 whatever fails.
 *
 * Only the lines the owner named for the client are ever sent. The estimate's
 * own name, supplier terms and notes are not, because they are internal.
 */
import { clientEstimate, clientEstimateCsv, estimateSchema } from "../../shared/project-estimates";
import { generateToken, hashToken } from "../auth/session";
import { liveProject, stayingAccount } from "../db/deleted";
import type { Env } from "../env";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { id as newId } from "../lib/ids";
import { hashPassword } from "../lib/password";
import { MAX_OPEN_LINKS, noLink, sharingOn } from "./export/links";
import { clientEstimatePdf, estimatePrefix, readEstimate } from "./project-estimate-files";

/** Tells an estimate's link from a package's before anything is read. */
const PREFIX = "est_";
export const isEstimateToken = (token: string) => token.startsWith(PREFIX);

export interface EstimateLinkRow {
  id: string; project_id: string; user_id: string; estimate_id: string; recipient: string; token_hash: string; password_hash: string | null;
  expires_at: string; revoked_at: string | null; download_count: number; last_download_at: string | null; created_at: string;
}
const summary = (r: EstimateLinkRow, now = Date.now()) => ({
  id: r.id, recipient: r.recipient, passwordProtected: !!r.password_hash, expiresAt: r.expires_at, revokedAt: r.revoked_at,
  downloads: r.download_count, lastDownloadAt: r.last_download_at, createdAt: r.created_at,
  state: r.revoked_at ? "revoked" as const : Date.parse(r.expires_at) <= now ? "expired" as const : "active" as const,
});
const putAway = (project: string, estimate: string) => `EXISTS (SELECT 1 FROM project_estimate_archives a WHERE a.project_id = ${project} AND a.estimate_id = ${estimate})`;

export interface NewEstimateLink { recipient: string; expiresInHours: number; password?: string }
export async function createEstimateLink(env: Env, userId: string, projectId: string, estimateId: string, body: NewEstimateLink) {
  const { id: estimate, estimate: saved } = await readEstimate(env.BUCKET, estimatePrefix(userId, projectId), estimateId);
  if (!clientEstimate(saved).rows.length) throw badRequest("Choose at least one line for the client handoff");
  const at = new Date(), now = at.toISOString(), token = PREFIX + generateToken(), id = newId("esl");
  const made = await env.DB.prepare(
    `INSERT INTO estimate_share_grants (id, project_id, user_id, estimate_id, recipient, token_hash, password_hash, expires_at, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE NOT ${putAway("?2", "?4")} AND
       (SELECT COUNT(*) FROM estimate_share_grants WHERE project_id = ?2 AND estimate_id = ?4 AND revoked_at IS NULL AND expires_at > ?9) < ?10`,
  ).bind(id, projectId, userId, estimate, body.recipient, await hashToken(token), body.password ? await hashPassword(body.password) : null,
    new Date(at.getTime() + body.expiresInHours * 3_600_000).toISOString(), now, MAX_OPEN_LINKS).run();
  if (!made.meta.changes) throw new ApiError(409, `An archived estimate cannot be shared, and an estimate can have ${MAX_OPEN_LINKS} open links.`);
  const row = await env.DB.prepare("SELECT * FROM estimate_share_grants WHERE id = ?").bind(id).first<EstimateLinkRow>();
  return { link: summary(row!), token, path: `/package/${token}` };
}
export async function listEstimateLinks(env: Env, projectId: string, estimateId: string) {
  const { results } = await env.DB.prepare("SELECT * FROM estimate_share_grants WHERE project_id = ? AND estimate_id = ? ORDER BY created_at DESC, id LIMIT 500")
    .bind(projectId, estimateId).all<EstimateLinkRow>();
  return results.map((r) => summary(r));
}
export async function revokeEstimateLink(env: Env, projectId: string, estimateId: string, linkId: string) {
  // The first time stands; a repeat answers the same.
  await env.DB.prepare("UPDATE estimate_share_grants SET revoked_at = ? WHERE id = ? AND project_id = ? AND estimate_id = ? AND revoked_at IS NULL")
    .bind(new Date().toISOString(), linkId, projectId, estimateId).run();
  const link = (await listEstimateLinks(env, projectId, estimateId)).find((l) => l.id === linkId);
  if (!link) throw notFound("Link not found");
  return link;
}
export async function estimateDownloads(env: Env, linkId: string) {
  return (await env.DB.prepare("SELECT path, at FROM estimate_downloads WHERE grant_id = ? ORDER BY at DESC, id LIMIT 200").bind(linkId).all<{ path: string; at: string }>()).results;
}

/** True for as long as the link works: both questions about it ask this. `?` is the time now. */
const WORKS = `revoked_at IS NULL AND expires_at > ? AND ${liveProject("estimate_share_grants.project_id")}
  AND ${stayingAccount("estimate_share_grants.user_id")} AND NOT ${putAway("estimate_share_grants.project_id", "estimate_share_grants.estimate_id")}`;

/** The link itself, before its estimate is read. */
export async function openEstimateLink(env: Env, token: string): Promise<EstimateLinkRow> {
  if (!sharingOn(env) || token.length > 200) throw noLink();
  const row = await env.DB.prepare(`SELECT * FROM estimate_share_grants WHERE token_hash = ? AND ${WORKS}`)
    .bind(await hashToken(token), new Date().toISOString()).first<EstimateLinkRow>();
  if (!row) throw noLink();
  return row;
}
/** What the link opens: the client's lines of the version it was made for. */
export async function sharedEstimate(env: Env, link: EstimateLinkRow) {
  const item = await env.BUCKET.get(estimatePrefix(link.user_id, link.project_id) + link.estimate_id), bytes = await item?.text();
  // The id is the digest of the saved bytes.
  if (bytes === undefined || (await hashToken(bytes)) !== link.estimate_id) throw noLink();
  const client = clientEstimate(estimateSchema.parse(JSON.parse(bytes)));
  if (!client.rows.length) throw noLink();
  return client;
}

export const ESTIMATE_FILES = { "project-estimate.pdf": "application/pdf", "project-estimate.csv": "text/csv; charset=utf-8" } as const;
export const isEstimateFile = (path: string): path is keyof typeof ESTIMATE_FILES => Object.hasOwn(ESTIMATE_FILES, path);
export const estimateFile = async (client: ReturnType<typeof clientEstimate>, path: keyof typeof ESTIMATE_FILES) =>
  path === "project-estimate.pdf" ? clientEstimatePdf(client) : new TextEncoder().encode(clientEstimateCsv(client));

/** Count and record one download. Refuses when the link ended since it was read. */
export async function recordEstimateDownload(env: Env, link: EstimateLinkRow, path: string) {
  const now = new Date().toISOString();
  const [, counted] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO estimate_downloads (id, grant_id, path, at) SELECT ?, id, ?, ? FROM estimate_share_grants WHERE id = ? AND ${WORKS}`)
      .bind(newId("edl"), path, now, link.id, now),
    env.DB.prepare(`UPDATE estimate_share_grants SET download_count = download_count + 1, last_download_at = ? WHERE id = ? AND ${WORKS}`).bind(now, link.id, now),
  ]);
  if (!counted.meta.changes) throw noLink();
}
