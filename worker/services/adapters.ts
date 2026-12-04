/**
 * Provider adapters (#9). The queue consumer and the GenerationJob Durable
 * Object start and poll every job through the adapter registered for its kind
 * and provider. Only the Meshy adapters read MESHY_API_KEY; each adapter names
 * the secret it needs, and a job whose adapter secret is unset is refused with
 * 503 before its row is inserted.
 *
 * #12, #22, #23, #24 and #20 each add one job kind and one adapter here.
 */
import type { Env } from "../env";
import type { Quality } from "../../shared/dress";
import { serviceUnavailable } from "../lib/errors";
import type { ProviderId } from "./providers";
import {
  createImageTo3DTask,
  createRefineTask,
  createTextTo3DTask,
  getImageTo3DTask,
  getTextTo3DTask,
  type MeshyTask,
} from "./meshy";
import { createTripoTask, getTripoTask } from "./tripo";

export type SecretName = Exclude<
  {
    [K in keyof Env]-?: Env[K] extends string | undefined ? K : never;
  }[keyof Env],
  undefined
>;

export interface StartInput {
  jobId: string;
  userId: string;
  prompt: string;
  quality: Quality | null;
  seed?: number;
  /** A reference image the provider accepts (a data URI or public URL). */
  imageUrl?: string;
  /** Kind-specific request (a world's source, a layout). */
  request?: Record<string, unknown>;
}
export interface TaskState {
  taskId: string;
  /** Adapter-defined stage, e.g. Meshy preview → refine. */
  stage: string;
  quality: Quality | null;
}
export interface Output {
  url: string;
  /** File format as returned: glb, fbx, obj, usdz, spz, ply ... */
  format: string;
  /** Role of the file when an adapter returns several (splat, collider). */
  role?: string;
}
export interface PollResult {
  status: "running" | "succeeded" | "failed";
  progress?: number;
  outputs?: Output[];
  thumbnailUrl?: string;
  error?: string;
  /** Chain a follow-up task (Final refines its Draft preview). */
  next?: { taskId: string; stage: string };
  meta?: Record<string, unknown>;
}
export interface ProviderAdapter {
  kind: string;
  provider: ProviderId;
  secret: SecretName;
  start(key: string, input: StartInput): Promise<TaskState>;
  poll(key: string, state: TaskState): Promise<PollResult>;
  /**
   * Optional R2 prefix for outputs; default users/{userId}/models/{jobId}.
   * A prefix ending in "/" stores files as {prefix}{role or format}.{format}.
   */
  prefix?(job: { userId: string; jobId: string; objectId?: string | null }): string;
  /** After outputs are stored and the row succeeded (e.g. write a world node). */
  finish?(
    env: Env,
    job: import("../durable/GenerationJob").JobState,
    stored: import("../durable/GenerationJob").StoredOutputs,
    result: PollResult,
  ): Promise<void>;
  /** After the row is marked failed. */
  failed?(
    env: Env,
    job: import("../durable/GenerationJob").JobState,
    reason: string,
  ): Promise<void>;
}

const adapters = new Map<string, ProviderAdapter>();
const keyOf = (kind: string, provider: string) => `${kind}:${provider}`;

/** Register an adapter. Returns a function that restores the previous one (tests). */
export function registerAdapter(adapter: ProviderAdapter) {
  const key = keyOf(adapter.kind, adapter.provider),
    previous = adapters.get(key);
  adapters.set(key, adapter);
  return () => {
    if (previous) adapters.set(key, previous);
    else adapters.delete(key);
  };
}
export function findAdapter(kind: string, provider: string) {
  return adapters.get(keyOf(kind, provider));
}
/** The adapter and its secret, or a 503 naming what is not configured. */
export function requireAdapter(env: Env, kind: string, provider: string) {
  const adapter = findAdapter(kind, provider);
  if (!adapter)
    throw serviceUnavailable(`No ${kind} adapter for provider ${provider}`);
  const secret = env[adapter.secret] as string | undefined;
  if (!secret)
    throw serviceUnavailable(
      `${provider} generation is not configured (${adapter.secret} is not set)`,
    );
  return { adapter, secret };
}

function meshyResult(task: MeshyTask): PollResult {
  if (task.status === "FAILED" || task.status === "CANCELED")
    return {
      status: "failed",
      error: task.task_error?.message || `Meshy task ${task.status.toLowerCase()}`,
    };
  if (task.status !== "SUCCEEDED")
    return { status: "running", progress: task.progress ?? 0 };
  const outputs = Object.entries(task.model_urls ?? {})
    .filter(([, url]) => !!url)
    .map(([format, url]) => ({ url: url!, format }));
  if (!outputs.length) return { status: "failed", error: "Meshy returned no model" };
  return {
    status: "succeeded",
    progress: 100,
    outputs,
    thumbnailUrl: task.thumbnail_url,
  };
}

/** Whole-prompt 3D/CAD jobs from /api/generate and /api/iterate. */
const meshyPrompt: ProviderAdapter = {
  kind: "prompt",
  provider: "meshy",
  secret: "MESHY_API_KEY",
  async start(key, input) {
    if (input.imageUrl)
      return {
        taskId: await createImageTo3DTask(key, { imageUrl: input.imageUrl }),
        stage: "image",
        quality: input.quality,
      };
    return {
      taskId: await createTextTo3DTask(key, { prompt: input.prompt, seed: input.seed }),
      stage: "text",
      quality: input.quality,
    };
  },
  async poll(key, state) {
    return meshyResult(
      state.stage === "image"
        ? await getImageTo3DTask(key, state.taskId)
        : await getTextTo3DTask(key, state.taskId),
    );
  },
};

/**
 * One scene object. Draft is a Meshy preview (untextured mesh); Final is the
 * preview followed by a refine (textured). A reference image goes to
 * image-to-3D, which returns a textured model in one task.
 */
const meshyObject: ProviderAdapter = {
  ...meshyPrompt,
  kind: "object",
  async poll(key, state) {
    const result = await meshyPrompt.poll(key, {
      ...state,
      stage: state.stage === "refine" ? "text" : state.stage,
    });
    if (state.stage === "text" && state.quality === "final") {
      if (result.status === "succeeded")
        return {
          status: "running",
          progress: 50,
          next: { taskId: await createRefineTask(key, state.taskId), stage: "refine" },
        };
      if (result.status === "running")
        return { ...result, progress: Math.round((result.progress ?? 0) / 2) };
    }
    if (state.stage === "refine" && result.status === "running")
      return { ...result, progress: 50 + Math.round((result.progress ?? 0) / 2) };
    return result;
  },
};

/** Tripo v3 text- and image-to-model. Draft is untextured, Final is textured. */
const tripoObject: ProviderAdapter = {
  kind: "object",
  provider: "tripo",
  secret: "TRIPO_API_KEY",
  async start(key, input) {
    return {
      taskId: await createTripoTask(key, {
        prompt: input.prompt,
        imageUrl: input.imageUrl,
        texture: input.quality === "final",
        seed: input.seed,
      }),
      stage: "task",
      quality: input.quality,
    };
  },
  async poll(key, state) {
    const task = await getTripoTask(key, state.taskId);
    if (task.status === "success") {
      const url = task.output?.model_url;
      if (!url) return { status: "failed", error: "Tripo returned no model" };
      return {
        status: "succeeded",
        progress: 100,
        outputs: [{ url, format: "glb" }],
        thumbnailUrl: task.output?.rendered_image_url,
      };
    }
    if (["failed", "cancelled", "banned", "expired", "unknown"].includes(task.status))
      return {
        status: "failed",
        error: task.error_msg || `Tripo task ${task.status}`,
      };
    return { status: "running", progress: task.progress ?? 0 };
  },
};

registerAdapter(meshyPrompt);
registerAdapter(meshyObject);
registerAdapter(tripoObject);

/** Content types for stored outputs; unknown formats are stored as bytes. */
export const contentTypes: Record<string, string> = {
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  obj: "model/obj",
  fbx: "application/octet-stream",
  usdz: "model/vnd.usdz+zip",
  stl: "model/stl",
  ply: "application/octet-stream",
  spz: "application/octet-stream",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
