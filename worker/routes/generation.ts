import { hasColumns } from "../lib/schema-probe";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { badRequest, notFound, capabilityRefused, ApiError } from "../lib/errors";
import { now } from "../lib/ids";
import { liveJob } from "../db/deleted";
import { parseBody, ownedProject, createVersion } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { assertProvider } from "../services/providers";
import { assertExecution } from "../services/executionPolicy";
import { insertJob } from "../services/jobs";
import { assertGeneration } from "../services/switches";
import { generateImage, buildCombinedPrompt, refinePrompt } from "../services/generation";

const generation = new Hono<AppEnv>();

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
    assertExecution(c.env, "workersai", null);
    await assertGeneration(c.env, userId, "workersai");
    const result = await generateImage(c, body);
    if (!result.success) {
      throw new ApiError(result.retryable ? 503 : 502, result.error ?? "Generation failed");
    }
    return c.json({ success: true, mode: "Image", result: result.output });
  }

  if (body.mode === "3D" || body.mode === "CAD") {
    return c.json(await enqueue3D(c, body), 202);
  }

  // Video: the Express build shelled out to ffmpeg for a Ken Burns pan over a
  // still, which has no equivalent on Workers. Rather than pretend, this is
  // explicitly unavailable until a video provider is wired up the same way
  // Meshy is for 3D.
  throw capabilityRefused(
    "Video generation is not available yet. Image and 3D modes are supported.",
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

/**
 * Queue a 3D job.
 *
 * Returns 202 with a job id immediately: generation takes minutes, so the
 * client polls rather than holding a request open.
 */
async function enqueue3D(
  c: Context<AppEnv>,
  body: z.infer<typeof generateSchema>,
) {
  assertExecution(c.env, "meshy", "generation.prompt.meshy");
  if (!c.env.MESHY_API_KEY) {
    throw capabilityRefused("3D generation is not configured", "generation.prompt.meshy", "setting_missing");
  }
  // Both the 3D and the CAD mode go to Meshy; refuse if its terms are blocked.
  assertProvider("meshy", undefined, "prompt");

  const userId = c.get("userId");
  await assertGeneration(c.env, userId, "meshy");
  const prompt = buildCombinedPrompt(body);
  const refined = await refinePrompt(c, prompt);

  // insertJob checks the provider register and the adapter's secret again
  // before its INSERT INTO generation_jobs, and sends one queue message.
  const job = await insertJob(c.env, {
    userId,
    projectId: body.projectId ?? null,
    mode: body.mode,
    prompt,
    request: { kind: "prompt", provider: "meshy", userId, prompt: refined },
  });
  const id = job.id;

  return { success: true, mode: body.mode, jobId: id, status: "queued" as const };
}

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
      ? `SELECT j.id, j.mode, j.status, j.r2_key, j.error, j.created_at, j.scene_id, s.title AS scene_title${reasons ? ", j.status_reason" : ""}
         FROM generation_jobs j LEFT JOIN scenes s ON s.id = j.scene_id AND s.user_id = j.user_id
         WHERE j.user_id = ? AND ${liveJob("j")} ORDER BY j.created_at DESC LIMIT 50`
      : "SELECT id, mode, status, r2_key, error, created_at FROM generation_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
  )
    .bind(c.get("userId"))
    .all<{
      id: string;
      mode: string;
      status: string;
      r2_key: string | null;
      error: string | null;
      created_at: string;
      scene_id?: string | null;
      scene_title?: string | null;
      status_reason?: string | null;
    }>();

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
      ...(row.status === "blocked" || row.status === "interrupted" || row.status === "cancelled"
        ? { reason: row.status_reason ?? null }
        : {}),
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
    const queued = await enqueue3D(c, { ...options, colorPalette: "", projectId: project.id });
    return c.json(queued, 202);
  }

  if (body.mode !== "Image") {
    throw capabilityRefused("Video iteration is not available yet.", "generation.video", "not_offered");
  }

  assertExecution(c.env, "workersai", null);
  await assertGeneration(c.env, userId, "workersai");
  const result = await generateImage(c, { ...options, colorPalette: "" });
  if (!result.success) {
    throw new ApiError(result.retryable ? 503 : 502, result.error ?? "Iteration failed");
  }

  // Record the iteration as a version, as the Express build did.
  const version = await createVersion(
    c.env.DB,
    project.id,
    userId,
    `Iteration: ${body.changes.slice(0, 100)}${body.changes.length > 100 ? "..." : ""}`,
  );

  return c.json({
    success: true,
    mode: body.mode,
    result: result.output,
    iteration: { basePrompt: body.basePrompt, changes: body.changes, timestamp: now() },
    version: { id: version.id, version: version.version },
  });
});

export default generation;
