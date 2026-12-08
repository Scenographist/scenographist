// #13: per-scene dashboard summary, the "Needs you" counts and cost per scene.
// Every query is scoped by user_id. Data that other issues own (#9 job
// columns, #10 takes, #19 reviews, #20 exports) is read when its table or
// column exists, using the names on those issues' branches, and reported as
// null or empty until then.
import { Hono } from "hono";
import type { AppEnv } from "../env";
import type {
  DashboardScene,
  NeedsYou,
  NeedsYouItem,
  ReviewDecision,
  SceneReviewStatus,
  SceneStage,
  UsageResponse,
} from "../../shared/schema";
import type { Discipline, Scene } from "../../shared/scene";
import { hasColumns } from "../lib/schema-probe";
import { threadsFor, type CommentRow } from "./review";

interface SummaryRow {
  id: string;
  project_id: string;
  title: string;
  discipline: Discipline;
  bounds: string;
  graph: string;
  stage: SceneStage;
  updated_at: string;
}
export function toDashboardScene(
  row: SummaryRow,
  extra: {
    latestTake: string | null;
    latestReview: ReviewDecision | null;
    handoffFormats: string[];
    review?: SceneReviewStatus | null;
  },
): DashboardScene {
  const graph = JSON.parse(row.graph) as Pick<Scene, "objects">;
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    discipline: row.discipline,
    footprint: JSON.parse(row.bounds),
    objectCount: graph.objects?.length ?? 0,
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
async function failedJobs(db: D1Database, userId: string): Promise<NeedsYou["failedJobs"]> {
  const scoped = await hasColumns(db, "generation_jobs", "scene_id");
  // Jobs already retried through #9's service are not waiting on anyone.
  const superseded = (await hasColumns(db, "generation_jobs", "superseded_by"))
    ? " AND j.superseded_by IS NULL"
    : "";
  if (!scoped) {
    const row = await db
      .prepare(`SELECT COUNT(*) AS n FROM generation_jobs j WHERE j.user_id=? AND j.status='failed'${superseded}`)
      .bind(userId)
      .first<{ n: number }>();
    return { count: row?.n ?? 0, scenes: row?.n ? [{ sceneId: null, title: null, count: row.n }] : [] };
  }
  const { results } = await db
    .prepare(
      `SELECT j.scene_id AS scene_id, s.title AS title, COUNT(*) AS n FROM generation_jobs j
       LEFT JOIN scenes s ON s.id=j.scene_id AND s.user_id=j.user_id
       WHERE j.user_id=? AND j.status='failed'${superseded} GROUP BY j.scene_id ORDER BY n DESC`,
    )
    .bind(userId)
    .all<{ scene_id: string | null; title: string | null; n: number }>();
  return {
    count: results.reduce((sum, r) => sum + r.n, 0),
    scenes: results.map((r) => ({ sceneId: r.scene_id, title: r.title, count: r.n })),
  };
}

/** D1's datetime('now') ("YYYY-MM-DD HH:MM:SS", UTC) or ISO, as ISO 8601. */
export function toIso(at: string) {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(at) ? `${at.replace(" ", "T")}Z` : at;
}
const clip = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const reviewHref = (sceneId: string) => `/studio/${sceneId}?review=1`;

/** One item per failed job counted by failedJobs (#163). */
async function failedJobItems(db: D1Database, userId: string): Promise<NeedsYouItem[]> {
  const scoped = await hasColumns(db, "generation_jobs", "scene_id");
  const superseded = (await hasColumns(db, "generation_jobs", "superseded_by"))
    ? " AND j.superseded_by IS NULL"
    : "";
  const { results } = await db
    .prepare(
      scoped
        ? `SELECT j.id, j.error, j.updated_at, j.scene_id AS scene_id, s.title AS title FROM generation_jobs j
           LEFT JOIN scenes s ON s.id=j.scene_id AND s.user_id=j.user_id
           WHERE j.user_id=? AND j.status='failed'${superseded}`
        : `SELECT j.id, j.error, j.updated_at, NULL AS scene_id, NULL AS title FROM generation_jobs j
           WHERE j.user_id=? AND j.status='failed'${superseded}`,
    )
    .bind(userId)
    .all<{ id: string; error: string | null; updated_at: string; scene_id: string | null; title: string | null }>();
  return results.map((r) => ({
    id: `job:${r.id}`,
    kind: "failed_job",
    text: clip(r.error ? `Job failed · ${r.error}` : "Job failed"),
    sceneId: r.scene_id,
    sceneTitle: r.title,
    at: toIso(r.updated_at),
    target: "queue",
    href: "/queue?status=failed",
  }));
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
async function handoffFormats(db: D1Database, userId: string) {
  if (!(await hasColumns(db, "export_packages", "scene_id", "kind", "status"))) return null;
  const { results } = await db
    .prepare(
      `SELECT DISTINCT p.scene_id, p.kind FROM export_packages p JOIN scenes s ON s.id=p.scene_id
       WHERE s.user_id=? AND p.status='succeeded' ORDER BY p.kind`,
    )
    .bind(userId)
    .all<{ scene_id: string; kind: string }>();
  const out = new Map<string, string[]>();
  for (const r of results) out.set(r.scene_id, [...(out.get(r.scene_id) ?? []), r.kind]);
  return out;
}
type Counted = { count: number; scenes: { sceneId: string; title: string; count: number }[] };
function countByScene(rows: { scene_id: string; title: string }[]): Counted {
  const map = new Map<string, { sceneId: string; title: string; count: number }>();
  for (const r of rows) {
    const e = map.get(r.scene_id) ?? { sceneId: r.scene_id, title: r.title, count: 0 };
    e.count++;
    map.set(r.scene_id, e);
  }
  return { count: rows.length, scenes: Array.from(map.values()).sort((a, b) => b.count - a.count) };
}
type WithItems = { counted: Counted; items: NeedsYouItem[] } | null;
/** Live review links (not revoked or expired) with no decision yet (#19). */
async function pendingReviews(db: D1Database, userId: string, now = Date.now()): Promise<WithItems> {
  if (
    !(await hasColumns(db, "review_links", "id", "user_id", "scene_id", "revoked_at", "expires_at")) ||
    !(await hasColumns(db, "review_decisions", "link_id"))
  )
    return null;
  const { results } = await db
    .prepare(
      `SELECT l.id, l.scene_id, s.title, l.expires_at, l.take_name, l.created_at FROM review_links l
       JOIN scenes s ON s.id=l.scene_id AND s.user_id=l.user_id
       WHERE l.user_id=? AND l.revoked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.link_id=l.id)`,
    )
    .bind(userId)
    .all<{ id: string; scene_id: string; title: string; expires_at: string | null; take_name: string; created_at: string }>();
  // expires_at is an ISO timestamp compared as a date, as #19's linkState does.
  const live = results.filter((r) => !r.expires_at || Date.parse(r.expires_at) > now);
  return {
    counted: countByScene(live),
    items: live.map((r) => ({
      id: `review:${r.id}`,
      kind: "review",
      text: `${r.take_name} is awaiting a decision`,
      sceneId: r.scene_id,
      sceneTitle: r.title,
      at: toIso(r.created_at),
      target: "review",
      href: reviewHref(r.scene_id),
    })),
  };
}
/** Unresolved top-level review comments on the user's scenes (#19). */
async function openComments(db: D1Database, userId: string): Promise<WithItems> {
  if (!(await hasColumns(db, "review_comments", "scene_id", "resolved_at", "parent_id"))) return null;
  const { results } = await db
    .prepare(
      `SELECT c.id, c.scene_id, s.title, c.author_name, c.body, c.pin_number, c.created_at FROM review_comments c
       JOIN scenes s ON s.id=c.scene_id
       WHERE s.user_id=? AND c.resolved_at IS NULL AND c.parent_id IS NULL`,
    )
    .bind(userId)
    .all<{ id: string; scene_id: string; title: string; author_name: string; body: string; pin_number: number | null; created_at: string }>();
  return {
    counted: countByScene(results),
    items: results.map((r) => ({
      id: `comment:${r.id}`,
      kind: "comment",
      text: clip(`${r.pin_number ? `Pin ${r.pin_number} · ` : ""}${r.author_name}: ${r.body}`),
      sceneId: r.scene_id,
      sceneTitle: r.title,
      at: toIso(r.created_at),
      target: "review",
      href: reviewHref(r.scene_id),
    })),
  };
}
interface DecisionFact {
  scene_id: string;
  title: string;
  stage: SceneStage;
  id: string;
  decision: Exclude<ReviewDecision, "none">;
  note: string | null;
  reviewer_name: string;
  created_at: string;
  take_id: string | null;
  latest_take_id: string | null;
}
/** The latest decision of each of the user's scenes, with the scene's latest take. */
async function latestDecisions(db: D1Database, userId: string) {
  if (!(await hasColumns(db, "review_decisions", "scene_id", "link_id", "take_id", "decision", "note", "reviewer_name", "created_at")))
    return null;
  const { results } = await db
    .prepare(
      `SELECT d.scene_id, s.title, s.stage, d.id, d.decision, d.note, d.reviewer_name, d.created_at,
         COALESCE(d.take_id, l.take_id) AS take_id,
         (SELECT t.id FROM takes t WHERE t.scene_id=d.scene_id AND t.user_id=s.user_id ORDER BY t.number DESC LIMIT 1) AS latest_take_id
       FROM review_decisions d JOIN scenes s ON s.id=d.scene_id
       LEFT JOIN review_links l ON l.id=d.link_id AND l.user_id=s.user_id
       WHERE s.user_id=? ORDER BY d.created_at ASC, d.rowid ASC`,
    )
    .bind(userId)
    .all<DecisionFact>();
  const out = new Map<string, DecisionFact>();
  for (const r of results) out.set(r.scene_id, r);
  return out;
}
/**
 * Decisions waiting on the owner (#163): a scene's latest decision while it is
 * on the scene's latest take (no newer take answers it yet). Approved scenes
 * leave the list once handed off.
 */
function decisionsWaiting(latest: Map<string, DecisionFact> | null): WithItems {
  if (!latest) return null;
  const rows = [...latest.values()].filter(
    (r) => (!r.take_id || r.take_id === r.latest_take_id) && !(r.decision === "approved" && r.stage === "handed_off"),
  );
  return {
    counted: countByScene(rows),
    items: rows.map((r) => ({
      id: `decision:${r.id}`,
      kind: "decision",
      text: clip(
        r.decision === "approved"
          ? `${r.reviewer_name} approved${r.note ? ` · ${r.note}` : ""}`
          : `${r.reviewer_name} requested changes${r.note ? ` · ${r.note}` : ""}`,
      ),
      sceneId: r.scene_id,
      sceneTitle: r.title,
      at: toIso(r.created_at),
      // Approved: the next step is in Studio (hand off). Changes: read the review.
      target: r.decision === "approved" ? "studio" : "review",
      href: r.decision === "approved" ? `/studio/${r.scene_id}` : reviewHref(r.scene_id),
    })),
  };
}

/** Review status per scene for the dashboard cards (#163). */
async function reviewStatuses(db: D1Database, userId: string, now = Date.now()) {
  if (
    !(await hasColumns(db, "review_links", "id", "user_id", "scene_id", "take_id", "revoked_at", "expires_at")) ||
    !(await hasColumns(db, "review_comments", "scene_id", "link_id", "object_id", "resolved_at", "parent_id")) ||
    !(await hasColumns(db, "takes", "id", "scene_id", "user_id", "number", "snapshot"))
  )
    return null;
  const decisions = await latestDecisions(db, userId);
  if (!decisions) return null;
  const { results: links } = await db
    .prepare(
      `SELECT l.id, l.scene_id, l.take_id, l.revoked_at, l.expires_at,
         EXISTS (SELECT 1 FROM review_decisions d WHERE d.link_id=l.id) AS decided
       FROM review_links l WHERE l.user_id=?`,
    )
    .bind(userId)
    .all<{ id: string; scene_id: string; take_id: string; revoked_at: string | null; expires_at: string | null; decided: number }>();
  const { results: pins } = await db
    .prepare(
      `SELECT c.* FROM review_comments c JOIN scenes s ON s.id=c.scene_id
       WHERE s.user_id=? AND c.resolved_at IS NULL AND c.parent_id IS NULL`,
    )
    .bind(userId)
    .all<CommentRow & { scene_id: string }>();
  // Out of date compares each pin's take with the scene's latest take, as
  // GET /api/scenes/:id/review does. Only takes that open object pins need.
  const linkTake = new Map(links.map((l) => [l.id, l.take_id]));
  const objectPins = pins.filter((p) => p.object_id);
  const takeIds = [...new Set(objectPins.map((p) => linkTake.get(p.link_id)).filter((t): t is string => !!t))];
  const sceneIds = [...new Set(objectPins.map((p) => p.scene_id))];
  const snapshots = new Map<string, Scene>();
  const latestBySc = new Map<string, Scene>();
  for (let i = 0; i < takeIds.length; i += 90) {
    const ids = takeIds.slice(i, i + 90);
    const { results } = await db
      .prepare(`SELECT id, snapshot FROM takes WHERE user_id=? AND id IN (${ids.map(() => "?").join(",")})`)
      .bind(userId, ...ids)
      .all<{ id: string; snapshot: string }>();
    for (const r of results) snapshots.set(r.id, JSON.parse(r.snapshot) as Scene);
  }
  for (let i = 0; i < sceneIds.length; i += 90) {
    const ids = sceneIds.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT t.scene_id, t.snapshot FROM takes t WHERE t.user_id=? AND t.scene_id IN (${ids.map(() => "?").join(",")})
         AND t.number=(SELECT MAX(number) FROM takes WHERE scene_id=t.scene_id)`,
      )
      .bind(userId, ...ids)
      .all<{ scene_id: string; snapshot: string }>();
    for (const r of results) latestBySc.set(r.scene_id, JSON.parse(r.snapshot) as Scene);
  }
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
  for (const l of links)
    if (!l.revoked_at && !l.decided && (!l.expires_at || Date.parse(l.expires_at) > now)) status(l.scene_id).state = "in_review";
  for (const p of pins) {
    const s = status(p.scene_id);
    s.openPins++;
    const take = linkTake.get(p.link_id);
    const [thread] = threadsFor([p], (take && snapshots.get(take)) || null, latestBySc.get(p.scene_id) ?? null);
    if (thread?.outOfDate) s.outOfDatePins++;
  }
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

const dashboard = new Hono<AppEnv>();
dashboard.get("/api/dashboard/scenes", async (c) => {
  const userId = c.get("userId");
  const { results } = await c.env.DB.prepare(
    "SELECT id,project_id,title,discipline,bounds,graph,stage,updated_at FROM scenes WHERE user_id=? ORDER BY updated_at DESC",
  )
    .bind(userId)
    .all<SummaryRow>();
  const [takes, reviews, formats, statuses] = await Promise.all([
    latestTakes(c.env.DB, userId),
    latestReviews(c.env.DB, userId),
    handoffFormats(c.env.DB, userId),
    reviewStatuses(c.env.DB, userId),
  ]);
  return c.json(
    results.map((row) =>
      toDashboardScene(row, {
        latestTake: takes?.get(row.id) ?? null,
        latestReview: reviews ? (reviews.get(row.id) ?? "none") : null,
        handoffFormats: formats?.get(row.id) ?? [],
        review: statuses ? (statuses.get(row.id) ?? noReview) : null,
      }),
    ),
  );
});
dashboard.get("/api/dashboard/needs-you", async (c) => {
  const userId = c.get("userId");
  const reviews = await pendingReviews(c.env.DB, userId);
  const comments = await openComments(c.env.DB, userId);
  const failed = await failedJobs(c.env.DB, userId);
  const decisions = decisionsWaiting(await latestDecisions(c.env.DB, userId));
  const items = [
    ...(await failedJobItems(c.env.DB, userId)),
    ...(reviews?.items ?? []),
    ...(comments?.items ?? []),
    ...(decisions?.items ?? []),
  ].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.id.localeCompare(b.id));
  const body: NeedsYou = {
    reviews: reviews?.counted ?? null,
    comments: comments?.counted ?? null,
    failedJobs: failed,
    decisions: decisions?.counted ?? null,
    items,
  };
  return c.json(body);
});
dashboard.get("/api/usage/scenes", async (c) => {
  const userId = c.get("userId");
  const available = await hasColumns(c.env.DB, "generation_jobs", "kind", "scene_id", "cost_credits");
  if (!available) {
    const { results } = await c.env.DB.prepare(
      "SELECT id,title FROM scenes WHERE user_id=? ORDER BY updated_at DESC",
    )
      .bind(userId)
      .all<{ id: string; title: string }>();
    const body: UsageResponse = {
      available: false,
      unit: null,
      rows: results.map((r) => ({ sceneId: r.id, title: r.title, credits: null, objects: 0, worlds: 0 })),
    };
    return c.json(body);
  }
  // Credits sum every recorded quote on the scene's rows; whether failed or
  // superseded jobs are charged is decided by #9's pricing, not here.
  const { results } = await c.env.DB.prepare(
    `SELECT s.id AS id, s.title AS title, SUM(j.cost_credits) AS credits, COUNT(j.cost_credits) AS priced,
       SUM(CASE WHEN j.kind='object' THEN 1 ELSE 0 END) AS objects,
       SUM(CASE WHEN j.kind='world' THEN 1 ELSE 0 END) AS worlds
     FROM scenes s LEFT JOIN generation_jobs j ON j.scene_id=s.id AND j.user_id=s.user_id
     WHERE s.user_id=? GROUP BY s.id ORDER BY s.updated_at DESC`,
  )
    .bind(userId)
    .all<{ id: string; title: string; credits: number | null; priced: number; objects: number | null; worlds: number | null }>();
  const body: UsageResponse = {
    available: true,
    unit: "credits",
    rows: results.map((r) => ({
      sceneId: r.id,
      title: r.title,
      credits: r.priced ? r.credits : null,
      objects: r.objects ?? 0,
      worlds: r.worlds ?? 0,
    })),
  };
  return c.json(body);
});
export default dashboard;
