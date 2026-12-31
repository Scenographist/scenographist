import type { Env } from "../env";
import type { Scene } from "../../shared/scene";
import { ApiError } from "../lib/errors";
import { sceneRequest } from "./scene";
import { liveProject, liveScene, liveSession } from "../db/deleted";

/** Repeat before submission and polling, which may initiate a paid next stage. */
export async function assertJobSource(
  env: Env,
  job: {
    jobId: string;
    userId: string;
    kind: string;
    sceneId?: string | null;
    objectId?: string | null;
    request?: Record<string, unknown>;
  },
) {
  if (await env.DB.prepare(`SELECT 1 FROM generation_jobs j WHERE j.id = ? AND j.user_id = ? AND j.session_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM project_chats s WHERE s.id = j.session_id AND s.user_id = j.user_id AND ${liveSession("s")})`).bind(job.jobId, job.userId).first())
    throw new ApiError(409, "The work session was removed");
  if (!job.sceneId) {
    // A job of a project alone stops with its project.
    if (await env.DB.prepare(`SELECT 1 FROM generation_jobs j WHERE j.id = ? AND j.user_id = ? AND NOT (${liveProject("j.project_id")})`).bind(job.jobId, job.userId).first())
      throw new ApiError(409, "The source project was removed");
    return;
  }
  if (
    !(await env.DB.prepare(`SELECT id FROM scenes WHERE id = ? AND user_id = ? AND ${liveScene("scenes.id")}`)
      .bind(job.sceneId, job.userId)
      .first())
  )
    throw new ApiError(409, "The source scene was removed");
  if (job.kind !== "segmentation" && job.kind !== "world") return;
  let request = job.request;
  if (!request) {
    const row = await env.DB.prepare(
      "SELECT request_json FROM generation_jobs WHERE id = ? AND user_id = ?",
    )
      .bind(job.jobId, job.userId)
      .first<{ request_json: string | null }>();
    try {
      request =
        (
          JSON.parse(row?.request_json ?? "{}") as {
            request?: Record<string, unknown>;
          }
        ).request ?? {};
    } catch {
      throw new ApiError(409, "The source request is invalid");
    }
  }
  const response = await sceneRequest(
    env,
    job.userId,
    job.sceneId,
    "/snapshot",
  );
  // Only a scene that is gone stops the job. One that did not answer is asked again.
  if (!response.ok)
    throw response.status === 404
      ? new ApiError(409, "The source scene was removed")
      : new ApiError(503, "The source scene did not answer");
  const scene = (await response.json()) as Scene,
    target = scene.objects.find((object) => object.id === job.objectId);
  if (!target) throw new ApiError(409, "The source object was removed");
  if (job.kind === "segmentation" && target.asset !== request.assetKey)
    throw new ApiError(
      409,
      "The source model was replaced before segmentation completed",
    );
  if (
    job.kind === "world" &&
    (request.generationTag || target.params.generationTag) &&
    request.generationTag !== target.params.generationTag
  )
    throw new ApiError(409, "The world request was superseded");
}
