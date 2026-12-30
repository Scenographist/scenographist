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
import { toJob, type JobRow } from "../db/rows";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { rateLimit } from "../middleware/rateLimit";
import { ApiError, badRequest } from "../lib/errors";
import { objectId as newObjectId } from "../lib/ids";
import { ownedScene, writeScene } from "../services/scene";
import { readScene } from "../services/takes";
import { insertJob, objectJobs, quoteJob } from "../services/jobs";
import { requireStudioPrice, shownPriceSchema } from "../services/job-credits";
import { confirmationSchema } from "../services/generation-authorization";
import { requireAdapter } from "../services/adapters";
import { assertProviderOpen } from "../services/providers";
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
import type { Scene, SceneObject, SceneObjectInput, SceneOp } from "../../shared/scene";
import { storedPointCount } from "../services/splatHeader";
import { userRoot, ownsKey } from "../lib/storage-keys";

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
    /** The price the person saw. */
    prices: z.array(shownPriceSchema).max(1).optional(),
    /** One id per action, repeated when the answer was lost. */
    operationId: confirmationSchema.shape.operationId.optional(),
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
  newId = newObjectId(),
) {
  const existing = worldId ? scene.objects.find((o) => o.id === worldId) : undefined;
  if (worldId && existing?.kind !== "world") throw badRequest(`World not found: ${worldId}`);
  const objectId = existing?.id ?? newId;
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

/**
 * Take back what putWorld wrote, unless the world has since become someone else's.
 * An edit at the same moment means another try: a world left "queued" has no job.
 */
async function undoWorld(env: Env, userId: string, before: Scene, objectId: string, written: Partial<WorldParams>) {
  const previous = before.objects.find((o) => o.id === objectId);
  for (let attempt = 0; attempt < 5; attempt++) {
    const scene = await readScene(env, userId, before.id);
    const node = scene.objects.find((o) => o.id === objectId);
    if (node?.kind !== "world" || node.params.generationTag !== written.generationTag) return;
    const params: Record<string, unknown> = { ...node.params };
    for (const field of Object.keys(written)) params[field] = previous?.params[field];
    const op = previous ? { type: "set params" as const, id: objectId, params } : { type: "remove" as const, id: objectId };
    const response = await writeScene(env, userId, scene.id, { baseRevision: scene.revision, ops: [op as SceneOp] }, "worlds", "drawn");
    if (response.ok) return;
    if (response.status !== 409) throw new Error(`World undo refused: ${response.status}`);
  }
  throw new Error("World undo: the scene kept changing");
}

/** The job that is making exactly this in the world as it is now, for a request sent again after a lost answer. */
async function runningWorld(env: Env, userId: string, world: SceneObject | undefined, request: { sceneId: string; objectId: string }) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND object_id = ? AND kind = 'world' AND status IN ('queued','running')",
  ).bind(userId, request.sceneId, request.objectId).all<JobRow>();
  return results.find((r) => {
    const sent = JSON.parse(r.request_json ?? "{}") as { request?: { generationTag?: string } };
    const tag = sent.request?.generationTag;
    delete sent.request?.generationTag;
    return tag === world?.params.generationTag && JSON.stringify(sent) === JSON.stringify(request);
  });
}

const worlds = new Hono<AppEnv>();
worlds.use("/api/scenes/:id/worlds", rateLimit("RL_GENERATION"));

/** Price for Draft and Final, in credits and dollars, from the price table. `?reference=1`: when it starts from a picture. */
worlds.get("/api/scenes/:id/worlds/estimate", async (c) => {
  await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
  const reference = c.req.query("reference") === "1";
  const quote = estimate(
    (["draft", "final"] as const).map((quality) => ({ objectId: quality, kind: "world", provider: PROVIDER, quality, reference })),
  );
  const row = (q: "draft" | "final") => {
    const o = quote.objects.find((x) => x.quality === q)!;
    return { credits: o.credits, usd: Math.round(o.credits * CREDIT.usd * 100) / 100, minutes: o.minutes };
  };
  let refusal: { message: string; reason: string | null } | null = null;
  try {
    for (const quality of ["draft", "final"] as const) requireStudioPrice({ kind: "world", provider: PROVIDER, quality, reference });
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
  if (input.referenceKey && !ownsKey(userId, input.referenceKey))
    throw badRequest("The image must be one of your uploads");
  assertProviderOpen(PROVIDER, "world");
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
  quoteJob(c.env, request as GenerationRequest);
  const generationTag = crypto.randomUUID();
  // The same action names the same new world, so that sending it again finds its job.
  const operation = input.operationId && `world:${input.operationId}`;
  const objectId = input.worldId ??
    (operation ? `object-${(await sha256Hex(canonicalJson([userId, operation]))).slice(0, 32)}` : newObjectId());
  let world = scene.objects.find((o) => o.id === objectId);
  const running = await runningWorld(c.env, userId, world, { ...request, objectId });
  if (running) return c.json({ job: toJob(running), world }, 202);
  const params: Partial<WorldParams> = {
    source: input.source,
    prompt: input.prompt ?? null,
    quality: input.quality,
    state: "queued",
    error: null,
    generationTag,
  };
  // The scene changes last: the new tag ends a world that is still being made.
  const job = await insertJob(c.env, {
    userId,
    projectId: scene.projectId,
    sceneId: scene.id,
    objectId,
    prompt: input.prompt ?? textPrompt,
    operation,
    confirm: { prices: input.prices },
    request: {
      ...request,
      objectId,
      request: { ...request.request, generationTag },
    } as GenerationRequest,
    scene: {
      write: async () => { world = await putWorld(c.env, userId, scene, input.worldId, name, params, objectId); },
      undo: () => undoWorld(c.env, userId, scene, objectId, params),
    },
  });
  return c.json({ job, world }, 202);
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
    !input.key.startsWith(`${userRoot(userId)}worlds/scans/`) ||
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
