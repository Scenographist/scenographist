import { linkHours, reviewPolicy } from "../../shared/review-policy";
import { recordRevoked } from "../services/withdrawals";
import { notify } from "../services/notifications";
import { stemResponse } from "./sounds";
import { reviewStemKey, reviewStems, stemVersion } from "../services/sound-stems";
import { isOwnerSceneMedia } from "../lib/scene-media-access";
/**
 * Review links (#19).
 *
 * Owner routes (session cookie, deny-by-default like every app route):
 *   POST   /api/scenes/:id/review-links      create a link to one take (#10)
 *   GET    /api/scenes/:id/review-links      list links with visits and last opened
 *   DELETE /api/review-links/:id             revoke
 *   GET    /api/scenes/:id/viewpoints        named stops, in order (?takeId=)
 *   PUT    /api/scenes/:id/viewpoints        create, rename and reorder stops
 *   GET    /api/scenes/:id/review            decisions and comment threads
 *   POST   /api/scenes/:id/review/threads/:threadId/replies   reply as the owner (#1090)
 *   POST   /api/scenes/:id/review/threads/:threadId/resolve, .../reopen
 *   POST   /api/takes/:id/review/comments    the owner's own comment on a take (#1091)
 *
 * The dashboard (#13, worker/routes/dashboard.ts) reads the latest decision
 * per scene and the pending-review and unresolved-comment counts from these
 * tables directly.
 *
 * Anonymous routes (review-link token, worker/review/auth.ts):
 *   POST /api/review/:token/unlock           password -> short-lived grant
 *   GET  /api/review/:token                  take snapshot (counts a visit)
 *   GET  /api/review/:token/comments         threads, with "out of date" pins
 *   GET  /api/review/:token/assets/*         only R2 keys the take references
 *   GET  /api/review/:token/sounds           the take's sounds that are released now
 *   GET  /api/review/:token/sounds/:assetId/:version/audio  a released sound of the take
 *   POST /api/review/:token/comments         pin or reply      (comment links;
 *                                            Idempotency-Key replays, #138)
 *   POST /api/review/:token/comments/:cid/resolve               (comment links)
 *   POST /api/review/:token/comments/:cid/reopen                (comment links)
 *   POST /api/review/:token/decision         approve / request changes
 *   GET  /api/review/:token/live             reviewer WebSocket (presence)
 *
 * Reviewers see the take's snapshot from the takes table (#10). "Out of date"
 * compares a pinned object with the same id in the scene's latest take. These
 * routes read provenance from the snapshot; they never compute or accept it.
 * Nothing here creates a generation job or calls a model.
 */
import { reviewScene } from "../../shared/review-scene";
import { carryStop, reviewStops, type TakeRef } from "../../shared/review-stops";
import type { ReviewCueAnchor } from "../../shared/playback/review-pin";
import { cueTick } from "../../shared/playback/authoring";
import { PLAYBACK_SETTINGS_KEY, scoreOf } from "../../shared/playback/score";
import { isTick } from "../../shared/playback/ticks";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv, Env, ReviewContext } from "../env";
import { ownedScene, tellOwners } from "../services/scene";
import { createTake } from "../services/takes";
import { cameraOptics, cameraRay } from "../../shared/lens/film/optics";
import type { CameraParams } from "../../shared/lens/film/schema";
import { currentSessionId, generateToken, hashToken } from "../auth/session";
import { hashPassword, verifyPassword } from "../lib/password";
import { ApiError, badRequest, forbidden, notFound, unauthorized } from "../lib/errors";
import { accountPlan, noRoom, room } from "../services/entitlements";
import { rateLimit } from "../middleware/rateLimit";
import { id as newId } from "../lib/ids";
import { linkState, type ReviewLinkRow } from "../review/auth";
import { linkToken, signGrant } from "../review/grant";
import type { Scene, SceneObject } from "../../shared/scene";
import { EXPERIENCE_KEY, experienceOf } from "../../shared/lens/experience/saved";
import { sha256Hex } from "../../shared/export/take-publication";

async function parseBody<T extends z.ZodTypeAny>(c: Context<AppEnv>, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(
      issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request body",
      parsed.error.issues,
    );
  }
  return parsed.data;
}

const vector = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();
const name = z.string().trim().min(1).max(80);

export const createLinkSchema = z
  .object({
    access: z.enum(["view", "comment"]),
    /** The take to share; defaults to the scene's latest take. */
    takeId: z.string().min(1).max(100).optional(),
    /** Hours from now. Null for no end; omit for the default (shared/review-policy.ts), which is no end while the owner has chosen none. */
    expiresInHours: z.number().positive().max(24 * 365).nullable().optional(),
    password: z.string().min(4).max(200).optional(),
  })
  .strict();
const viewpointsSchema = z
  .object({
    /** Stops for this take only; omitted, the stops apply to every take. */
    takeId: z.string().min(1).max(100).nullable().optional(),
    /** The `revision` that came with the list these stops were made from. */
    revision: z.string().max(100).optional(),
    viewpoints: z
      .array(
        z
          .object({
            id: z.string().max(100).optional(),
            name: z.string().trim().min(1).max(120),
            position: vector,
            target: vector,
            fov: z.number().min(5).max(170).nullable().optional(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
/** The words of a comment, with nothing about where it points or who wrote it. */
const commentText = z.object({ body: z.string().trim().min(1).max(4000) }).strict();
const playbackAnchor = z.object({ cueId: z.string().min(1).max(200), tick: z.number().refine(isTick) }).strict();
const commentSchema = z
  .object({
    authorName: name,
    ...commentText.shape,
    parentId: z.string().max(100).optional(),
    objectId: z.string().max(100).optional(),
    anchor: vector.optional(),
    /** #138: a stable journey stop id from the take's experience plan. */
    stopId: z.string().min(1).max(100).optional(),
    playback: playbackAnchor.optional(),
  })
  .strict()
  .refine((v) => v.parentId || (v.objectId && v.anchor) || v.stopId || v.playback, {
    message: "A new comment needs objectId and anchor, stopId or playback. A reply needs parentId",
  })
  .refine((v) => !v.playback || (!v.parentId && !v.stopId && !v.objectId && !v.anchor), {
    message: "A playback comment has its own anchor",
    path: ["playback"],
  })
  .refine((v) => !v.objectId === !v.anchor, { message: "objectId and anchor go together" });
const decisionSchema = z
  .object({
    decision: z.enum(["approved", "changes_requested"]),
    note: z.string().trim().max(4000).optional(),
    reviewerName: name,
  })
  .strict()
  .refine((v) => v.decision === "approved" || (v.note && v.note.length > 0), {
    message: "Request changes needs a note",
    path: ["note"],
  });

interface ViewpointRow {
  take_id: string | null;
  id: string;
  name: string;
  position_x: number;
  position_y: number;
  position_z: number;
  target_x: number;
  target_y: number;
  target_z: number;
  fov: number | null;
  sort_order: number;
}
export interface CommentRow {
  id: string;
  /** Absent for the owner's own comment on a take, which no link carries (#1091). */
  link_id?: string | null;
  object_id: string | null;
  anchor_x: number | null;
  anchor_y: number | null;
  anchor_z: number | null;
  pin_number: number | null;
  parent_id: string | null;
  /** The take the comment's link pinned when it was written. */
  take_id?: string | null;
  /** #138; null for pins made before stops, and for replies. */
  stop_id?: string | null;
  /** #138: the submission's Idempotency-Key; null when the page sent none. */
  operation_id?: string | null;
  cue_id?: string | null;
  cue_tick?: number | null;
  cue_scene_revision?: number | null;
  cue_rate_num?: number | null;
  cue_rate_den?: number | null;
  /** #1090: the signed-in owner who wrote it; null for a reviewer on a link. */
  author_user_id?: string | null;
  author_name: string;
  body: string;
  resolved_at: string | null;
  created_at: string;
}
interface DecisionRow {
  id: string;
  link_id: string;
  decision: "approved" | "changes_requested";
  note: string | null;
  reviewer_name: string;
  created_at: string;
}

const toViewpoint = (r: ViewpointRow) => ({
  id: r.id,
  name: r.name,
  position: { x: r.position_x, y: r.position_y, z: r.position_z },
  target: { x: r.target_x, y: r.target_y, z: r.target_z },
  fov: r.fov,
  sortOrder: r.sort_order,
  takeId: r.take_id,
});
const toDecision = (r: DecisionRow) => ({
  id: r.id,
  linkId: r.link_id,
  decision: r.decision,
  note: r.note,
  reviewerName: r.reviewer_name,
  createdAt: r.created_at,
});

/** Fields whose change makes a pin "out of date" against the latest take. */
export function objectChanged(a: SceneObject | undefined, b: SceneObject | undefined) {
  if (!a || !b) return true;
  const pick = (o: SceneObject) =>
    JSON.stringify([o.kind, o.params, o.position, o.size, o.rotation, o.asset, o.material, o.status]);
  return pick(a) !== pick(b);
}

/** The take metadata threads name; null for a missing take. */
const takeRef = (t: { id: string; number: number; scene_revision: number } | null): TakeRef | null =>
  t ? { id: t.id, number: t.number, revision: t.scene_revision } : null;

function cueAnchor(row: CommentRow): ReviewCueAnchor | null {
  if (!row.take_id || !row.cue_id || row.cue_tick == null || row.cue_scene_revision == null ||
      row.cue_rate_num == null || row.cue_rate_den == null) return null;
  return {
    takeId: row.take_id,
    sceneRevision: row.cue_scene_revision,
    cueId: row.cue_id,
    tick: row.cue_tick,
    frameRate: { num: row.cue_rate_num, den: row.cue_rate_den },
  };
}

export function threadsFor(
  rows: CommentRow[],
  snapshot: Scene | null,
  latest: Scene | null,
  takes: { source?: TakeRef | null; latest?: TakeRef | null } = {},
) {
  const before = new Map(snapshot?.objects.map((o) => [o.id, o]));
  const after = new Map(latest?.objects.map((o) => [o.id, o]));
  const top = rows.filter((r) => !r.parent_id);
  return top.map((r) => ({
    id: r.id,
    /** Null for the owner's own comment on a take: only the owner is shown it. */
    linkId: r.link_id ?? null,
    pinNumber: r.pin_number ?? null,
    objectId: r.object_id,
    anchor: r.anchor_x === null ? null : { x: r.anchor_x, y: r.anchor_y, z: r.anchor_z },
    stopId: r.stop_id ?? null,
    /** #138: the take the comment was made on. */
    takeId: r.take_id ?? null,
    stop: r.stop_id ? carryStop(r.stop_id, snapshot, latest, takes) : null,
    playback: cueAnchor(r),
    authorName: r.author_name,
    /** #1090: written by the signed-in owner, which a typed name cannot claim. */
    byOwner: !!r.author_user_id,
    body: r.body,
    resolvedAt: r.resolved_at,
    createdAt: r.created_at,
    outOfDate:
      !!r.object_id && !!snapshot && objectChanged(before.get(r.object_id), after.get(r.object_id)),
    replies: rows
      .filter((x) => x.parent_id === r.id)
      .map((x) => ({ id: x.id, authorName: x.author_name, byOwner: !!x.author_user_id, body: x.body, createdAt: x.created_at })),
  }));
}

interface TakeSnapshotRow {
  id: string;
  scene_id: string;
  name: string;
  number: number;
  scene_revision: number;
  created_at: string;
  snapshot: string;
}

/** A take of the owner's scene, with its snapshot. */
async function takeOf(env: Env, ownerId: string, takeId: string) {
  const row = await env.DB.prepare(
    "SELECT id, scene_id, name, number, scene_revision, created_at, snapshot FROM takes WHERE id = ? AND user_id = ?",
  )
    .bind(takeId, ownerId)
    .first<TakeSnapshotRow>();
  return row ? { ...row, scene: JSON.parse(row.snapshot) as Scene } : null;
}

/** The scene's latest take (highest number): what "out of date" compares to. */
async function latestTake(env: Env, ownerId: string, sceneId: string) {
  const row = await env.DB.prepare(
    "SELECT id, scene_id, name, number, scene_revision, created_at, snapshot FROM takes WHERE scene_id = ? AND user_id = ? ORDER BY number DESC LIMIT 1",
  )
    .bind(sceneId, ownerId)
    .first<TakeSnapshotRow>();
  return row ? { ...row, scene: JSON.parse(row.snapshot) as Scene } : null;
}

async function linkTake(env: Env, link: ReviewLinkRow) {
  const take = link.take_id ? await takeOf(env, link.user_id, link.take_id) : null;
  if (!take) throw notFound("Review link not found");
  return take;
}

const viewpointQuery = (db: D1Database, sceneId: string, takeId: string | null) =>
  db
    .prepare(
      `SELECT * FROM review_viewpoints WHERE scene_id = ? AND (take_id IS NULL OR take_id = ?)
       ORDER BY take_id IS NULL, sort_order, created_at`,
    )
    .bind(sceneId, takeId);

/** Stored stops for a take: its own, then the scene-wide ones. */
async function viewpoints(db: D1Database, sceneId: string, takeId: string | null) {
  return (await viewpointQuery(db, sceneId, takeId).all<ViewpointRow>()).results.map(toViewpoint);
}

/** One list that a save replaces, as one text: a take's own stops, or with no take the scene-wide ones. */
const LIST_TEXT = `(SELECT json_group_array(json_array(id, name, position_x, position_y, position_z, target_x, target_y, target_z, fov))
  FROM (SELECT * FROM review_viewpoints WHERE scene_id = ? AND user_id = ? AND take_id IS ? ORDER BY sort_order, created_at, id))`;
const listText = (db: D1Database, sceneId: string, userId: string, takeId: string | null) =>
  db.prepare(`SELECT ${LIST_TEXT} AS text`).bind(sceneId, userId, takeId);

/** The stops with the revision a save must name. Both are read at one moment, so they belong together. */
async function viewpointList(db: D1Database, sceneId: string, userId: string, takeId: string | null) {
  const [rows, list] = await db.batch([viewpointQuery(db, sceneId, takeId), listText(db, sceneId, userId, takeId)]);
  return {
    viewpoints: (rows.results as ViewpointRow[]).map(toViewpoint),
    revision: await sha256Hex((list.results as { text: string }[])[0].text),
  };
}

/**
 * Film-lens cameras (#15) in the take, offered as stops: the camera's pose,
 * looking down its axis to its focus distance, with its vertical field of view.
 */
export function cameraStops(scene: Scene) {
  return scene.objects
    .filter((o) => o.kind === "camera")
    .map((o) => {
      const p = o.params as CameraParams;
      const forward = cameraRay(o, p, 0, 0);
      const d = p.focusDistance;
      return {
        id: `camera:${o.id}`,
        name: `${o.name}, ${p.focalLength} mm`,
        position: o.position,
        target: {
          x: o.position.x + forward.x * d,
          y: o.position.y + forward.y * d,
          z: o.position.z + forward.z * d,
        },
        fov: cameraOptics(p).vertical,
        sortOrder: 1000,
        camera: true as const,
      };
    });
}

/** USDZ variants dress (#9) stored for the take's generated objects. */
async function arFiles(env: Env, ownerId: string, scene: Scene) {
  const assets = [...new Set(scene.objects.map((o) => o.asset).filter((a): a is string => isOwnerSceneMedia(ownerId, a)))];
  if (!assets.length) return {} as Record<string, string>;
  // D1 binds at most 100 parameters per statement.
  const results: { r2_key: string; output_keys: string | null }[] = [];
  for (let i = 0; i < assets.length; i += 90) {
    const chunk = assets.slice(i, i + 90);
    const page = await env.DB.prepare(
      `SELECT r2_key, output_keys FROM generation_jobs WHERE user_id = ? AND r2_key IN (${chunk.map(() => "?").join(",")})`,
    )
      .bind(ownerId, ...chunk)
      .all<{ r2_key: string; output_keys: string | null }>();
    results.push(...page.results);
  }
  const byAsset = new Map<string, string>();
  for (const r of results) {
    const keys = JSON.parse(r.output_keys ?? "[]") as string[];
    const usdz = keys.find((k) => isOwnerSceneMedia(ownerId, k) && k.toLowerCase().endsWith(".usdz"));
    if (usdz) byAsset.set(r.r2_key, usdz);
  }
  const out: Record<string, string> = {};
  for (const o of scene.objects)
    if (o.asset && byAsset.has(o.asset)) out[o.id] = byAsset.get(o.asset)!;
  return out;
}

/** A public media reference is scoped by the pinned take, never a storage path. */
async function reviewMedia(env: Env, ownerId: string, take: { id: string; scene: Scene }) {
  const ar = await arFiles(env, ownerId, take.scene);
  const keys = new Set([...take.scene.objects.map(object => object.asset), ...Object.values(ar)]
    .filter((key): key is string => isOwnerSceneMedia(ownerId, key)));
  const byKey = new Map(await Promise.all([...keys].map(async key => {
    const suffix = /[.][a-z0-9]{1,8}$/i.exec(key)?.[0] ?? "";
    return [key, `media-${await hashToken(JSON.stringify([take.id, key]))}${suffix}`] as const;
  })));
  return { ar, byKey };
}

function reviewSnapshot(take: Scene, byKey: Map<string, string>): Scene {
  const scene = reviewScene(take);
  // Stored and earlier take snapshots keep their original data. The review
  // response uses only references admitted for this take, including nested data.
  return JSON.parse(JSON.stringify(scene, (_field, value: unknown) =>
    typeof value === "string" && /^users\/[^/]+\//.test(value) ? byKey.get(value) ?? null : value)) as Scene;
}

/**
 * An older link was sent when the page showed no stop notes, and cue names only
 * in the cue comment form. Its copy of the take leaves out what that page hid.
 */
function withoutStopNotes(scene: Scene, access: ReviewLinkRow["access"]): Scene {
  const settings = { ...scene.settings };
  let plan = null;
  try { plan = experienceOf(scene); } catch { /* The page cannot read such a plan either. */ }
  const beats = plan?.routes.flatMap((route) => route.beats ?? []) ?? [];
  if (plan) settings[EXPERIENCE_KEY] = { ...plan, routes: plan.routes.map(({ beats: _notes, ...route }) => route) };
  else delete settings[EXPERIENCE_KEY];
  const stored = scoreOf(scene);
  if (stored.status === "ok") {
    const { score } = stored;
    settings[PLAYBACK_SETTINGS_KEY] = {
      ...score,
      cues: score.cues.map(({ label, ...cue }) => {
        // The visit still follows a cue that only its note tied to a stop.
        const stopId = cue.stopId ?? beats.find((beat) => beat.cueId === cue.id)?.stopId;
        // The form lists the cues up to the end of the score.
        const named = access === "comment" && cueTick(cue) <= score.durationTicks;
        return { ...cue, ...(stopId ? { stopId } : {}), ...(named && label !== undefined ? { label } : {}) };
      }),
    };
  } else delete settings[PLAYBACK_SETTINGS_KEY];
  return { ...scene, settings };
}

function sceneStub(env: Env, sceneId: string) {
  return env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(sceneId));
}

/** Push an event to the reviewers on one link; failures never fail the write. */
async function broadcast(env: Env, review: Pick<ReviewContext, "sceneId" | "ownerId" | "linkId">, event: unknown) {
  try {
    await sceneStub(env, review.sceneId).fetch(
      new Request("https://scene/review-broadcast", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Scene-Id": review.sceneId,
          "X-User-Id": review.ownerId,
          "X-Scene-Role": "reviewer",
        },
        body: JSON.stringify({ linkId: review.linkId, event }),
      }),
    );
  } catch (e) {
    console.error("Review broadcast failed", e);
  }
}

function toLinkSummary(r: ReviewLinkRow & { unresolved?: number; decision?: string | null }) {
  return {
    id: r.id,
    sceneId: r.scene_id,
    takeId: r.take_id,
    takeName: r.take_name,
    sceneRevision: r.scene_revision,
    access: r.access,
    expiresAt: r.expires_at,
    passwordProtected: !!r.password_hash,
    visitCount: r.visit_count,
    lastOpenedAt: r.last_opened_at,
    revokedAt: r.revoked_at,
    createdAt: r.created_at,
    state: linkState(r),
    latestDecision: r.decision ?? null,
    unresolvedComments: r.unresolved ?? 0,
  };
}

/** Room for one more comment, checked by the statement that adds it. A limit that is not decided is -1. */
const COMMENT_ROOM = `(? < 0 OR (SELECT COUNT(*) FROM review_comments WHERE link_id = ?) < ?)
  AND (? < 0 OR (SELECT COUNT(*) FROM review_comments WHERE link_id = ? AND created_at > ?) < ?)`;
const commentRoom = (linkId: string) => {
  const total = reviewPolicy.commentsPerLink ?? -1, day = reviewPolicy.commentsPerLinkPerDay ?? -1;
  return [total, linkId, total, day, linkId, new Date(Date.now() - 86_400_000).toISOString(), day];
};

const review = new Hono<AppEnv>();

// ---- Owner routes -----------------------------------------------------------

review.post("/api/scenes/:id/review-links", async (c) => {
  const userId = c.get("userId");
  const row = await ownedScene(c.env.DB, c.req.param("id"), userId);
  const body = await parseBody(c, createLinkSchema);
  const hours = linkHours(body.expiresInHours);
  if (hours === "too-long") throw new ApiError(400, `A review link can work for at most ${reviewPolicy.longestHours} hours.`, { reason: "link_too_long", longestHours: reviewPolicy.longestHours });
  // An optional Idempotency-Key names one request, as for comments below: a
  // repeat of it answers with the link that was made instead of a second one.
  const header = c.req.header("Idempotency-Key");
  if (header !== undefined && !operationKey.safeParse(header).success) throw badRequest("Idempotency-Key: 8 to 100 letters, digits, - or _");
  const token = header === undefined ? generateToken() : await linkToken(c.env.SESSION_SECRET, [userId, row.id, header, body]);
  const tokenHash = await hashToken(token);
  const made = () => c.env.DB.prepare("SELECT * FROM review_links WHERE token_hash = ?").bind(tokenHash).first<ReviewLinkRow>();
  const before = header === undefined ? null : await made();
  if (before) {
    if (linkState(before) !== "active") throw new ApiError(409, "This link was already made and has ended. Create a new one.");
    return c.json({ link: toLinkSummary(before), token, path: `/review/${token}` });
  }
  let take = body.takeId
    ? await takeOf(c.env, userId, body.takeId)
    : await latestTake(c.env, userId, row.id);
  if (body.takeId && (!take || take.scene_id !== row.id)) throw notFound("Take not found");
  if (!take) {
    // A scene always has at least one take; backfill one for an older scene.
    await createTake(c.env, userId, row.id, {});
    take = await latestTake(c.env, userId, row.id);
  }
  const chosen = take!;
  // The write itself decides whether there is room, so a repeat never meets a limit that its own first try filled.
  const account = await accountPlan(c.env.DB, userId), free = room(account, "review-link.count");
  const linkId = newId("rvw");
  const expiresAt = hours === null ? null : new Date(Date.now() + hours * 3600_000).toISOString();
  // As for an API token: a person whose access ended while this ran makes no new link.
  const inserted = await c.env.DB.prepare(
    `INSERT INTO review_links (id, user_id, scene_id, take_id, take_name, scene_revision,
       token_hash, access, expires_at, password_hash, created_at, full_captions)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1 WHERE ${free.sql}
       AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ?)
     ON CONFLICT(token_hash) DO NOTHING`,
  )
    .bind(
      linkId,
      userId,
      row.id,
      chosen.id,
      chosen.name,
      chosen.scene_revision,
      tokenHash,
      body.access,
      expiresAt,
      body.password ? await hashPassword(body.password) : null,
      new Date().toISOString(),
      ...free.args,
      await currentSessionId(c),
      userId,
    )
    .run();
  // No new row: the same request made the link a moment ago, the plan has no room, or this person's access ended.
  const link = inserted.meta.changes || header !== undefined ? await made() : null;
  if (!link) throw await noRoom(c.env, account, "review-link.count") ?? unauthorized();
  // The token is shown once; only its hash is stored.
  return c.json({ link: toLinkSummary(link), token, path: `/review/${token}` }, 201);
});

review.get("/api/scenes/:id/review-links", async (c) => {
  const userId = c.get("userId");
  await ownedScene(c.env.DB, c.req.param("id"), userId);
  const { results } = await c.env.DB.prepare(
    `SELECT l.*,
       (SELECT COUNT(*) FROM review_comments r WHERE r.link_id = l.id AND r.parent_id IS NULL AND r.resolved_at IS NULL) AS unresolved,
       (SELECT decision FROM review_decisions d WHERE d.link_id = l.id ORDER BY d.created_at DESC LIMIT 1) AS decision
     FROM review_links l WHERE l.scene_id = ? AND l.user_id = ? ORDER BY l.created_at DESC`,
  )
    .bind(c.req.param("id"), userId)
    .all<ReviewLinkRow & { unresolved: number; decision: string | null }>();
  return c.json(results.map(toLinkSummary));
});

review.delete("/api/review-links/:id", async (c) => {
  const userId = c.get("userId");
  const link = await c.env.DB.prepare("SELECT * FROM review_links WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), userId)
    .first<ReviewLinkRow>();
  if (!link) throw notFound("Review link not found");
  await c.env.DB.prepare("UPDATE review_links SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?")
    .bind(new Date().toISOString(), link.id)
    .run();
  await recordRevoked(c.env, userId, { kind: "review-link", id: link.id });
  try {
    await sceneStub(c.env, link.scene_id).fetch(
      new Request("https://scene/review-close", {
        method: "POST",
        headers: { "X-Scene-Id": link.scene_id, "X-User-Id": userId, "X-Scene-Role": "owner" },
        body: JSON.stringify({ linkId: link.id }),
      }),
    );
  } catch (e) {
    console.error("Closing review sockets failed", e);
  }
  return c.body(null, 204);
});

review.get("/api/scenes/:id/viewpoints", async (c) => {
  const userId = c.get("userId");
  await ownedScene(c.env.DB, c.req.param("id"), userId);
  const takeId = c.req.query("takeId") ?? null;
  const take = takeId ? await takeOf(c.env, userId, takeId) : null;
  if (takeId && (!take || take.scene_id !== c.req.param("id"))) throw notFound("Take not found");
  return c.json({
    ...(await viewpointList(c.env.DB, c.req.param("id"), userId, takeId)),
    cameras: take ? cameraStops(take.scene) : [],
  });
});

review.put("/api/scenes/:id/viewpoints", async (c) => {
  const userId = c.get("userId"),
    sceneId = c.req.param("id");
  await ownedScene(c.env.DB, sceneId, userId);
  const body = await parseBody(c, viewpointsSchema);
  const takeId = body.takeId ?? null;
  if (takeId) {
    const take = await takeOf(c.env, userId, takeId);
    if (!take || take.scene_id !== sceneId) throw notFound("Take not found");
  }
  // A page loaded before revisions existed sends none, and would write its old list back.
  if (!body.revision) throw new ApiError(409, "This page is out of date. Reload it, then save again.");
  const outdated = () => new ApiError(409, "The list was changed somewhere else in the meantime.");
  const readText = async () => (await listText(c.env.DB, sceneId, userId, takeId).first<{ text: string }>())!.text;
  const before = await readText();
  if ((await sha256Hex(before)) !== body.revision) throw outdated();
  const time = new Date().toISOString();
  const save = [
    // Fails, and undoes the batch, when another save came in since the read above.
    c.env.DB.prepare(`SELECT json(CASE WHEN ${LIST_TEXT} = ? THEN '1' ELSE 'outdated' END)`).bind(sceneId, userId, takeId, before),
    c.env.DB.prepare(
      "DELETE FROM review_viewpoints WHERE scene_id = ? AND user_id = ? AND take_id IS ?",
    ).bind(sceneId, userId, takeId),
    ...body.viewpoints.map((v, i) =>
      c.env.DB.prepare(
        `INSERT INTO review_viewpoints (id, user_id, scene_id, take_id, name, position_x, position_y, position_z,
           target_x, target_y, target_z, fov, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        v.id && /^vp-[\w-]+$/.test(v.id) ? v.id : newId("vp"),
        userId,
        sceneId,
        takeId,
        v.name,
        v.position.x,
        v.position.y,
        v.position.z,
        v.target.x,
        v.target.y,
        v.target.z,
        v.fov ?? null,
        i,
        time,
      ),
    ),
  ];
  try {
    await c.env.DB.batch(save);
  } catch (error) {
    if ((await readText()) !== before) throw outdated();
    throw error;
  }
  return c.json(await viewpointList(c.env.DB, sceneId, userId, takeId));
});

/** Every thread of a scene, link by link, then the owner's own comments on its takes. */
async function ownerThreads(env: Env, userId: string, sceneId: string) {
  const latestRow = await latestTake(env, userId, sceneId);
  const latest = latestRow?.scene ?? null;
  const rowsOf = async <T>(sql: string) => (await env.DB.prepare(sql).bind(sceneId, userId).all<T>()).results;
  const links = await rowsOf<ReviewLinkRow>("SELECT * FROM review_links WHERE scene_id = ? AND user_id = ?");
  const comments = await rowsOf<CommentRow>("SELECT * FROM review_comments WHERE scene_id = ? AND user_id = ? ORDER BY created_at");
  const own = await rowsOf<CommentRow>("SELECT * FROM review_take_comments WHERE scene_id = ? AND user_id = ? ORDER BY created_at, rowid");
  const groups = [
    ...links.map((l) => ({ takeId: l.take_id!, takeName: l.take_name, rows: comments.filter((x) => x.link_id === l.id) })),
    ...[...new Set(own.map((x) => x.take_id!))].map((takeId) => ({ takeId, takeName: null, rows: own.filter((x) => x.take_id === takeId) })),
  ].filter((g) => g.rows.length);
  return (
    await Promise.all(
      groups.map(async ({ takeId, takeName, rows }) => {
        const source = await takeOf(env, userId, takeId);
        return threadsFor(rows, source?.scene ?? null, latest, { source: takeRef(source), latest: takeRef(latestRow) })
          .map((t) => ({ ...t, takeName: takeName ?? source?.name ?? "" }));
      }),
    )
  ).flat();
}

review.get("/api/scenes/:id/review", async (c) => {
  const userId = c.get("userId");
  const row = await ownedScene(c.env.DB, c.req.param("id"), userId);
  const { results: decisions } = await c.env.DB.prepare(
    "SELECT * FROM review_decisions WHERE scene_id = ? AND user_id = ? ORDER BY created_at DESC",
  )
    .bind(row.id, userId)
    .all<DecisionRow>();
  return c.json({ decisions: decisions.map(toDecision), threads: await ownerThreads(c.env, userId, row.id) });
});

// ---- The owner's own words (#1090, #1091) -----------------------------------

/**
 * What a reviewer sees beside the owner's reply. The account's name and address
 * are not shown to people who only have a link.
 */
const OWNER_NAME = "Owner";
const ownerCommentSchema = z
  .object({ ...commentText.shape, objectId: z.string().max(100).optional(), anchor: vector.optional(), playback: playbackAnchor.optional() })
  .strict()
  .refine((v) => (v.objectId ? !!v.anchor && !v.playback : !v.anchor && !!v.playback), {
    message: "A comment needs objectId and anchor, or playback",
  });

/** A thread sits on a review link, or on a take with only the owner to read it. */
type Place = { sceneId: string; takeId: string | null; linkId: string | null };
async function ownedThread(c: Context<AppEnv>): Promise<Place & { threadId: string }> {
  const userId = c.get("userId"), threadId = c.req.param("threadId")!;
  const scene = await ownedScene(c.env.DB, c.req.param("id")!, userId);
  const row = await c.env.DB.prepare(
    `SELECT link_id, take_id FROM review_comments WHERE id = ?1 AND scene_id = ?2 AND user_id = ?3 AND parent_id IS NULL
     UNION ALL
     SELECT NULL, take_id FROM review_take_comments WHERE id = ?1 AND scene_id = ?2 AND user_id = ?3 AND parent_id IS NULL`,
  )
    .bind(threadId, scene.id, userId)
    .first<{ link_id: string | null; take_id: string | null }>();
  if (!row) throw notFound("Thread not found");
  return { sceneId: scene.id, takeId: row.take_id, linkId: row.link_id, threadId };
}

/** Show a change: reviewers on the thread's link, if it has one, get their list as they do from each other. */
async function showOwnerChange(c: Context<AppEnv>, place: Place) {
  if (!place.linkId) return tellOwners(c.env, c.get("userId"), place.sceneId, { type: "review" });
  const link = await c.env.DB.prepare("SELECT * FROM review_links WHERE id = ?").bind(place.linkId).first<ReviewLinkRow>();
  if (link)
    await broadcast(c.env, { sceneId: place.sceneId, ownerId: c.get("userId"), linkId: link.id }, { type: "comments", threads: await threadsForLink(c.env, link) });
}

async function saveOwnerComment(c: Context<AppEnv>, place: Place, body: CommentBody, anchor: Anchors = { stopId: null, playback: null }) {
  const userId = c.get("userId"), key = operationOf(c);
  const [table, scope, scopeId] = place.linkId ? ["review_comments", "link_id", place.linkId] : ["review_take_comments", "take_id", place.takeId!];
  const stored = () => c.env.DB.prepare(`SELECT * FROM ${table} WHERE ${scope} = ? AND operation_id = ?`).bind(scopeId, key).first<CommentRow>();
  const done = async (id: string, replayed: boolean) => {
    await showOwnerChange(c, place);
    return c.json({ id, threads: await ownerThreads(c.env, userId, place.sceneId), ...(replayed ? { replayed } : {}) }, replayed ? 200 : 201);
  };
  const replayOf = (row: CommentRow) => {
    if (!sameSubmission(row, body, userId)) throw notTheSame(row.id);
    return done(row.id, true);
  };
  const before = key ? await stored() : null;
  if (before) return replayOf(before);
  const id = newId("cmt"), { playback } = anchor;
  const values: Record<string, unknown> = {
    id, user_id: userId, scene_id: place.sceneId, take_id: place.takeId, author_user_id: userId, author_name: body.authorName,
    body: body.body, parent_id: body.parentId ?? null, object_id: body.objectId ?? null,
    anchor_x: body.anchor?.x ?? null, anchor_y: body.anchor?.y ?? null, anchor_z: body.anchor?.z ?? null,
    stop_id: anchor.stopId, cue_id: playback?.cueId ?? null, cue_tick: playback?.tick ?? null,
    cue_scene_revision: playback?.sceneRevision ?? null, cue_rate_num: playback?.frameRate.num ?? null, cue_rate_den: playback?.frameRate.den ?? null,
    operation_id: key, created_at: new Date().toISOString(), ...(place.linkId ? { link_id: place.linkId } : {}),
  };
  const inserted = await c.env.DB.prepare(
    `INSERT INTO ${table} (${Object.keys(values).join(", ")}) VALUES (${Object.keys(values).map(() => "?").join(", ")})
     ${key ? `ON CONFLICT (${scope}, operation_id) WHERE operation_id IS NOT NULL DO NOTHING` : ""}`,
  )
    .bind(...Object.values(values))
    .run();
  const winner = key && !inserted.meta.changes ? await stored() : null;
  return winner ? replayOf(winner) : done(id, false);
}

review.post("/api/scenes/:id/review/threads/:threadId/replies", async (c) => {
  const thread = await ownedThread(c);
  const body = await parseBody(c, commentText);
  return saveOwnerComment(c, thread, { ...body, authorName: OWNER_NAME, parentId: thread.threadId });
});

for (const [action, set] of [["resolve", "COALESCE(resolved_at, ?)"], ["reopen", "?"]] as const)
  review.post(`/api/scenes/:id/review/threads/:threadId/${action}`, async (c) => {
    const thread = await ownedThread(c);
    await c.env.DB.prepare(`UPDATE ${thread.linkId ? "review_comments" : "review_take_comments"} SET resolved_at = ${set} WHERE id = ?`)
      .bind(action === "resolve" ? new Date().toISOString() : null, thread.threadId)
      .run();
    await showOwnerChange(c, thread);
    return c.json({ threads: await ownerThreads(c.env, c.get("userId"), thread.sceneId) });
  });

/**
 * #1091: a comment on a saved take, on an object or at a cue. Whether reviewers
 * should see these is the owner's decision and has not been made, so only the
 * owner is shown them: they are stored apart from every review link.
 */
review.post("/api/takes/:id/review/comments", async (c) => {
  const take = await takeOf(c.env, c.get("userId"), c.req.param("id"));
  if (!take) throw notFound("Take not found");
  await ownedScene(c.env.DB, take.scene_id, c.get("userId"));
  const body = await parseBody(c, ownerCommentSchema);
  return saveOwnerComment(c, { sceneId: take.scene_id, takeId: take.id, linkId: null }, { ...body, authorName: OWNER_NAME }, anchorsOn(take, body));
});

// ---- Anonymous routes (link token) -----------------------------------------

const strict = rateLimit("RL_REVIEW_STRICT");
const reads = rateLimit("RL_REVIEW");
const assetReads = rateLimit("RL_REVIEW_ASSETS");

/** Every anonymous review route spends exactly one review limiter. */
review.use("/api/review/:token/*", async (c, next) => {
  const rest = c.req.path.split("/").slice(4);
  if (rest[0] === "assets" || rest[0] === "sounds") return assetReads(c, next);
  if (c.req.method === "POST" && (rest[0] === "unlock" || rest[0] === "comments")) return strict(c, next);
  return reads(c, next);
});

async function loadLink(c: Context<AppEnv>) {
  const ctx = c.get("review");
  if (!ctx) throw notFound("Review link not found");
  const link = await c.env.DB.prepare("SELECT * FROM review_links WHERE id = ?")
    .bind(ctx.linkId)
    .first<ReviewLinkRow>();
  if (!link) throw notFound("Review link not found");
  return { ctx, link };
}
function requireComment(ctx: ReviewContext) {
  if (ctx.access !== "comment") throw forbidden("This link is view only");
}

review.post("/api/review/:token/unlock", async (c) => {
  const { link } = await loadLink(c);
  if (!link.password_hash) return c.json({ grant: null, expiresAt: null });
  const body = await parseBody(c, z.object({ password: z.string().min(1).max(200) }).strict());
  if (!(await verifyPassword(body.password, link.password_hash)))
    throw new ApiError(401, "Wrong password", { passwordRequired: true });
  return c.json(await signGrant(c.env.SESSION_SECRET, link.id));
});

review.get("/api/review/:token", async (c) => {
  const { link } = await loadLink(c);
  const take = await linkTake(c.env, link);
  const scene = await c.env.DB.prepare("SELECT title FROM scenes WHERE id = ? AND user_id = ?")
    .bind(link.scene_id, link.user_id)
    .first<{ title: string }>();
  if (!scene) throw notFound("Review link not found");
  const openedAt = new Date().toISOString();
  await c.env.DB.prepare(
    "UPDATE review_links SET visit_count = visit_count + 1, last_opened_at = ? WHERE id = ?",
  )
    .bind(openedAt, link.id)
    .run();
  const media = await reviewMedia(c.env, link.user_id, take);
  const snapshot = reviewSnapshot(take.scene, media.byKey);
  c.header("Cache-Control", "private, no-store");
  return c.json({
    link: {
      access: link.access,
      takeId: take.id,
      takeName: take.name,
      takeDate: take.created_at,
      sceneName: scene.title,
      expiresAt: link.expires_at,
    },
    scene: link.full_captions ? snapshot : withoutStopNotes(snapshot, link.access),
    viewpoints: [
      ...(await viewpoints(c.env.DB, link.scene_id, take.id)),
      ...cameraStops(take.scene),
    ],
    // Object ID to a take-scoped AR reference; empty hides "View in your space".
    ar: Object.fromEntries(Object.entries(media.ar).map(([objectId, key]) => [objectId, media.byKey.get(key)])),
  });
});

async function threadsForLink(env: Env, link: ReviewLinkRow) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM review_comments WHERE link_id = ? ORDER BY created_at",
  )
    .bind(link.id)
    .all<CommentRow>();
  const source = await linkTake(env, link),
    latest = await latestTake(env, link.user_id, link.scene_id);
  return threadsFor(results, source.scene, latest?.scene ?? null, { source: takeRef(source), latest: takeRef(latest) });
}

review.get("/api/review/:token/comments", async (c) => {
  const { link } = await loadLink(c);
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM review_decisions WHERE link_id = ? ORDER BY created_at DESC",
  )
    .bind(link.id)
    .all<DecisionRow>();
  return c.json({ threads: await threadsForLink(c.env, link), decisions: results.map(toDecision) });
});

/** Review assets: kept by the browser, but revalidated on every use (#480). */
export const REVIEW_ASSET_CACHE = "private, no-cache";
/** RFC 9110 weak comparison of an If-None-Match list against one stored etag. */
export function etagMatches(header: string, etag: string) {
  const bare = (t: string) => t.trim().replace(/^W\//, "");
  return header.split(",").some((t) => t.trim() === "*" || bare(t) === bare(etag));
}

review.get("/api/review/:token/assets/*", async (c) => {
  const { link } = await loadLink(c);
  const prefix = `/api/review/${c.req.param("token")}/assets/`;
  let ref: string;
  try {
    ref = decodeURIComponent(c.req.path.slice(prefix.length));
  } catch {
    throw notFound("Asset not found");
  }
  const take = await linkTake(c.env, link);
  const { byKey } = await reviewMedia(c.env, link.user_id, take);
  // A cached older client may still use a key, subject to the same live link
  // and allowlist. Newly served snapshots contain only the opaque reference.
  const key = byKey.has(ref) ? ref : [...byKey].find(([, handle]) => handle === ref)?.[0];
  if (!key) throw notFound("Asset not found");
  // #480: a revoked link must stop a reopened review from showing its assets,
  // even from a browser that cached them. Assets may be stored, but every reuse
  // asks the Worker first (no-cache), which checks the link above before
  // answering. An unchanged asset on a live link costs a 304, not a download.
  const cached = c.req.header("If-None-Match");
  if (cached) {
    const head = await c.env.BUCKET.head(key);
    if (!head) throw notFound("Asset not found");
    if (etagMatches(cached, head.httpEtag))
      return new Response(null, { status: 304, headers: { etag: head.httpEtag, "Cache-Control": REVIEW_ASSET_CACHE } });
  }
  const object = await c.env.BUCKET.get(key);
  if (!object) throw notFound("Asset not found");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Cache-Control", REVIEW_ASSET_CACHE);
  return new Response(object.body, { headers });
});

/** #1113, #1114: the sounds the frozen take uses, while they are released. */
async function linkSound(c: Context<AppEnv>) {
  const { link } = await loadLink(c);
  const take = await linkTake(c.env, link);
  const scene = await c.env.DB.prepare("SELECT project_id FROM scenes WHERE id = ? AND user_id = ?")
    .bind(link.scene_id, link.user_id).first<{ project_id: string }>();
  if (!scene) throw notFound("Sound not found");
  return { userId: link.user_id, projectId: scene.project_id, take: take.scene };
}
review.get("/api/review/:token/sounds", async (c) => {
  const { userId, projectId, take } = await linkSound(c);
  c.header("Cache-Control", "private, no-store");
  return c.json(await reviewStems(c.env, userId, projectId, take));
});
review.get("/api/review/:token/sounds/:assetId/:version/audio", async (c) => {
  const { userId, projectId, take } = await linkSound(c);
  return stemResponse(c, await reviewStemKey(c.env, userId, projectId, take, c.req.param("assetId"), stemVersion(c.req.param("version"))));
});

/**
 * #138: an optional `Idempotency-Key` header names one submission, so a Retry
 * after a lost acknowledgement answers with the stored comment instead of
 * storing a second one. The page mints a key per submission and keeps it across
 * Retry; an edit or a retarget is a new submission with a new key.
 */
const operationKey = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/);
type CommentBody = z.infer<typeof commentSchema>;
/** The stored form of a submission, as the inserts write it. */
function sameSubmission(row: CommentRow, body: CommentBody, authorId: string | null = null) {
  const reply = !!body.parentId;
  return (
    (row.author_user_id ?? null) === authorId &&
    row.author_name === body.authorName &&
    row.body === body.body &&
    (row.parent_id ?? null) === (body.parentId ?? null) &&
    (row.object_id ?? null) === (reply ? null : (body.objectId ?? null)) &&
    (row.anchor_x ?? null) === (reply ? null : (body.anchor?.x ?? null)) &&
    (row.anchor_y ?? null) === (reply ? null : (body.anchor?.y ?? null)) &&
    (row.anchor_z ?? null) === (reply ? null : (body.anchor?.z ?? null)) &&
    (row.cue_id ?? null) === (body.playback?.cueId ?? null) &&
    (row.cue_tick ?? null) === (body.playback?.tick ?? null) &&
    // A playback comment's stop is derived from its cue on the frozen take.
    (body.playback !== undefined || (row.stop_id ?? null) === (reply ? null : (body.stopId ?? null)))
  );
}
const notTheSame = (id: string) =>
  new ApiError(409, "This retry does not match the comment it repeats. Post it as a new comment.", { id });
/** The request's Idempotency-Key, or null when it sent none. */
function operationOf(c: Context<AppEnv>) {
  const header = c.req.header("Idempotency-Key");
  if (header === undefined) return null;
  const parsed = operationKey.safeParse(header);
  if (!parsed.success) throw badRequest("Idempotency-Key: 8 to 100 letters, digits, - or _");
  return parsed.data;
}
interface Anchors { stopId: string | null; playback: ReviewCueAnchor | null }
/** Where a new comment points, checked against the frozen take it is made on. */
function anchorsOn(take: TakeSnapshotRow & { scene: Scene }, body: Pick<CommentBody, "objectId" | "stopId" | "playback">): Anchors {
  let stopId = body.stopId ?? null;
  let playback: ReviewCueAnchor | null = null;
  if (body.playback) {
    const { cueId, tick } = body.playback;
    const stored = scoreOf(take.scene);
    if (stored.status !== "ok") throw badRequest("playback: no supported score in this take");
    const cue = stored.score.cues.find((entry) => entry.id === cueId);
    if (!cue) throw badRequest("playback: no such cue in this take");
    if (tick > stored.score.durationTicks) throw badRequest("playback: tick is outside this take's score");
    if (cue.stopId && reviewStops(take.scene).some((stop) => stop.id === cue.stopId)) stopId = cue.stopId;
    playback = { takeId: take.id, sceneRevision: take.scene_revision, cueId, tick, frameRate: stored.score.frameRate };
  }
  if (body.objectId && !take.scene.objects.some((o) => o.id === body.objectId))
    throw badRequest("objectId: no such object in this take");
  if (body.stopId && !reviewStops(take.scene).some((s) => s.id === body.stopId))
    throw badRequest("stopId: no such journey stop in this take");
  return { stopId, playback };
}
/** Tell the owner, once per comment or decision (#1093). A repeat fills in a notice an earlier try could not store. */
const noticeOf = (link: ReviewLinkRow, kind: "review_comment" | "review_decision", subjectId: string) =>
  ({ userId: link.user_id, kind, sceneId: link.scene_id, takeId: link.take_id, subjectId, eventKey: `${kind}:${subjectId}` });
async function replay(c: Context<AppEnv>, ctx: ReviewContext, link: ReviewLinkRow, row: CommentRow, body: CommentBody) {
  if (!sameSubmission(row, body)) throw notTheSame(row.id);
  await notify(c.env, noticeOf(link, "review_comment", row.id));
  const threads = await threadsForLink(c.env, link);
  // Like Reopen: a repeat broadcasts again so a viewer that missed the first
  // frame converges on the same list.
  await broadcast(c.env, ctx, { type: "comments", threads });
  return c.json({ id: row.id, pinNumber: row.pin_number, threads, replayed: true }, 200);
}
const byOperation = (env: Env, linkId: string, key: string) =>
  env.DB.prepare("SELECT * FROM review_comments WHERE link_id = ? AND operation_id = ?")
    .bind(linkId, key)
    .first<CommentRow>();

review.post("/api/review/:token/comments", async (c) => {
  const { ctx, link } = await loadLink(c);
  requireComment(ctx);
  const body = await parseBody(c, commentSchema);
  const key = operationOf(c);
  if (key) {
    const stored = await byOperation(c.env, link.id, key);
    if (stored) return replay(c, ctx, link, stored, body);
  }
  const take = await linkTake(c.env, link);
  const { stopId, playback } = body.parentId ? { stopId: null, playback: null } : anchorsOn(take, body);
  let pin: number | null = null;
  if (body.parentId) {
    const parent = await c.env.DB.prepare(
      "SELECT id FROM review_comments WHERE id = ? AND link_id = ? AND parent_id IS NULL",
    )
      .bind(body.parentId, link.id)
      .first();
    if (!parent) throw badRequest("parentId: no such thread on this link");
  } else {
    const max = await c.env.DB.prepare(
      "SELECT MAX(pin_number) AS n FROM review_comments WHERE link_id = ?",
    )
      .bind(link.id)
      .first<{ n: number | null }>();
    pin = (max?.n ?? 0) + 1;
  }
  const commentId = newId("cmt");
  // With a key, a concurrent repeat that lost the insert race replays the winner.
  const onDuplicate = key ? "ON CONFLICT (link_id, operation_id) WHERE operation_id IS NOT NULL DO NOTHING" : "";
  const inserted = await c.env.DB.prepare(
    `INSERT INTO review_comments (id, link_id, user_id, scene_id, take_id, object_id, anchor_x, anchor_y, anchor_z,
       pin_number, parent_id, stop_id, author_name, body, created_at, operation_id,
       cue_id, cue_tick, cue_scene_revision, cue_rate_num, cue_rate_den)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${COMMENT_ROOM}
     ${onDuplicate}`,
  )
    .bind(
      commentId,
      link.id,
      link.user_id,
      link.scene_id,
      link.take_id,
      body.parentId ? null : (body.objectId ?? null),
      body.parentId ? null : (body.anchor?.x ?? null),
      body.parentId ? null : (body.anchor?.y ?? null),
      body.parentId ? null : (body.anchor?.z ?? null),
      pin,
      body.parentId ?? null,
      stopId,
      body.authorName,
      body.body,
      new Date().toISOString(),
      key,
      playback?.cueId ?? null,
      playback?.tick ?? null,
      playback?.sceneRevision ?? null,
      playback?.frameRate.num ?? null,
      playback?.frameRate.den ?? null,
      ...commentRoom(link.id),
    )
    .run();
  if (key && !inserted.meta.changes) {
    const winner = await byOperation(c.env, link.id, key);
    if (winner) return replay(c, ctx, link, winner, body);
  }
  if (!inserted.meta.changes) throw new ApiError(429, "This review link has as many comments as it can take. Ask its owner for a new link.", { reason: "comment_limit" });
  await notify(c.env, noticeOf(link, "review_comment", commentId));
  const threads = await threadsForLink(c.env, link);
  await broadcast(c.env, ctx, { type: "comments", threads });
  return c.json({ id: commentId, pinNumber: pin, threads }, 201);
});

review.post("/api/review/:token/comments/:cid/resolve", async (c) => {
  const { ctx, link } = await loadLink(c);
  requireComment(ctx);
  const result = await c.env.DB.prepare(
    "UPDATE review_comments SET resolved_at = COALESCE(resolved_at, ?) WHERE id = ? AND link_id = ? AND parent_id IS NULL",
  )
    .bind(new Date().toISOString(), c.req.param("cid"), link.id)
    .run();
  if (!result.meta.changes) throw notFound("Thread not found");
  const threads = await threadsForLink(c.env, link);
  await broadcast(c.env, ctx, { type: "comments", threads });
  return c.json({ threads });
});

// Reopen clears resolved_at so the thread counts as open again; resolving it
// later stamps a fresh time through the COALESCE above. Same permission,
// lookup and broadcast as resolve.
review.post("/api/review/:token/comments/:cid/reopen", async (c) => {
  const { ctx, link } = await loadLink(c);
  requireComment(ctx);
  const result = await c.env.DB.prepare(
    "UPDATE review_comments SET resolved_at = NULL WHERE id = ? AND link_id = ? AND parent_id IS NULL",
  )
    .bind(c.req.param("cid"), link.id)
    .run();
  if (!result.meta.changes) throw notFound("Thread not found");
  const threads = await threadsForLink(c.env, link);
  await broadcast(c.env, ctx, { type: "comments", threads });
  return c.json({ threads });
});

review.post("/api/review/:token/decision", async (c) => {
  const { ctx, link } = await loadLink(c);
  requireComment(ctx);
  const body = await parseBody(c, decisionSchema);
  const decisionId = newId("dec");
  await c.env.DB.prepare(
    `INSERT INTO review_decisions (id, link_id, user_id, scene_id, take_id, decision, note, reviewer_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      decisionId,
      link.id,
      link.user_id,
      link.scene_id,
      link.take_id,
      body.decision,
      body.note || null,
      body.reviewerName,
      new Date().toISOString(),
    )
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM review_decisions WHERE id = ?")
    .bind(decisionId)
    .first<DecisionRow>();
  await notify(c.env, noticeOf(link, "review_decision", decisionId));
  await broadcast(c.env, ctx, { type: "decision", decision: toDecision(row!) });
  return c.json(toDecision(row!), 201);
});

review.get("/api/review/:token/live", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket")
    return c.json({ error: "WebSocket upgrade required" }, 426);
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "Origin not allowed" }, 403);
  const { ctx } = await loadLink(c);
  if (ctx.validUntil === undefined) throw new ApiError(401, "Review link authentication required");
  const response = await sceneStub(c.env, ctx.sceneId).fetch(
    new Request("https://scene/live", {
      headers: {
        Upgrade: "websocket",
        "X-Scene-Id": ctx.sceneId,
        "X-User-Id": ctx.ownerId,
        "X-Scene-Role": "reviewer",
        "X-Review-Link": ctx.linkId,
        "X-Review-Expires-At": ctx.validUntil === null ? "" : String(ctx.validUntil),
        "X-Reviewer-Name": (c.req.query("name") ?? "").slice(0, 80),
      },
    }),
  );
  return response.status === 101 ? response : new Response(response.body, response);
});

export default review;
