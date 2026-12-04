/**
 * Tripo API v3 client (second mesh provider, #9). Shapes from Tripo's official
 * SDK, recorded in docs/providers.md ("Tripo"). Runs only once the register row
 * for tripo is confirmed; see worker/services/providers.ts.
 */
import { ApiError } from "../lib/errors";

const TRIPO_API = "https://openapi.tripo3d.ai";
const MODEL = "v3.1-20260211";

export interface TripoTask {
  task_id: string;
  status: "queued" | "running" | "success" | "failed" | "cancelled" | "banned" | "expired" | "unknown";
  progress?: number;
  error_msg?: string;
  output?: { model_url?: string; rendered_image_url?: string };
}

async function tripoRequest<T>(key: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${TRIPO_API}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = (await response.json().catch(() => null)) as {
    code?: number;
    data?: T;
    message?: string;
  } | null;
  if (!response.ok || !payload || payload.code !== 0 || !payload.data) {
    console.error(`Tripo ${path} failed: ${response.status} ${payload?.message ?? ""}`);
    const retryable = response.status === 429 || response.status >= 500;
    throw new ApiError(
      retryable ? 503 : 502,
      retryable ? "3D generation is busy. The job will be retried." : "3D generation rejected the request.",
    );
  }
  return payload.data;
}

export async function createTripoTask(
  key: string,
  params: { prompt: string; imageUrl?: string; texture: boolean; seed?: number },
): Promise<string> {
  const common = { model: MODEL, texture: params.texture, pbr: params.texture };
  const data = params.imageUrl
    ? await tripoRequest<{ task_id: string }>(key, "/v3/generation/image-to-model", {
        ...common,
        input: params.imageUrl,
      })
    : await tripoRequest<{ task_id: string }>(key, "/v3/generation/text-to-model", {
        ...common,
        prompt: params.prompt.slice(0, 1024),
        ...(params.seed !== undefined ? { model_seed: params.seed } : {}),
      });
  return data.task_id;
}

export function getTripoTask(key: string, id: string) {
  return tripoRequest<TripoTask>(key, `/v3/tasks/${encodeURIComponent(id)}`);
}
