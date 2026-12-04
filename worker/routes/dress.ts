/**
 * Dress mode routes (#9). Every run creates one job row and one queue message
 * per object; no route creates a job for the whole scene. Choose is a scene
 * operation that sets the asset and status only, never position, rotation or
 * size; provenance "visual only" is derived on the server.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { ApiError, badRequest } from "../lib/errors";
import { id } from "../lib/ids";
import { toJob, toScene, type JobRow } from "../db/rows";
import { ownedScene, writeScene } from "../services/scene";
import { buildObjectPrompt } from "../services/generation";
import {
  getJob,
  insertJob,
  objectJobs,
  quoteJob,
  regenerateObject,
  retryJob,
  MAX_CANDIDATES,
} from "../services/jobs";
import { estimate, CREDIT } from "../services/pricing";
import { providers, type ProviderId } from "../services/providers";
import { findAdapter } from "../services/adapters";
import { dressSettings, qualitySchema, UNDRESSED_KINDS, type Quality } from "../../shared/dress";
import type { Scene, SceneObject } from "../../shared/scene";

const providerSchema = z.enum(Object.keys(providers) as [ProviderId, ...ProviderId[]]);
/** One mapping from quality to provider; a per-object override wins. */
export const QUALITY_PROVIDER: Record<Quality, ProviderId> = { draft: "meshy", final: "meshy" };

const objectRequest = z
  .object({
    objectId: z.string().min(1).max(100),
    quality: qualitySchema,
    provider: providerSchema.optional(),
    prompt: z.string().min(1).max(2000).optional(),
    referenceKey: z.string().max(1024).nullable().optional(),
  })
  .strict();
const dressAllSchema = z
  .object({ objects: z.array(objectRequest).min(1).max(500) })
  .strict();
const estimateSchema = z
  .object({
    objects: z
      .array(
        z
          .object({
            objectId: z.string().min(1).max(100),
            quality: qualitySchema,
            provider: providerSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict();
const measureSchema = z
  .object({
    triangleCount: z.number().int().min(1).max(100_000_000),
    bbox: z
      .object({
        width: z.number().finite().positive().max(1e6),
        depth: z.number().finite().positive().max(1e6),
        height: z.number().finite().positive().max(1e6),
      })
      .strict(),
  })
  .strict();

async function loadScene(env: Env, sceneId: string, userId: string) {
  return toScene(await ownedScene(env.DB, sceneId, userId));
}
function sceneObject(scene: Scene, objectId: string) {
  const object = scene.objects.find((o) => o.id === objectId);
  if (!object) throw badRequest(`Object not found: ${objectId}`);
  if (UNDRESSED_KINDS.has(object.kind))
    throw badRequest(`${object.name} is a ${object.kind} and is not dressed`);
  return object;
}
const providerFor = (quality: Quality, override?: ProviderId) =>
  override ?? QUALITY_PROVIDER[quality];

function objectJob(
  userId: string,
  scene: Scene,
  object: SceneObject,
  input: z.infer<typeof objectRequest>,
  batchId: string | null,
) {
  const provider = providerFor(input.quality, input.provider);
  if (input.referenceKey && (!input.referenceKey.startsWith(`users/${userId}/`) || input.referenceKey.includes("..")))
    throw badRequest("Reference image must belong to you");
  const prompt = input.prompt ?? buildObjectPrompt(object, dressSettings(scene).style);
  return {
    userId,
    projectId: scene.projectId,
    sceneId: scene.id,
    objectId: object.id,
    batchId,
    prompt,
    request: {
      kind: "object" as const,
      userId,
      provider,
      quality: input.quality,
      sceneId: scene.id,
      objectId: object.id,
      prompt: prompt.slice(0, 600),
      referenceKey: input.referenceKey ?? null,
    },
  };
}

async function nextCandidate(env: Env, userId: string, sceneId: string, objectId: string) {
  const row = await env.DB.prepare(
    "SELECT MAX(candidate_index) AS n FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND object_id = ?",
  )
    .bind(userId, sceneId, objectId)
    .first<{ n: number | null }>();
  return (row?.n ?? -1) + 1;
}

const dress = new Hono<AppEnv>();
for (const path of [
  "/api/scenes/:id/dress",
  "/api/scenes/:id/dress-all",
  "/api/jobs/:id/retry",
  "/api/jobs/:id/regenerate",
])
  dress.use(path, rateLimit("RL_GENERATION"));

/** Providers, the quality mapping and prices, for the inspector. */
dress.get("/api/dress/options", (c) =>
  c.json({
    qualityProvider: QUALITY_PROVIDER,
    unit: CREDIT.name,
    usdPerCredit: CREDIT.usd,
    providers: (Object.keys(providers) as ProviderId[])
      .filter((p) => findAdapter("object", p))
      .map((p) => {
        let available = true,
          reason: string | null = null;
        try {
          quoteJob(c.env, { kind: "object", provider: p, quality: "draft" } as never);
        } catch (e) {
          available = false;
          reason = e instanceof ApiError ? e.message : "Unavailable";
        }
        return { id: p, available, reason, termsStatus: providers[p].termsStatus };
      }),
  }),
);

dress.post("/api/scenes/:id/estimate", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), estimateSchema);
  const scene = await loadScene(c.env, c.req.param("id"), c.get("userId"));
  return c.json(
    estimate(
      body.objects.map((o) => {
        sceneObject(scene, o.objectId);
        return {
          objectId: o.objectId,
          kind: "object",
          provider: providerFor(o.quality, o.provider),
          quality: o.quality,
        };
      }),
    ),
  );
});

dress.post("/api/scenes/:id/dress", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), objectRequest);
  const userId = c.get("userId");
  const scene = await loadScene(c.env, c.req.param("id"), userId);
  const object = sceneObject(scene, body.objectId);
  const job = await insertJob(c.env, {
    ...objectJob(userId, scene, object, body, null),
    candidateIndex: await nextCandidate(c.env, userId, scene.id, object.id),
  });
  return c.json(job, 202);
});

dress.post("/api/scenes/:id/dress-all", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), dressAllSchema);
  const userId = c.get("userId");
  const scene = await loadScene(c.env, c.req.param("id"), userId);
  const ids = body.objects.map((o) => o.objectId);
  if (new Set(ids).size !== ids.length) throw badRequest("Each object may appear once");
  const planned = body.objects.map((input) =>
    objectJob(userId, scene, sceneObject(scene, input.objectId), input, null),
  );
  // Refuse the whole run before any row when a provider is not configured.
  for (const p of planned) quoteJob(c.env, p.request);
  const batchId = id("batch");
  const jobs = [];
  for (const p of planned)
    jobs.push(
      await insertJob(c.env, {
        ...p,
        batchId,
        candidateIndex: await nextCandidate(c.env, userId, scene.id, p.objectId),
      }),
    );
  return c.json(
    { batchId, jobs, totalCredits: jobs.reduce((s, j) => s + (j.costCredits ?? 0), 0) },
    202,
  );
});

/** Every job for a scene: progress rings, outliner dots and the budget bar. */
dress.get("/api/scenes/:id/jobs", async (c) => {
  const userId = c.get("userId");
  await ownedScene(c.env.DB, c.req.param("id"), userId);
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE user_id = ? AND scene_id = ? ORDER BY created_at DESC LIMIT 1000",
  )
    .bind(userId, c.req.param("id"))
    .all<JobRow>();
  const jobs = results.map(toJob);
  return c.json({
    jobs,
    creditsSpent: jobs
      .filter((j) => j.status !== "failed")
      .reduce((s, j) => s + (j.costCredits ?? 0), 0),
  });
});

dress.get("/api/scenes/:id/objects/:objectId/candidates", async (c) => {
  const userId = c.get("userId");
  await ownedScene(c.env.DB, c.req.param("id"), userId);
  const jobs = await objectJobs(c.env, userId, c.req.param("id"), c.req.param("objectId"));
  return c.json(jobs.filter((j) => j.kind === "object").slice(0, MAX_CANDIDATES));
});

/** Set the object's asset and status from a finished candidate. */
dress.post("/api/jobs/:id/choose", async (c) => {
  const userId = c.get("userId");
  const job = await getJob(c.env, userId, c.req.param("id"));
  if (job.kind !== "object" || !job.sceneId || !job.objectId)
    throw badRequest("Job is not an object candidate");
  if (job.status !== "succeeded" || !job.assetKey) throw new ApiError(409, "Job has no result yet");
  const scene = await loadScene(c.env, job.sceneId, userId);
  if (!scene.objects.some((o) => o.id === job.objectId))
    throw new ApiError(409, "Object no longer exists in the scene");
  const response = await writeScene(
    c.env,
    userId,
    scene.id,
    {
      baseRevision: scene.revision,
      ops: [
        { type: "set asset", id: job.objectId, asset: job.assetKey },
        { type: "set status", id: job.objectId, status: job.quality ?? "draft" },
      ],
    },
    "dress",
    "generated asset",
  );
  return response;
});

dress.post("/api/jobs/:id/retry", async (c) =>
  c.json(await retryJob(c.env, c.get("userId"), c.req.param("id")), 202),
);

dress.post("/api/jobs/:id/regenerate", async (c) => {
  const userId = c.get("userId");
  const job = await getJob(c.env, userId, c.req.param("id"));
  if (!job.sceneId || !job.objectId) throw badRequest("Job is not an object candidate");
  await ownedScene(c.env.DB, job.sceneId, userId);
  return c.json(await regenerateObject(c.env, userId, job.sceneId, job.objectId), 202);
});

/** The client measures the loaded mesh and records it; the Worker measures nothing. */
dress.post("/api/jobs/:id/measure", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), measureSchema);
  const userId = c.get("userId");
  const job = await getJob(c.env, userId, c.req.param("id"));
  if (job.status !== "succeeded") throw new ApiError(409, "Job has no result to measure");
  await c.env.DB.prepare(
    "UPDATE generation_jobs SET triangle_count = ?, bbox_width = ?, bbox_depth = ?, bbox_height = ?, updated_at = ? WHERE id = ? AND user_id = ?",
  )
    .bind(
      body.triangleCount,
      body.bbox.width,
      body.bbox.depth,
      body.bbox.height,
      new Date().toISOString(),
      job.id,
      userId,
    )
    .run();
  return c.json(await getJob(c.env, userId, job.id));
});

export default dress;
