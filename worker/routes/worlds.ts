/**
 * World layer routes (#12). A world is a scene object of kind "world"; each
 * run is one generation_jobs row of kind "world" and one queue message,
 * inserted through insertJob. Retry is POST /api/jobs/:id/retry (dress).
 * Scan registration records an uploaded splat as a world without a job.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { ApiError, badRequest } from "../lib/errors";
import { objectId as newObjectId } from "../lib/ids";
import { ownedScene, writeScene } from "../services/scene";
import { readScene } from "../services/takes";
import { confirmationSchema } from "../../shared/confirmation";
import { confirmedRun, requireStudioPrice } from "../services/job-credits";
import { insertJob, jobsById, objectJobs, pricedJob } from "../services/jobs";
import { requireAdapter, updateWorldNode } from "../services/adapters";
import { CREDIT, estimate } from "../services/pricing";
import { blockoutLayout, layoutPrompt } from "../services/worldLayout";
import type { GenerationRequest } from "../queue";
import { qualitySchema, RECONCILIATION_REQUIRED } from "../../shared/dress";
import {
  defaultWorldParams,
  newWorldObject,
  SPLAT_EXTENSIONS, MAX_SPLAT_BYTES,
  type WorldParams,
} from "../../shared/world";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { storedPointCount } from "../services/splatHeader";

const PROVIDER = "worldlabs" as const;
const id = z.string().min(1).max(100);
const createSchema = z
  .object({
    source: z.enum(["text", "image", "panorama", "blockout"]),
    prompt: z.string().trim().min(1).max(2000).optional(),
    quality: qualitySchema,
    referenceKey: z.string().min(1).max(1024).optional(),
    /** Regenerate an existing world node; omit to add a new one. */
    worldId: id.optional(),
    name: z.string().min(1).max(200).optional(),
    confirm: confirmationSchema.optional(),
  })
  .strict();
const scanSchema = z
  .object({
    key: z.string().min(1).max(1024),
    name: z.string().min(1).max(200).optional(),
    capturedAt: z.string().max(40).nullable().optional(),
    location: z.string().max(200).nullable().optional(),
    pointCount: z.number().int().nonnegative().nullable().optional(),
    /** Off for a splat already stored y-up; on (the default) for y-down files. */
    flipY: z.boolean().optional(),
    worldId: id.optional(),
  })
  .strict();

/** A world node at the scene's footprint, raised so its centre is mid-height. */
export function worldNode(
  scene: Pick<Scene, "bounds">,
  objectId: string,
  name: string,
  params: WorldParams,
): SceneObjectInput {
  return newWorldObject(objectId, scene.bounds, name, params);
}
/** Add a world node, or merge params into an existing one, as one batch. */
async function putWorld(
  env: Env,
  userId: string,
  scene: Scene,
  worldId: string | undefined,
  name: string,
  params: Partial<WorldParams>,
) {
  const existing = worldId ? scene.objects.find((o) => o.id === worldId) : undefined;
  if (worldId && existing?.kind !== "world") throw badRequest(`World not found: ${worldId}`);
  const objectId = existing?.id ?? newObjectId();
  const ops = existing
    ? [{ type: "set params" as const, id: objectId, params: { ...existing.params, ...params } }]
    : [{ type: "add" as const, object: worldNode(scene, objectId, name, defaultWorldParams(params)) }];
  const response = await writeScene(env, userId, scene.id, { baseRevision: scene.revision, ops }, "worlds", "drawn");
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; details?: unknown };
    throw new ApiError(response.status as 422, body.error ?? "The scene refused the world", body.details);
  }
  const next = (await response.json()) as Scene;
  return next.objects.find((o) => o.id === objectId)!;
}

const ownKey = (userId: string, key: string) => key.startsWith(`users/${userId}/`) && !key.includes("..");

const worlds = new Hono<AppEnv>();
worlds.use("/api/scenes/:id/worlds", rateLimit("RL_GENERATION"));

/** Price for Draft and Final, in credits and dollars, from the price table. */
worlds.get("/api/scenes/:id/worlds/estimate", async (c) => {
  await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
  const quote = estimate(
    (["draft", "final"] as const).map((quality) => ({ objectId: quality, kind: "world", provider: PROVIDER, quality })),
  );
  const row = (q: "draft" | "final") => {
    const o = quote.objects.find((x) => x.quality === q)!;
    return { credits: o.credits, usd: Math.round(o.credits * CREDIT.usd * 100) / 100, minutes: o.minutes };
  };
  let refusal: { message: string; reason: string | null } | null = null;
  try {
    for (const quality of ["draft", "final"] as const) requireStudioPrice({ kind: "world", provider: PROVIDER, quality });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    refusal = { message: error.message, reason: (error.details as { reason?: string } | undefined)?.reason ?? null };
  }
  // #1110: whether the owner approved these prices. Until then a request for a world is refused.
  return c.json({ approved: !refusal, refusal, provider: PROVIDER, unit: CREDIT.name, usdPerCredit: CREDIT.usd, draft: row("draft"), final: row("final") });
});

/** Generate a world: 202 with the job; 503 before any write when not configured. */
worlds.post("/api/scenes/:id/worlds", async (c) => {
  const input = await parseBody(
    await c.req.json().catch(() => null),
    createSchema,
  );
  const userId = c.get("userId");
  await ownedScene(c.env.DB, c.req.param("id"), userId);
  if (input.source === "text" && !input.prompt)
    throw badRequest("A text world needs a prompt");
  if (
    (input.source === "image" || input.source === "panorama") &&
    !input.referenceKey
  )
    throw badRequest(`A ${input.source} world needs an uploaded image`);
  if (input.referenceKey && !ownKey(userId, input.referenceKey))
    throw badRequest("The image must be one of your uploads");
  // The key first, so a missing key reads "not configured" whatever else is set.
  requireAdapter(c.env, "world", PROVIDER);
  if (input.worldId) {
    const [latest] = await objectJobs(c.env, userId, c.req.param("id"), input.worldId);
    if (latest?.reconciliationRequired) throw new ApiError(409, RECONCILIATION_REQUIRED);
  }
  const scene = await readScene(c.env, userId, c.req.param("id"));
  const name =
    input.name ?? (input.prompt ? input.prompt.slice(0, 60) : "World");
  const textPrompt =
    input.source === "blockout"
      ? layoutPrompt(blockoutLayout(scene), input.prompt ?? null)
      : (input.prompt ?? "");
  const request = {
    kind: "world" as const,
    userId,
    provider: PROVIDER,
    quality: input.quality,
    sceneId: scene.id,
    objectId: "",
    prompt: (input.prompt ?? textPrompt).slice(0, 2000),
    referenceKey: input.referenceKey ?? null,
    request: { source: input.source, textPrompt, name },
  };
  const { confirm, ...asked } = input;
  const result = await confirmedRun(c.env, userId, confirm, { world: scene.id, ...asked }, [pricedJob(c.env, request as GenerationRequest)], async (run) => {
  const generationTag = crypto.randomUUID();
  const node = await putWorld(c.env, userId, scene, input.worldId, name, {
    source: input.source,
    prompt: input.prompt ?? null,
    quality: input.quality,
    state: "queued",
    error: null,
    generationTag,
  });
  try {
    const job = await insertJob(c.env, {
      userId,
      projectId: scene.projectId,
      sceneId: scene.id,
      objectId: node.id,
      run,
      prompt: input.prompt ?? textPrompt,
      request: {
        ...request,
        objectId: node.id,
        request: { ...request.request, generationTag },
      } as GenerationRequest,
    });
    return { job, world: node };
  } catch (error) {
    await updateWorldNode(c.env, userId, scene.id, node.id, {
      generationTag,
      state: "failed",
      error:
        error instanceof Error ? error.message : "Could not queue the world",
    }).catch(() => undefined);
    throw error;
  }
  }, async (ids) => {
    const [job] = await jobsById(c.env, userId, ids);
    return { job, world: scene.objects.find((o) => o.id === job.objectId)! };
  });
  return c.json(result, 202);
});

/** The world's runs, newest first, so a failed run can be retried. */
worlds.get("/api/scenes/:id/worlds/:worldId/jobs", async (c) => {
  const userId = c.get("userId");
  await ownedScene(c.env.DB, c.req.param("id"), userId);
  const jobs = await objectJobs(c.env, userId, c.req.param("id"), c.req.param("worldId"));
  return c.json(jobs.filter((j) => j.kind === "world"));
});
/** Record an uploaded splat as a Scan world; no provider call. */
worlds.post("/api/scenes/:id/worlds/scans", async (c) => {
  const input = await parseBody(
    await c.req.json().catch(() => null),
    scanSchema,
  );
  const userId = c.get("userId");
  await ownedScene(c.env.DB, c.req.param("id"), userId);
  if (
    !input.key.startsWith(`users/${userId}/worlds/scans/`) ||
    input.key.includes("..")
  )
    throw badRequest("The scan must be one of your uploads");
  const format = input.key.split(".").pop()!.toLowerCase();
  if (!(SPLAT_EXTENSIONS as readonly string[]).includes(format))
    throw badRequest("Not a splat file");
  const head = await c.env.BUCKET.head(input.key);
  if (!head) throw badRequest("Upload not found; upload the file first");
  // Validate stored bytes, never trust a count supplied by the browser.
  const counted = await storedPointCount(c.env, input.key).catch(() => null);
  if (counted === null || head.size > MAX_SPLAT_BYTES)
    throw badRequest(
      "Invalid or unsupported splat header. Use Gaussian PLY, SPZ v1–3, SPLAT, KSPLAT v0.1 or SOG v2.",
    );
  const scene = await readScene(c.env, userId, c.req.param("id"));
  // A scan over a generated world drops the World API's ground (#162): it
  // says nothing about the uploaded file, so "Align ground" must not offer it.
  const prior = input.worldId ? scene.objects.find((o) => o.id === input.worldId) : undefined;
  const clearProviderGround =
    prior?.kind === "world" && (prior.params as Record<string, unknown>).providerGroundOffset !== undefined;
  const node = await putWorld(
    c.env,
    userId,
    scene,
    input.worldId,
    input.name ?? "Scan",
    {
      source: "scan",
    generationTag: crypto.randomUUID(),
      state: "succeeded",
      error: null,
      splatKey: input.key,
      splatFormat: format,
      byteSize: head.size,
      pointCount: counted,
      flipY: input.flipY ?? true,
      ...(clearProviderGround ? { providerGroundOffset: null } : {}),
      capturedAt: input.capturedAt ?? null,
      location: input.location ?? null,
    },
  );
  return c.json(node, 201);
});

export default worlds;
