// #14: the render queue as a job tree grouped by scene, scene-wide retry and
// a job detail for the side panel. Reads #9's generation_jobs columns; adds
// none and edits neither the queue consumer nor the GenerationJob object.
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import type { JobCharge, JobChild, JobDetail, JobSceneGroup, JobTree } from "../../shared/schema";
import type { Scene, SceneObject } from "../../shared/scene";
import { rateLimit } from "../middleware/rateLimit";
import { ownedScene } from "../services/scene";
import { liveJob } from "../db/deleted";
import { tableColumns } from "../lib/schema-probe";
import { ApiError, notFound } from "../lib/errors";
import { JOB_STATUSES } from "../../shared/dress";
import { cancelJob, DEFAULT_CANCEL_REASON, itemReason, type Confirm, type planRetries } from "../services/jobs";
import { shownPriceSchema } from "../services/job-credits";
import { requiresReconciliation } from "../lib/job-reconciliation";
import { userRoot } from "../lib/storage-keys";

/** #9's retryJob: new row from request_json, superseded_by on the old row, one queue message. */
export type RetryJob = (env: Env, userId: string, jobId: string, confirm?: Confirm) => Promise<{ id: string }>;
/** #9's estimate for re-running a stored job, in its credit unit; null when unpriced. */
export type EstimateRetry = (env: Env, row: JobRow) => Promise<number | null>;
export interface JobServices {
  retry?: RetryJob;
  /** Checks a whole run of retries before the first one. */
  plan?: typeof planRetries;
  estimate?: EstimateRetry;
}
export interface JobRow {
  id: string;
  user_id: string;
  mode: string | null;
  status: JobChild["status"];
  provider: string | null;
  provider_job_id: string | null;
  error: string | null;
  r2_key: string | null;
  created_at: string;
  updated_at: string;
  kind?: string | null;
  scene_id?: string | null;
  object_id?: string | null;
  quality?: string | null;
  cost_credits?: number | null;
  superseded_by?: string | null;
  progress?: number | null;
  started_at?: string | null;
  finished_at?: string | null;
  request_json?: string | null;
  output_keys?: string | null;
  triangle_count?: number | null;
  bbox_width?: number | null;
  bbox_depth?: number | null;
  bbox_height?: number | null;
  status_reason?: string | null;
  reserved_microcredits?: number | null;
  settled_microcredits?: number | null;
  settlement_event_id?: string | null;
}
export const CHARGE = "r.cap_microcredits AS reserved_microcredits, r.settled_microcredits, r.settlement_event_id";
export const RESERVATION = "LEFT JOIN workspace_credit_reservations r ON r.user_id = j.user_id AND r.job_id = j.id";
export function chargeOf(row: JobRow): JobCharge {
  if (row.reserved_microcredits == null) return { state: "none", credits: null, reason: null };
  if (row.settlement_event_id == null) {
    const over = row.status !== "queued" && row.status !== "running";
    return { state: "reserved", credits: row.reserved_microcredits / 1_000_000,
      reason: over ? "The provider's records decide this charge. Nothing more is charged meanwhile." : null };
  }
  const credits = (row.settled_microcredits ?? 0) / 1_000_000;
  if (credits > 0) return { state: "settled", credits, reason: null };
  return { state: "released", credits: 0,
    reason: row.status === "cancelled" ? "Stopped before it was made. Not charged." : "There was no usable result. Not charged." };
}
/** A scene's objects by id. */
type SceneObjects = Map<string, Pick<SceneObject, "name" | "asset">>;
/** #159: statuses that stop a job with a reason. */
const STOPPED = new Set<string>(["blocked", "interrupted", "cancelled"]);
/** Retried by the queue: failed, and interrupted (#159); never blocked or cancelled. */
const RETRYABLE = new Set<string>(["failed", "interrupted"]);
const cancelSchema = z.object({ reason: z.string().trim().min(1).max(200).optional() }).strict();
/** The jobs a person confirmed, each with the price shown. Without `jobs`, every failed job of the scene. */
const confirmedJobs = z.array(z.object({ id: z.string().min(1).max(100), price: shownPriceSchema.nullable() }).strict()).min(1).max(5000).optional();
const retrySchema = z
  .object({
    jobs: confirmedJobs,
    /** The rest of a run over several scenes: checked with these, and sent in requests of their own. */
    later: confirmedJobs,
  })
  .strict();
const filterSchema = z
  .object({
    scene: z.string().max(100).optional(),
    status: z.enum(JOB_STATUSES).optional(),
    provider: z.string().max(100).optional(),
    kind: z.string().max(100).optional(),
    cursor: z.string().regex(/^\d+$/).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();
const time = (v: string | null | undefined) => (v ? Date.parse(v) : NaN);
export function duration(row: Pick<JobRow, "status" | "started_at" | "finished_at">, now = Date.now()) {
  const start = time(row.started_at);
  if (Number.isNaN(start)) return null;
  if (row.status === "running") return now - start;
  const end = time(row.finished_at);
  return Number.isNaN(end) ? null : end - start;
}
function childProgress(j: JobChild) {
  if (j.status !== "queued" && j.status !== "running") return 1;
  if (j.status === "running") {
    // #9 may store progress as 0–1 or as a percentage.
    const p = j.progress ?? 0;
    return Math.min(1, Math.max(0, p > 1 ? p / 100 : p));
  }
  return 0;
}
/** Objects, not jobs: a superseded retry does not change the total. */
export function summarise(rows: JobRow[], children: JobChild[], now = Date.now()): JobSceneGroup["summary"] {
  const objects = rows.filter((r) => (r.kind ?? "object") === "object" && r.object_id);
  const total = new Set(objects.map((r) => r.object_id)).size;
  const done = new Set(objects.filter((r) => r.status === "succeeded").map((r) => r.object_id)).size;
  const priced = rows.filter((r) => r.cost_credits !== null && r.cost_credits !== undefined);
  const starts = rows.map((r) => time(r.started_at ?? r.created_at)).filter((v) => !Number.isNaN(v));
  const ends = rows.map((r) => (r.status === "queued" || r.status === "running" ? now : time(r.finished_at ?? r.updated_at))).filter((v) => !Number.isNaN(v));
  const live = children.filter((c) => !c.superseded);
  return {
    objectsDone: done,
    objectsTotal: total,
    credits: priced.length ? priced.reduce((s, r) => s + (r.cost_credits ?? 0), 0) : null,
    elapsedMs: starts.length && ends.length ? Math.max(0, Math.max(...ends) - Math.min(...starts)) : 0,
    progress: live.length ? live.reduce((s, c) => s + childProgress(c), 0) / live.length : 0,
  };
}

export function createJobRoutes(services: JobServices = {}) {
  const jobs = new Hono<AppEnv>();
  async function columns(env: Env) {
    const c = await tableColumns(env.DB, "generation_jobs");
    return { has: (name: string) => c.has(name), grouped: c.has("scene_id") && c.has("kind") };
  }
  async function toChild(env: Env, row: JobRow, objects: SceneObjects): Promise<JobChild> {
    const object = row.object_id ? objects.get(row.object_id) : undefined;
    return {
      id: row.id,
      kind: row.kind ?? (row.mode === "CAD" ? "cad" : "object"),
      objectId: row.object_id ?? null,
      objectName: object?.name ?? null,
      provider: row.provider,
      quality: row.quality ?? null,
      status: row.status,
      progress: row.progress ?? null,
      durationMs: duration(row),
      cost: row.cost_credits ?? null,
      charge: chargeOf(row),
      retryCost: RETRYABLE.has(row.status) && row.kind !== "image" && !requiresReconciliation(row) && services.estimate ? await services.estimate(env, row) : null,
      superseded: !!row.superseded_by,
      supersededBy: row.superseded_by ?? null,
      error: row.error,
      createdAt: row.created_at,
      triangleCount: row.triangle_count ?? null,
      ...(STOPPED.has(row.status) ? { reason: row.status_reason ?? null } : {}),
      ...(requiresReconciliation(row) ? { reconciliationRequired: true as const } : {}),
      ...(object && row.kind === "object" && row.status === "succeeded" && row.r2_key && !row.superseded_by && object.asset !== row.r2_key ? { comparable: true as const } : {}),
    };
  }
  async function groups(env: Env, userId: string, filters: z.infer<typeof filterSchema>): Promise<JobTree> {
    const cols = await columns(env);
    if (!cols.grouped) return { available: false, scenes: [], nextCursor: null, active: false };
    const where = ["j.user_id = ?", liveJob("j")],
      args: unknown[] = [userId];
    if (filters.scene) (where.push("j.scene_id = ?"), args.push(filters.scene));
    if (filters.status) (where.push("j.status = ?"), args.push(filters.status));
    if (filters.provider) (where.push("j.provider = ?"), args.push(filters.provider));
    if (filters.kind) (where.push("j.kind = ?"), args.push(filters.kind));
    const { results } = await env.DB.prepare(
      `SELECT j.*, ${CHARGE} FROM generation_jobs j ${RESERVATION} WHERE ${where.join(" AND ")} ORDER BY j.created_at DESC LIMIT 5000`,
    )
      .bind(...args)
      .all<JobRow>();
    const byScene = new Map<string | null, JobRow[]>();
    for (const row of results) {
      const key = row.scene_id ?? null;
      byScene.set(key, [...(byScene.get(key) ?? []), row]);
    }
    const ids = Array.from(byScene.keys()).filter((k): k is string => !!k);
    const scenes = new Map<string, { title: string; objects: SceneObjects }>();
    if (ids.length) {
      const { results: rows } = await env.DB.prepare(
        `SELECT id,title,graph FROM scenes WHERE user_id=? AND id IN (${ids.map(() => "?").join(",")})`,
      )
        .bind(userId, ...ids)
        .all<{ id: string; title: string; graph: string }>();
      for (const r of rows) {
        const graph = JSON.parse(r.graph) as Pick<Scene, "objects">;
        scenes.set(r.id, { title: r.title, objects: new Map(graph.objects.map((o) => [o.id, o])) });
      }
    }
    // Groups in order of their latest job; jobs without a scene come last.
    const ordered = Array.from(byScene.entries()).sort(([a, ra], [b, rb]) =>
      a === null ? 1 : b === null ? -1 : rb[0].created_at.localeCompare(ra[0].created_at),
    );
    const offset = Number(filters.cursor ?? 0),
      limit = filters.limit ?? 20;
    const page = ordered.slice(offset, offset + limit);
    const out: JobSceneGroup[] = [];
    for (const [sceneId, rows] of page) {
      const info = sceneId ? scenes.get(sceneId) : undefined;
      const children = await Promise.all(rows.map((r) => toChild(env, r, info?.objects ?? new Map())));
      out.push({
        sceneId,
        title: info?.title ?? (sceneId ? "Deleted scene" : "No scene"),
        summary: summarise(rows, children),
        jobs: children,
      });
    }
    return {
      available: true,
      scenes: out,
      nextCursor: offset + limit < ordered.length ? String(offset + limit) : null,
      active: results.some((r) => r.status === "queued" || r.status === "running"),
    };
  }
  const parseFilters = (url: string) => {
    const params = Object.fromEntries(new URL(url).searchParams);
    const parsed = filterSchema.safeParse(params);
    if (!parsed.success) throw new ApiError(400, "Invalid filters", parsed.error.flatten());
    return parsed.data;
  };
  jobs.get("/api/jobs/tree", async (c) => c.json(await groups(c.env, c.get("userId"), parseFilters(c.req.url))));
  jobs.get("/api/scenes/:sceneId/jobs", async (c) => {
    await ownedScene(c.env.DB, c.req.param("sceneId"), c.get("userId"));
    const filters = { ...parseFilters(c.req.url), scene: c.req.param("sceneId"), cursor: undefined };
    const tree = await groups(c.env, c.get("userId"), filters);
    return c.json(tree.scenes[0] ?? null);
  });
  jobs.post("/api/scenes/:sceneId/jobs/retry-failed", rateLimit("RL_GENERATION"), async (c) => {
    const userId = c.get("userId"),
      sceneId = c.req.param("sceneId");
    await ownedScene(c.env.DB, sceneId, userId);
    const run = retrySchema.safeParse((await c.req.json().catch(() => ({}))) ?? {});
    if (!run.success) throw new ApiError(400, "Invalid retry request", run.error.flatten());
    if (!services.retry || !(await columns(c.env)).grouped)
      throw new ApiError(503, "Retry is unavailable until per-object jobs (#9) are deployed");
    const { results } = await c.env.DB.prepare(
      "SELECT id FROM generation_jobs WHERE user_id=? AND scene_id=? AND status IN ('failed','interrupted') AND superseded_by IS NULL ORDER BY created_at",
    )
      .bind(userId, sceneId)
      .all<{ id: string }>();
    const failed = results.map((r) => r.id),
      asked = run.data.jobs?.map((j) => j.id),
      ids = asked ? failed.filter((id) => asked.includes(id)) : failed;
    // A job #9 refuses (no stored request, already retried, still running, a
    // file that may no longer be used) is reported and skipped, so one old job does not stop the rest.
    const plan = services.plan ? await services.plan(c.env, userId, ids, run.data) : { ready: ids.map((id) => ({ id, price: null })), skipped: [] };
    const retried: string[] = [],
      created: string[] = [],
      skipped = [...(asked ?? []).filter((id) => !ids.includes(id)).map((id) => ({ id, reason: "This job was already retried, or no longer needs it." })), ...plan.skipped];
    let stopped: unknown;
    for (const { id, price } of plan.ready) {
      if (stopped) {
        skipped.push({ id, reason: "The run stopped before this one." });
        continue;
      }
      try {
        created.push((await services.retry(c.env, userId, id, price ? { prices: [price] } : undefined)).id);
        retried.push(id);
      } catch (e) {
        // One whose generator is paused is skipped too; another generator may be running.
        if (!(e instanceof ApiError && (e.status === 409 || e.status === 422 || (e.details as { reason?: string } | undefined)?.reason === "paused"))) {
          // Nothing has started yet, so the refusal alone is the whole answer.
          if (!created.length) throw e;
          stopped = e;
        }
        skipped.push({ id, reason: itemReason(e) });
      }
    }
    return c.json({ retried, jobs: created, skipped });
  });
  /**
   * #159: owner-only, idempotent cancel of a queued or running generation
   * job. Another user's job is 404; a finished job is 409; a second cancel
   * answers with the same cancelled state.
   */
  jobs.post("/api/jobs/:id/cancel", rateLimit("RL_GENERATION"), async (c) => {
    let body: unknown = {};
    const text = await c.req.text();
    if (text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError(400, "Invalid JSON");
      }
    }
    const parsed = cancelSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(400, "Invalid cancel request", parsed.error.flatten());
    return c.json(await cancelJob(c.env, c.get("userId"), c.req.param("id"), parsed.data.reason ?? DEFAULT_CANCEL_REASON));
  });
  jobs.get("/api/generate/jobs/:id/detail", async (c) => {
    const row = await c.env.DB.prepare(`SELECT j.*, ${CHARGE} FROM generation_jobs j ${RESERVATION} WHERE j.id=? AND j.user_id=?`)
      .bind(c.req.param("id"), c.get("userId"))
      .first<JobRow>();
    if (!row) throw notFound("Job not found");
    let provenance: "exact" | "visual only" = "visual only";
    if (row.scene_id && row.object_id) {
      const scene = await c.env.DB.prepare("SELECT graph FROM scenes WHERE id=? AND user_id=?")
        .bind(row.scene_id, row.user_id)
        .first<{ graph: string }>();
      const object = scene ? (JSON.parse(scene.graph) as Scene).objects.find((o) => o.id === row.object_id) : undefined;
      // A model file from a generative provider is visual only whatever the box says.
      if (object && object.asset && object.provenance === "exact") provenance = "exact";
    }
    let keys: string[] = [];
    try {
      keys = row.output_keys ? (JSON.parse(row.output_keys) as string[]) : [];
    } catch {
      keys = [];
    }
    if (!keys.length && row.r2_key) keys = [row.r2_key];
    let request: unknown = null;
    try {
      request = row.request_json ? JSON.parse(row.request_json) : null;
    } catch {
      request = row.request_json;
    }
    const body: JobDetail = {
      id: row.id,
      charge: chargeOf(row),
      ...(requiresReconciliation(row) ? { reconciliationRequired: true as const } : {}),
      request,
      timeline: [
        { label: "Created", at: row.created_at },
        { label: "Started", at: row.started_at ?? null, detail: row.provider_job_id ? `Provider job ${row.provider_job_id}` : null },
        STOPPED.has(row.status)
          ? { label: row.status[0].toUpperCase() + row.status.slice(1), at: row.finished_at ?? row.updated_at, detail: row.status_reason ?? null }
          : { label: row.status === "failed" ? "Failed" : row.status === "succeeded" ? "Finished" : "Status", at: row.finished_at ?? (row.status === "succeeded" || row.status === "failed" ? row.updated_at : null), detail: row.status === "failed" ? row.error : row.status },
      ].sort((a, b) => (a.at ?? "9999").localeCompare(b.at ?? "9999")),
      outputs: keys
        .filter((k) => k.startsWith(userRoot(row.user_id)))
        .map((key) => ({ key, url: `/api/assets/${key}`, provenance })),
      triangles: row.triangle_count ?? null,
      boundingBox:
        row.bbox_width != null && row.bbox_depth != null && row.bbox_height != null
          ? { width: row.bbox_width, depth: row.bbox_depth, height: row.bbox_height }
          : null,
    };
    return c.json(body);
  });
  return jobs;
}
