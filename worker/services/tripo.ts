/**
 * Tripo API v3 client (second mesh provider, #9). Shapes from Tripo's official
 * SDK, recorded in docs/providers.md ("Tripo"). Runs only once the register row
 * for tripo is confirmed; see worker/services/providers.ts.
 */
import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { providerJson, SubmissionUnknown } from "../lib/providerHttp";

const TRIPO_API = "https://openapi.tripo3d.ai";
const MODEL = "v3.1-20260211";

/** Local completion cannot renew the conservative task-ID reuse window. */
export async function recentTripoSource(db: Env["DB"], userId: string, assetKey: string) {
  const row = await db.prepare(
    `SELECT provider_job_id FROM generation_jobs
     WHERE user_id = ? AND provider = 'tripo' AND kind = 'object'
       AND status = 'succeeded' AND r2_key = ?
       AND julianday(created_at) > julianday('now', '-7 days')
       AND julianday(created_at) <= julianday('now')
       AND julianday(COALESCE(finished_at, created_at)) > julianday('now', '-7 days')
     ORDER BY created_at DESC LIMIT 1`,
  ).bind(userId, assetKey).first<{ provider_job_id: string | null }>();
  return row?.provider_job_id ?? null;
}

export interface TripoTask {
  task_id: string;
  status: "queued" | "running" | "success" | "failed" | "cancelled" | "banned" | "expired" | "unknown";
  progress?: number;
  credits_consumed?: number;
  cost_amount?: string;
  currency?: string;
  error_msg?: string;
  output?: { model_url?: string; rendered_image_url?: string };
}

async function tripoRequest<T>(
  key: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const payload = await providerJson<{ code?: number; data?: T }>(
    `${TRIPO_API}${path}`,
    {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    },
  );
  if (!payload || payload.code !== 0 || !payload.data) {
    if (body && payload?.code === 0) throw new SubmissionUnknown();
    throw new ApiError(422, "3D generation rejected the request.");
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

/* ---- Split into parts (#32): upload → import → segment ---- */

/** Segmentation model named in Tripo's SDK for POST /v3/mesh/segment. */
/** Public global API list price, checked at primary pricing/billing pages. */
export const SEGMENTATION_PROVIDER_QUOTE = { usd: 0.40, providerCredits: 40, checkedOn: "2026-12-08", source: "https://developers.tripo3d.ai/en/pricing" } as const;
export const SEGMENT_MODEL = "v2.0-20260430";
export type SegmentGranularity = "simple" | "balanced" | "detailed";
/** POST /v3/files takes files up to 50 MB; larger ones need a presigned PUT. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Multipart upload of one model file; returns Tripo's file_token. */
export async function uploadTripoFile(
  key: string,
  file: Blob,
  name: string,
): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES)
    throw new ApiError(400, "Models larger than 50 MB cannot be split");
  const form = new FormData();
  form.append("file", file, name);
  const payload = await providerJson<{
    code?: number;
    data?: { file_token?: string };
  }>(`${TRIPO_API}/v3/files`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  const token = payload?.data?.file_token;
  if (payload?.code !== 0 || typeof token !== "string" || !token) {
    if (payload?.code === 0) throw new SubmissionUnknown();
    throw new ApiError(422, "3D processing rejected the model.");
  }
  return token;
}

/** Import an uploaded model so later tasks can name it by task id. */
export async function importTripoModel(key: string, fileToken: string) {
  const data = await tripoRequest<{ task_id: string }>(key, "/v3/models/import", { input: fileToken });
  return data.task_id;
}

/** Segment a generated or imported model (a Tripo task id) into named parts. */
export async function segmentTripoModel(key: string, taskId: string, granularity: SegmentGranularity) {
  const data = await tripoRequest<{ task_id: string }>(key, "/v3/mesh/segment", {
    input: taskId,
    model: SEGMENT_MODEL,
    segmentation_granularity: granularity,
  });
  return data.task_id;
}
