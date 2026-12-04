/**
 * One object's generation job (#9). The dress routes and the command rail's
 * regenerate tool (#11) both build a job here, so the prompt, provider mapping
 * and candidate numbering have one implementation.
 */
import type { Env } from "../env";
import { badRequest } from "../lib/errors";
import { buildObjectPrompt } from "./generation";
import { insertJob, objectJobs, regenerateObject } from "./jobs";
import { priceFor } from "./pricing";
import type { ProviderId } from "./providers";
import { dressSettings, UNDRESSED_KINDS, type Quality } from "../../shared/dress";
import type { Scene, SceneObject } from "../../shared/scene";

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

export function objectJob(
  userId: string,
  scene: Scene,
  object: SceneObject,
  input: ObjectJobInput,
  batchId: string | null,
) {
  const provider = providerFor(input.quality, input.provider);
  if (input.referenceKey && (!input.referenceKey.startsWith(`users/${userId}/`) || input.referenceKey.includes("..")))
    throw badRequest("Reference image must belong to you");
  const prompt = input.prompt ?? buildObjectPrompt(object, dressSettings(scene).style);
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
      prompt: prompt.slice(0, 600),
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

export async function dressObject(
  env: Env,
  userId: string,
  scene: Scene,
  object: SceneObject,
  input: ObjectJobInput,
  batchId: string | null = null,
) {
  return insertJob(env, {
    ...objectJob(userId, scene, object, input, batchId),
    candidateIndex: await nextCandidate(env, userId, scene.id, object.id),
  });
}

/**
 * The provider a new candidate for this object would use: the latest job's
 * provider when it has one, else the quality mapping. The rail prices with it.
 */
export async function candidateProvider(env: Env, userId: string, sceneId: string, objectId: string, quality: Quality) {
  const [latest] = await objectJobs(env, userId, sceneId, objectId);
  return (latest?.kind === "object" && latest.provider ? latest.provider : providerFor(quality)) as ProviderId;
}
export async function candidateCredits(env: Env, userId: string, sceneId: string, objectId: string, quality: Quality) {
  return priceFor("object", await candidateProvider(env, userId, sceneId, objectId, quality), quality).credits;
}

/** A new candidate: from the latest request when there is one, else a first dress. */
export async function newCandidate(
  env: Env,
  userId: string,
  scene: Scene,
  object: SceneObject,
  input: { quality: Quality; prompt?: string },
) {
  const [latest] = await objectJobs(env, userId, scene.id, object.id);
  if (latest?.kind === "object")
    return regenerateObject(env, userId, scene.id, object.id, input);
  return dressObject(env, userId, scene, object, input);
}
