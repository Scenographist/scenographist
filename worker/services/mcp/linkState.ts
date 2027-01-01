/**
 * Live link state for the Export dialog's Live link tab (#20, #1283): one row
 * per real connection that can reach the scene, app token or sign-in.
 *
 *  - waiting:     the connection has not read this scene recently
 *  - connected:   seen within CONNECTED_WINDOW_MS at the current revision
 *  - out of sync: behind the current revision, holding a conflict, or with
 *                 returned changes waiting for the owner
 *
 * pendingOut comes from the scene's log, pendingIn from the inbox (#1126).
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
 * newer kinds are kept in `application` (0112) on a row of kind "other".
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

/** A refused write: what the scene has and what the tool sent, per property. Older rows only name the object. */
export interface LinkConflict {
  objectId: string;
  objectName: string;
  fields?: { field: string; scene: unknown; tool: unknown }[];
}
/** What was offered to a tool and what it reported. `read` is seen here; the report is the tool's own word. */
export interface ReceiverRecord {
  offeredRevision: number | null;
  offeredAt: string | null;
  read: boolean;
  application: string | null;
  applicationVersion: string | null;
  reportedRevision: number | null;
  reportedResult: "applied" | "partly" | "failed" | null;
  reportedAt: string | null;
}
export interface LiveLinkRow {
  /** The connection's id, as in GET /api/tokens. */
  id: string;
  kind: ConnectionKind;
  label: string;
  /** Made by signing in, not with a token from Settings. */
  signIn: boolean;
  access: "read" | "write";
  /** Its access is over. It is listed only while changes it returned wait for the owner. */
  ended: boolean;
  state: LiveLinkState;
  sceneId: string | null;
  sceneTitle: string | null;
  pendingIn: number;
  pendingOut: number;
  /** The tool must read the whole scene: the log no longer reaches back to its last read. */
  resync: boolean;
  conflicts: LinkConflict[];
  receiver: ReceiverRecord | null;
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
  ended: number;
  pending_in: number;
  logged: number;
  first_logged: number | null;
  receiver: string | null;
  offered_revision: number | null;
  offered_at: string | null;
  tool: string | null;
  application_version: string | null;
  reported_revision: number | null;
  reported_result: ReceiverRecord["reportedResult"];
  reported_at: string | null;
}

/** Revisions a connection has not read. `resync`: the log no longer reaches back to its last read, so it must read the whole scene. */
export function unread(since: number, revision: number, logged: number, firstLogged: number | null) {
  const resync = since < revision && firstLogged !== since + 1;
  return { pending: resync ? revision - since : logged, resync };
}

export async function liveLinkState(
  env: Env,
  userId: string,
  sceneId: string | null,
  at = Date.now(),
): Promise<LiveLinkRow[]> {
  // The newest link per connection, only for a scene that is live and that the
  // connection still reaches. One whose access ended stays while the owner has
  // its returned changes to answer.
  const ended = `(t.revoked_at IS NOT NULL OR COALESCE(${CONNECTION_ENDS} <= ?2, 0))`;
  const waiting = `SELECT COUNT(*) FROM live_link_inbox i WHERE i.token_id = t.id AND i.user_id = t.user_id AND i.status = 'waiting' AND ${liveScene("i.scene_id")}`;
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.label, t.client_kind, t.application, t.access, t.oauth_client_id, ${ended} AS ended,
            l.scene_id, l.last_seen_at, l.last_revision, l.conflicts, s.title, s.revision,
            (${waiting} AND (COALESCE(?3, l.scene_id) IS NULL OR i.scene_id = COALESCE(?3, l.scene_id))) AS pending_in,
            (SELECT COUNT(*) FROM scene_operations o WHERE o.scene_id = l.scene_id AND o.revision > l.last_revision AND o.revision <= s.revision) AS logged,
            (SELECT MIN(revision) FROM scene_operations o WHERE o.scene_id = l.scene_id AND o.revision > l.last_revision AND o.revision <= s.revision) AS first_logged,
            r.token_id AS receiver, r.offered_revision, r.offered_at, r.application AS tool, r.application_version,
            r.reported_revision, r.reported_result, r.reported_at
       FROM api_tokens t
       LEFT JOIN scene_links l ON l.id = (
         SELECT k.id FROM scene_links k JOIN scenes q ON q.id = k.scene_id AND q.user_id = k.user_id
          WHERE k.token_id = t.id AND k.user_id = t.user_id AND ${liveScene("q.id")}
            AND (t.scene_id IS NULL OR t.scene_id = k.scene_id)
            AND (t.project_id IS NULL OR t.project_id = q.project_id)
            AND (?3 IS NULL OR k.scene_id = ?3)
          ORDER BY k.last_seen_at DESC LIMIT 1)
       LEFT JOIN scenes s ON s.id = l.scene_id
       LEFT JOIN live_link_receivers r ON r.token_id = l.token_id AND r.scene_id = l.scene_id AND r.user_id = t.user_id
      WHERE t.user_id = ?1
        AND (NOT ${ended} OR (${waiting} AND (?3 IS NULL OR i.scene_id = ?3)) > 0)
        AND (?3 IS NULL OR ((t.scene_id IS NULL OR t.scene_id = ?3)
          AND (t.project_id IS NULL OR t.project_id = (SELECT project_id FROM scenes WHERE id = ?3 AND user_id = ?1))))
      ORDER BY ended, t.created_at DESC, t.rowid DESC LIMIT ${MAX_ROWS}`,
  )
    .bind(userId, new Date(at).toISOString(), sceneId)
    .all<Row>();
  return results.map((r) => {
    const conflicts = JSON.parse(r.conflicts ?? "[]") as LinkConflict[];
    const feed = r.scene_id && !r.ended ? unread(r.last_revision!, r.revision!, r.logged, r.first_logged) : { pending: 0, resync: false };
    const recent = !!r.last_seen_at && at - Date.parse(r.last_seen_at) <= CONNECTED_WINDOW_MS;
    return {
      id: r.id,
      kind: shownKind(r),
      label: r.label,
      signIn: !!r.oauth_client_id,
      access: r.access,
      ended: !!r.ended,
      state: conflicts.length || feed.pending || r.pending_in ? "out of sync" : recent ? "connected" : "waiting",
      sceneId: r.scene_id ?? sceneId,
      sceneTitle: r.title,
      pendingIn: r.pending_in,
      pendingOut: feed.pending,
      resync: feed.resync,
      conflicts,
      receiver: r.receiver === null ? null : {
        offeredRevision: r.offered_revision,
        offeredAt: r.offered_at,
        read: r.offered_revision !== null && r.last_revision! >= r.offered_revision,
        application: r.tool,
        applicationVersion: r.application_version,
        reportedRevision: r.reported_revision,
        reportedResult: r.reported_result,
        reportedAt: r.reported_at,
      },
    };
  });
}
