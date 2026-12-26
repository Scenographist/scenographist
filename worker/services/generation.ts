/**
 * Content generation on Workers AI.
 *
 * Replaces the OpenAI + Hugging Face calls in the Express build: prompt
 * refinement runs on an instruct model and images on FLUX, both on Cloudflare's
 * own inference. Results are written to R2 and referenced by URL — the old
 * implementation returned multi-megabyte base64 data URLs inline, which were
 * then stored verbatim in the message row.
 */
import { executionRefused, HOSTED_OFF } from "./executionPolicy";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import type { AIOutput, Project } from "@shared/schema";
import { toProject, type ProjectRow } from "../db/rows";
import { id, now } from "../lib/ids";
import { userRoot } from "../lib/storage-keys";

const TEXT_MODEL = "@cf/meta/llama-3.1-8b-instruct";
const IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

const REFINE_SYSTEM_PROMPT =
  "You are an expert scenographer and design prompt engineer. Refine the given " +
  "design prompt to be more detailed, evocative, and suitable for AI image " +
  "generation. Add specific details about ambiance, textures, lighting qualities, " +
  "spatial relationships, and atmosphere. Keep it under 200 words. Output only " +
  "the refined prompt, with no preamble or explanation.";

export interface GenerationOptions {
  prompt: string;
  mode: "Image" | "Video" | "3D" | "CAD";
  category?: string;
  styles?: string[];
  colorPalette?: string;
  budgetLevel?: string;
  cameraView?: string;
  lightingMood?: string;
  materials?: string[];
  spatial?: {
    width?: number;
    depth?: number;
    height?: number;
    capacity?: number;
  };
}

/** Assemble the structured parameters and the user's text into one prompt. */
export function buildCombinedPrompt(options: GenerationOptions): string {
  const parts: string[] = [
    `Generate a ${options.mode.toLowerCase()} for ${options.category ?? "set design"}`,
  ];

  if (options.styles?.length) parts.push(`in ${options.styles.join(", ")} style`);
  if (options.colorPalette) parts.push(`with ${options.colorPalette} color palette`);
  if (options.budgetLevel) parts.push(`at ${options.budgetLevel} budget level`);
  if (options.lightingMood) parts.push(`with ${options.lightingMood} lighting`);
  if (options.cameraView) parts.push(`from ${options.cameraView} camera angle`);
  if (options.materials?.length) parts.push(`using materials: ${options.materials.join(", ")}`);

  if (options.spatial) {
    const dims: string[] = [];
    if (options.spatial.width) dims.push(`${options.spatial.width}m wide`);
    if (options.spatial.depth) dims.push(`${options.spatial.depth}m deep`);
    if (options.spatial.height) dims.push(`${options.spatial.height}m high`);
    if (options.spatial.capacity) dims.push(`capacity for ${options.spatial.capacity} people`);
    if (dims.length) parts.push(`with dimensions: ${dims.join(", ")}`);
  }

  return `${parts.join(" ")}\n\nUser request: ${options.prompt}`;
}

/** Options routing Workers AI calls through AI Gateway when one is configured. */
export function gatewayOptions(c: { env: AppEnv["Bindings"] }) {
  return c.env.AI_GATEWAY_ID
    ? { gateway: { id: c.env.AI_GATEWAY_ID, skipCache: false, cacheTtl: 3600 } }
    : undefined;
}

/**
 * Refine a prompt. Falls back to the original text on any failure — a refusal
 * or an outage should degrade the result, not fail the user's message.
 */
export async function refinePrompt(c: Context<AppEnv>, prompt: string): Promise<string> {
  if (executionRefused(c.env, "workersai")) return prompt;
  try {
    const response = (await c.env.AI.run(
      TEXT_MODEL,
      {
        messages: [
          { role: "system", content: REFINE_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        max_tokens: 400,
        temperature: 0.7,
      },
      gatewayOptions(c),
    )) as { response?: string };

    const refined = response.response?.trim();
    return refined && refined.length > 0 ? refined : prompt;
  } catch (error) {
    console.error("Prompt refinement failed:", error);
    return prompt;
  }
}

export interface StoredAsset {
  key: string;
  url: string;
  contentType: string;
}

/** Persist bytes to R2 under a per-user prefix and return its served URL. */
export async function storeAsset(
  c: Context<AppEnv>,
  body: ArrayBuffer | Uint8Array,
  contentType: string,
  extension: string,
): Promise<StoredAsset> {
  const userId = c.get("userId");
  const key = `${userRoot(userId)}${new Date().toISOString().slice(0, 10)}/${id("asset")}.${extension}`;

  await c.env.BUCKET.put(key, body, {
    httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" },
    // Recorded so the download route can verify ownership without a database
    // round-trip, and so an orphaned object can still be traced to a user.
    customMetadata: { userId, createdAt: now() },
  });

  return { key, url: `/api/assets/${key}`, contentType };
}

export interface GenerationResult {
  success: boolean;
  output?: AIOutput;
  refinedPrompt?: string;
  error?: string;
  retryable?: boolean;
}

/** Generate an image and store it in R2. */
export async function generateImage(
  c: Context<AppEnv>,
  options: GenerationOptions,
): Promise<GenerationResult> {
  if (executionRefused(c.env, "workersai")) return { success: false, error: HOSTED_OFF, retryable: false };
  const refinedPrompt = await refinePrompt(c, buildCombinedPrompt(options));

  try {
    // From here until it answers, nobody knows whether the model ran (generation-authorization.ts).
    c.set("imageCall", "unknown");
    const response = (await c.env.AI.run(
      IMAGE_MODEL,
      { prompt: refinedPrompt.slice(0, 2000) },
      gatewayOptions(c),
    )) as { image?: string };

    c.set("imageCall", "answered");
    if (!response.image) {
      return { success: false, error: "Image generation returned no data", retryable: true };
    }

    // FLUX returns base64; decode once here so what lands in R2 is real bytes
    // rather than a data URL, and nothing base64 reaches the client.
    const binary = Uint8Array.from(atob(response.image), (ch) => ch.charCodeAt(0));
    const asset = await storeAsset(c, binary, "image/jpeg", "jpg");

    return {
      success: true,
      refinedPrompt,
      output: {
        id: id("out"),
        type: "image",
        url: asset.url,
        prompt: refinedPrompt,
        resolution: "1024x1024",
      },
    };
  } catch (error) {
    console.error("Image generation failed:", error);
    return {
      success: false,
      error: c.get("imageCall") === "unknown"
        ? "The image service did not answer. These credits stay reserved until the charge is checked."
        : "Image generation is temporarily unavailable. Please try again.",
      retryable: true,
    };
  }
}

export interface ChatResponse {
  content: string;
  outputs: AIOutput[];
}

/**
 * Produce the assistant turn for a chat message: an image plus a short written
 * reply describing it.
 */
export async function generateChatResponse(
  c: Context<AppEnv>,
  projectRow: ProjectRow,
  userContent: string,
): Promise<ChatResponse> {
  const project: Project = toProject(projectRow);

  const result = await generateImage(c, {
    prompt: userContent,
    mode: "Image",
    category: project.category,
    styles: project.designIntent.styles,
    colorPalette: project.designIntent.colorPalette,
    budgetLevel: project.designIntent.budgetLevel,
    lightingMood: project.designIntent.mood,
    spatial: {
      width: project.spatialConstraints.width,
      depth: project.spatialConstraints.depth,
      height: project.spatialConstraints.height,
      capacity: project.spatialConstraints.audienceCapacity,
    },
  });

  if (!result.success || !result.output) {
    return {
      content:
        result.error ??
        "I couldn't generate a render for that just now. Try rephrasing, or try again in a moment.",
      outputs: [],
    };
  }

  return {
    content: `I've generated a render from your description. ${describeIntent(project)}`,
    outputs: [result.output],
  };
}

function describeIntent(project: Project): string {
  const styles = project.designIntent.styles;
  if (styles.length) {
    return `It leans on the ${styles.join(" and ")} direction set for this project.`;
  }
  return "Add styles or spatial constraints in the project parameters to steer the next iteration.";
}

/** Longest prompt the Meshy text-to-3D client sends. */
export const OBJECT_PROMPT_LIMIT = 600;

/**
 * Prompt for one scene object (#9): the Blockout role (or the name), the scene
 * style, the object's material, and the box proportions in metres, describing
 * a single object with no surroundings. No model call; the image-oriented
 * refine prompt is not used here.
 */
export function buildObjectPrompt(
  object: {
    name: string;
    role: string;
    material: string | null;
    size: { width: number; depth: number; height: number };
  },
  style?: string | null,
): string {
  const subject = (object.role || object.name).trim();
  const { width, depth, height } = object.size;
  const parts = [
    `A single ${subject}`,
    style ? `in a ${style.trim()} style` : "",
    object.material ? `made of ${object.material.trim()}` : "",
  ].filter(Boolean);
  const proportions = `Proportions ${width.toFixed(1)} m wide, ${depth.toFixed(1)} m deep, ${height.toFixed(1)} m tall.`;
  const isolation = "Isolated object, no ground, no surroundings, no other objects.";
  const lead = `${parts.join(", ")}.`;
  const room = OBJECT_PROMPT_LIMIT - proportions.length - isolation.length - 2;
  return `${lead.length > room ? `${lead.slice(0, room - 1)}…` : lead} ${proportions} ${isolation}`;
}
