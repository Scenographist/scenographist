/**
 * Host file routes (#31): the GPU worker's only way in. Authenticated by the
 * signed token in the path (worker/lib/hostUrls.ts), never by a session.
 *
 *   GET /api/host-files/:token         the one R2 object the token names
 *   PUT /api/host-files/:token/:name   one output file under the token's prefix
 *
 * Uploads need Content-Length, are at most 100 MB, and take only names like
 * "chair-1.glb" or "chair-1.ply". An existing file is never overwritten.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import { verifyHostGrant, type HostGrant } from "../lib/hostUrls";
import { verifySecrets } from "../lib/signingSecrets";
import type { Env } from "../env";
import { hostAssetBody } from "../lib/hostAsset";
import { storedFileRevoked } from "../services/file-scan";
import { liveScene } from "../db/deleted";
import { withoutDrawing } from "../../shared/drawing/document";

export const MAX_HOST_UPLOAD_BYTES = 100 * 1024 * 1024;
export const HOST_FILE_NAME = /^[A-Za-z0-9_-]{1,60}\.(glb|ply)$/;
const TYPES: Record<string, string> = {
  glb: "model/gltf-binary",
  ply: "application/octet-stream",
};

const hostFiles = new Hono<AppEnv>();
async function active(env: Env, grant: HostGrant) {
  const row = await env.DB.prepare(
    "SELECT status,scene_id,request_json FROM generation_jobs WHERE id = ? AND user_id = ? AND kind = 'image_layout'",
  )
    .bind(grant.j, grant.u)
    .first<{
      status: string;
      scene_id: string | null;
      request_json: string | null;
    }>();
  if (!row || (row.status !== "running" && row.status !== "queued"))
    return false;
  try {
    const request = JSON.parse(row.request_json ?? "null") as {
      sceneId?: string;
      referenceKey?: string;
    } | null;
    if (
      request?.sceneId &&
      (!row.scene_id ||
        !(await env.DB.prepare(
          `SELECT id FROM scenes WHERE id = ? AND user_id = ? AND ${liveScene("scenes.id")}`,
        )
          .bind(row.scene_id, grant.u)
          .first()))
    )
      return false;
    return grant.m !== "GET" || request?.referenceKey === grant.k;
  } catch {
    return false;
  }
}

hostFiles.get("/api/host-files/:token", async (c) => {
  const grant = await verifyHostGrant(
    verifySecrets(c.env),
    c.req.param("token"),
  );
  if (!grant || grant.m !== "GET")
    throw new ApiError(403, "Invalid or expired file link");
  if (!(await active(c.env, grant)))
    throw new ApiError(403, "File link job is no longer active");
  const object = (await storedFileRevoked(c.env, grant.u, grant.k)) ? null : await c.env.BUCKET.get(grant.k);
  if (!object) throw new ApiError(404, "File not found");
  const type = object.httpMetadata?.contentType ?? "application/octet-stream";
  // A drawing's PNG also holds its strokes, erased ones too. The worker gets only the picture.
  const picture =
    type === "image/png"
      ? withoutDrawing(new Uint8Array(await object.arrayBuffer()))
      : undefined;
  if (picture === null)
    throw new ApiError(422, "This drawing's file is damaged, so its picture cannot be sent. Save the drawing again.");
  return new Response(picture ?? object.body, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(picture?.length ?? object.size),
      "Cache-Control": "private, no-store",
    },
  });
});

hostFiles.put("/api/host-files/:token/:name", async (c) => {
  const grant = await verifyHostGrant(
    verifySecrets(c.env),
    c.req.param("token"),
  );
  if (!grant || grant.m !== "PUT")
    throw new ApiError(403, "Invalid or expired upload link");
  if (!(await active(c.env, grant)))
    throw new ApiError(403, "Upload link job is no longer active");
  const name = c.req.param("name");
  if (!HOST_FILE_NAME.test(name))
    throw new ApiError(400, "File name must look like name.glb or name.ply");
  const declared = c.req.header("Content-Length");
  const length = Number(declared);
  if (
    !declared ||
    !/^\d+$/.test(declared) ||
    !Number.isSafeInteger(length) ||
    length <= 0
  )
    throw new ApiError(411, "Content-Length is required");
  if (length > MAX_HOST_UPLOAD_BYTES)
    throw new ApiError(413, "Files can be at most 100 MB");
  if (!c.req.raw.body) throw new ApiError(400, "Empty upload");
  const key = `${grant.p}${name}`;
  const digest = c.req.header("X-Content-SHA256");
  if (!digest || !/^[a-f0-9]{64}$/.test(digest))
    throw new ApiError(400, "X-Content-SHA256 is required");
  const existing = await c.env.BUCKET.head(key);
  if (existing)
    return c.json(
      {
        error: "File already uploaded",
        sha256: existing.customMetadata?.sha256 ?? null,
      },
      409,
    );
  const ext = name.split(".").pop()!;
  const type = c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase();
  const allowed =
    ext === "glb"
      ? ["application/octet-stream", "model/gltf-binary"]
      : [
          "application/octet-stream",
          "application/ply",
          "application/x-ply",
          "model/ply",
          "text/plain",
        ];
  if (type && !allowed.includes(type))
    throw new ApiError(415, "Unexpected upload content type");
  const body = (await hostAssetBody(c.req.raw.body, ext, length)).pipeThrough(
    new FixedLengthStream(length),
  );
  const uploadId = crypto.randomUUID();
  let stored: R2Object | null;
  try {
    stored = await c.env.BUCKET.put(key, body, {
      onlyIf: { etagDoesNotMatch: "*" },
      sha256: digest,
      httpMetadata: {
        contentType: TYPES[ext],
        cacheControl: "private, max-age=31536000, immutable",
      },
      customMetadata: {
        source: "host",
        userId: grant.u,
        jobId: grant.j,
        sha256: digest,
        uploadId,
      },
    });
  } catch {
    const partial = await c.env.BUCKET.head(key);
    if (partial?.customMetadata?.uploadId === uploadId)
      await c.env.BUCKET.delete(key);
    throw new ApiError(400, "Invalid file content, length or checksum");
  }
  if (!stored) {
    const raced = await c.env.BUCKET.head(key);
    return c.json(
      {
        error: "File already uploaded",
        sha256: raced?.customMetadata?.sha256 ?? null,
      },
      409,
    );
  }
  if (!(await active(c.env, grant))) {
    await c.env.BUCKET.delete(key);
    throw new ApiError(403, "Upload job was cancelled or finished");
  }
  return c.json({ key, bytes: length }, 201);
});

export default hostFiles;
