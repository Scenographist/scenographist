/**
 * One object's generation job (#9). The dress routes and the command rail's
 * regenerate tool (#11) both build a job here, so the prompt, provider mapping
 * and candidate numbering have one implementation.
 */
import type { Env } from "../env";
import { badRequest } from "../lib/errors";
import { buildObjectPrompt, OBJECT_PROMPT_LIMIT } from "./generation";
import type { JobRow } from "../db/rows";
import { requiresReconciliation } from "../lib/job-reconciliation";
import { insertJob, objectJobs, regenerateObject, type JobInput } from "./jobs";
import { priceFor } from "./pricing";
import type { ProviderId } from "./providers";
import { dressSettings, UNDRESSED_KINDS, type Quality } from "../../shared/dress";
import { paletteConstraint, type Scene, type SceneObject } from "../../shared/scene";
import { ownsKey } from "../lib/storage-keys";

/** One mapping from quality to provider; a per-object override wins. */
export const QUALITY_PROVIDER: Record<Quality, ProviderId> = { draft: "meshy", final: "meshy" };
export const providerFor = (quality: Quality, override?: ProviderId) =>
  override ?? QUALITY_PROVIDER[quality];

export interface ObjectJobInput {
  quality: Quality;
  provider?: ProviderId;
  prompt?: string;
  referenceKey?: string | null;
}

/** The object, or 400 when it is missing or is a kind that is not dressed. */
export function dressableObject(scene: Scene, objectId: string) {
  const object = scene.objects.find((o) => o.id === objectId);
  if (!object) throw badRequest(`Object not found: ${objectId}`);
  if (UNDRESSED_KINDS.has(object.kind))
    throw badRequest(`${object.name} is a ${object.kind} and is not dressed`);
  return object;
}

const PALETTE_SENTENCE = /\s*Use only these materials: .*?\.(?=\s|$)/g;
/**
 * #23: a locked palette constrains every new object generation in the scene.
 * Any earlier constraint sentence is replaced by the scene's current one (or
 * dropped when the palette is unlocked); the lead is shortened, never the
 * constraint, to stay within the provider's prompt limit.
 */
export function withPalette(prompt: string, scene: Pick<Scene, "settings">) {
  const base = prompt.replace(PALETTE_SENTENCE, "").trim();
  const constraint = paletteConstraint(scene);
  if (!constraint) return base;
  const room = Math.max(0, OBJECT_PROMPT_LIMIT - constraint.length - 1);
  return `${base.length > room ? `${base.slice(0, Math.max(0, room - 1))}…` : base} ${constraint}`.trim();
}

export function objectJob(
  userId: string,
  scene: Scene,
  object: SceneObject,
  input: ObjectJobInput,
  batchId: string | null,
) {
  const provider = providerFor(input.quality, input.provider);
  if (input.referenceKey && !ownsKey(userId, input.referenceKey))
    throw badRequest("Reference image must belong to you");
  const prompt = input.prompt ?? buildObjectPrompt(object, dressSettings(scene).style);
  const sent = withPalette(prompt, scene);
  return {
    userId,
    projectId: scene.projectId,
    sceneId: scene.id,
    objectId: object.id,
    batchId,
    prompt,
    request: {
      kind: "object" as const,
      userId,
      provider,
      quality: input.quality,
      sceneId: scene.id,
      objectId: object.id,
      prompt: sent.slice(0, OBJECT_PROMPT_LIMIT),
      referenceKey: input.referenceKey ?? null,
    },
  };
}

export async function nextCandidate(env: Env, userId: string, sceneId: string, objectId: string) {
  const row = await env.DB.prepare(
    "SELECT MAX(candidate_index) AS n FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND object_id = ?",
  )
    .bind(userId, sceneId, objectId)
    .first<{ n: number | null }>();
  return (row?.n ?? -1) + 1;
}

type PlannedJob = ReturnType<typeof objectJob> & { candidateIndex: number };
/** Two equal requests for the same place in the strip are one job, also when they arrive at once. */
export const dressOperation = (p: PlannedJob) => `dress:${p.candidateIndex}:${JSON.stringify(p.request)}`;

/**
 * Finds the job that already runs or ran exactly this request: same object, size,
 * prompt, quality and provider. Read the candidate index before this, so that a
 * job saved in between is either found here or has the same operation.
 */
export async function earlierDress(env: Env, userId: string, sceneId: string) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM generation_jobs WHERE user_id = ? AND scene_id = ? AND kind = 'object' AND superseded_by IS NULL
       AND request_json IS NOT NULL ORDER BY created_at`,
  ).bind(userId, sceneId).all<JobRow>();
  const jobs = new Map(results
    .filter((r) => r.status === "queued" || r.status === "running" || r.status === "succeeded" || requiresReconciliation(r))
    .map((r) => [r.request_json, r]));
  return (request: PlannedJob["request"]) => jobs.get(JSON.stringify(request));
}

export async function dressObject(
  env: Env,
  userId: string,
  scene: Scene,
  object: SceneObject,
  input: ObjectJobInput,
  action: Pick<JobInput, "operation" | "confirm" | "batchId"> = {},
) {
  const planned = {
    ...objectJob(userId, scene, object, input, null),
    candidateIndex: await nextCandidate(env, userId, scene.id, object.id),
  };
  return insertJob(env, { ...planned, ...action, operation: action.operation ?? dressOperation(planned) });
}

/**
 * The provider a new candidate for this object would use: the latest job's
 * provider when it has one, else the quality mapping. The rail prices with it.
 */
export async function candidateProvider(env: Env, userId: string, sceneId: string, objectId: string, quality: Quality) {
  const [latest] = await objectJobs(env, userId, sceneId, objectId);
  return (latest?.kind === "object" && latest.provider ? latest.provider : providerFor(quality)) as ProviderId;
}
export async function candidatePrice(env: Env, userId: string, sceneId: string, objectId: string, quality: Quality) {
  const provider = await candidateProvider(env, userId, sceneId, objectId, quality);
  return { credits: priceFor("object", provider, quality).credits, provider };
}

/** A new candidate: from the latest request when there is one, else a first dress. */
export async function newCandidate(
  env: Env,
  userId: string,
  scene: Scene,
  object: SceneObject,
  input: { quality: Quality; prompt?: string },
  action: Pick<JobInput, "operation" | "confirm" | "batchId"> = {},
) {
  const [latest] = await objectJobs(env, userId, scene.id, object.id);
  if (latest?.kind === "object") {
    // The stored request carries the palette as it was; apply the current one.
    const base = input.prompt ?? latest.prompt;
    const prompt = base ? withPalette(base, scene) : undefined;
    return regenerateObject(env, userId, scene.id, object.id, {
      ...input,
      ...(prompt && prompt !== latest.prompt ? { prompt } : {}),
    }, action);
  }
  return dressObject(env, userId, scene, object, input, action);
}
