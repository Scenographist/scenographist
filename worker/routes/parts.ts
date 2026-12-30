/**
 * Split into parts (#32). One run is one generation_jobs row of kind
 * "segmentation" inserted through insertJob, started by the queue and polled
 * by the GenerationJob object; the adapter's finish() writes the parts.
 * Retry is POST /api/jobs/:id/retry (dress), like every other job kind.
 *
 * The provider is Tripo (register row confirmed). Its provider price is sourced,
 * but no approved product-price row exists: the start route answers 503 and
 * writes nothing until the owner records that separate quote in pricing.ts.
 */
import { publishJob } from "../services/feed";
import { glbJson, glbParts } from "../../shared/glb-parts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { ApiError, capabilityRefused, notFound } from "../lib/errors";
import { now } from "../lib/ids";
import { paidAction } from "./dress";
import { ownedScene } from "../services/scene";
import { readScene } from "../services/takes";
import { insertJob } from "../services/jobs";
import { findAdapter } from "../services/adapters";
import { executionRefused, HOSTED_OFF } from "../services/executionPolicy";
import { CREDIT, priceTable } from "../services/pricing";
import { toJob, type JobRow } from "../db/rows";
import type { GenerationRequest, SegmentationMessage } from "../queue";
import { recentTripoSource, SEGMENTATION_PROVIDER_QUOTE } from "../services/tripo";
import { MAX_MODEL_BYTES } from "../queue";
import { CAD_KIND } from "../../shared/native-cad/saved";

export const SEGMENTATION_KIND = "segmentation";
export const SEGMENTATION_PROVIDER = "tripo" as const;
export const GRANULARITIES = ["simple", "balanced", "detailed"] as const;
/** Shown with every split: the parts are a visual reading of the mesh. */
export const SPLIT_NOTICE =
  "Parts are found by a segmentation model. Their boxes are visual only and their names are guesses: check them before building.";

/** Its geometry comes from its recipe, so the scene would refuse the parts. */
const CAD_SPLIT = "A CAD part is changed through its recipe, so it cannot be split";

const startSchema = z
  .object({ granularity: z.enum(GRANULARITIES).optional() })
  .merge(paidAction)
  .strict();

/** The approved product quote, separate from Tripo's published provider price. */
export function splitPrice() {
  const row = priceTable.find(
    (r) =>
      r.kind === SEGMENTATION_KIND &&
      r.provider === SEGMENTATION_PROVIDER &&
      r.quality === "draft",
  );
  return row
    ? {
        credits: row.credits,
        usd: Math.round(row.credits * CREDIT.usd * 100) / 100,
        minutes: row.minutes,
      }
    : null;
}

/** Why a split cannot start for this deployment, or null when it can. */
export function splitUnavailable(env: Env) {
  return splitRefusal(env)?.message ?? null;
}
/** The same, with the #132 reason code. */
function splitRefusal(env: Env): { message: string; reason: "setting_missing" | "price_missing" | "runtime_not_permitted" } | null {
  if (executionRefused(env, SEGMENTATION_PROVIDER)) return { message: HOSTED_OFF, reason: "runtime_not_permitted" };
  const adapter = findAdapter(SEGMENTATION_KIND, SEGMENTATION_PROVIDER);
  if (!adapter || !env[adapter.secret])
    return { message: "Split into parts is not configured (TRIPO_API_KEY is not set)", reason: "setting_missing" };
  if (!splitPrice())
    return { message: "Split into parts has no price recorded yet, so it cannot run", reason: "price_missing" };
  return null;
}

async function segmentationRows(
  env: Env,
  userId: string,
  sceneId: string,
  objectId: string,
) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND object_id = ? AND kind = ? AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 10",
  )
    .bind(userId, sceneId, objectId, SEGMENTATION_KIND)
    .all<JobRow>();
  return results;
}

export function createPartRoutes() {
  const routes = new Hono<AppEnv>();

  async function target(
    env: Env,
    userId: string,
    sceneId: string,
    objectId: string,
  ) {
    await ownedScene(env.DB, sceneId, userId);
    const scene = await readScene(env, userId, sceneId);
    const object = scene.objects.find((o) => o.id === objectId);
    if (!object) throw notFound("Object not found");
    return { scene, object };
  }

  /** Cost line before the run. */
  routes.get("/api/scenes/:id/objects/:objectId/split/estimate", async (c) => {
    const userId = c.get("userId");
    const { object } = await target(
      c.env,
      userId,
      c.req.param("id"),
      c.req.param("objectId"),
    );
    return c.json({
      provider: SEGMENTATION_PROVIDER,
      unavailable: object.kind === CAD_KIND ? CAD_SPLIT : splitUnavailable(c.env),
      price: splitPrice(),
      providerQuote: SEGMENTATION_PROVIDER_QUOTE,
      unit: CREDIT.name,
      hasModel: !!object.asset && object.kind !== "part",
      granularities: GRANULARITIES,
      notice: SPLIT_NOTICE,
    });
  });

  routes.post(
    "/api/scenes/:id/objects/:objectId/split",
    rateLimit("RL_GENERATION"),
    async (c) => {
      const input = await parseBody(
        await c.req.json().catch(() => ({})),
        startSchema,
      );
      const userId = c.get("userId"),
        sceneId = c.req.param("id"),
        objectId = c.req.param("objectId");
      const { object } = await target(c.env, userId, sceneId, objectId);
      if (object.kind === "part" || object.kind === "world")
        throw new ApiError(400, "Only a generated object can be split");
      if (object.kind === CAD_KIND) throw new ApiError(400, CAD_SPLIT);
      if (!object.asset || !/\.glb$/i.test(object.asset))
        throw new ApiError(
          409,
          "The object has no GLB model to split; dress it first",
        );
      const refusal = splitRefusal(c.env);
      if (refusal)
        throw capabilityRefused(
          refusal.message,
          `generation.${SEGMENTATION_KIND}.${SEGMENTATION_PROVIDER}`,
          refusal.reason,
        );
      // One split at a time per object: a second click returns the running job.
      const running = (
        await segmentationRows(c.env, userId, sceneId, objectId)
      ).find((r) => r.status === "queued" || r.status === "running");
      if (running)
        return c.json(
          { job: toJob(running), notice: SPLIT_NOTICE, existing: true },
          200,
        );
      const sourceTaskId = await recentTripoSource(c.env.DB, userId, object.asset);
      if (!sourceTaskId) {
        const head = await c.env.BUCKET.get(object.asset);
        if (!head)
          throw new ApiError(409, "The object's model file is missing");
        if (head.size > MAX_MODEL_BYTES)
          throw new ApiError(413, "Models larger than 50 MB cannot be split");
        try {
          const parts = glbParts(glbJson(new Uint8Array(await head.arrayBuffer())));
          if (!parts.length) throw new Error("GLB contains no mesh geometry");
        } catch {
          throw new ApiError(
            400,
            "The model must be a valid self-contained GLB before splitting",
          );
        }
      }
      const scene = await ownedScene(c.env.DB, sceneId, userId);
      const job = await insertJob(c.env, {
        userId,
        projectId: scene.project_id,
        sceneId,
        objectId,
        confirm: { prices: input.prices },
        ...(input.operationId ? { operation: `action:${input.operationId}` } : {}),
        request: {
          kind: "segmentation",
          provider: SEGMENTATION_PROVIDER,
          quality: "draft",
          userId,
          prompt: `Split ${object.name} into parts`,
          sceneId,
          objectId,
          request: {
            assetKey: object.asset,
            granularity: input.granularity ?? "balanced",
            sourceTaskId,
          },
          modelKey: sourceTaskId ? null : object.asset,
        } satisfies Omit<
          SegmentationMessage,
          "jobId"
        > as unknown as GenerationRequest,
      });
      return c.json({ job, notice: SPLIT_NOTICE }, 202);
    },
  );

  /** Recent split runs of one object, newest first (status, error, retry). */
  routes.get("/api/scenes/:id/objects/:objectId/split/jobs", async (c) => {
    const userId = c.get("userId");
    await ownedScene(c.env.DB, c.req.param("id"), userId);
    const rows = await segmentationRows(
      c.env,
      userId,
      c.req.param("id"),
      c.req.param("objectId"),
    );
    return c.json({ jobs: rows.map(toJob) });
  });

  /**
   * Stop waiting for a split. The row fails with "Cancelled" and its poller
   * stops, so the result is never written to the scene. A provider task that
   * already started keeps running at the provider and may still be charged.
   */
  routes.post(
    "/api/scenes/:id/objects/:objectId/split/:jobId/cancel",
    async (c) => {
      const userId = c.get("userId"),
        sceneId = c.req.param("id"),
        objectId = c.req.param("objectId"),
        jobId = c.req.param("jobId");
      await ownedScene(c.env.DB, sceneId, userId);
      const time = now();
      const result = await c.env.DB.prepare(
        "UPDATE generation_jobs SET status = 'failed', error = 'Cancelled', finished_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND scene_id = ? AND object_id = ? AND kind = ? AND status IN ('queued','running')",
      )
        .bind(time, time, jobId, userId, sceneId, objectId, SEGMENTATION_KIND)
        .run();
      if (!result.meta.changes)
        throw new ApiError(
          409,
          "Only a queued or running split can be cancelled",
        );
      await c.env.GENERATION_JOB.get(c.env.GENERATION_JOB.idFromName(jobId))
        .fetch("https://do/cancel", { method: "POST" })
        .catch((e) => console.error(`Cancel of ${jobId} not delivered:`, e));
      await publishJob(c.env, userId, jobId);
      return c.json({ cancelled: true });
    },
  );

  return routes;
}
