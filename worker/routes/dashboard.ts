// #13: per-scene dashboard summary, the "Needs you" counts and cost per scene.
// Every query is scoped by user_id. Data that other issues own (#9 job
// columns, #10 takes, #19 reviews, #20 exports) is read when its table or
// column exists, using the names on those issues' branches, and reported as
// null or empty until then.
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import type {
  DashboardScene,
  DashboardScenePage,
  NeedsYou,
  NeedsYouItem,
  ReviewDecision,
  SceneReviewStatus,
  SceneStage,
  SceneTakeRef,
  UsageResponse,
} from "../../shared/schema";
import { disciplineSchema, type Discipline, type Scene, type SceneObject } from "../../shared/scene";
import { clip, reviewHref, toIso } from "../lib/dashboard-text";
import { hasColumns } from "../lib/schema-probe";
import { expiredWhy } from "../services/mcp/proposals";
import { unreadNotices } from "../services/notifications";
import { footprint } from "../../shared/lens/geometry";
import { liveJob, liveScene } from "../db/deleted";
import { assetUrl } from "../db/rows";
import { takesSettings } from "../../shared/takes";
import { ownedProject } from "./projects";
import { objectChanged } from "./review";
import { badRequest } from "../lib/errors";
import { pageQuery, readCursor, takePage, titleHas } from "../../shared/paging";
import { sceneStages } from "../../shared/schema";

interface SummaryRow {
  id: string;
  project_id: string;
  title: string;
  discipline: Discipline;
  bounds: string;
  objects: number;
  revision: number;
  /** scene.settings.takes as JSON; null before the first take. */
  takes: string | null;
  stage: SceneStage;
  updated_at: string;
}
/** Outlines the Resume preview draws at most; the largest come first. */
export const PLAN_OUTLINE_LIMIT = 200;
/** The scene's visible boxes seen from above (#543). */
export function planOutlines(objects: SceneObject[]): [number, number][][] {
  const cm = (v: number) => Math.round(v * 100) / 100;
  return objects
    .filter((o) => o.visible && o.kind !== "world" && o.kind !== "part")
    .sort((a, b) => b.size.width * b.size.depth - a.size.width * a.size.depth)
    .slice(0, PLAN_OUTLINE_LIMIT)
    .map((o) => footprint(o).map((p) => [cm(p.x), cm(p.z)] as [number, number]));
}
export function toDashboardScene(
  row: SummaryRow,
  extra: {
    latestTake: string | null;
    currentTake: SceneTakeRef | null;
    approvedTake: SceneTakeRef | null;
    latestReview: ReviewDecision | null;
    handoffFormats: string[];
    review?: SceneReviewStatus | null;
  },
  /** The graph of the one scene that shows its plan. */
  graph?: string,
): DashboardScene {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    discipline: row.discipline,
    footprint: JSON.parse(row.bounds),
    objectCount: row.objects,
    revision: row.revision,
    ...(graph === undefined ? {} : { plan: planOutlines((JSON.parse(graph) as Pick<Scene, "objects">).objects ?? []) }),
    stage: row.stage,
    updatedAt: row.updated_at,
    ...extra,
  };
}
async function latestTakes(db: D1Database, userId: string) {
  // #10's takes table: read only if it has the columns this needs.
  if (!(await hasColumns(db, "takes", "scene_id", "name", "created_at"))) return null;
  const { results } = await db
    .prepare(
      `SELECT t.scene_id, t.name FROM takes t JOIN scenes s ON s.id=t.scene_id
       WHERE s.user_id=? AND t.created_at=(SELECT MAX(created_at) FROM takes WHERE scene_id=t.scene_id)`,
    )
    .bind(userId)
    .all<{ scene_id: string; name: string }>();
  return new Map(results.map((r) => [r.scene_id, r.name]));
}
/** The current and approved take of each scene, by scene id. */
async function pointedTakes(db: D1Database, userId: string, rows: SummaryRow[]) {
  const pointers = new Map(rows.map((row) => [row.id, takesSettings({ bounds: JSON.parse(row.bounds), settings: { takes: JSON.parse(row.takes ?? "null") } })]));
  const ids = Array.from(pointers.values()).flatMap((p) => [p.currentTakeId, p.approvedTakeId]).filter((id) => id !== null);
  const { results } = await db
    .prepare("SELECT id,scene_id,name,thumbnail_r2_key FROM takes WHERE user_id=? AND id IN (SELECT value FROM json_each(?))")
    .bind(userId, JSON.stringify(ids))
    .all<{ id: string; scene_id: string; name: string; thumbnail_r2_key: string | null }>();
  const found = new Map(results.map((t) => [t.id, t]));
  // Settings can be written through the API, so a take of another scene is not shown as this one's.
  const ref = (sceneId: string, id: string | null): SceneTakeRef | null => {
    const take = id === null ? undefined : found.get(id);
    return take?.scene_id === sceneId ? { id: take.id, name: take.name, thumbnailUrl: assetUrl(take.thumbnail_r2_key) } : null;
  };
  return new Map(Array.from(pointers, ([id, p]) => [id, { currentTake: ref(id, p.currentTakeId), approvedTake: ref(id, p.approvedTakeId) }]));
}
/** D1's datetime('now') ("YYYY-MM-DD HH:MM:SS", UTC) or ISO, as ISO 8601. */

/** Items returned per Needs you kind: the newest ones; counts stay exact. */
export const NEEDS_YOU_ITEM_LIMIT = 50;
interface CappedRow {
  id: string;
  scene_id: string | null;
  title: string | null;
  at: string;
  total_count: number;
  scene_count: number;
  rn: number;
  scene_rn: number;
}
/**
 * Wraps one kind's SELECT (with id, scene_id, title and at columns) so that a
 * single statement returns the kind's exact total and per-scene counts
 * (window COUNT(*)) beside its newest NEEDS_YOU_ITEM_LIMIT rows, plus one row
 * per scene beyond them so the per-scene breakdown stays complete. One read
 * means the count and the items cannot disagree under a concurrent change.
 * "Newest" orders by julianday so datetime('now') and ISO stamps compare.
 */
function capped(inner: string) {
  return `SELECT * FROM (
    SELECT b.*, COUNT(*) OVER () AS total_count,
      COUNT(*) OVER (PARTITION BY b.scene_id) AS scene_count,
      ROW_NUMBER() OVER (ORDER BY julianday(b.at) DESC, b.id) AS rn,
      ROW_NUMBER() OVER (PARTITION BY b.scene_id ORDER BY julianday(b.at) DESC, b.id) AS scene_rn
    FROM (${inner}) b
  ) WHERE rn <= ${NEEDS_YOU_ITEM_LIMIT} OR scene_rn = 1 ORDER BY rn`;
}
type CountedScenes<S> = { count: number; truncated: boolean; scenes: { sceneId: S; title: string; count: number }[] };
function fromCapped<R extends CappedRow>(rows: R[], toItem: (r: R) => NeedsYouItem) {
  const items = rows.filter((r) => r.rn <= NEEDS_YOU_ITEM_LIMIT).map(toItem);
  const count = rows[0]?.total_count ?? 0;
  // Most first; ties in scene_id order (null first, as SQLite sorts it).
  const scenes = rows
    .filter((r) => r.scene_rn === 1)
    .sort((a, b) => (a.scene_id === b.scene_id ? 0 : a.scene_id === null ? -1 : b.scene_id === null ? 1 : a.scene_id < b.scene_id ? -1 : 1))
    .map((r) => ({ sceneId: r.scene_id, title: r.title, count: r.scene_count }))
    .sort((a, b) => b.count - a.count);
  return { count, truncated: count > items.length, scenes, items };
}

/**
 * Failed or interrupted jobs not yet retried through #9's service (they are
 * waiting on no one once superseded), as the failedJobs count and one item per
 * job, newest first and capped (#163). Both come from one read so the count
 * always agrees with the failed_job items.
 */
async function failedJobs(db: D1Database, userId: string): Promise<{ counted: NeedsYou["failedJobs"]; items: NeedsYouItem[] }> {
  const scoped = await hasColumns(db, "generation_jobs", "scene_id");
  const superseded = (await hasColumns(db, "generation_jobs", "superseded_by"))
    ? " AND j.superseded_by IS NULL"
    : "";
  // #159: stopped jobs carry their reason in status_reason (error is null
  // there); older rows only have error. A legacy failed row with error
  // 'Cancelled' was cancelled by its owner and is not waiting on them.
  const reason = (await hasColumns(db, "generation_jobs", "status_reason"))
    ? "substr(COALESCE(j.status_reason, j.error), 1, 140)"
    : "substr(j.error, 1, 140)";
  // A picture that failed was answered in its chat, and nothing here can retry or clear it.
  const picture = (await hasColumns(db, "generation_jobs", "kind")) ? " AND j.kind IS NOT 'image'" : "";
  const notCancelled = ` AND NOT (j.status='failed' AND COALESCE(j.error,'')='Cancelled')${picture}`;
  const { results } = await db
    .prepare(
      capped(
        scoped
          ? `SELECT j.id, j.status, ${reason} AS error, j.updated_at AS at, j.scene_id AS scene_id, s.title AS title FROM generation_jobs j
             LEFT JOIN scenes s ON s.id=j.scene_id AND s.user_id=j.user_id
             WHERE j.user_id=? AND ${liveJob("j")} AND j.status IN ('failed','interrupted')${superseded}${notCancelled}`
          : `SELECT j.id, j.status, ${reason} AS error, j.updated_at AS at, NULL AS scene_id, NULL AS title FROM generation_jobs j
             WHERE j.user_id=? AND j.status IN ('failed','interrupted')${superseded}${notCancelled}`,
      ),
    )
    .bind(userId)
    .all<CappedRow & { status: string; error: string | null }>();
  const { items, ...counted } = fromCapped(results, (r) => ({
    id: `job:${r.id}`,
    kind: "failed_job",
    text: clip(`${r.status === "interrupted" ? "Job interrupted" : "Job failed"}${r.error ? ` · ${r.error}` : ""}`),
    sceneId: r.scene_id,
    sceneTitle: r.title,
    at: toIso(r.at),
    target: "queue",
    href: `/queue?status=${r.status === "interrupted" ? "interrupted" : "failed"}`,
  }));
  return { counted: counted as NeedsYou["failedJobs"], items };
}

/** Latest review decision per scene (#19); "none" for a scene with a link but no decision yet. */
async function latestReviews(db: D1Database, userId: string) {
  if (!(await hasColumns(db, "review_decisions", "scene_id", "decision", "created_at"))) return null;
  const out = new Map<string, ReviewDecision>();
  if (await hasColumns(db, "review_links", "scene_id", "user_id")) {
    const { results } = await db
      .prepare("SELECT DISTINCT scene_id FROM review_links WHERE user_id=?")
      .bind(userId)
      .all<{ scene_id: string }>();
    for (const r of results) out.set(r.scene_id, "none");
  }
  const { results } = await db
    .prepare(
      `SELECT d.scene_id, d.decision FROM review_decisions d JOIN scenes s ON s.id=d.scene_id
       WHERE s.user_id=? ORDER BY d.created_at ASC, d.rowid ASC`,
    )
    .bind(userId)
    .all<{ scene_id: string; decision: ReviewDecision }>();
  for (const r of results) out.set(r.scene_id, r.decision);
  return out;
}
/** Formats of the scene's succeeded handoff packages (#20). */
async function handoffFormats(db: D1Database, userId: string, projectId: string | null) {
  if (!(await hasColumns(db, "export_packages", "scene_id", "kind", "status"))) return null;
  const { results } = await db
    .prepare(
      `SELECT DISTINCT p.scene_id, p.kind FROM export_packages p JOIN scenes s ON s.id=p.scene_id
       WHERE s.user_id=?1 AND (?2 IS NULL OR s.project_id=?2) AND p.status='succeeded' ORDER BY p.kind`,
    )
    .bind(userId, projectId)
    .all<{ scene_id: string; kind: string }>();
  const out = new Map<string, string[]>();
  for (const r of results) out.set(r.scene_id, [...(out.get(r.scene_id) ?? []), r.kind]);
  return out;
}
type WithItems = { counted: CountedScenes<string>; items: NeedsYouItem[] } | null;
function withItems<R extends CappedRow>(rows: R[], toItem: (r: R) => NeedsYouItem): WithItems {
  const { items, ...counted } = fromCapped(rows, toItem);
  return { counted: counted as CountedScenes<string>, items };
}
/** Live review links (not revoked or expired) with no decision yet (#19). */
async function pendingReviews(db: D1Database, userId: string, now = Date.now()): Promise<WithItems> {
  if (
    !(await hasColumns(db, "review_links", "id", "user_id", "scene_id", "revoked_at", "expires_at")) ||
    !(await hasColumns(db, "review_decisions", "link_id"))
  )
    return null;
  // expires_at is an ISO timestamp compared as a date, as #19's linkState does.
  const { results } = await db
    .prepare(
      capped(
        `SELECT l.id, l.scene_id, s.title, l.take_name, l.created_at AS at FROM review_links l
         JOIN scenes s ON s.id=l.scene_id AND s.user_id=l.user_id
         WHERE l.user_id=? AND l.revoked_at IS NULL AND ${liveScene("s.id")}
           AND (l.expires_at IS NULL OR l.expires_at='' OR julianday(l.expires_at) > julianday(?))
           AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.link_id=l.id)`,
      ),
    )
    .bind(userId, new Date(now).toISOString())
    .all<CappedRow & { take_name: string }>();
  return withItems(results, (r) => ({
    id: `review:${r.id}`,
    kind: "review",
    text: `${r.take_name} is awaiting a decision`,
    sceneId: r.scene_id,
    sceneTitle: r.title,
    at: toIso(r.at),
    target: "review",
    href: reviewHref(r.scene_id!),
  }));
}
/** Unresolved top-level review comments on the user's scenes (#19). */
async function openComments(db: D1Database, userId: string): Promise<WithItems> {
  if (!(await hasColumns(db, "review_comments", "scene_id", "resolved_at", "parent_id"))) return null;
  // Only the start of each body: the item shows at most 140 characters.
  const { results } = await db
    .prepare(
      capped(
        `SELECT c.id, c.scene_id, s.title, c.author_name, substr(c.body, 1, 140) AS body, c.pin_number, c.created_at AS at
         FROM review_comments c JOIN scenes s ON s.id=c.scene_id
         WHERE s.user_id=? AND ${liveScene("s.id")} AND c.resolved_at IS NULL AND c.parent_id IS NULL`,
      ),
    )
    .bind(userId)
    .all<CappedRow & { author_name: string; body: string; pin_number: number | null }>();
  return withItems(results, (r) => ({
    id: `comment:${r.id}`,
    kind: "comment",
    text: clip(`${r.pin_number ? `Pin ${r.pin_number} · ` : ""}${r.author_name}: ${r.body}`),
    sceneId: r.scene_id,
    sceneTitle: r.title,
    at: toIso(r.at),
    target: "review",
    href: reviewHref(r.scene_id!),
  }));
}
/**
 * Decisions waiting on the owner (#163): a scene's latest decision while it is
 * on the scene's latest take (no newer take answers it yet). Approved scenes
 * leave the list once handed off.
 */
async function decisionsWaiting(db: D1Database, userId: string): Promise<WithItems> {
  if (!(await hasColumns(db, "review_decisions", "scene_id", "link_id", "take_id", "decision", "note", "reviewer_name", "created_at")))
    return null;
  const { results } = await db
    .prepare(
      capped(
        `SELECT x.id, x.scene_id, x.title, x.decision, x.note, x.reviewer_name, x.at FROM (
           SELECT d.id, d.scene_id, s.title, s.stage, s.user_id, d.decision, substr(d.note, 1, 140) AS note, d.reviewer_name,
             d.created_at AS at, COALESCE(d.take_id, l.take_id) AS take_id,
             ROW_NUMBER() OVER (PARTITION BY d.scene_id ORDER BY d.created_at DESC, d.rowid DESC) AS latest
           FROM review_decisions d JOIN scenes s ON s.id=d.scene_id
           LEFT JOIN review_links l ON l.id=d.link_id AND l.user_id=s.user_id
           WHERE s.user_id=? AND ${liveScene("s.id")}
         ) x
         WHERE x.latest=1
           AND (x.take_id IS NULL OR x.take_id=''
             OR x.take_id=(SELECT t.id FROM takes t WHERE t.scene_id=x.scene_id AND t.user_id=x.user_id ORDER BY t.number DESC LIMIT 1))
           AND NOT (x.decision='approved' AND COALESCE(x.stage,'')='handed_off')`,
      ),
    )
    .bind(userId)
    .all<CappedRow & { decision: Exclude<ReviewDecision, "none">; note: string | null; reviewer_name: string }>();
  return withItems(results, (r) => ({
    id: `decision:${r.id}`,
    kind: "decision",
    text: clip(
      r.decision === "approved"
        ? `${r.reviewer_name} approved${r.note ? ` · ${r.note}` : ""}`
        : `${r.reviewer_name} requested changes${r.note ? ` · ${r.note}` : ""}`,
    ),
    sceneId: r.scene_id,
    sceneTitle: r.title,
    at: toIso(r.at),
    // Approved: the next step is in Studio (hand off). Changes: read the review.
    target: r.decision === "approved" ? "studio" : "review",
    href: r.decision === "approved" ? `/studio/${r.scene_id}` : reviewHref(r.scene_id!),
  }));
}

/** Paid changes proposed by a connected app that can still be approved (#1094). */
async function proposalsWaiting(db: D1Database, userId: string): Promise<WithItems> {
  if (!(await hasColumns(db, "mcp_proposals", "token_id", "credits", "status"))) return null;
  const { results } = await db
    .prepare(
      capped(
        `SELECT p.id, p.scene_id, s.title, p.credits, p.client_kind, p.created_at AS at
         FROM mcp_proposals p JOIN scenes s ON s.id=p.scene_id AND s.user_id=p.user_id
         WHERE p.user_id=? AND ${liveScene("s.id")} AND p.status='pending' AND ${expiredWhy("p")} IS NULL`,
      ),
    )
    .bind(userId)
    .all<CappedRow & { credits: number; client_kind: string }>();
  return withItems(results, (r) => ({
    id: `proposal:${r.id}`,
    kind: "proposal",
    text: `A change from ${r.client_kind === "other" ? "a connected app" : r.client_kind} needs approval · ${r.credits} credits`,
    sceneId: r.scene_id,
    sceneTitle: r.title,
    at: toIso(r.at),
    target: "studio",
    href: `/studio/${r.scene_id}`,
  }));
}

/** The latest decision of each of the user's scenes: one row per scene. */
async function latestDecisions(db: D1Database, userId: string) {
  if (!(await hasColumns(db, "review_decisions", "scene_id", "decision", "note", "reviewer_name", "created_at"))) return null;
  const { results } = await db
    .prepare(
      `SELECT scene_id, decision, note, reviewer_name, created_at FROM (
         SELECT d.scene_id, d.decision, d.note, d.reviewer_name, d.created_at,
           ROW_NUMBER() OVER (PARTITION BY d.scene_id ORDER BY d.created_at DESC, d.rowid DESC) AS latest
         FROM review_decisions d JOIN scenes s ON s.id=d.scene_id WHERE s.user_id=?
       ) WHERE latest=1`,
    )
    .bind(userId)
    .all<{ scene_id: string; decision: Exclude<ReviewDecision, "none">; note: string | null; reviewer_name: string; created_at: string }>();
  return new Map(results.map((r) => [r.scene_id, r]));
}

/**
 * Review status per scene for the dashboard cards (#163). Open pins are
 * counted in SQL. Out of date compares each object pin's object in its take
 * with the same object in the scene's latest take, as GET
 * /api/scenes/:id/review does; only those two objects are read (json_each),
 * once per distinct (take, scene, object), never whole snapshots or bodies.
 */
async function reviewStatuses(db: D1Database, userId: string, now = Date.now()) {
  if (
    !(await hasColumns(db, "review_links", "id", "user_id", "scene_id", "take_id", "revoked_at", "expires_at")) ||
    !(await hasColumns(db, "review_comments", "scene_id", "link_id", "object_id", "resolved_at", "parent_id")) ||
    !(await hasColumns(db, "takes", "id", "scene_id", "user_id", "number", "snapshot"))
  )
    return null;
  const decisions = await latestDecisions(db, userId);
  if (!decisions) return null;
  const { results: live } = await db
    .prepare(
      `SELECT DISTINCT l.scene_id FROM review_links l
       WHERE l.user_id=? AND l.revoked_at IS NULL
         AND (l.expires_at IS NULL OR l.expires_at='' OR julianday(l.expires_at) > julianday(?))
         AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.link_id=l.id)`,
    )
    .bind(userId, new Date(now).toISOString())
    .all<{ scene_id: string }>();
  const { results: pins } = await db
    .prepare(
      `SELECT c.scene_id, COUNT(*) AS n FROM review_comments c JOIN scenes s ON s.id=c.scene_id
       WHERE s.user_id=? AND c.resolved_at IS NULL AND c.parent_id IS NULL GROUP BY c.scene_id`,
    )
    .bind(userId)
    .all<{ scene_id: string; n: number }>();
  // A pin whose link (and so take) is not the owner's, or whose take is gone,
  // has no snapshot and is never out of date, as in threadsFor.
  const { results: objectPins } = await db
    .prepare(
      `SELECT p.scene_id, p.n,
         (SELECT o.value FROM takes t, json_each(t.snapshot, '$.objects') o
          WHERE t.id=p.take_id AND t.user_id=?1 AND json_extract(o.value, '$.id')=p.object_id LIMIT 1) AS before,
         (SELECT o.value FROM takes t, json_each(t.snapshot, '$.objects') o
          WHERE t.scene_id=p.scene_id AND t.user_id=?1 AND t.number=(SELECT MAX(number) FROM takes WHERE scene_id=p.scene_id)
            AND json_extract(o.value, '$.id')=p.object_id LIMIT 1) AS after
       FROM (
         SELECT l.take_id, c.scene_id, c.object_id, COUNT(*) AS n
         FROM review_comments c JOIN scenes s ON s.id=c.scene_id
         JOIN review_links l ON l.id=c.link_id AND l.user_id=s.user_id
         WHERE s.user_id=?1 AND c.resolved_at IS NULL AND c.parent_id IS NULL AND c.object_id IS NOT NULL AND c.object_id<>''
           AND EXISTS (SELECT 1 FROM takes t WHERE t.id=l.take_id AND t.user_id=?1)
         GROUP BY l.take_id, c.scene_id, c.object_id
       ) p`,
    )
    .bind(userId)
    .all<{ scene_id: string; n: number; before: string | null; after: string | null }>();
  const out = new Map<string, SceneReviewStatus>();
  const status = (sceneId: string) => {
    let s = out.get(sceneId);
    if (!s) {
      const d = decisions.get(sceneId);
      s = {
        state: d ? "decided" : "no_link",
        decision: d?.decision ?? null,
        decidedBy: d?.reviewer_name ?? null,
        decidedAt: d ? toIso(d.created_at) : null,
        note: d?.note ?? null,
        openPins: 0,
        outOfDatePins: 0,
      };
      out.set(sceneId, s);
    }
    return s;
  };
  for (const sceneId of decisions.keys()) status(sceneId);
  for (const l of live) status(l.scene_id).state = "in_review";
  for (const p of pins) status(p.scene_id).openPins += p.n;
  const parse = (json: string | null) => (json === null ? undefined : (JSON.parse(json) as SceneObject));
  for (const p of objectPins) if (objectChanged(parse(p.before), parse(p.after))) status(p.scene_id).outOfDatePins += p.n;
  return out;
}
const noReview: SceneReviewStatus = {
  state: "no_link",
  decision: null,
  decidedBy: null,
  decidedAt: null,
  note: null,
  openPins: 0,
  outOfDatePins: 0,
};

const sceneListQuery = z.object({
  ...pageQuery, discipline: disciplineSchema.optional(), stage: z.enum(sceneStages).optional(), format: z.string().max(60).optional(),
  /** Only the scenes of this project. */
  project: z.string().max(100).optional(),
});
const dashboard = new Hono<AppEnv>();
dashboard.get("/api/dashboard/scenes", async (c) => {
  const userId = c.get("userId");
  const query = sceneListQuery.safeParse(c.req.query());
  if (!query.success) throw badRequest(query.error.issues[0].message);
  const { limit, q, discipline, stage, format, project, cursor } = query.data;
  const after = cursor === undefined ? null : readCursor(cursor);
  if (cursor !== undefined && !after) throw badRequest("Unknown cursor");
  // 404 for another account's project and for one that does not exist, as on every project route.
  if (project !== undefined) await ownedProject(c.env.DB, project, userId);
  // Titles first and details for one page only, so a long list stays cheap.
  // Matching happens here: SQLite ignores case for plain letters only.
  const { results: all } = await c.env.DB.prepare(
    `SELECT id,title,discipline,stage,updated_at AS at FROM scenes WHERE user_id=?1 AND (?2 IS NULL OR project_id=?2) AND ${liveScene("scenes.id")}`,
  )
    .bind(userId, project ?? null)
    .all<{ id: string; title: string; discipline: Discipline; stage: SceneStage; at: string }>();
  const formats = await handoffFormats(c.env.DB, userId, project ?? null);
  const page = takePage(
    all.filter((s) => titleHas(s.title, q) && (!discipline || s.discipline === discipline) && (!stage || s.stage === stage)
      && (!format || !!formats?.get(s.id)?.includes(format))),
    limit ?? all.length, after,
  );
  // Only the newest scene of the list carries its plan, for Resume.
  const first = after ? undefined : page.items[0]?.id;
  const [rows, plan] = await c.env.DB.batch<SummaryRow & { graph: string }>([
    c.env.DB.prepare(
      `SELECT id,project_id,title,discipline,bounds,COALESCE(json_array_length(graph,'$.objects'),0) AS objects,revision,
         graph->'$.settings.takes' AS takes,stage,updated_at
       FROM scenes WHERE user_id=? AND id IN (SELECT value FROM json_each(?)) AND ${liveScene("scenes.id")}`,
    ).bind(userId, JSON.stringify(page.items.map((s) => s.id))),
    c.env.DB.prepare("SELECT graph FROM scenes WHERE user_id=? AND id=?").bind(userId, first ?? ""),
  ]);
  const found = new Map(rows.results.map((row) => [row.id, row]));
  const [takes, pointed, reviews, statuses] = await Promise.all([
    latestTakes(c.env.DB, userId),
    pointedTakes(c.env.DB, userId, rows.results),
    latestReviews(c.env.DB, userId),
    reviewStatuses(c.env.DB, userId),
  ]);
  // A scene deleted since the first read has no row left.
  const items = page.items.flatMap(({ id }) => found.get(id) ?? []).map((row) =>
      toDashboardScene(row, {
        latestTake: takes?.get(row.id) ?? null,
        ...pointed.get(row.id)!,
        latestReview: reviews ? (reviews.get(row.id) ?? "none") : null,
        handoffFormats: formats?.get(row.id) ?? [],
        review: statuses ? (statuses.get(row.id) ?? noReview) : null,
      }, row.id === first ? plan.results[0]?.graph : undefined),
  );
  if (limit === undefined) return c.json(items);
  return c.json({ ...page, items, formats: Array.from(new Set(Array.from(formats?.values() ?? []).flat())).sort() } satisfies DashboardScenePage);
});
/** Every scene by name, newest first, for the command palette. */
dashboard.get("/api/dashboard/scene-titles", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id,title FROM scenes WHERE user_id=? AND ${liveScene("scenes.id")} ORDER BY updated_at DESC, id`,
  )
    .bind(c.get("userId"))
    .all<{ id: string; title: string }>();
  return c.json(results);
});
dashboard.get("/api/dashboard/needs-you", async (c) => {
  const userId = c.get("userId");
  const reviews = await pendingReviews(c.env.DB, userId);
  const comments = await openComments(c.env.DB, userId);
  const failed = await failedJobs(c.env.DB, userId);
  const decisions = await decisionsWaiting(c.env.DB, userId);
  const proposals = await proposalsWaiting(c.env.DB, userId);
  const items = [
    ...failed.items,
    ...(proposals?.items ?? []),
    ...(reviews?.items ?? []),
    ...(comments?.items ?? []),
    ...(decisions?.items ?? []),
  ].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.id.localeCompare(b.id));
  const body: NeedsYou = {
    reviews: reviews?.counted ?? null,
    comments: comments?.counted ?? null,
    failedJobs: failed.counted,
    decisions: decisions?.counted ?? null,
    proposals: proposals?.counted ?? null,
    items,
    itemLimit: NEEDS_YOU_ITEM_LIMIT,
    unreadNotices: (await hasColumns(c.env.DB, "notifications", "seq", "read_at")) ? await unreadNotices(c.env, userId) : null,
  };
  return c.json(body);
});
dashboard.get("/api/usage/scenes", async (c) => {
  const userId = c.get("userId");
  const available = await hasColumns(c.env.DB, "generation_jobs", "kind", "scene_id", "cost_credits");
  if (!available) {
    const { results } = await c.env.DB.prepare(
      `SELECT id,title,COALESCE(json_array_length(graph,'$.objects'),0) AS scene_objects FROM scenes WHERE user_id=? AND ${liveScene("scenes.id")} ORDER BY updated_at DESC`,
    )
      .bind(userId)
      .all<{ id: string; title: string; scene_objects: number }>();
    const body: UsageResponse = {
      available: false,
      unit: null,
      rows: results.map((r) => ({ sceneId: r.id, title: r.title, credits: null, objects: 0, worlds: 0, sceneObjects: r.scene_objects })),
    };
    return c.json(body);
  }
  // Credits sum every recorded quote on the scene's rows; whether failed or
  // superseded jobs are charged is decided by #9's pricing, not here.
  const { results } = await c.env.DB.prepare(
    `SELECT s.id AS id, s.title AS title, SUM(j.cost_credits) AS credits, COUNT(j.cost_credits) AS priced,
       SUM(CASE WHEN j.kind='object' THEN 1 ELSE 0 END) AS objects,
       SUM(CASE WHEN j.kind='world' THEN 1 ELSE 0 END) AS worlds,
       COALESCE(json_array_length(s.graph,'$.objects'),0) AS scene_objects,
       COUNT(DISTINCT CASE WHEN j.kind='object' AND j.status='succeeded' THEN COALESCE(j.object_id,j.id) END) AS generated_objects,
       COUNT(CASE WHEN j.kind='world' AND j.status='succeeded' THEN 1 END) AS generated_worlds,
       COUNT(j.id) AS jobs
     FROM scenes s LEFT JOIN generation_jobs j ON j.scene_id=s.id AND j.user_id=s.user_id
     WHERE s.user_id=? AND ${liveScene("s.id")} GROUP BY s.id ORDER BY s.updated_at DESC`,
  )
    .bind(userId)
    .all<{ id: string; title: string; credits: number | null; priced: number; objects: number | null; worlds: number | null;
      scene_objects: number; generated_objects: number; generated_worlds: number; jobs: number }>();
  const body: UsageResponse = {
    available: true,
    unit: "credits",
    rows: results.map((r) => ({
      sceneId: r.id,
      title: r.title,
      credits: r.priced ? r.credits : null,
      objects: r.objects ?? 0,
      worlds: r.worlds ?? 0,
      sceneObjects: r.scene_objects,
      generatedObjects: r.generated_objects,
      generatedWorlds: r.generated_worlds,
      jobs: r.jobs,
      unpricedJobs: r.jobs - r.priced,
    })),
  };
  return c.json(body);
});
export default dashboard;
