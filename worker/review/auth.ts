/**
 * Link-token authenticator for /api/review/:token/* (#19).
 *
 * Resolves the token in the path to a review link by its SHA-256 hash, refuses
 * unknown, revoked and expired links before any route runs (so no scene data
 * or asset is ever returned for them), requires a signed grant for
 * password-protected links (except on the unlock route, which checks the
 * password itself) and sets a reviewer context instead of userId.
 */
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { hashToken } from "../auth/session";
import { ApiError, notFound } from "../lib/errors";
import { verifyGrant } from "./grant";
import { verifySecrets } from "../lib/signingSecrets";
import { liveScene, stayingAccount } from "../db/deleted";

export interface ReviewLinkRow {
  id: string;
  user_id: string;
  scene_id: string;
  take_id: string | null;
  take_name: string;
  scene_revision: number;
  token_hash: string;
  access: "view" | "comment";
  expires_at: string | null;
  password_hash: string | null;
  visit_count: number;
  last_opened_at: string | null;
  revoked_at: string | null;
  created_at: string;
  /** 0 for a link made before clients could see stop notes; undefined before migration 0049. */
  full_captions?: number;
}

export function linkState(row: Pick<ReviewLinkRow, "revoked_at" | "expires_at">, now = Date.now()) {
  if (row.revoked_at) return "revoked" as const;
  if (row.expires_at && Date.parse(row.expires_at) <= now) return "expired" as const;
  return "active" as const;
}

export async function findLinkByToken(db: D1Database, token: string) {
  if (!token || token.length > 200) return null;
  return db
    // The link of a deleted scene is unknown until the scene is restored.
    .prepare(`SELECT * FROM review_links WHERE token_hash = ? AND ${liveScene("review_links.scene_id")} AND ${stayingAccount("review_links.user_id")}`)
    .bind(await hashToken(token))
    .first<ReviewLinkRow>();
}

/**
 * A browser reports a refused WebSocket handshake only as close code 1006, the
 * same as a dropped connection, so a page would keep reconnecting to a link
 * that is gone. Refuse a live-socket upgrade with the close code an open socket
 * gets when its link is revoked (4403), carrying the same message.
 */
function refusedSocket(reason: string) {
  const pair = new WebSocketPair();
  pair[1].accept();
  pair[1].close(4403, reason);
  return new Response(null, { status: 101, webSocket: pair[0] });
}

export const reviewLinkAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const segments = new URL(c.req.url).pathname.split("/");
  // ["", "api", "review", token, ...rest]
  const token = decodeURIComponent(segments[3] ?? "");
  const link = await findLinkByToken(c.env.DB, token);
  const state = link ? linkState(link) : null;
  const upgrade = segments[4] === "live" && segments.length === 5 && c.req.header("Upgrade")?.toLowerCase() === "websocket";
  if (upgrade && state !== "active")
    return refusedSocket(
      state === "revoked" ? "This review link has been revoked" : state === "expired" ? "This review link has expired" : "Review link not found",
    );
  if (!link) throw notFound("Review link not found");
  if (state === "revoked") throw new ApiError(410, "This review link has been revoked", { state });
  if (state === "expired") throw new ApiError(410, "This review link has expired", { state });
  const isUnlock = segments[4] === "unlock" && segments.length === 5 && c.req.method === "POST";
  let validUntil = link.expires_at ? Date.parse(link.expires_at) : null;
  if (link.password_hash && !isUnlock) {
    const grant = c.req.header("X-Review-Grant") ?? c.req.query("grant");
    if (!(await verifyGrant(verifySecrets(c.env), link.id, grant)))
      throw new ApiError(401, "This review link needs a password", { passwordRequired: true });
    // verifyGrant checked the link, integer deadline and HMAC before this read.
    const grantDeadline = Number(grant!.split(".")[1]) * 1000;
    validUntil = validUntil === null ? grantDeadline : Math.min(validUntil, grantDeadline);
  }
  c.set("review", {
    validUntil,
    linkId: link.id,
    ownerId: link.user_id,
    sceneId: link.scene_id,
    takeId: link.take_id,
    access: link.access,
  });
  await next();
};
