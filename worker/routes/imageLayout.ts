/**
 * #22 Deliverable 1: image to editable blockout.
 *
 * The job row, queue case and host adapter belong to #9 (dress) and to
 * Deliverable 2. Until they exist the routes run against an injectable
 * LayoutJobStore; the default store has no adapter registered, so the start
 * route answers 503 "not configured" and no job is ever created.
 */
import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { ownedScene, sceneRequest, writeScene } from "../services/scene";
import { rateLimit } from "../middleware/rateLimit";
import { ApiError } from "../lib/errors";
import {
  applyImageLayoutSchema,
  startImageLayoutSchema,
  IMAGE_LAYOUT_NOTICE,
} from "../../shared/image-layout";
import {
  applyLayoutOps,
  parseLayoutResult,
  proposeLayout,
  type LayoutJob,
} from "../services/imageLayout";
import type { Scene } from "../../shared/scene";

export interface LayoutJobStore {
  /** True only when a host adapter for kind image_layout is registered. */
  configured(env: Env): boolean;
  start(
    env: Env,
    input: { userId: string; sceneId: string; assetKey: string; scale?: number },
  ): Promise<{ jobId: string }>;
  get(env: Env, userId: string, jobId: string): Promise<LayoutJob | null>;
  /** Record that a stored result failed the schema. */
  fail?(env: Env, jobId: string, error: string): Promise<void>;
}

/** No adapter: Deliverable 2 is blocked on a GPU host decision. */
export const unconfiguredStore: LayoutJobStore = {
  configured: () => false,
  start: async () => {
    throw new ApiError(503, "Image layout is not configured");
  },
  get: async () => null,
};

async function snapshot(env: Env, userId: string, id: string) {
  const res = await sceneRequest(env, userId, id, "/snapshot");
  if (!res.ok) throw new ApiError(404, "Scene not found");
  return (await res.json()) as Scene;
}

export function createImageLayoutRoutes(store: LayoutJobStore = unconfiguredStore) {
  const routes = new Hono<AppEnv>();

  routes.post(
    "/api/scenes/:id/image-layouts",
    rateLimit("RL_GENERATION"),
    async (c) => {
      const input = await parseBody(
        await c.req.json().catch(() => null),
        startImageLayoutSchema,
      );
      const userId = c.get("userId"),
        sceneId = c.req.param("id");
      await ownedScene(c.env.DB, sceneId, userId);
      if (!input.assetKey.startsWith(`users/${userId}/`) || input.assetKey.includes(".."))
        throw new ApiError(400, "Image must be one of your uploads");
      const head = await c.env.BUCKET.head(input.assetKey);
      if (!head || !/^image\/(png|jpeg|webp)$/.test(head.httpMetadata?.contentType ?? ""))
        throw new ApiError(400, "Asset key must identify an uploaded PNG, JPEG or WebP image");
      if (!store.configured(c.env))
        throw new ApiError(
          503,
          "Image layout is not configured: no image-to-layout host is set up for this workspace",
        );
      const { jobId } = await store.start(c.env, { userId, sceneId, ...input });
      return c.json({ jobId, notice: IMAGE_LAYOUT_NOTICE }, 202);
    },
  );

  async function job(env: Env, userId: string, sceneId: string, jobId: string) {
    const found = await store.get(env, userId, jobId);
    if (!found || found.userId !== userId || found.sceneId !== sceneId)
      throw new ApiError(404, "Layout job not found");
    return found;
  }

  routes.get("/api/scenes/:id/image-layouts/:jobId", async (c) => {
    const userId = c.get("userId"),
      sceneId = c.req.param("id"),
      jobId = c.req.param("jobId");
    const scene = await snapshot(c.env, userId, sceneId);
    const found = await job(c.env, userId, sceneId, jobId);
    if (found.status !== "succeeded")
      return c.json({ jobId, status: found.status, error: found.error, objects: [], notice: IMAGE_LAYOUT_NOTICE });
    const parsed = parseLayoutResult(found.result);
    if (!parsed.ok) {
      await store.fail?.(c.env, jobId, parsed.error);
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
