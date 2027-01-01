/** Sounds of a project (#1113). Every route first checks that the caller owns the project. */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { ApiError, badRequest } from "../lib/errors";
import { readProjectFileBody } from "../lib/projectFileBody";
import { mediaResponse, readMedia } from "../lib/media-response";
import { STEM_MEDIA_TYPE, WAV_TYPES, stemRightsSchema } from "../../shared/sound/project-stems";
import { addStem, listStems, ownerStemKey, releaseStem, stemVersion, withdrawStem } from "../services/sound-stems";
import { ownedProject } from "./projects";

const sounds = new Hono<AppEnv>();

async function upload(c: Context<AppEnv>, assetId?: string) {
  const userId = c.get("userId"), projectId = c.req.param("id")!;
  await ownedProject(c.env.DB, projectId, userId);
  const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!WAV_TYPES.includes(type)) throw new ApiError(415, "Sounds must be WAV files.", { reason: "not_wav" });
  let name = c.req.header("x-filename") ?? "";
  try { name = decodeURIComponent(name); } catch { /* Keep the name as it was sent. */ }
  const { stem, created } = await addStem(c.env, { userId, projectId, bytes: await readProjectFileBody(c.req.raw), name, assetId });
  return c.json(stem, created ? 201 : 200);
}

sounds.get("/api/projects/:id/sounds", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  c.header("Cache-Control", "private, no-store");
  return c.json(await listStems(c.env, userId, projectId));
});
sounds.post("/api/projects/:id/sounds", (c) => upload(c));
sounds.post("/api/projects/:id/sounds/:assetId", (c) => upload(c, c.req.param("assetId")));

sounds.post("/api/projects/:id/sounds/:assetId/:version/release", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const rights = stemRightsSchema.safeParse(await c.req.json().catch(() => null));
  if (!rights.success) throw badRequest(rights.error.issues[0]?.message ?? "Say what right you have to use this sound.");
  return c.json(await releaseStem(c.env, userId, projectId, c.req.param("assetId"), stemVersion(c.req.param("version")), rights.data));
});
sounds.post("/api/projects/:id/sounds/:assetId/:version/withdraw", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  return c.json(await withdrawStem(c.env, userId, projectId, c.req.param("assetId"), stemVersion(c.req.param("version"))));
});

/** The bytes of a sound. Never kept by the browser, so withdrawing it ends the next play. */
export async function stemResponse(c: Context<AppEnv>, key: string) {
  const media = await readMedia(c.env.BUCKET, key, c.req.raw, "Sound not found");
  if (media instanceof Response) return media;
  return mediaResponse(media.object, new Headers({
    "Content-Type": STEM_MEDIA_TYPE, etag: media.object.httpEtag, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  }), media.range);
}

sounds.get("/api/projects/:id/sounds/:assetId/:version/audio", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  return stemResponse(c, await ownerStemKey(c.env, userId, projectId, c.req.param("assetId"), stemVersion(c.req.param("version"))));
});

export default sounds;
