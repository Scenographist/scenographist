/**
 * Meshy text-to-3D and image-to-3D.
 *
 * Workers AI has no 3D model in its catalog, so this is a third-party call.
 * Terms, licence and price are recorded in the provider register
 * (docs/providers.md, "Meshy"; worker/services/providers.ts), not here.
 *
 * Generation takes minutes, so nothing here is called on the request path: the
 * queue consumer starts the task and a Durable Object alarm polls it.
 */
import { ApiError } from "../lib/errors";

const MESHY_API = "https://api.meshy.ai/openapi";

export type MeshyStatus = "PENDING" | "IN_PROGRESS" | "SUCCEEDED" | "FAILED" | "CANCELED";

export interface MeshyTask {
  id: string;
  status: MeshyStatus;
  progress?: number;
  model_urls?: {
    glb?: string;
    fbx?: string;
    obj?: string;
    usdz?: string;
  };
  thumbnail_url?: string;
  task_error?: { message?: string };
}

async function meshyRequest<T>(
  apiKey: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetch(`${MESHY_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });

  if (!response.ok) {
    const detail = await response.text();
    console.error(`Meshy ${path} failed: ${response.status} ${detail}`);
    // 429 and 5xx are worth retrying; a 4xx means the request itself is wrong.
    const retryable = response.status === 429 || response.status >= 500;
    throw new ApiError(
      retryable ? 503 : 502,
      retryable
        ? "3D generation is busy. The job will be retried."
        : "3D generation rejected the request.",
    );
  }

  return (await response.json()) as T;
}

/** Start a text-to-3D task. Returns the provider's task id to poll. */
export async function createTextTo3DTask(
  apiKey: string,
  params: { prompt: string; artStyle?: "realistic" | "sculpture"; seed?: number },
): Promise<string> {
  const result = await meshyRequest<{ result: string }>(apiKey, "/v2/text-to-3d", {
    method: "POST",
    body: {
      mode: "preview",
      prompt: params.prompt.slice(0, 600),
      art_style: params.artStyle ?? "realistic",
      should_remesh: true,
      ...(params.seed !== undefined ? { seed: params.seed } : {}),
    },
  });
  return result.result;
}

/** Texture a finished preview task (Final quality). */
export async function createRefineTask(apiKey: string, previewTaskId: string): Promise<string> {
  const result = await meshyRequest<{ result: string }>(apiKey, "/v2/text-to-3d", {
    method: "POST",
    body: { mode: "refine", preview_task_id: previewTaskId, enable_pbr: true },
  });
  return result.result;
}

/** Start an image-to-3D task from a publicly reachable image URL or data URI. */
export async function createImageTo3DTask(
  apiKey: string,
  params: { imageUrl: string },
): Promise<string> {
  const result = await meshyRequest<{ result: string }>(apiKey, "/v1/image-to-3d", {
    method: "POST",
    body: {
      image_url: params.imageUrl,
      enable_pbr: true,
      should_remesh: true,
    },
  });
  return result.result;
}

export async function getTextTo3DTask(apiKey: string, taskId: string): Promise<MeshyTask> {
  return meshyRequest<MeshyTask>(apiKey, `/v2/text-to-3d/${taskId}`);
}

export async function getImageTo3DTask(apiKey: string, taskId: string): Promise<MeshyTask> {
  return meshyRequest<MeshyTask>(apiKey, `/v1/image-to-3d/${taskId}`);
}
