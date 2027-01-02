/**
 * Takes (#10). createTake inserts a takes row for the takes routes, the scene
 * POST route, the command rail (#11) and the MCP server (#21); ensureFirstTake
 * does for a scene built from a parts list. Restore and branch go through the
 * scene Durable Object's replace entry, so validation and the lock rules run
 * and clients are told.
 */
import type { Env } from "../env";
import { toTake, type TakeRow } from "../db/rows";
import { takeId, now } from "../lib/ids";
import { ApiError, notFound } from "../lib/errors";
import { sceneRequest, writeScene } from "./scene";
import { liveScene } from "../db/deleted";
import {
  MAX_SCENE_BYTES,
  MAX_SCENE_OBJECTS,
  type Scene,
  type SceneObjectInput,
} from "../../shared/scene";
import {
  diffScenes,
  summarise,
  takeLimitViolation,
  takesSettings,
  type TakeReview,
  type TakesSettings,
} from "../../shared/takes";

export async function readScene(env: Env, userId: string, sceneId: string): Promise<Scene> {
  const response = await sceneRequest(env, userId, sceneId, "/snapshot");
  if (!response.ok) throw new ApiError(response.status as 404, "Scene not found");
  return response.json();
}

/** Set scene.settings.takes through the scene operation; retries once on a
 * revision race. A `change` that returns the same object writes nothing. */
export async function setTakePointers(
  env: Env,
  userId: string,
  sceneId: string,
  change: (current: TakesSettings) => TakesSettings,
  source = "takes",
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const scene = await readScene(env, userId, sceneId);
    const current = takesSettings(scene);
    const value = change(current);
    if (value === current) return scene;
    const response = await writeScene(
      env,
      userId,
      sceneId,
      { baseRevision: scene.revision, ops: [{ type: "set scene setting", key: "takes", value }] },
      source,
      "drawn",
    );
    if (response.status === 409 && attempt === 0) continue;
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string; details?: unknown };
      throw new ApiError(response.status as 400, body.error ?? "Could not update takes", body.details);
    }
    return (await response.json()) as Scene;
  }
  throw new ApiError(409, "Scene revision changed");
}

export async function createTake(
  env: Env,
  userId: string,
  sceneId: string,
  input: { name?: string; summary?: string },
  limits = { bytes: MAX_SCENE_BYTES, objects: MAX_SCENE_OBJECTS },
) {
  const scene = await readScene(env, userId, sceneId);
  const reason = takeLimitViolation(scene, limits);
  if (reason) throw new ApiError(422, reason);
  const pointers = takesSettings(scene);
  const parent = pointers.currentTakeId
    ? await env.DB.prepare("SELECT snapshot FROM takes WHERE id = ? AND user_id = ?")
        .bind(pointers.currentTakeId, userId)
        .first<{ snapshot: string }>()
    : null;
  const summary =
    input.summary ??
    (parent ? summarise(diffScenes(JSON.parse(parent.snapshot), scene)) : "first take");
  const id = takeId();
  // The number is derived inside the INSERT; the unique index is the backstop.
  await env.DB.prepare(
    `INSERT INTO takes (id, scene_id, user_id, parent_take_id, number, name, summary, snapshot, scene_revision, created_at)
     SELECT ?, ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ? FROM takes WHERE scene_id = ?`,
  )
    .bind(
      id,
      sceneId,
      userId,
      parent ? pointers.currentTakeId : null,
      input.name ?? "",
      summary,
      JSON.stringify(scene),
      scene.revision,
      now(),
      sceneId,
    )
    .run();
  const row = (await env.DB.prepare("SELECT number FROM takes WHERE id = ?").bind(id).first<{ number: number }>())!;
  if (!input.name)
    await env.DB.prepare("UPDATE takes SET name = ? WHERE id = ?").bind(`Take ${row.number}`, id).run();
  await setTakePointers(env, userId, sceneId, (p) => ({ ...p, currentTakeId: id }));
  return getTake(env, userId, id, false);
}

/**
 * Take 1 for a scene built from a parts list, so its first command can be
 * undone. Only at the first saved version (revision 1): a later state is not
 * where the scene started. Safe to repeat, also at the same time: the insert
 * makes at most one take, and a repeat points the scene at a take left without
 * its pointer. A failure is only logged, because the scene is already built.
 */
export async function ensureFirstTake(env: Env, userId: string, sceneId: string): Promise<void> {
  try {
    const scene = await readScene(env, userId, sceneId);
    if (scene.revision !== 1) return;
    await env.DB.prepare(
      `INSERT INTO takes (id, scene_id, user_id, number, name, summary, snapshot, scene_revision, created_at)
       SELECT ?, ?, ?, 1, 'Take 1', 'first take', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM takes WHERE scene_id = ?)`,
    )
      .bind(takeId(), sceneId, userId, JSON.stringify(scene), scene.revision, now(), sceneId)
      .run();
    const first = (await env.DB.prepare("SELECT id FROM takes WHERE scene_id = ? ORDER BY number LIMIT 1")
      .bind(sceneId)
      .first<{ id: string }>())!;
    await setTakePointers(env, userId, sceneId, (p) => (p.currentTakeId ? p : { ...p, currentTakeId: first.id }));
  } catch (error) {
    console.error(`First take of ${sceneId} not saved:`, error);
  }
}

export async function ownedTake(env: Env, userId: string, id: string) {
  const row = await env.DB.prepare(`SELECT * FROM takes WHERE id = ? AND user_id = ? AND ${liveScene("takes.scene_id")}`)
    .bind(id, userId)
    .first<TakeRow & { snapshot: string }>();
  if (!row) throw notFound("Take not found");
  return row;
}

/**
 * Take author label. A privileged account (any admin grant history) is shown
 * as the neutral "Operator" so version metadata never re-exposes its name or
 * address (ported from #165). Needs the users table aliased `u`.
 */
const PUBLIC_AUTHOR = `CASE WHEN EXISTS (SELECT 1 FROM admin_grants g WHERE g.user_id = u.id) THEN 'Operator'
  ELSE COALESCE(NULLIF(TRIM(COALESCE(u.first_name,'') || ' ' || COALESCE(u.last_name,'')), ''), u.email, 'You') END`;

/**
 * #1092: the latest reviewer decision and the open threads of each take in a
 * scene, in one query however many takes there are.
 */
async function takeReviews(env: Env, userId: string, sceneId: string) {
  const { results } = await env.DB.prepare(
    `WITH said AS (
       SELECT COALESCE(d.take_id, l.take_id) AS take_id, d.decision, d.reviewer_name, d.created_at,
              ROW_NUMBER() OVER (PARTITION BY COALESCE(d.take_id, l.take_id) ORDER BY d.created_at DESC, d.rowid DESC) AS place
       FROM review_decisions d JOIN review_links l ON l.id = d.link_id
       WHERE d.scene_id = ?1 AND d.user_id = ?2),
     waiting AS (
       SELECT take_id, COUNT(*) AS n FROM (
         SELECT COALESCE(c.take_id, l.take_id) AS take_id FROM review_comments c JOIN review_links l ON l.id = c.link_id
         WHERE c.scene_id = ?1 AND c.user_id = ?2 AND c.parent_id IS NULL AND c.resolved_at IS NULL
         UNION ALL
         SELECT take_id FROM review_take_comments
         WHERE scene_id = ?1 AND user_id = ?2 AND parent_id IS NULL AND resolved_at IS NULL)
       GROUP BY take_id)
     SELECT take_id, decision, reviewer_name, created_at, 0 AS n FROM said WHERE place = 1
     UNION ALL SELECT take_id, NULL, NULL, NULL, n FROM waiting`,
  )
    .bind(sceneId, userId)
    .all<{ take_id: string; decision: "approved" | "changes_requested" | null; reviewer_name: string; created_at: string; n: number }>();
  const reviews = new Map<string, TakeReview>();
  for (const row of results) {
    const review = reviews.get(row.take_id) ?? { latestDecision: null, openComments: 0 };
    if (row.decision) review.latestDecision = { decision: row.decision, reviewerName: row.reviewer_name, createdAt: row.created_at };
    review.openComments += row.n;
    reviews.set(row.take_id, review);
  }
  return reviews;
}
const withReview = <T extends { id: string }>(take: T, reviews: Map<string, TakeReview>) =>
  reviews.has(take.id) ? { ...take, review: reviews.get(take.id) } : take;

export async function getTake(env: Env, userId: string, id: string, withSnapshot = true) {
  const row = await ownedTake(env, userId, id);
  const scene = await readScene(env, userId, row.scene_id);
  const author = await env.DB.prepare(
    `SELECT ${PUBLIC_AUTHOR} AS author FROM users u WHERE u.id = ?`,
  )
    .bind(userId)
    .first<{ author: string }>();
  const { snapshot, ...rest } = row;
  const take = toTake({ ...rest, ...(withSnapshot ? { snapshot } : {}), author: author?.author }, takesSettings(scene));
  return withReview(take, await takeReviews(env, userId, row.scene_id));
}

export async function listTakes(env: Env, userId: string, sceneId: string) {
  const scene = await readScene(env, userId, sceneId);
  let { results } = await env.DB.prepare(
    `SELECT t.id, t.scene_id, t.user_id, t.parent_take_id, t.number, t.name, t.summary, t.scene_revision,
            t.thumbnail_r2_key, t.created_at,
            ${PUBLIC_AUTHOR} AS author
     FROM takes t JOIN users u ON u.id = t.user_id
     WHERE t.scene_id = ? AND t.user_id = ? ORDER BY t.number`,
  )
    .bind(sceneId, userId)
    .all<TakeRow>();
  if (!results.length) {
    // Backfill: a scene always has at least Take 1.
    await createTake(env, userId, sceneId, {});
    return listTakes(env, userId, sceneId);
  }
  const pointers = takesSettings(scene);
  const reviews = await takeReviews(env, userId, sceneId);
  return { takes: results.map((r) => withReview(toTake(r, pointers), reviews)), settings: pointers };
}

/**
 * Make the working scene equal to the take's snapshot through the replace
 * entry. Live scene.settings.takes is kept; Current moves only once the
 * replace is accepted. No generation job is started. With `baseRevision`, a
 * scene that has changed since the caller looked at it is left alone (#846).
 */
export async function restoreTake(env: Env, userId: string, id: string, baseRevision?: number) {
  const take = await ownedTake(env, userId, id);
  const snapshot = JSON.parse(take.snapshot) as Scene;
  const live = await readScene(env, userId, take.scene_id);
  if (baseRevision !== undefined && baseRevision !== live.revision)
    throw new ApiError(409, "The working scene changed after you chose this take", { revision: live.revision });
  const objects: SceneObjectInput[] = snapshot.objects.map(({ provenance: _p, ...o }) => o);
  const settings = { ...snapshot.settings, takes: takesSettings(live) };
  const response = await sceneRequest(
    env,
    userId,
    take.scene_id,
    "/replace",
    "PUT",
    { baseRevision: live.revision, objects, settings, bounds: snapshot.bounds },
    "drawn",
    "takes",
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; details?: unknown };
    throw new ApiError(response.status as 422, body.error ?? "Restore refused", body.details);
  }
  await setTakePointers(env, userId, take.scene_id, (p) => ({ ...p, currentTakeId: id }));
  return readScene(env, userId, take.scene_id);
}

/** Restore the take, then save a new take as its child: a new branch. `baseRevision` guards it as it does a restore. */
export async function branchTake(env: Env, userId: string, id: string, input: { name?: string; baseRevision?: number }) {
  const take = await ownedTake(env, userId, id);
  await restoreTake(env, userId, id, input.baseRevision);
  return createTake(env, userId, take.scene_id, {
    name: input.name,
    summary: `branched from ${take.name}`,
  });
}
