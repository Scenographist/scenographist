/**
 * Review links (#19).
 *
 * Owner routes (session cookie, deny-by-default like every app route):
 *   POST   /api/scenes/:id/review-links      create a link to the current take
 *   GET    /api/scenes/:id/review-links      list links with visits and last opened
 *   DELETE /api/review-links/:id             revoke
 *   GET    /api/scenes/:id/viewpoints        named stops, in order
 *   PUT    /api/scenes/:id/viewpoints        create, rename and reorder stops
 *   GET    /api/scenes/:id/review            decisions and comment threads
 *   GET    /api/review-status                dashboard values (#13)
 *
 * Anonymous routes (review-link token, worker/review/auth.ts):
 *   POST /api/review/:token/unlock           password -> short-lived grant
 *   GET  /api/review/:token                  take snapshot (counts a visit)
 *   GET  /api/review/:token/comments         threads, with "out of date" pins
 *   GET  /api/review/:token/assets/*         only R2 keys the take references
 *   POST /api/review/:token/comments         pin or reply      (comment links)
 *   POST /api/review/:token/comments/:cid/resolve               (comment links)
 *   POST /api/review/:token/decision         approve / request changes
 *   GET  /api/review/:token/live             reviewer WebSocket (presence)
 *
 * The take is the scene document frozen when the link was made; takes (#10)
 * will supply take ids and snapshots. These routes read provenance from the
 * snapshot; they never compute or accept it. Nothing here creates a
 * generation job or calls a model.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv, Env, ReviewContext } from "../env";
import { ownedScene } from "../services/scene";
import { toScene, type SceneRow } from "../db/rows";
import { generateToken, hashToken } from "../auth/session";
import { hashPassword, verifyPassword } from "../lib/password";
import { ApiError, badRequest, forbidden, notFound } from "../lib/errors";
import { rateLimit } from "../middleware/rateLimit";
import { id as newId } from "../lib/ids";
import { linkState, type ReviewLinkRow } from "../review/auth";
import { signGrant } from "../review/grant";
import type { Scene, SceneObject } from "../../shared/scene";

async function parseBody<T extends z.ZodTypeAny>(c: Context<AppEnv>, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.errors[0];
    throw badRequest(
      issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request body",
      parsed.error.errors,
    );
  }
  return parsed.data;
}

const vector = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();
const name = z.string().trim().min(1).max(80);

export const createLinkSchema = z
  .object({
    access: z.enum(["view", "comment"]),
    /** Hours from now; omit for no expiry. */
    expiresInHours: z.number().positive().max(24 * 365).optional(),
    password: z.string().min(4).max(200).optional(),
  })
  .strict();
const viewpointsSchema = z
  .object({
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
const commentSchema = z
  .object({
    authorName: name,
    body: z.string().trim().min(1).max(4000),
    parentId: z.string().max(100).optional(),
    objectId: z.string().max(100).optional(),
    anchor: vector.optional(),
  })
  .strict()
  .refine((v) => v.parentId || (v.objectId && v.anchor), {
    message: "A new pin needs objectId and anchor; a reply needs parentId",
  });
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
interface CommentRow {
  id: string;
  link_id: string;
  object_id: string | null;
  anchor_x: number | null;
  anchor_y: number | null;
  anchor_z: number | null;
  pin_number: number | null;
  parent_id: string | null;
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
function objectChanged(a: SceneObject | undefined, b: SceneObject | undefined) {
  if (!a || !b) return true;
  const pick = (o: SceneObject) =>
    JSON.stringify([o.kind, o.params, o.position, o.size, o.rotation, o.asset, o.material, o.status]);
  return pick(a) !== pick(b);
}

export function threadsFor(rows: CommentRow[], snapshot: Scene | null, latest: Scene | null) {
  const before = new Map(snapshot?.objects.map((o) => [o.id, o]));
  const after = new Map(latest?.objects.map((o) => [o.id, o]));
  const top = rows.filter((r) => !r.parent_id);
  return top.map((r) => ({
    id: r.id,
    linkId: r.link_id,
    pinNumber: r.pin_number,
    objectId: r.object_id,
    anchor: r.anchor_x === null ? null : { x: r.anchor_x, y: r.anchor_y, z: r.anchor_z },
    authorName: r.author_name,
    body: r.body,
    resolvedAt: r.resolved_at,
    createdAt: r.created_at,
    outOfDate:
      !!r.object_id && !!snapshot && objectChanged(before.get(r.object_id), after.get(r.object_id)),
    replies: rows
      .filter((x) => x.parent_id === r.id)
      .map((x) => ({ id: x.id, authorName: x.author_name, body: x.body, createdAt: x.created_at })),
  }));
}

async function latestScene(env: Env, sceneId: string, ownerId: string) {
  const row = await env.DB.prepare("SELECT * FROM scenes WHERE id = ? AND user_id = ?")
    .bind(sceneId, ownerId)
    .first<SceneRow>();
  return row ? toScene(row) : null;
}

async function viewpoints(db: D1Database, sceneId: string) {
  const { results } = await db
    .prepare("SELECT * FROM review_viewpoints WHERE scene_id = ? ORDER BY sort_order, created_at")
    .bind(sceneId)
    .all<ViewpointRow>();
  return results.map(toViewpoint);
}

function sceneStub(env: Env, sceneId: string) {
  return env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(sceneId));
}

/** Push an event to the reviewers on one link; failures never fail the write. */
async function broadcast(env: Env, review: ReviewContext, event: unknown) {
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

/** Dashboard values (#13 reads these instead of returning null). */
export async function reviewStatus(db: D1Database, userId: string) {
  const { results: decisions } = await db
    .prepare(
      `SELECT d.scene_id, d.decision, d.created_at FROM review_decisions d
        WHERE d.user_id = ? AND d.created_at = (
          SELECT MAX(created_at) FROM review_decisions x WHERE x.scene_id = d.scene_id)
        ORDER BY d.created_at DESC`,
    )
    .bind(userId)
    .all<{ scene_id: string; decision: string; created_at: string }>();
  const nowIso = new Date().toISOString();
  const awaiting = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM review_links l
        WHERE l.user_id = ? AND l.access = 'comment' AND l.revoked_at IS NULL
          AND (l.expires_at IS NULL OR l.expires_at > ?)
          AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.link_id = l.id)`,
    )
    .bind(userId, nowIso)
    .first<{ n: number }>();
  const unresolved = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM review_comments WHERE user_id = ? AND parent_id IS NULL AND resolved_at IS NULL",
    )
    .bind(userId)
    .first<{ n: number }>();
  const seen = new Set<string>();
  return {
    scenes: decisions
      .filter((d) => !seen.has(d.scene_id) && seen.add(d.scene_id))
      .map((d) => ({ sceneId: d.scene_id, decision: d.decision, decidedAt: d.created_at })),
    needsYou: {
      reviewLinksAwaitingDecision: awaiting?.n ?? 0,
      unresolvedComments: unresolved?.n ?? 0,
    },
  };
}

const review = new Hono<AppEnv>();

// ---- Owner routes -----------------------------------------------------------

review.post("/api/scenes/:id/review-links", async (c) => {
  const userId = c.get("userId");
  const row = await ownedScene(c.env.DB, c.req.param("id"), userId);
  const body = await parseBody(c, createLinkSchema);
  const scene = toScene(row);
  const token = generateToken();
  const linkId = newId("rvw");
  const expiresAt = body.expiresInHours
    ? new Date(Date.now() + body.expiresInHours * 3600_000).toISOString()
    : null;
  await c.env.DB.prepare(
    `INSERT INTO review_links (id, user_id, scene_id, take_id, take_name, scene_revision, snapshot,
       token_hash, access, expires_at, password_hash, created_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      linkId,
      userId,
      scene.id,
      `Revision ${scene.revision}`,
      scene.revision,
      JSON.stringify(scene),
      await hashToken(token),
      body.access,
      expiresAt,
      body.password ? await hashPassword(body.password) : null,
      new Date().toISOString(),
    )
    .run();
  const link = await c.env.DB.prepare("SELECT * FROM review_links WHERE id = ?")
    .bind(linkId)
    .first<ReviewLinkRow>();
  // The token is shown once; only its hash is stored.
  return c.json({ link: toLinkSummary(link!), token, path: `/review/${token}` }, 201);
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
  await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
  return c.json(await viewpoints(c.env.DB, c.req.param("id")));
});

review.put("/api/scenes/:id/viewpoints", async (c) => {
  const userId = c.get("userId"),
    sceneId = c.req.param("id");
  await ownedScene(c.env.DB, sceneId, userId);
  const body = await parseBody(c, viewpointsSchema);
  const time = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM review_viewpoints WHERE scene_id = ? AND user_id = ?").bind(sceneId, userId),
    ...body.viewpoints.map((v, i) =>
      c.env.DB.prepare(
        `INSERT INTO review_viewpoints (id, user_id, scene_id, take_id, name, position_x, position_y, position_z,
           target_x, target_y, target_z, fov, sort_order, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        v.id && /^vp-[\w-]+$/.test(v.id) ? v.id : newId("vp"),
        userId,
        sceneId,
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
  ]);
  return c.json(await viewpoints(c.env.DB, sceneId));
});

review.get("/api/scenes/:id/review", async (c) => {
  const userId = c.get("userId");
  const row = await ownedScene(c.env.DB, c.req.param("id"), userId);
  const latest = toScene(row);
  const { results: links } = await c.env.DB.prepare(
    "SELECT * FROM review_links WHERE scene_id = ? AND user_id = ?",
  )
    .bind(row.id, userId)
    .all<ReviewLinkRow>();
  const { results: comments } = await c.env.DB.prepare(
    "SELECT * FROM review_comments WHERE scene_id = ? AND user_id = ? ORDER BY created_at",
  )
    .bind(row.id, userId)
    .all<CommentRow>();
  const { results: decisions } = await c.env.DB.prepare(
    "SELECT * FROM review_decisions WHERE scene_id = ? AND user_id = ? ORDER BY created_at DESC",
  )
    .bind(row.id, userId)
    .all<DecisionRow>();
  return c.json({
    decisions: decisions.map(toDecision),
    threads: links.flatMap((l) =>
      threadsFor(
        comments.filter((x) => x.link_id === l.id),
        JSON.parse(l.snapshot) as Scene,
        latest,
      ).map((t) => ({ ...t, takeName: l.take_name })),
    ),
  });
});

review.get("/api/review-status", async (c) => c.json(await reviewStatus(c.env.DB, c.get("userId"))));

// ---- Anonymous routes (link token) -----------------------------------------

const strict = rateLimit("RL_REVIEW_STRICT");
const reads = rateLimit("RL_REVIEW");
const assetReads = rateLimit("RL_REVIEW_ASSETS");

/** Every anonymous review route spends exactly one review limiter. */
review.use("/api/review/:token/*", async (c, next) => {
  const rest = c.req.path.split("/").slice(4);
  if (rest[0] === "assets") return assetReads(c, next);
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
  const scene = await latestScene(c.env, link.scene_id, link.user_id);
  if (!scene) throw notFound("Review link not found");
  const openedAt = new Date().toISOString();
  await c.env.DB.prepare(
    "UPDATE review_links SET visit_count = visit_count + 1, last_opened_at = ? WHERE id = ?",
  )
    .bind(openedAt, link.id)
    .run();
  const snapshot = JSON.parse(link.snapshot) as Scene;
  return c.json({
    link: {
      access: link.access,
      takeId: link.take_id,
      takeName: link.take_name,
      takeDate: link.created_at,
      sceneName: scene.title,
      expiresAt: link.expires_at,
    },
    scene: snapshot,
    viewpoints: await viewpoints(c.env.DB, link.scene_id),
  });
});

async function threadsForLink(env: Env, link: ReviewLinkRow) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM review_comments WHERE link_id = ? ORDER BY created_at",
  )
    .bind(link.id)
    .all<CommentRow>();
  return threadsFor(results, JSON.parse(link.snapshot) as Scene, await latestScene(env, link.scene_id, link.user_id));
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

review.get("/api/review/:token/assets/*", async (c) => {
  const { link } = await loadLink(c);
  const prefix = `/api/review/${c.req.param("token")}/assets/`;
  const key = decodeURIComponent(c.req.path.slice(prefix.length));
  const snapshot = JSON.parse(link.snapshot) as Scene;
  // Only keys this take references, and only the owner's namespace.
  const allowed = new Set(snapshot.objects.map((o) => o.asset).filter((a): a is string => !!a));
  if (!key || !allowed.has(key) || !key.startsWith(`users/${link.user_id}/`) || key.includes(".."))
    throw notFound("Asset not found");
  const object = await c.env.BUCKET.get(key);
  if (!object) throw notFound("Asset not found");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Cache-Control", "private, max-age=3600");
  return new Response(object.body, { headers });
});

review.post("/api/review/:token/comments", async (c) => {
  const { ctx, link } = await loadLink(c);
  requireComment(ctx);
  const body = await parseBody(c, commentSchema);
  const snapshot = JSON.parse(link.snapshot) as Scene;
  let pin: number | null = null;
  if (body.parentId) {
    const parent = await c.env.DB.prepare(
      "SELECT id FROM review_comments WHERE id = ? AND link_id = ? AND parent_id IS NULL",
    )
      .bind(body.parentId, link.id)
      .first();
    if (!parent) throw badRequest("parentId: no such thread on this link");
  } else {
    if (!snapshot.objects.some((o) => o.id === body.objectId))
      throw badRequest("objectId: no such object in this take");
    const max = await c.env.DB.prepare(
      "SELECT MAX(pin_number) AS n FROM review_comments WHERE link_id = ?",
    )
      .bind(link.id)
      .first<{ n: number | null }>();
    pin = (max?.n ?? 0) + 1;
  }
  const commentId = newId("cmt");
  await c.env.DB.prepare(
    `INSERT INTO review_comments (id, link_id, user_id, scene_id, take_id, object_id, anchor_x, anchor_y, anchor_z,
       pin_number, parent_id, author_name, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      commentId,
      link.id,
      link.user_id,
      link.scene_id,
      link.take_id,
      body.parentId ? null : body.objectId,
      body.parentId ? null : body.anchor!.x,
      body.parentId ? null : body.anchor!.y,
      body.parentId ? null : body.anchor!.z,
      pin,
      body.parentId ?? null,
      body.authorName,
      body.body,
      new Date().toISOString(),
    )
    .run();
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
  await broadcast(c.env, ctx, { type: "decision", decision: toDecision(row!) });
  return c.json(toDecision(row!), 201);
});

review.get("/api/review/:token/live", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket")
    return c.json({ error: "WebSocket upgrade required" }, 426);
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "Origin not allowed" }, 403);
  const { ctx } = await loadLink(c);
  const response = await sceneStub(c.env, ctx.sceneId).fetch(
    new Request("https://scene/live", {
      headers: {
        Upgrade: "websocket",
        "X-Scene-Id": ctx.sceneId,
        "X-User-Id": ctx.ownerId,
        "X-Scene-Role": "reviewer",
        "X-Review-Link": ctx.linkId,
        "X-Reviewer-Name": (c.req.query("name") ?? "").slice(0, 80),
      },
    }),
  );
  return response.status === 101 ? response : new Response(response.body, response);
});

export default review;
