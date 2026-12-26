import type { Env } from "../env";
import type { SceneBatch, SceneOrigin } from "../../shared/scene";
import { notFound } from "../lib/errors";
import { liveScene, seesDeleted } from "../db/deleted";
import { type SceneRow } from "../db/rows";

export async function ownedScene(db: D1Database, id: string, userId: string) {
  const row = await db
    .prepare(`SELECT * FROM scenes WHERE id = ? AND user_id = ?${seesDeleted(db) ? "" : ` AND ${liveScene("scenes.id")}`}`)
    .bind(id, userId)
    .first<SceneRow>();
  if (!row) throw notFound("Scene not found");
  return row;
}
export async function sceneRequest(
  env: Env,
  userId: string,
  sceneId: string,
  path: string,
  method = "GET",
  body?: unknown,
  origin: SceneOrigin = "drawn",
  source = "client",
  role = "owner",
  commandId?: string,
  /** For "/live": the session the socket belongs to. */
  sessionId?: string,
) {
  await ownedScene(env.DB, sceneId, userId);
  const response = await env.SCENE_GRAPH.get(
    env.SCENE_GRAPH.idFromName(sceneId),
  ).fetch(
    new Request(`https://scene${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Scene-Id": sceneId,
        "X-User-Id": userId,
        "X-Scene-Origin": origin,
        "X-Scene-Source": source,
        "X-Scene-Role": role,
        ...(commandId ? { "X-Scene-Command": commandId } : {}),
        ...(sessionId ? { "X-Session-Id": sessionId } : {}),
        ...(path === "/live" ? { Upgrade: "websocket" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  // Service-binding responses have immutable headers; Hono sets HTTP headers.
  return response.status === 101
    ? response
    : new Response(response.body, response);
}
/** Tell the owner's open editors of a scene. The change it is about is already stored, so this never fails it. */
export async function tellOwners(env: Env, userId: string, sceneId: string, event: { type: string }) {
  try {
    await sceneRequest(env, userId, sceneId, "/notify", "POST", event);
  } catch (e) {
    console.error("Open editors were not told", e);
  }
}
export function writeScene(
  env: Env,
  userId: string,
  sceneId: string,
  batch: SceneBatch,
  source: string,
  origin: SceneOrigin,
  commandId?: string,
) {
  return sceneRequest(
    env,
    userId,
    sceneId,
    "/ops",
    "POST",
    batch,
    origin,
    source,
    "owner",
    commandId,
  );
}
