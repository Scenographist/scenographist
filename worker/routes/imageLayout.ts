/**
 * #22 Deliverable 1: image to editable blockout.
 *
 * The job row is inserted through insertJob from the #9 jobs service with kind
 * image_layout; the queue case and the host adapter interface are #9's. The
 * host adapter itself is Deliverable 2 (no GPU host is decided), so on a
 * deployment no image_layout adapter is registered and the start route answers
 * 503 "not configured" before any row is written. A finished job stores its
 * layout result as JSON in R2 and lists the key in output_keys.
 */
import { publishJob } from "../services/feed";
import { Hono } from "hono";
import { notifyJob } from "../services/notifications";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { calibratedFootprints, calibratedLayoutSchema } from "../../shared/calibrated-layout";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { usableProjectFile } from "../services/projectFiles";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { paidAction } from "./dress";
import { ownedScene, sceneRequest, writeScene } from "../services/scene";
import { rateLimit } from "../middleware/rateLimit";
import { ApiError, capabilityRefused } from "../lib/errors";
import { now } from "../lib/ids";
import {
  applyImageLayoutSchema,
  startImageLayoutSchema,
  IMAGE_LAYOUT_NOTICE,
  layoutKeysProblem,
} from "../../shared/image-layout";
import {
  applyLayoutOps,
  parseLayoutResult,
  proposeLayout,
  type LayoutJob,
} from "../services/imageLayout";
import { insertJob } from "../services/jobs";
import { adapterProblem, adaptersForKind } from "../services/adapters";
import { executionRefused, HOSTED_OFF } from "../services/executionPolicy";
import { priceTable } from "../services/pricing";
import { MAX_LAYOUT_IMAGE_BYTES } from "../services/sam3d";
import type { JobRow } from "../db/rows";
import type { GenerationRequest, ImageLayoutMessage } from "../queue";
import {
  blockoutSettings,
  type Scene,
  type SceneViolation,
} from "../../shared/scene";
import { userRoot, ownsKey } from "../lib/storage-keys";

export const IMAGE_LAYOUT_KIND = "image_layout";

/**
 * The layout host for this deployment: the first registered adapter whose
 * secret, endpoint and origin are all set (#31: SAM 3D on our GPU worker).
 */
export function layoutHost(env: Env) {
  return adaptersForKind(IMAGE_LAYOUT_KIND).find((a) => !adapterProblem(env, a)) ?? null;
}

/** The host's price row, or null: the cost line shows "unavailable" (#9). */
export function imageLayoutPrice(provider?: string | null) {
  const row = provider
    ? priceTable.find((r) => r.kind === IMAGE_LAYOUT_KIND && r.provider === provider && r.quality === "draft")
    : undefined;
  return row ? { credits: row.credits, minutes: row.minutes } : null;
}

/** A layout job read from generation_jobs and its stored JSON result. */
export async function loadLayoutJob(
  env: Env,
  userId: string,
  jobId: string,
): Promise<LayoutJob | null> {
  const row = await env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE id = ? AND user_id = ? AND kind = ?",
  )
    .bind(jobId, userId, IMAGE_LAYOUT_KIND)
    .first<JobRow>();
  if (!row || !row.scene_id) return null;
  const request = row.request_json
    ? (JSON.parse(row.request_json) as { request?: { scale?: number } })
    : {};
  let result: unknown = null;
  if (row.status === "succeeded") {
    const keys = JSON.parse(row.output_keys || "[]") as string[];
    const key = keys.find((k) => k.endsWith(".json"));
    const object = key ? await env.BUCKET.get(key) : null;
    result = object ? await object.json().catch(() => null) : null;
  }
  return {
    id: row.id,
    userId: row.user_id,
    sceneId: row.scene_id,
    status: row.status,
    error: row.error ?? row.status_reason ?? null,
    result,
    scale: request.request?.scale,
  };
}

/** A stored result that fails the schema fails the job. */
async function failLayoutJob(env: Env, userId: string, jobId: string, error: string) {
  await env.DB.prepare(
    "UPDATE generation_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND user_id = ?",
  )
    .bind(error, now(), jobId, userId)
    .run();
  await publishJob(env, userId, jobId);
  await notifyJob(env, jobId);
}

async function snapshot(env: Env, userId: string, id: string) {
  const res = await sceneRequest(env, userId, id, "/snapshot");
  if (!res.ok) throw new ApiError(404, "Scene not found");
  return (await res.json()) as Scene;
}

const calibratedApplySchema = applyImageLayoutSchema.extend({
  calibration: calibratedLayoutSchema,
  previewDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

async function calibratedPreview(env: Env, userId: string, scene: Scene, input: z.infer<typeof calibratedLayoutSchema>) {
  const source = await usableProjectFile(env, userId, scene.projectId, input.source.fileId);
  if (!source) throw new ApiError(404, "Project photo not found");
  if (!/^image\/(png|jpeg|webp)$/.test(source.httpMetadata?.contentType ?? "") || source.size > MAX_LAYOUT_IMAGE_BYTES)
    throw new ApiError(400, "Project photo must be a supported image within the layout size limit");
  const fit = calibratedFootprints(input);
  if (fit.state !== "estimated" || !fit.result) return { fit, revision: scene.revision, previewDigest: null, objects: [] };
  const previewDigest = await sha256Hex(canonicalJson({
    algorithm: fit.algorithm, sceneId: scene.id, revision: scene.revision, input, result: fit.result,
  }));
  return { fit, revision: scene.revision, previewDigest, objects: proposeLayout(scene, input.source.fileId, fit.result) };
}

export function createImageLayoutRoutes() {
  const routes = new Hono<AppEnv>();
  const calibrated = "/api/scenes/:id/calibrated-layout";
  routes.use(`${calibrated}/*`, bodyLimit({ maxSize: 64 * 1024, onError: () => { throw new ApiError(413, "Calibration payload too large"); } }));
  routes.post(`${calibrated}/preview`, async c => {
    const userId = c.get("userId");
    const scene = await snapshot(c.env, userId, c.req.param("id"));
    const body = await parseBody(await c.req.json().catch(() => null), calibratedLayoutSchema);
    c.header("Cache-Control", "private, no-store");
    return c.json(await calibratedPreview(c.env, userId, scene, body));
  });
  routes.post(`${calibrated}/apply`, async c => {
    const userId = c.get("userId");
    const scene = await snapshot(c.env, userId, c.req.param("id"));
    const body = await parseBody(await c.req.json().catch(() => null), calibratedApplySchema);
    if (body.baseRevision !== scene.revision) throw new ApiError(409, "Scene revision changed; preview again");
    if (blockoutSettings(scene).structureLocked)
      throw new ApiError(422, "Structure is locked: unlock it to apply a layout from an image");
    const preview = await calibratedPreview(c.env, userId, scene, body.calibration);
    if (preview.previewDigest !== body.previewDigest || preview.fit.state !== "estimated" || !preview.fit.result)
      throw new ApiError(409, "Calibration differs from the preview");
    const selected = new Set(body.objectIds);
    if (selected.size !== body.objectIds.length || body.objectIds.some(id =>
      !preview.objects.some(object => object.sourceId === id && object.state !== "refused")))
      throw new ApiError(400, "Select only valid objects from this preview");
    const ops = applyLayoutOps(body.calibration.source.fileId, preview.fit.result, body.objectIds).map(op => op.type !== "add" ? op : {
      ...op,
      object: {
        ...op.object,
        notes: `Estimated from calibrated footprint. Source SHA-256 ${body.calibration.source.fileId}. Preview SHA-256 ${preview.previewDigest}.`,
      },
    });
    return writeScene(c.env, userId, scene.id, { baseRevision: scene.revision, ops },
      `calibrated-layout:${preview.previewDigest}`, "model-proposed");
  });


  routes.post(
    "/api/scenes/:id/image-layouts",
    rateLimit("RL_GENERATION"),
    async (c) => {
      const input = await parseBody(
        await c.req.json().catch(() => null),
        startImageLayoutSchema.merge(paidAction),
      );
      const userId = c.get("userId"),
        sceneId = c.req.param("id");
      await ownedScene(c.env.DB, sceneId, userId);
      if (!ownsKey(userId, input.assetKey))
        throw new ApiError(400, "Image must be one of your uploads");
      const head = await c.env.BUCKET.head(input.assetKey);
      if (!head || !/^image\/(png|jpeg|webp)$/.test(head.httpMetadata?.contentType ?? ""))
        throw new ApiError(400, "Asset key must identify an uploaded PNG, JPEG or WebP image");
      const adapter = layoutHost(c.env);
      const hosts = adaptersForKind(IMAGE_LAYOUT_KIND);
      if (!adapter && hosts.length && hosts.every((h) => executionRefused(c.env, h.provider)))
        throw capabilityRefused(HOSTED_OFF, null, "runtime_not_permitted");
      if (!adapter)
        throw capabilityRefused(
          "Image layout is not configured: no image-to-layout host is set up for this workspace",
          null,
          "setting_missing",
        );
      if (adapter.provider === "sam3d" && head.size > MAX_LAYOUT_IMAGE_BYTES)
        throw new ApiError(413, "SAM 3D reference images can be at most 20 MB");
      if (adapter.provider === "sam3d" && !imageLayoutPrice(adapter.provider))
        throw capabilityRefused(
          "Image layout cost is unavailable until GPU measurements and pricing are approved",
          `generation.${IMAGE_LAYOUT_KIND}.${adapter.provider}`,
          "price_missing",
        );
      const scene = await ownedScene(c.env.DB, sceneId, userId);
      const job = await insertJob(c.env, {
        userId,
        projectId: scene.project_id,
        sceneId,
        confirm: { prices: input.prices },
        ...(input.operationId ? { operation: `action:${input.operationId}` } : {}),
        request: {
          kind: "image_layout",
          provider: adapter.provider,
          userId,
          prompt: "Image to blockout layout",
          sceneId,
          request: { assetKey: input.assetKey, scale: input.scale ?? 1 },
          referenceKey: input.assetKey,
          // A priced host records its cost on the row (#31).
          ...(imageLayoutPrice(adapter.provider) ? { quality: "draft" as const } : {}),
        } satisfies Omit<ImageLayoutMessage, "jobId"> as unknown as GenerationRequest,
      });
      return c.json(
        { jobId: job.id, costCredits: job.costCredits, notice: IMAGE_LAYOUT_NOTICE },
        202,
      );
    },
  );

  async function job(env: Env, userId: string, sceneId: string, jobId: string) {
    const found = await loadLayoutJob(env, userId, jobId);
    if (!found || found.userId !== userId || found.sceneId !== sceneId)
      throw new ApiError(404, "Layout job not found");
    return found;
  }

  /** Cost line before the run: configured state and the price row, if any. */
  routes.get("/api/scenes/:id/image-layouts/estimate", async (c) => {
    await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
    const host = layoutHost(c.env);
    return c.json({
      configured: !!host,
      provider: host?.provider ?? null,
      price: imageLayoutPrice(host?.provider),
      unit: "credits",
    });
  });

  routes.get("/api/scenes/:id/image-layouts/:jobId", async (c) => {
    const userId = c.get("userId"),
      sceneId = c.req.param("id"),
      jobId = c.req.param("jobId");
    const scene = await snapshot(c.env, userId, sceneId);
    const found = await job(c.env, userId, sceneId, jobId);
    if (found.status !== "succeeded")
      return c.json({ jobId, status: found.status, error: found.error, objects: [], notice: IMAGE_LAYOUT_NOTICE });
    const raw = parseLayoutResult(found.result);
    const keys = raw.ok ? layoutKeysProblem(raw.result, `${userRoot(userId)}layouts/${jobId}/`) : null;
    const parsed = keys ? { ok: false as const, error: keys } : raw;
    if (!parsed.ok) {
      await failLayoutJob(c.env, userId, jobId, parsed.error);
      return c.json({ jobId, status: "failed", error: parsed.error, objects: [], notice: IMAGE_LAYOUT_NOTICE });
    }
    return c.json({
      jobId,
      status: "succeeded",
      error: null,
      notice: IMAGE_LAYOUT_NOTICE,
      revision: scene.revision,
      objects: proposeLayout(scene, jobId, parsed.result, found.scale),
    });
  });

  /**
   * Stop a queued or running layout job (#31). The row fails with
   * "Cancelled", the poller stops and the host job is cancelled best effort;
   * a cancelled job is never proposed or applied.
   */
  routes.post("/api/scenes/:id/image-layouts/:jobId/cancel", async (c) => {
    const userId = c.get("userId"),
      sceneId = c.req.param("id"),
      jobId = c.req.param("jobId");
    await ownedScene(c.env.DB, sceneId, userId);
    const result = await c.env.DB.prepare(
      "UPDATE generation_jobs SET status = 'failed', error = 'Cancelled', finished_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND scene_id = ? AND kind = ? AND status IN ('queued','running')",
    )
      .bind(now(), now(), jobId, userId, sceneId, IMAGE_LAYOUT_KIND)
      .run();
    if (!result.meta.changes) throw new ApiError(409, "Only a queued or running layout job can be cancelled");
    await c.env.GENERATION_JOB.get(c.env.GENERATION_JOB.idFromName(jobId))
      .fetch("https://do/cancel", { method: "POST" })
      .catch((e) => console.error(`Cancel of ${jobId} not delivered:`, e));
    await publishJob(c.env, userId, jobId);
    return c.json({ cancelled: true });
  });

  routes.post("/api/scenes/:id/image-layouts/:jobId/apply", async (c) => {
    const body = await parseBody(
      await c.req.json().catch(() => null),
      applyImageLayoutSchema,
    );
    const userId = c.get("userId"),
      sceneId = c.req.param("id"),
      jobId = c.req.param("jobId");
    await ownedScene(c.env.DB, sceneId, userId);
    const found = await job(c.env, userId, sceneId, jobId);
    const parsed = found.status === "succeeded" ? parseLayoutResult(found.result) : null;
    if (!parsed?.ok) throw new ApiError(409, "Layout job has no valid result to apply");
    const keys = layoutKeysProblem(parsed.result, `${userRoot(userId)}layouts/${jobId}/`);
    if (keys) throw new ApiError(409, keys);
    // #7 lets a structure-locked scene accept new objects, but a layout from
    // an image proposes set structure (walls, platforms, furniture blocks), so
    // it is refused here with the #7 violation code and nothing is written.
    const current = await snapshot(c.env, userId, sceneId);
    if (blockoutSettings(current).structureLocked)
      throw new ApiError(422, "Structure is locked: unlock it to apply a layout from an image", [
        {
          code: "structure-locked",
          message: "Structure is locked: a layout from an image cannot be applied",
          objectIds: [],
        } satisfies SceneViolation,
      ]);
    let ops;
    try {
      ops = applyLayoutOps(jobId, parsed.result, body.objectIds, found.scale);
    } catch (e) {
      throw new ApiError(400, (e as Error).message);
    }
    // Geometry is rebuilt here from the stored result; the client sends only
    // ids. origin "model-proposed" makes the scene derive "visual only".
    return writeScene(
      c.env,
      userId,
      sceneId,
      { baseRevision: body.baseRevision, ops },
      `image-layout:${jobId}`,
      "model-proposed",
    );
  });

  return routes;
}

export default createImageLayoutRoutes();
