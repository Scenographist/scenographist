/**
 * Dress mode routes (#9). Every run creates one job row and one queue message
 * per object; no route creates a job for the whole scene. Choose is a scene
 * operation that sets the asset and status only, never position, rotation or
 * size; provenance "visual only" is derived on the server.
 */
import { assertGeneration } from "../services/switches";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { ApiError, badRequest } from "../lib/errors";
import { id } from "../lib/ids";
import { toJob, toScene, type JobRow } from "../db/rows";
import { ownedScene, writeScene } from "../services/scene";
import {
  dressableObject,
  dressObject,
  dressOperation,
  earlierDress,
  nextCandidate,
  objectJob,
  providerFor,
  QUALITY_PROVIDER,
} from "../services/dress";
import {
  getJob,
  insertJob,
  objectJobs,
  quoteJob,
  regenerateObject,
  retryJob,
  startRun,
  MAX_CANDIDATES,
} from "../services/jobs";
import { estimate, CREDIT } from "../services/pricing";
import { requireJobs } from "../services/entitlements";
import { filesNamed, requireUsableFiles } from "../services/file-scan";
import { requireBalance, requireShownPrices, shownPriceSchema } from "../services/job-credits";
import { confirmationSchema } from "../services/generation-authorization";
import { providers, type ProviderId } from "../services/providers";
import { findAdapter } from "../services/adapters";
import { qualitySchema } from "../../shared/dress";

const providerSchema = z.enum(Object.keys(providers) as [ProviderId, ...ProviderId[]]);
export { QUALITY_PROVIDER };

const objectRequest = z
  .object({
    objectId: z.string().min(1).max(100),
    quality: qualitySchema,
    provider: providerSchema.optional(),
    prompt: z.string().min(1).max(2000).optional(),
    referenceKey: z.string().max(1024).nullable().optional(),
  })
  .strict();
/** The prices the person saw, one per paid item in the request's order, and one id per action, repeated on a retry. */
export const paidAction = z
  .object({
    prices: z.array(shownPriceSchema).max(500).optional(),
    operationId: confirmationSchema.shape.operationId.optional(),
  })
  .strict();
const dressAllSchema = z
  .object({ objects: z.array(objectRequest).min(1).max(500), prices: paidAction.shape.prices })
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
            reference: z.boolean().optional(),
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
const sceneObject = dressableObject;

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
  const userId = c.get("userId");
  const scene = await loadScene(c.env, c.req.param("id"), userId);
  const find = await earlierDress(c.env, userId, scene.id);
  const equal = body.objects.map((o) => !!find(objectJob(userId, scene, sceneObject(scene, o.objectId), o, null).request));
  const quote = estimate(
    body.objects.map((o) => ({
      objectId: o.objectId,
      kind: "object",
      provider: providerFor(o.quality, o.provider),
      quality: o.quality,
      reference: o.reference,
    })),
  );
  return c.json({ ...quote, objects: quote.objects.map((o, i) => (equal[i] ? { ...o, already: true } : o)) });
});

dress.post("/api/scenes/:id/dress", async (c) => {
  const { prices, operationId, ...body } = await parseBody(await c.req.json().catch(() => null), objectRequest.merge(paidAction));
  const userId = c.get("userId");
  const scene = await loadScene(c.env, c.req.param("id"), userId);
  const object = sceneObject(scene, body.objectId);
  // Sent again while it is still being made: show that job.
  const earlier = (await earlierDress(c.env, userId, scene.id))(objectJob(userId, scene, object, body, null).request);
  if (earlier?.status === "queued" || earlier?.status === "running") return c.json(toJob(earlier), 202);
  const job = await dressObject(c.env, userId, scene, object, body, {
    confirm: { prices },
    ...(operationId ? { operation: `action:${operationId}` } : {}),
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
  const run = [];
  for (const p of planned) {
    const { kind, provider, reference, cost } = quoteJob(c.env, p.request);
    run.push({
      ...p,
      quote: { kind, provider, quality: p.request.quality, reference },
      price: { credits: cost!, provider },
      candidateIndex: await nextCandidate(c.env, userId, scene.id, p.objectId),
    });
  }
  // Refuse the whole run before any row: another price than the one shown, a plan without room for all of it, a withdrawn file, or a balance or limit that cannot cover it.
  requireShownPrices(run.map((p) => p.price), body.prices);
  const find = await earlierDress(c.env, userId, scene.id);
  const already = run.flatMap((p) => find(p.request) ?? []);
  const fresh = run.filter((p) => !find(p.request));
  if (fresh.length) await assertGeneration(c.env, userId, ...fresh.map((p) => p.quote.provider));
  await requireJobs(c.env, userId, fresh.map((p) => p.quote));
  for (const p of fresh) await requireUsableFiles(c.env, userId, filesNamed(p.request), sceneObject(scene, p.objectId));
  await requireBalance(c.env, userId, fresh.map((p) => p.quote));
  const batchId = id("batch");
  const result = await startRun(fresh, ({ quote: _quote, price, ...p }) =>
    insertJob(c.env, { ...p, batchId, operation: dressOperation(p), confirm: { prices: [price] } }));
  if (result.error && result.nothing && !already.length) throw result.error;
  const jobs = result.started.map((s) => s.job);
  const name = (objectId: string | null) => scene.objects.find((o) => o.id === objectId)?.name ?? objectId!;
  return c.json(
    {
      batchId,
      jobs,
      /** Asked for before with the same object, size, prompt and quality. Not paid again. */
      already: already.map((r) => ({ jobId: r.id, objectId: r.object_id, objectName: name(r.object_id), status: r.status })),
      notStarted: result.notStarted.map(({ item, ...n }) => ({ objectId: item.objectId, objectName: name(item.objectId), ...n })),
      totalCredits: jobs.reduce((s, j) => s + (j.costCredits ?? 0), 0),
    },
    202,
  );
});

/**
 * Every job for a scene: progress rings, outliner dots and the budget bar.
 * Its own path, because GET /api/scenes/:id/jobs is the render queue's scene
 * group (#14), mounted first.
 */
dress.get("/api/scenes/:id/dress/jobs", async (c) => {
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

/**
 * `baseRevision` is the scene the designer was looking at (#547). Optional so
 * a tab opened before this release can still choose.
 */
const chooseSchema = z.object({ baseRevision: z.number().int().nonnegative().optional() }).strict();

/** Set the object's asset and status from a finished candidate. */
dress.post("/api/jobs/:id/choose", async (c) => {
  const userId = c.get("userId");
  const { baseRevision } = await parseBody(await c.req.json().catch(() => ({})), chooseSchema);
  const job = await getJob(c.env, userId, c.req.param("id"));
  if (job.kind !== "object" || !job.sceneId || !job.objectId)
    throw badRequest("Job is not an object candidate");
  if (job.status !== "succeeded" || !job.assetKey) throw new ApiError(409, "Job has no result yet");
  if (job.supersededBy) throw new ApiError(409, "A newer attempt replaced this result");
  const scene = await loadScene(c.env, job.sceneId, userId);
  const object = scene.objects.find((o) => o.id === job.objectId);
  if (!object) throw new ApiError(409, "Object no longer exists in the scene");
  // A retry after a lost response: this result is already on the object.
  if (object.asset === job.assetKey && object.status === (job.quality ?? "draft")) return c.json(scene);
  if (baseRevision !== undefined && baseRevision !== scene.revision)
    throw new ApiError(409, "The scene changed since you compared these results. Check the object, then choose again.", {
      revision: scene.revision,
    });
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

dress.post("/api/jobs/:id/retry", async (c) => {
  const { prices } = await parseBody((await c.req.json().catch(() => ({}))) ?? {}, paidAction);
  return c.json(await retryJob(c.env, c.get("userId"), c.req.param("id"), { prices }), 202);
});

dress.post("/api/jobs/:id/regenerate", async (c) => {
  const { prices, operationId } = await parseBody((await c.req.json().catch(() => ({}))) ?? {}, paidAction);
  const userId = c.get("userId");
  const job = await getJob(c.env, userId, c.req.param("id"));
  if (!job.sceneId || !job.objectId) throw badRequest("Job is not an object candidate");
  await ownedScene(c.env.DB, job.sceneId, userId);
  return c.json(await regenerateObject(c.env, userId, job.sceneId, job.objectId, {}, {
    confirm: { prices },
    ...(operationId ? { operation: `action:${operationId}` } : {}),
  }), 202);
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
