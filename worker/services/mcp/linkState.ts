/**
 * Live link state for the Export dialog's Live link tab (#20), per client kind.
 *
 *  - not installed: no live (unrevoked) token for that client kind
 *  - waiting:       a token exists but no tool has read this scene recently
 *  - connected:     seen within CONNECTED_WINDOW_MS at the current revision
 *  - out of sync:   behind the current revision, or holding a conflict
 */
import type { Env } from "../../env";
import { liveScene } from "../../db/deleted";

export const LIVE_CLIENT_KINDS = ["blender", "unreal", "unity"] as const;
export type LiveClientKind = (typeof LIVE_CLIENT_KINDS)[number];
export type LiveLinkState = "not installed" | "waiting" | "connected" | "out of sync";
export const CONNECTED_WINDOW_MS = 5 * 60 * 1000;

export interface LiveLinkRow {
  kind: LiveClientKind;
  state: LiveLinkState;
  sceneId: string | null;
  sceneTitle: string | null;
  pendingIn: number;
  pendingOut: number;
  conflicts: { objectId: string; objectName: string }[];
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
      pendingIn: 0,
      pendingOut: 0,
      conflicts: [],
    };
    if (!token) {
      rows.push({ ...empty, state: "not installed" });
      continue;
    }
    const link = await env.DB.prepare(
      `SELECT l.scene_id, l.last_seen_at, l.last_revision, l.conflicts, s.title, s.revision
         FROM scene_links l
         JOIN api_tokens t ON t.id = l.token_id
         JOIN scenes s ON s.id = l.scene_id AND s.user_id = l.user_id
        WHERE l.user_id = ? AND l.client_kind = ? AND t.user_id = l.user_id AND ${liveScene("s.id")}
          AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)
          AND (t.scene_id IS NULL OR t.scene_id = l.scene_id)
          AND (t.project_id IS NULL OR t.project_id = s.project_id)
          ${sceneId ? "AND l.scene_id = ?" : ""}
        ORDER BY l.last_seen_at DESC LIMIT 1`,
    )
      .bind(userId, kind, atIso, ...(sceneId ? [sceneId] : []))
      .first<{
        scene_id: string;
        last_seen_at: string | null;
        last_revision: number;
        conflicts: string;
        title: string;
        revision: number;
      }>();
    if (!link) {
      rows.push({ ...empty, sceneId, state: "waiting" });
      continue;
    }
    const conflicts = JSON.parse(link.conflicts) as LiveLinkRow["conflicts"];
    const pendingOut = Math.max(0, link.revision - link.last_revision);
    const recent =
      !!link.last_seen_at && at - Date.parse(link.last_seen_at) <= CONNECTED_WINDOW_MS;
    rows.push({
      kind,
      sceneId: link.scene_id,
      sceneTitle: link.title,
      pendingIn: conflicts.length,
      pendingOut,
      conflicts,
      state:
        conflicts.length || pendingOut
          ? "out of sync"
          : recent
            ? "connected"
            : "waiting",
    });
  }
  return rows;
}
