/**
 * Provider adapters (#9). The queue consumer and the GenerationJob Durable
 * Object start and poll every job through the adapter registered for its kind
 * and provider. Only the Meshy adapters read MESHY_API_KEY; each adapter names
 * the secret it needs, and a job whose adapter secret is unset is refused with
 * 503 before its row is inserted.
 *
 * #12, #22, #23, #24 and #20 each add one job kind and one adapter here.
 */
import { assertExecution, executionRefused, HOSTED_OFF } from "./executionPolicy";
import type { Env } from "../env";
import type { Quality } from "../../shared/dress";
import { serviceUnavailable, capabilityRefused } from "../lib/errors";
import type { ProviderId } from "./providers";
import {
  createImageTo3DTask,
  createRefineTask,
  createTextTo3DTask,
  getImageTo3DTask,
  getTextTo3DTask,
  type MeshyTask,
} from "./meshy";
import {
  createTripoTask,
  getTripoTask,
  importTripoModel,
  segmentTripoModel,
  uploadTripoFile,
  type SegmentGranularity,
  type TripoTask,
} from "./tripo";
import { glbJson, glbParts } from "../../shared/glb-parts";
import { splitOps } from "../../shared/parts-split";
import { id as newId } from "../lib/ids";
import { generateWorld, getWorldOperation, mediaFrom, pickSplat, type WorldPrompt } from "./worldlabs";
import { ResultUnwanted, sceneAnswer, sceneRequest, SceneUnavailable, writeScene } from "./scene";
import { sam3dLayout } from "./sam3d";
import { blockoutSettings, type Scene, type SceneLog, type SceneOp } from "../../shared/scene";
import type { WorldParams } from "../../shared/world";
import { validateStoredSplat } from "../lib/splatAsset";
import { userRoot } from "../lib/storage-keys";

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
  /** A stored model the provider must receive as a file upload (#32). */
  file?: { blob: Blob; name: string };
  /** Signed URLs for a self-hosted worker (#31): read the input, write outputs. */
  host?: { imageUrl: string; uploadUrl: string; expiresAt: string };
}
/** Non-secret settings an adapter reads besides its key (#31: the endpoint URL). */
export interface AdapterConfig {
  endpoint?: string;
}
export interface TaskState {
  taskId: string;
  /** Adapter-defined stage, e.g. Meshy preview → refine. */
  stage: string;
  quality: Quality | null;
  /** Present when polled by the GenerationJob object. */
  jobId?: string;
  userId?: string;
}
export interface Output {
  /** Download URL; or leave empty and give body or storedKey. */
  url: string;
  /** Inline content to store as is (#31: the layout JSON). */
  body?: string;
  /** Already in R2 under the job's prefix (#31: uploaded by the host). */
  storedKey?: string;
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
  /** Env var holding the endpoint URL of a self-hosted provider (#31). */
  endpoint?: SecretName;
  /** Needs PUBLIC_ORIGIN to sign host file URLs (#31). */
  hostAccess?: boolean;
  start(key: string, input: StartInput, config: AdapterConfig): Promise<TaskState>;
  poll(key: string, state: TaskState, config: AdapterConfig): Promise<PollResult>;
  /** Best effort: stop the provider task when the job is cancelled. */
  cancel?(key: string, state: TaskState, config: AdapterConfig): Promise<void>;
  /**
   * Optional R2 prefix for outputs; default users/{userId}/models/{jobId}.
   * A prefix ending in "/" stores files as {prefix}{role or format}.{format}.
   */
  prefix?(job: { userId: string; jobId: string; objectId?: string | null }): string;
  /**
   * After outputs are stored and the row succeeded (e.g. write a world node).
   * Returns only when the result is in the scene: the job is charged then.
   */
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
/** Every adapter registered for a kind (#22 picks the image_layout host this way). */
export function adaptersForKind(kind: string) {
  return Array.from(adapters.values()).filter((a) => a.kind === kind);
}
/** Every registered adapter (the operations overview reports configuration per provider). */
export function allAdapters() {
  return Array.from(adapters.values());
}
/** What is missing for an adapter to run on this deployment, or null. */
export function adapterProblem(env: Env, adapter: ProviderAdapter): string | null {
  if (executionRefused(env, adapter.provider)) return HOSTED_OFF;
  const missing = [adapter.secret, adapter.endpoint, adapter.hostAccess ? "PUBLIC_ORIGIN" : undefined, adapter.hostAccess ? "SESSION_SECRET" : undefined].filter(
    (name): name is string => !!name && !(env as unknown as Record<string, string | undefined>)[name],
  );
  return missing.length ? `${adapter.provider} generation is not configured (${missing.join(", ")} not set)` : null;
}
export function adapterConfig(env: Env, adapter: ProviderAdapter): AdapterConfig {
  return adapter.endpoint ? { endpoint: env[adapter.endpoint] as string | undefined } : {};
}

/** The adapter and its secret, or a 503 naming what is not configured. */
export function requireAdapter(env: Env, kind: string, provider: string) {
  const adapter = findAdapter(kind, provider);
  if (!adapter)
    throw serviceUnavailable(`No ${kind} adapter for provider ${provider}`);
  assertExecution(env, provider, `generation.${kind}.${provider}`);
  const problem = adapterProblem(env, adapter);
  if (problem) throw capabilityRefused(problem, `generation.${kind}.${provider}`, "setting_missing");
  return { adapter, secret: env[adapter.secret] as string };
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
  async poll(key, state, config) {
    const result = await meshyPrompt.poll(key, {
      ...state,
      stage: state.stage === "refine" ? "text" : state.stage,
    }, config);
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
    const failure = tripoFailed(task);
    if (failure) return failure;
    return { status: "running", progress: task.progress ?? 0 };
  },
};

const TRIPO_FAILED = ["failed", "cancelled", "banned", "expired", "unknown"];
const tripoFailed = (task: TripoTask) =>
  TRIPO_FAILED.includes(task.status)
    ? { status: "failed" as const, error: task.error_msg || `Tripo task ${task.status}` }
    : null;

export interface SegmentationRequest {
  /** The object's GLB at the time of the request (R2 key). */
  assetKey: string;
  granularity: SegmentGranularity;
  /** Tripo task that generated assetKey, when it came from a Tripo job. */
  sourceTaskId?: string | null;
}

/**
 * Split into parts (#32) on Tripo: upload the object's GLB, import it, then
 * segment it. A GLB Tripo generated skips the upload and import. The stage
 * carries the granularity so the import step can start the segment task.
 * finish() reads the segmented GLB's parts and writes them under the object.
 */
export const tripoSegmentation: ProviderAdapter = {
  kind: "segmentation",
  provider: "tripo",
  secret: "TRIPO_API_KEY",
  async start(key, input) {
    const request = input.request as unknown as SegmentationRequest;
    if (request.sourceTaskId)
      return {
        taskId: await segmentTripoModel(key, request.sourceTaskId, request.granularity),
        stage: "segment",
        quality: input.quality,
      };
    if (!input.file) throw new Error("Segmentation needs the object's model file");
    const token = await uploadTripoFile(key, input.file.blob, input.file.name);
    return {
      taskId: await importTripoModel(key, token),
      stage: `import:${request.granularity}`,
      quality: input.quality,
    };
  },
  async poll(key, state) {
    const task = await getTripoTask(key, state.taskId);
    const failure = tripoFailed(task);
    if (failure) return failure;
    if (state.stage.startsWith("import:")) {
      if (task.status !== "success") return { status: "running", progress: Math.round((task.progress ?? 0) / 4) };
      const granularity = state.stage.slice("import:".length) as SegmentGranularity;
      return {
        status: "running",
        progress: 25,
        next: { taskId: await segmentTripoModel(key, state.taskId, granularity), stage: "segment" },
      };
    }
    if (task.status !== "success") return { status: "running", progress: 25 + Math.round(((task.progress ?? 0) * 3) / 4) };
    const url = task.output?.model_url;
    if (!url) return { status: "failed", error: "Tripo returned no segmented model" };
    return {
      status: "succeeded",
      progress: 100,
      outputs: [
        { url, format: "glb" },
        ...(typeof task.credits_consumed === "number" && Number.isFinite(task.credits_consumed) && task.credits_consumed >= 0
          ? [{ url: "", role: "accounting", format: "json", body: JSON.stringify({ provider: "tripo", taskId: task.task_id, providerCredits: task.credits_consumed, ...(task.currency === "USD" && typeof task.cost_amount === "string" && /^\d+(?:\.\d+)?$/.test(task.cost_amount) ? { amount: task.cost_amount, currency: task.currency } : {}), source: "task.credits_consumed" }) }]
          : []),
      ],
      thumbnailUrl: task.output?.rendered_image_url,
    };
  },
  async finish(env, job, stored) {
    await applySegmentation(env, job, stored.byRole.glb ?? stored.primary, job.finishing?.at);
  },
};

/** Largest segmented GLB read back to find its parts. */
export const MAX_SEGMENTED_BYTES = 100 * 1024 * 1024;

/**
 * A lock stops a person's edit by accident, not the result they asked for. Every
 * lock in the way is set again in the same step, so nobody sees it open.
 */
function throughLocks(scene: Scene, ops: SceneOp[]): SceneOp[] {
  const filled = new Set(ops.flatMap((op) => (op.type === "set params" ? [op.id] : [])));
  const locks: SceneOp[] = scene.objects.filter((o) => o.locked && filled.has(o.id)).map((o) => ({ type: "set locked", id: o.id, locked: true }));
  const blockout = blockoutSettings(scene);
  if (blockout.structureLocked) locks.push({ type: "set scene setting", key: "blockout", value: blockout });
  const open = locks.map((op) =>
    op.type === "set locked" ? { ...op, locked: false } : ({ ...op, value: { ...blockout, structureLocked: false } } as SceneOp));
  return [...open, ...ops, ...locks];
}

/**
 * The scene's saved changes, oldest first. Only the latest are kept: `cut` when
 * they do not reach back before `since`, so an edit after it may be missing.
 */
async function sceneLog(env: Env, userId: string, sceneId: string, since: string) {
  const read = await sceneAnswer(sceneRequest(env, userId, sceneId, "/log"));
  const log = (await read.json()) as SceneLog[];
  return { log, cut: log.length > 0 && log[0].time >= since };
}

/**
 * Write a finished segmentation into the scene: the segmented GLB becomes the
 * object's asset and each mesh becomes a part. Refused when the object is gone
 * or its asset changed while the job ran. Tries once more on a revision race.
 * A part that is locked, or that a person moved since the split finished
 * (`since`), keeps its place. When the history no longer shows who moved what,
 * every part that is there keeps its place.
 */
export async function applySegmentation(
  env: Env,
  job: { jobId: string; userId: string; sceneId: string | null; objectId: string | null },
  key: string | null,
  since?: string,
) {
  if (!job.sceneId || !job.objectId || !key) return;
  const row = await env.DB.prepare("SELECT request_json FROM generation_jobs WHERE id = ?")
    .bind(job.jobId)
    .first<{ request_json: string | null }>();
  const request = (JSON.parse(row?.request_json ?? "{}") as { request?: SegmentationRequest }).request;
  const object = await env.BUCKET.get(key);
  if (!object) throw new Error("Segmented model is missing");
  if (object.size > MAX_SEGMENTED_BYTES) throw new Error("Segmented model is too large to read");
  const parts = glbParts(glbJson(new Uint8Array(await object.arrayBuffer())));
  let refused: number | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await sceneAnswer(sceneRequest(env, job.userId, job.sceneId, "/snapshot"));
    const scene = (await read.json()) as Scene;
    // Nobody edited in between, so the scene refuses the split itself, every time.
    if (scene.revision === refused) throw new ResultUnwanted("The scene does not take these parts");
    const target = scene.objects.find((o) => o.id === job.objectId);
    if (!target) throw new ResultUnwanted("The object was removed before the split was finished");
    if (request && target.asset !== request.assetKey && target.asset !== key)
      throw new ResultUnwanted("The model was replaced before the split was finished");
    const places = (op: SceneOp) => op.type === "move" || op.type === "resize" || op.type === "rotate" || op.type === "reparent";
    const { log, cut } = since ? await sceneLog(env, job.userId, job.sceneId, since) : { log: [], cut: false };
    const edits = log.filter((e) => e.time >= since!).flatMap((e) => e.ops);
    const kept = new Set(edits.flatMap((op) => (op.type === "add" ? [op.object.id] : places(op) && "id" in op ? [op.id] : [])));
    for (const o of scene.objects) if (cut || o.locked || blockoutSettings(scene).structureLocked) kept.add(o.id);
    const ops = splitOps(scene.objects, target, parts, key, () => newId("part")).filter((op) => !(places(op) && "id" in op && kept.has(op.id)));
    const response = await sceneAnswer(writeScene(
      env,
      job.userId,
      job.sceneId,
      { baseRevision: scene.revision, ops: throughLocks(scene, ops) },
      "parts",
      "generated asset",
    ));
    if (response.ok) return;
    if (response.status !== 409) throw new Error(`Segmentation write refused: ${response.status}`);
    refused = scene.revision;
  }
  throw new SceneUnavailable("The scene kept changing");
}

/**
 * Write a world node's params through the scene's Durable Object, so open
 * editors receive it, also when the node is locked. Tries once more on a
 * revision race. False when the node is gone or belongs to a newer request; it
 * is left alone then. With `since`, placement a person changed after that time
 * is kept.
 */
export async function updateWorldNode(
  env: Env,
  userId: string,
  sceneId: string,
  objectId: string,
  change: Partial<WorldParams>,
  status?: Scene["objects"][number]["status"],
  sourceJobId?: string,
  since?: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await sceneAnswer(sceneRequest(env, userId, sceneId, "/snapshot"));
    const scene = (await read.json()) as Scene;
    const node = scene.objects.find(
      (o) => o.id === objectId && o.kind === "world",
    );
    if (!node) return false;
    // A supplied tag identifies the request being patched, not a new tag to
    // install. Creation failures must not revert a later scene request.
    if (
      change.generationTag !== undefined &&
      node.params.generationTag !== change.generationTag
    )
      return false;
    if (sourceJobId) {
      const source = await env.DB.prepare(
        "SELECT request_json FROM generation_jobs WHERE id = ? AND user_id = ? AND scene_id = ? AND object_id = ? AND kind = 'world'",
      )
        .bind(sourceJobId, userId, sceneId, objectId)
        .first<{ request_json: string | null }>();
      if (!source) return false;
      let tag: string | undefined;
      try {
        tag = (
          JSON.parse(source.request_json ?? "{}") as {
            request?: { generationTag?: string };
          }
        ).request?.generationTag;
      } catch {
        return false;
      }
      if (tag) {
        // The scene commit and D1 insert are separate operations. A current
        // tag takes precedence even if an older request inserted its row last.
        if (node.params.generationTag !== tag) return false;
      } else {
        // Historical untagged requests retain the conservative latest-job
        // fallback and can never replace a node with a modern request tag.
        if (node.params.generationTag) return false;
        const latest = await env.DB.prepare(
          "SELECT id FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND object_id = ? AND kind = 'world' ORDER BY rowid DESC LIMIT 1",
        )
          .bind(userId, sceneId, objectId)
          .first<{ id: string }>();
        if (latest?.id !== sourceJobId) return false;
      }
    }
    const kept = since ? await placedSince(env, userId, sceneId, node, since) : {};
    const response = await sceneAnswer(writeScene(
      env,
      userId,
      sceneId,
      {
        baseRevision: scene.revision,
        ops: throughLocks(scene, [
          {
            type: "set params",
            id: objectId,
            params: { ...node.params, ...change, ...kept },
          },
          ...(status
            ? [{ type: "set status" as const, id: objectId, status }]
            : []),
        ]),
      },
      "worlds",
      "generated asset",
    ));
    if (response.ok) return true;
    if (response.status !== 409)
      throw new Error(`World node update refused: ${response.status}`);
  }
  throw new SceneUnavailable("The scene kept changing");
}

/**
 * The world's placement that differs from what it was at `since`, as it is now.
 * When the history no longer tells what it was, all that is set is kept.
 */
async function placedSince(env: Env, userId: string, sceneId: string, node: Scene["objects"][number], since: string) {
  const { log, cut } = await sceneLog(env, userId, sceneId, since);
  const params = (entries: SceneLog[]) => entries.flatMap((entry) => entry.ops)
    .flatMap((op) => (op.type === "add" && op.object.id === node.id ? [op.object.params] : op.type === "set params" && op.id === node.id ? [op.params] : []));
  if (!cut && !params(log.filter((entry) => entry.time >= since)).length) return {};
  const before = params(log.filter((entry) => entry.time < since)).at(-1) as Partial<WorldParams> | undefined;
  const now = node.params as Partial<WorldParams>;
  return Object.fromEntries((["metricScale", "groundOffset", "flipY"] as const)
    .filter((field) => (now[field] ?? null) !== (before?.[field] ?? null))
    .map((field) => [field, now[field]]));
}

/** World Labs World API: one world per job (#12). Never reads MESHY_API_KEY. */
export const worldlabsWorld: ProviderAdapter = {
  kind: "world",
  provider: "worldlabs",
  secret: "WORLDLABS_API_KEY",
  async start(key, input) {
    const request = (input.request ?? {}) as {
      source?: string;
      textPrompt?: string;
      name?: string;
    };
    const quality = input.quality ?? "draft";
    let prompt: WorldPrompt;
    if (request.source === "image" || request.source === "panorama") {
      if (!input.imageUrl) throw new Error("World image source needs an image");
      prompt = {
        type: "image",
        image_prompt: mediaFrom(input.imageUrl),
        is_pano: request.source === "panorama",
        ...(input.prompt ? { text_prompt: input.prompt } : {}),
      };
    } else
      prompt = {
        type: "text",
        text_prompt: request.textPrompt ?? input.prompt,
      };
    const operation = await generateWorld(key, {
      prompt,
      quality,
      name: request.name,
      seed: input.seed,
    });
    return { taskId: operation.operation_id, stage: "generate", quality };
  },
  async poll(key, state) {
    const op = await getWorldOperation(key, state.taskId);
    if (op.error)
      return {
        status: "failed",
        error: op.error.message || "World generation failed",
      };
    if (!op.done) {
      const p = op.metadata?.progress;
      return {
        status: "running",
        progress: typeof p === "number" ? p : (p?.percent ?? 0),
      };
    }
    const assets = op.response?.assets;
    const splat = pickSplat(
      assets?.splats?.spz_urls ?? {},
      state.quality ?? "draft",
    );
    if (!splat)
      return { status: "failed", error: "World API returned no splat" };
    const outputs: Output[] = [
      { url: splat.url, format: "spz", role: "splat" },
    ];
    if (assets?.mesh?.collider_mesh_url)
      outputs.push({
        url: assets.mesh.collider_mesh_url,
        format: "glb",
        role: "collider",
      });
    const mesh = assets?.mesh?.hq_mesh_url ?? assets?.mesh?.full_res_mesh_url;
    if (mesh) outputs.push({ url: mesh, format: "glb", role: "mesh" });
    const providerCredits = op.cost?.total_credits;
    if (
      typeof providerCredits === "number" &&
      Number.isFinite(providerCredits) &&
      providerCredits >= 0
    )
      outputs.push({
        url: "",
        role: "accounting",
        format: "json",
        body: JSON.stringify({
          provider: "worldlabs",
          operationId: op.operation_id,
          providerCredits,
          unit: "World API credits",
          source: "operation.cost.total_credits",
        }),
      });
    return {
      status: "succeeded",
      progress: 100,
      outputs,
      thumbnailUrl: assets?.thumbnail_url,
      meta: {
        pointCount: splat.pointCount,
        tier: splat.tier,
        worldId: op.response?.world_id,
        // Settled provider accounting, separate from Scenographist credit quotes.
        providerCredits:
          typeof providerCredits === "number" &&
          Number.isFinite(providerCredits) &&
          providerCredits >= 0
            ? providerCredits
            : null,
        // Placement in metres (World API semantics_metadata).
        metricScale:
          assets?.splats?.semantics_metadata?.metric_scale_factor ?? null,
        groundOffset:
          assets?.splats?.semantics_metadata?.ground_plane_offset ?? null,
      },
    };
  },
  prefix: (job) =>
    `${userRoot(job.userId)}worlds/${job.objectId ?? "world"}/${job.jobId}/`,
  async finish(env, job, stored, result) {
    if (!job.sceneId || !job.objectId) return;
    const splatKey = stored.byRole.splat ?? null;
    const finite = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) ? v : null;
    const scale = finite(result.meta?.metricScale),
      offset = finite(result.meta?.groundOffset);
    // The full-resolution tier states no count: read it from the file header.
    const pointCount = splatKey
      ? await validateStoredSplat(env, splatKey)
      : null;
    const written = await updateWorldNode(
      env,
      job.userId,
      job.sceneId,
      job.objectId,
      {
        state: "succeeded",
        error: null,
        splatKey,
        splatFormat: splatKey ? splatKey.split(".").pop()! : null,
        colliderKey: stored.byRole.collider ?? null,
        meshKey: stored.byRole.mesh ?? null,
        byteSize: splatKey ? (stored.bytes[splatKey] ?? null) : null,
        pointCount,
        // Without meta the provider's placement is unknown: keep the node's own.
        ...(result.meta
          ? {
              metricScale:
                scale !== null && scale > 0 && scale <= 100000 ? scale : null,
              groundOffset:
                offset !== null && Math.abs(offset) <= 1000 ? offset : null,
              flipY: true,
            }
          : {}),
        // Kept apart from the editable groundOffset for "Align ground" (#162).
        // Never a person's edit, so an earlier run's value is not kept.
        providerGroundOffset:
          offset !== null && Math.abs(offset) <= 1000 ? offset : null,
      },
      job.quality ?? "draft",
      job.jobId,
      job.finishing?.at,
    );
    if (!written) throw new ResultUnwanted("The World was removed or replaced before it was finished");
  },
  async failed(env, job, reason) {
    if (!job.sceneId || !job.objectId) return;
    await updateWorldNode(
      env,
      job.userId,
      job.sceneId,
      job.objectId,
      { state: "failed", error: reason.slice(0, 500) },
      undefined,
      job.jobId,
    );
  },
};

registerAdapter(meshyPrompt);
registerAdapter(meshyObject);
registerAdapter(tripoObject);
registerAdapter(worldlabsWorld);
registerAdapter(tripoSegmentation);
registerAdapter(sam3dLayout);

/** Content types for stored outputs; unknown formats are stored as bytes. */
export const contentTypes: Record<string, string> = {
  json: "application/json",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  obj: "model/obj",
  fbx: "application/octet-stream",
  usdz: "model/vnd.usdz+zip",
  stl: "model/stl",
  ply: "application/octet-stream",
  spz: "application/octet-stream",
  splat: "application/octet-stream",
  ksplat: "application/octet-stream",
  sog: "application/octet-stream",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
