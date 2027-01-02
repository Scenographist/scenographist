import { hasColumns } from "../lib/schema-probe";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { notFound, capabilityRefused, ApiError } from "../lib/errors";
import { now } from "../lib/ids";
import { liveJob } from "../db/deleted";
import { CHARGE, RESERVATION, chargeOf, type JobRow } from "./jobs";
import { parseBody, ownedProject, createVersion } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { generateImage } from "../services/generation";
import { confirmationSchema, imageKeys, requireCapability, runConfirmedImage } from "../services/generation-authorization";

const generation = new Hono<AppEnv>();

/**
 * 3D from a prompt has no approved price and nothing settles its credits, so
 * it is refused, never queued. Priced 3D is made per object in Studio (dress.ts).
 */
function refuse3D(env: AppEnv["Bindings"]): never {
  requireCapability(env, "generation.prompt.meshy", "meshy");
  throw capabilityRefused("3D generation from a prompt is not offered yet.", "generation.prompt.meshy", "not_offered");
}

const generateSchema = z
  .object({
    prompt: z.string().min(1, "Prompt is required").max(5000),
    mode: z.enum(["Image", "Video", "3D", "CAD"]),
    projectId: z.string().max(100).optional(),
    category: z.string().max(100).optional(),
    styles: z.array(z.string().max(50)).max(20).default([]),
    colorPalette: z.string().max(200).default(""),
    budgetLevel: z.enum(["Low", "Medium", "High", "Unlimited"]).default("Medium"),
    cameraView: z.string().max(100).optional(),
    lightingMood: z.string().max(200).optional(),
    materials: z.array(z.string().max(50)).max(20).optional(),
    spatial: z
      .object({
        width: z.number().positive().max(10000).optional(),
        depth: z.number().positive().max(10000).optional(),
        height: z.number().positive().max(10000).optional(),
        capacity: z.number().int().positive().max(1_000_000).optional(),
      })
      .strict()
      .optional(),
    confirm: confirmationSchema.optional(),
  })
  .strict();

generation.use("/api/generate", rateLimit("RL_GENERATION"));
generation.use("/api/iterate", rateLimit("RL_GENERATION"));

generation.post("/api/generate", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), generateSchema);
  const userId = c.get("userId");

  if (body.projectId) {
    await ownedProject(c.env.DB, body.projectId, userId);
  }

  if (body.mode === "Image") {
    const { confirm, ...options } = body;
    const result = await runConfirmedImage(c, userId, { route: "generate", ...options }, confirm,
      { projectId: options.projectId ?? null },
      () => generateImage(c, options), (r) => r.success ? imageKeys(r.output) : []);
    if (!result.success) {
      throw new ApiError(result.retryable ? 503 : 502, result.error ?? "Generation failed");
    }
    return c.json({ success: true, mode: "Image", result: result.output });
  }

  if (body.mode === "3D" || body.mode === "CAD") {
    refuse3D(c.env);
  }

  // Video: the Express build shelled out to ffmpeg for a Ken Burns pan over a
  // still, which has no equivalent on Workers. Rather than pretend, this is
  // explicitly unavailable until a video provider is wired up the same way
  // Meshy is for 3D.
  throw capabilityRefused(
    "Video generation is not available yet.",
    "generation.video",
    "not_offered",
  );
});

/**
 * Image-to-video.
 *
 * Kept as a route so the client gets an explanatory 503 rather than a 404, but
 * deliberately not reimplemented. The Express version ran an ffmpeg zoompan
 * filter to pan and zoom across a still image — a Ken Burns effect, not AI
 * animation, and its own source comments said as much. There is no ffmpeg on
 * Workers, and reproducing a procedural pan would restore a feature that never
 * did what its button implied. Wiring a real image-to-video provider is the
 * follow-up, alongside Meshy for 3D.
 */
generation.post("/api/animate", rateLimit("RL_GENERATION"), () => {
  throw capabilityRefused(
    "Animation is not available yet. It previously produced a procedural pan " +
      "over the still image rather than an AI-generated video; a real " +
      "image-to-video provider is planned.",
    "generation.video",
    "not_offered",
  );
});

/** Poll a job. Scoped by user id, so job ids from another account 404. */
generation.get("/api/generate/jobs/:id", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT * FROM generation_jobs WHERE id = ? AND user_id = ?",
  )
    .bind(c.req.param("id"), c.get("userId"))
    .first<{
      id: string;
      mode: string;
      status: string;
      refined_prompt: string | null;
      r2_key: string | null;
      error: string | null;
      created_at: string;
      updated_at: string;
    }>();

  if (!row) throw notFound("Job not found");

  return c.json({
    id: row.id,
    mode: row.mode,
    status: row.status,
    prompt: row.refined_prompt,
    url: row.r2_key ? `/api/assets/${row.r2_key}` : null,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
});

generation.get("/api/generate/jobs", async (c) => {
  // #14's flat table: scene id and title once #9's scene_id column exists.
  const scoped = await hasColumns(c.env.DB, "generation_jobs", "scene_id");
  // #159: the reason a blocked, interrupted or cancelled job stopped.
  const reasons = await hasColumns(c.env.DB, "generation_jobs", "status_reason");
  const { results } = await c.env.DB.prepare(
    scoped
      ? `SELECT j.id, j.mode, j.status, j.r2_key, j.error, j.created_at, j.kind, j.scene_id, s.title AS scene_title${reasons ? ", j.status_reason" : ""}, ${CHARGE}
         FROM generation_jobs j LEFT JOIN scenes s ON s.id = j.scene_id AND s.user_id = j.user_id ${RESERVATION}
         WHERE j.user_id = ? AND ${liveJob("j")} ORDER BY j.created_at DESC LIMIT 50`
      : "SELECT id, mode, status, r2_key, error, created_at FROM generation_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
  )
    .bind(c.get("userId"))
    .all<JobRow & { scene_title?: string | null }>();
  // Finished models whose object is in the scene with another model, or none. Read in the database: a scene can be large, and every page asks for this list.
  const comparable = new Set(
    scoped
      ? (
          await c.env.DB.prepare(
            `SELECT j.id FROM generation_jobs j JOIN scenes s ON s.id = j.scene_id AND s.user_id = j.user_id, json_each(s.graph, '$.objects') o
             WHERE j.user_id = ? AND j.id IN (SELECT value FROM json_each(?)) AND j.kind = 'object' AND j.status = 'succeeded' AND j.r2_key IS NOT NULL
               AND j.superseded_by IS NULL AND o.value ->> 'id' = j.object_id AND o.value ->> 'asset' IS NOT j.r2_key`,
          )
            .bind(c.get("userId"), JSON.stringify(results.map((row) => row.id)))
            .all<{ id: string }>()
        ).results.map((row) => row.id)
      : [],
  );

  return c.json(
    results.map((row) => ({
      id: row.id,
      mode: row.mode,
      status: row.status,
      url: row.r2_key ? `/api/assets/${row.r2_key}` : null,
      error: row.error,
      createdAt: row.created_at,
      sceneId: row.scene_id ?? null,
      sceneTitle: row.scene_title ?? null,
      kind: row.kind ?? null,
      charge: chargeOf(row),
      ...(row.status === "blocked" || row.status === "interrupted" || row.status === "cancelled"
        ? { reason: row.status_reason ?? null }
        : {}),
      ...(comparable.has(row.id) ? { comparable: true } : {}),
    })),
  );
});

/* ---------------------------------------------------------------------------
 * Iteration
 * ------------------------------------------------------------------------ */

const iterateSchema = z
  .object({
    projectId: z.string().min(1, "Project ID is required").max(100),
    basePrompt: z.string().min(1, "Base prompt is required").max(5000),
    changes: z.string().min(1, "Changes description is required").max(2000),
    mode: z.enum(["Image", "Video", "3D", "CAD"]).default("Image"),
    category: z.string().max(100).optional(),
    styles: z.array(z.string().max(50)).max(20).default([]),
    budgetLevel: z.enum(["Low", "Medium", "High", "Unlimited"]).default("Medium"),
    confirm: confirmationSchema.optional(),
  })
  .strict();

generation.post("/api/iterate", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), iterateSchema);
  const userId = c.get("userId");
  const project = await ownedProject(c.env.DB, body.projectId, userId);

  const options = {
    prompt: `${body.basePrompt}\n\nApply these changes: ${body.changes}`,
    mode: body.mode,
    category: body.category,
    styles: body.styles,
    budgetLevel: body.budgetLevel,
  };

  if (body.mode === "3D" || body.mode === "CAD") {
    refuse3D(c.env);
  }

  if (body.mode !== "Image") {
    throw capabilityRefused("Video iteration is not available yet.", "generation.video", "not_offered");
  }

  const { confirm, ...request } = body;
  // The version is part of the work: if it cannot be saved, the credits are released.
  const { result, version } = await runConfirmedImage(c, userId, { route: "iterate", ...request }, confirm, { projectId: project.id }, async () => {
    const result = await generateImage(c, { ...options, colorPalette: "" });
    // Record the iteration as a version, as the Express build did.
    const version = result.success
      ? await createVersion(c.env.DB, project.id, userId,
          `Iteration: ${body.changes.slice(0, 100)}${body.changes.length > 100 ? "..." : ""}`)
      : null;
    return { result, version };
  }, (r) => r.result.success ? imageKeys(r.result.output) : []);
  if (!result.success || !version) {
    throw new ApiError(result.retryable ? 503 : 502, result.error ?? "Iteration failed");
  }

  return c.json({
    success: true,
    mode: body.mode,
    result: result.output,
    iteration: { basePrompt: body.basePrompt, changes: body.changes, timestamp: now() },
    version: { id: version.id, version: version.version },
  });
});

export default generation;
