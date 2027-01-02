/** Sounds of a project (#1113). Every route first checks that the caller owns the project. */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { ApiError, badRequest } from "../lib/errors";
import { readProjectFileBody } from "../lib/projectFileBody";
import { mediaResponse, readMedia } from "../lib/media-response";
import { STEM_MEDIA_TYPE, WAV_TYPES, stemRightsSchema } from "../../shared/sound/project-stems";
import { addStem, listStems, ownerStem, releaseStem, stemVersion, withdrawStem } from "../services/sound-stems";
import { projectFilePrefix } from "../services/projectFiles";
import { soundPreview } from "../services/sound-previews";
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
  // The copy for playing is made after the answer. If that fails, the first play makes it.
  if (stem.available && !stem.measures) {
    const making = soundPreview(c.env, userId, projectId, stem.sha256).catch((e) => console.error("Sound preview not made", e instanceof Error ? e.message : e));
    let later: typeof c.executionCtx | undefined;
    try { later = c.executionCtx; } catch { /* Only a direct call in a test has none. */ }
    if (later) later.waitUntil(making); else await making;
  }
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

/**
 * The bytes of a sound, or its small copy for playing. Never kept by the browser,
 * so withdrawing it ends the next play. The caller has decided that it may be read.
 */
export async function stemResponse(c: Context<AppEnv>, at: { userId: string; projectId: string; sha256: string }, as: "audio" | "preview") {
  const key = as === "audio" ? projectFilePrefix(at.userId, at.projectId) + at.sha256 : await soundPreview(c.env, at.userId, at.projectId, at.sha256);
  const media = await readMedia(c.env.BUCKET, key, c.req.raw, "Sound not found");
  if (media instanceof Response) return media;
  return mediaResponse(media.object, new Headers({
    "Content-Type": STEM_MEDIA_TYPE, etag: media.object.httpEtag, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    // Which sound this is, also when the bytes are its copy.
    "X-Sound-Sha256": at.sha256,
  }), media.range);
}

async function play(c: Context<AppEnv>, as: "audio" | "preview") {
  const userId = c.get("userId"), projectId = c.req.param("id")!;
  await ownedProject(c.env.DB, projectId, userId);
  const sha256 = await ownerStem(c.env, userId, projectId, c.req.param("assetId")!, stemVersion(c.req.param("version")!));
  return stemResponse(c, { userId, projectId, sha256 }, as);
}
sounds.get("/api/projects/:id/sounds/:assetId/:version/audio", (c) => play(c, "audio"));
sounds.get("/api/projects/:id/sounds/:assetId/:version/preview", (c) => play(c, "preview"));

export default sounds;
