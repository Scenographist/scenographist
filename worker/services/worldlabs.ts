/**
 * World Labs World API client (#12), on the pattern of meshy.ts. Shapes are
 * recorded in docs/providers.md ("World API reference"), read from the
 * OpenAPI-generated client because docs.worldlabs.ai was not fetchable. Runs
 * only once the register row for worldlabs is confirmed (providers.ts).
 *
 * The API has no layout prompt type; "From blockout" is sent as a text prompt
 * that lists the scene's boxes in metres (worker/services/worldLayout.ts).
 */
import { ApiError } from "../lib/errors";
import type { Quality } from "../../shared/dress";

const WORLD_API = "https://api.worldlabs.ai";
/** Provider billing depends on source: text/non-pano Draft230, Final1580 credits. */
export const WORLD_MODELS: Record<Quality, string> = {
  draft: "marble-1.0-draft",
  final: "marble-1.1",
};

type Media =
  | { source: "uri"; uri: string }
  | { source: "data_base64"; data_base64: string; extension: string };
export type WorldPrompt =
  | { type: "text"; text_prompt: string }
  | { type: "image"; image_prompt: Media; text_prompt?: string; is_pano: boolean };

export interface WorldAssets {
  caption?: string;
  thumbnail_url?: string;
  splats?: {
    spz_urls?: Record<string, string>;
    semantics_metadata?: { metric_scale_factor?: number; ground_plane_offset?: number };
  };
  mesh?: { collider_mesh_url?: string; hq_mesh_url?: string; full_res_mesh_url?: string };
  imagery?: { pano_url?: string };
}
export interface WorldOperation {
  operation_id: string;
  done: boolean;
  error?: { code?: string | number; message?: string } | null;
  metadata?: { progress?: { status?: string; percent?: number } | number } | null;
  cost?: { total_credits?: number; line_items?: unknown[] };
  response?: { world_id: string; display_name?: string; assets?: WorldAssets } | null;
}

async function worldRequest<T>(key: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${WORLD_API}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "WLT-Api-Key": key, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: unknown }) | null;
  if (!response.ok || !payload) {
    console.error(`World API ${path} failed: ${response.status}`);
    const retryable = response.status === 429 || response.status >= 500;
    throw new ApiError(
      retryable ? 503 : 502,
      retryable ? "World generation is busy. The job will be retried." : "World generation rejected the request.",
    );
  }
  return payload;
}

/** A data URI from the queue's reference image becomes inline base64 media. */
export function mediaFrom(imageUrl: string): Media {
  const match = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/i.exec(imageUrl);
  if (match) return { source: "data_base64", data_base64: match[2], extension: match[1].replace("jpeg", "jpg") };
  return { source: "uri", uri: imageUrl };
}

export function generateWorld(
  key: string,
  input: { prompt: WorldPrompt; quality: Quality; name?: string; seed?: number },
) {
  return worldRequest<WorldOperation>(key, "/marble/v1/worlds:generate", {
    world_prompt: input.prompt,
    permission: { public: false },
    model: WORLD_MODELS[input.quality],
    ...(input.name ? { display_name: input.name.slice(0, 64) } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
  });
}

export function getWorldOperation(key: string, operationId: string) {
  return worldRequest<WorldOperation>(key, `/marble/v1/operations/${encodeURIComponent(operationId)}`);
}

const RESOLUTION_POINTS: Record<string, number> = { "100k": 100_000, "150k": 150_000, "500k": 500_000 };
/**
 * The splat to store: Draft keeps the 500k tier (the Draft budget), Final the
 * full resolution. Returns its URL and point count when the tier states it.
 */
export function pickSplat(urls: Record<string, string>, quality: Quality) {
  const order = quality === "draft" ? ["500k", "100k", "150k", "full_res"] : ["full_res", "500k", "150k", "100k"];
  const tier = order.find((t) => urls[t]) ?? Object.keys(urls)[0];
  return tier ? { url: urls[tier], tier, pointCount: RESOLUTION_POINTS[tier] ?? null } : null;
}
