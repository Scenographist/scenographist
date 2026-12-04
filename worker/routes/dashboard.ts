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
  ReviewDecision,
  SceneStage,
  UsageResponse,
} from "../../shared/schema";
import type { Discipline, Scene } from "../../shared/scene";
import { hasColumns } from "../lib/schema-probe";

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
  extra: { latestTake: string | null; latestReview: ReviewDecision | null; handoffFormats: string[] },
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
/** Live review links (not revoked or expired) with no decision yet (#19). */
async function pendingReviews(db: D1Database, userId: string, now = Date.now()): Promise<NeedsYou["reviews"]> {
  if (
    !(await hasColumns(db, "review_links", "id", "user_id", "scene_id", "revoked_at", "expires_at")) ||
    !(await hasColumns(db, "review_decisions", "link_id"))
  )
    return null;
  const { results } = await db
    .prepare(
      `SELECT l.scene_id, s.title, l.expires_at FROM review_links l JOIN scenes s ON s.id=l.scene_id AND s.user_id=l.user_id
       WHERE l.user_id=? AND l.revoked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.link_id=l.id)`,
    )
    .bind(userId)
    .all<{ scene_id: string; title: string; expires_at: string | null }>();
  // expires_at is an ISO timestamp compared as a date, as #19's linkState does.
  return countByScene(results.filter((r) => !r.expires_at || Date.parse(r.expires_at) > now));
}
/** Unresolved top-level review comments on the user's scenes (#19). */
async function openComments(db: D1Database, userId: string): Promise<NeedsYou["comments"]> {
  if (!(await hasColumns(db, "review_comments", "scene_id", "resolved_at", "parent_id"))) return null;
  const { results } = await db
    .prepare(
      `SELECT c.scene_id, s.title FROM review_comments c JOIN scenes s ON s.id=c.scene_id
       WHERE s.user_id=? AND c.resolved_at IS NULL AND c.parent_id IS NULL`,
    )
    .bind(userId)
    .all<{ scene_id: string; title: string }>();
  return countByScene(results);
}

const dashboard = new Hono<AppEnv>();
dashboard.get("/api/dashboard/scenes", async (c) => {
  const userId = c.get("userId");
  const { results } = await c.env.DB.prepare(
    "SELECT id,project_id,title,discipline,bounds,graph,stage,updated_at FROM scenes WHERE user_id=? ORDER BY updated_at DESC",
  )
    .bind(userId)
    .all<SummaryRow>();
  const [takes, reviews, formats] = await Promise.all([
    latestTakes(c.env.DB, userId),
    latestReviews(c.env.DB, userId),
    handoffFormats(c.env.DB, userId),
  ]);
  return c.json(
    results.map((row) =>
      toDashboardScene(row, {
        latestTake: takes?.get(row.id) ?? null,
        latestReview: reviews ? (reviews.get(row.id) ?? "none") : null,
        handoffFormats: formats?.get(row.id) ?? [],
      }),
    ),
  );
});
dashboard.get("/api/dashboard/needs-you", async (c) => {
  const userId = c.get("userId");
  const body: NeedsYou = {
    reviews: await pendingReviews(c.env.DB, userId),
    comments: await openComments(c.env.DB, userId),
    failedJobs: await failedJobs(c.env.DB, userId),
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
