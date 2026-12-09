/**
 * Bearer authenticator for the MCP prefix (#21).
 *
 * Reached only through the AUTHENTICATORS table in middleware/auth.ts, so a
 * bearer token is accepted on /api/mcp and nowhere else: every other path
 * keeps the session-cookie check and answers 401 to a bearer token.
 */
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { unauthorized } from "../lib/errors";
import { hashToken } from "./session";
import { PRIVILEGED_COLUMN, redactPrivileged, toSessionUser, type UserRow } from "../db/rows";

export const bearerAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) throw unauthorized("Missing bearer token");
  const row = await c.env.DB.prepare(
    `SELECT u.*, t.id AS token_id, t.client_kind AS token_client_kind,
            t.scene_id AS token_scene_id, t.revoked_at AS token_revoked_at,
            ${PRIVILEGED_COLUMN}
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
      }
    >();
  if (!row || row.token_revoked_at) throw unauthorized("Invalid or revoked token");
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
  });
  await next();
};
