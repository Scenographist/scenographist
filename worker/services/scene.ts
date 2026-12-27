import type { Env } from "../env";
import type { SceneBatch, SceneOrigin } from "../../shared/scene";
import { ApiError, notFound } from "../lib/errors";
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
/** The scene did not answer, or kept changing. The same step can work later. */
export class SceneUnavailable extends Error {}
/** Nothing in the scene waits for this result any more. */
export class ResultUnwanted extends Error {}
/** The scene cannot be read: it is gone, or in Recently deleted and may come back. */
export class SceneRemoved extends ResultUnwanted {}

/** An answer from the scene, so that silence is never read as "done" or as "gone". */
export async function sceneAnswer(request: Promise<Response>): Promise<Response> {
  const response = await request.catch((error) => {
    if (error instanceof ApiError && error.status === 404) return new Response(null, { status: 404 });
    throw new SceneUnavailable("The scene did not answer");
  });
  if (response.status === 404) throw new SceneRemoved("The scene was removed before this was finished");
  if (response.status >= 500) throw new SceneUnavailable("The scene did not answer");
  return response;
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
