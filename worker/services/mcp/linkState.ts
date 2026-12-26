/**
 * Live link state for the Export dialog's Live link tab (#20, #1283): one row
 * per real connection that can reach the scene, app token or sign-in.
 *
 *  - waiting:     the connection has not read this scene recently
 *  - connected:   seen within CONNECTED_WINDOW_MS at the current revision
 *  - out of sync: behind the current revision, or holding a conflict
 */
import type { Env } from "../../env";
import { liveScene } from "../../db/deleted";
import { CONNECTION_KINDS, type ConnectionKind } from "../../../shared/connector-applications";

export type LiveLinkState = "waiting" | "connected" | "out of sync";
export const CONNECTED_WINDOW_MS = 5 * 60 * 1000;
/** More connections than this are not useful in one panel; Apps lists them all. */
const MAX_ROWS = 50;

/**
 * api_tokens.client_kind allows four values only (migration 0009), so the
 * newer kinds are kept in `application` (0062) on a row of kind "other".
 */
const STORED_KINDS = new Set<string>(["blender", "unreal", "unity", "other"]);
export const storedKind = (kind: ConnectionKind) =>
  STORED_KINDS.has(kind) ? { client_kind: kind as string, application: null } : { client_kind: "other", application: kind as string };
export const shownKind = (row: { client_kind: string; application: string | null }): ConnectionKind => {
  const kind = row.application ?? row.client_kind;
  return (CONNECTION_KINDS as readonly string[]).includes(kind) ? (kind as ConnectionKind) : "other";
};

/**
 * When a connection ends, for a row `t` of api_tokens. A sign-in lasts as long
 * as its live refresh token: its hour-long access token is renewed.
 */
export const CONNECTION_ENDS = `CASE WHEN t.oauth_client_id IS NULL THEN t.expires_at
                 ELSE COALESCE((SELECT MAX(r.expires_at) FROM oauth_refresh_tokens r
                                 WHERE r.token_id = t.id AND r.used_at IS NULL), t.expires_at)
            END`;

export interface LiveLinkRow {
  /** The connection's id, as in GET /api/tokens. */
  id: string;
  kind: ConnectionKind;
  label: string;
  /** Made by signing in, not with a token from Settings. */
  signIn: boolean;
  access: "read" | "write";
  state: LiveLinkState;
  sceneId: string | null;
  sceneTitle: string | null;
  pendingIn: number;
  pendingOut: number;
  conflicts: { objectId: string; objectName: string }[];
}

interface Row {
  id: string;
  label: string;
  client_kind: string;
  application: string | null;
  access: "read" | "write";
  oauth_client_id: string | null;
  scene_id: string | null;
  last_seen_at: string | null;
  last_revision: number | null;
  conflicts: string | null;
  title: string | null;
  revision: number | null;
}

export async function liveLinkState(
  env: Env,
  userId: string,
  sceneId: string | null,
  at = Date.now(),
): Promise<LiveLinkRow[]> {
  // The newest link per connection, only for a scene that is live and that the
  // connection still reaches.
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.label, t.client_kind, t.application, t.access, t.oauth_client_id,
            l.scene_id, l.last_seen_at, l.last_revision, l.conflicts, s.title, s.revision
       FROM api_tokens t
       LEFT JOIN scene_links l ON l.id = (
         SELECT k.id FROM scene_links k JOIN scenes q ON q.id = k.scene_id AND q.user_id = k.user_id
          WHERE k.token_id = t.id AND k.user_id = t.user_id AND ${liveScene("q.id")}
            AND (t.scene_id IS NULL OR t.scene_id = k.scene_id)
            AND (t.project_id IS NULL OR t.project_id = q.project_id)
            AND (?3 IS NULL OR k.scene_id = ?3)
          ORDER BY k.last_seen_at DESC LIMIT 1)
       LEFT JOIN scenes s ON s.id = l.scene_id
      WHERE t.user_id = ?1 AND t.revoked_at IS NULL
        AND (${CONNECTION_ENDS} IS NULL OR ${CONNECTION_ENDS} > ?2)
        AND (?3 IS NULL OR ((t.scene_id IS NULL OR t.scene_id = ?3)
          AND (t.project_id IS NULL OR t.project_id = (SELECT project_id FROM scenes WHERE id = ?3 AND user_id = ?1))))
      ORDER BY t.created_at DESC, t.rowid DESC LIMIT ${MAX_ROWS}`,
  )
    .bind(userId, new Date(at).toISOString(), sceneId)
    .all<Row>();
  return results.map((r) => {
    const conflicts = JSON.parse(r.conflicts ?? "[]") as LiveLinkRow["conflicts"];
    const pendingOut = r.scene_id ? Math.max(0, r.revision! - r.last_revision!) : 0;
    const recent = !!r.last_seen_at && at - Date.parse(r.last_seen_at) <= CONNECTED_WINDOW_MS;
    return {
      id: r.id,
      kind: shownKind(r),
      label: r.label,
      signIn: !!r.oauth_client_id,
      access: r.access,
      state: conflicts.length || pendingOut ? "out of sync" : recent ? "connected" : "waiting",
      sceneId: r.scene_id ?? sceneId,
      sceneTitle: r.title,
      pendingIn: conflicts.length,
      pendingOut,
      conflicts,
    };
  });
}
