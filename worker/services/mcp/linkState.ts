/**
 * Live link state for the Export dialog's Live link tab (#20), per client kind.
 *
 *  - not installed: no live (unrevoked) token for that client kind
 *  - waiting:       a token exists but no tool has read this scene recently
 *  - connected:     seen within CONNECTED_WINDOW_MS at the current revision
 *  - out of sync:   behind the current revision, holding a conflict, or with
 *                   returned changes waiting for the owner
 *
 * pendingOut comes from the change feed, pendingIn from the inbox (#1126).
 */
import type { Env } from "../../env";
import { changeFeed, liveLink, waitingCount } from "./liveExchange";

export const LIVE_CLIENT_KINDS = ["blender", "unreal", "unity"] as const;
export type LiveClientKind = (typeof LIVE_CLIENT_KINDS)[number];
export type LiveLinkState = "not installed" | "waiting" | "connected" | "out of sync";
export const CONNECTED_WINDOW_MS = 5 * 60 * 1000;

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
  kind: LiveClientKind;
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

export async function liveLinkState(
  env: Env,
  userId: string,
  sceneId: string | null,
  at = Date.now(),
): Promise<LiveLinkRow[]> {
  const rows: LiveLinkRow[] = [];
  const atIso = new Date(at).toISOString();
  const sceneScope = sceneId ? `AND (scene_id IS NULL OR scene_id = ?)
    AND (project_id IS NULL OR project_id = (SELECT project_id FROM scenes WHERE id = ? AND user_id = ?))` : "";
  const sceneBindings = sceneId ? [sceneId, sceneId, userId] : [];
  for (const kind of LIVE_CLIENT_KINDS) {
    const token = await env.DB.prepare(
      `SELECT id FROM api_tokens WHERE user_id = ? AND client_kind = ? AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?) ${sceneScope} LIMIT 1`,
    )
      .bind(userId, kind, atIso, ...sceneBindings)
      .first();
    const empty = {
      kind,
      sceneId: null,
      sceneTitle: null,
      // Still the owner's to answer after the token ends.
      pendingIn: await waitingCount(env, userId, kind, sceneId),
      pendingOut: 0,
      resync: false,
      conflicts: [],
      receiver: null,
    };
    if (!token) {
      rows.push({ ...empty, state: "not installed" });
      continue;
    }
    const link = await liveLink(env, userId, kind, sceneId, atIso);
    if (!link) {
      rows.push({ ...empty, sceneId, state: "waiting" });
      continue;
    }
    const conflicts = JSON.parse(link.conflicts) as LinkConflict[];
    const feed = await changeFeed(env, link.scene_id, link.last_revision, link.revision);
    const pendingIn = sceneId ? empty.pendingIn : await waitingCount(env, userId, kind, link.scene_id);
    const recent =
      !!link.last_seen_at && at - Date.parse(link.last_seen_at) <= CONNECTED_WINDOW_MS;
    rows.push({
      kind,
      sceneId: link.scene_id,
      sceneTitle: link.title,
      pendingIn,
      pendingOut: feed.pending,
      resync: feed.resync,
      conflicts,
      receiver: await receiverRecord(env, userId, link),
      state:
        conflicts.length || feed.pending || pendingIn
          ? "out of sync"
          : recent
            ? "connected"
            : "waiting",
    });
  }
  return rows;
}

async function receiverRecord(env: Env, userId: string, link: { token_id: string; scene_id: string; last_revision: number }): Promise<ReceiverRecord | null> {
  const row = await env.DB.prepare(
    `SELECT offered_revision AS offeredRevision, offered_at AS offeredAt, application, application_version AS applicationVersion,
            reported_revision AS reportedRevision, reported_result AS reportedResult, reported_at AS reportedAt
       FROM live_link_receivers WHERE token_id = ? AND scene_id = ? AND user_id = ?`,
  ).bind(link.token_id, link.scene_id, userId).first<Omit<ReceiverRecord, "read">>();
  return row && { ...row, read: row.offeredRevision !== null && link.last_revision >= row.offeredRevision };
}
