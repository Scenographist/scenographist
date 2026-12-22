/**
 * Bearer authenticator for the MCP prefix (#21).
 *
 * Reached only through the AUTHENTICATORS table in middleware/auth.ts, so a
 * bearer token is accepted on /api/mcp and nowhere else: every other path
 * keeps the session-cookie check and answers 401 to a bearer token. Admin
 * routes are session-only, so no bearer token, app-issued or OAuth, reaches
 * them.
 *
 * #142: OAuth grants (oauth_client_id set) also carry an expiry and the
 * resource they were issued for; both are checked on every call. Every 401
 * names the protected resource metadata, so OAuth clients can discover the
 * authorization server (RFC 9728 section 5.1).
 */
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { hashToken } from "./session";
import { PRIVILEGED_COLUMN, redactPrivileged, toSessionUser, type UserRow } from "../db/rows";
import { audit, bearerChallenge, mcpResource, serverOrigin } from "../services/oauth";

export const bearerAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = serverOrigin(c.env, c.req.url);
  const refuse = (message: string, presented: boolean) =>
    c.json({ error: message }, 401, {
      "WWW-Authenticate": bearerChallenge(origin, presented ? { error: "invalid_token", description: message } : {}),
    });
  const header = c.req.header("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return refuse("Missing bearer token", false);
  const row = await c.env.DB.prepare(
    `SELECT u.*, t.id AS token_id, t.client_kind AS token_client_kind,
            t.scene_id AS token_scene_id, t.revoked_at AS token_revoked_at,
            ${PRIVILEGED_COLUMN},
            t.access AS token_access, t.expires_at AS token_expires_at,
            t.oauth_client_id AS token_oauth_client_id, t.oauth_resource AS token_oauth_resource
       FROM api_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = ?`,
  )
    .bind(await hashToken(match[1]))
    .first<
      UserRow & {
        token_id: string;
        token_client_kind: string;
        token_scene_id: string | null;
        token_revoked_at: string | null;
        privileged: number;
        token_access: "read" | "write";
        token_expires_at: string | null;
        token_oauth_client_id: string | null;
        token_oauth_resource: string | null;
      }
    >();
  if (!row || row.token_revoked_at) return refuse("Invalid or revoked token", true);
  const expired = row.token_expires_at !== null && row.token_expires_at <= new Date().toISOString();
  if (!row.token_oauth_client_id && expired) return refuse("Token expired", true);
  if (row.token_oauth_client_id) {
    const reason =
      expired
        ? "expired"
        : row.token_oauth_resource !== mcpResource(origin)
          ? "wrong_resource"
          : null;
    if (reason) {
      await audit(c.env, {
        event: "access",
        outcome: "refused",
        userId: row.id,
        clientId: row.token_oauth_client_id,
        tokenId: row.token_id,
        reason,
      });
      return refuse(reason === "expired" ? "Token expired" : "Token was issued for another resource", true);
    }
  }
  await c.env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), row.token_id)
    .run();
  // An MCP client acting for a privileged account never learns its profile.
  const user = redactPrivileged(toSessionUser(row), row.privileged);
  c.set("user", user);
  c.set("userId", user.id);
  c.set("apiToken", {
    id: row.token_id,
    clientKind: row.token_client_kind,
    sceneId: row.token_scene_id,
    access: row.token_access === "read" ? "read" : "write",
    oauth: row.token_oauth_client_id !== null,
  });
  await next();
};
