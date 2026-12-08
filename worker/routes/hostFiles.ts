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
import type { Env } from "../env";
import { hostAssetBody } from "../lib/hostAsset";

export const MAX_HOST_UPLOAD_BYTES = 100 * 1024 * 1024;
export const HOST_FILE_NAME = /^[A-Za-z0-9_-]{1,60}\.(glb|ply)$/;
const TYPES: Record<string, string> = {
  glb: "model/gltf-binary",
  ply: "application/octet-stream",
};

const hostFiles = new Hono<AppEnv>();
async function active(env: Env, grant: HostGrant) {
  const row = await env.DB.prepare(
    "SELECT status FROM generation_jobs WHERE id = ? AND user_id = ? AND kind = 'image_layout'",
  )
    .bind(grant.j, grant.u)
    .first<{ status: string }>();
  return row?.status === "running" || row?.status === "queued";
}

hostFiles.get("/api/host-files/:token", async (c) => {
  const grant = await verifyHostGrant(
    c.env.SESSION_SECRET,
    c.req.param("token"),
  );
  if (!grant || grant.m !== "GET")
    throw new ApiError(403, "Invalid or expired file link");
  if (!(await active(c.env, grant)))
    throw new ApiError(403, "File link job is no longer active");
  const object = await c.env.BUCKET.get(grant.k);
  if (!object) throw new ApiError(404, "File not found");
  return new Response(object.body, {
    headers: {
      "Content-Type":
        object.httpMetadata?.contentType ?? "application/octet-stream",
      "Content-Length": String(object.size),
      "Cache-Control": "private, no-store",
    },
  });
});

hostFiles.put("/api/host-files/:token/:name", async (c) => {
  const grant = await verifyHostGrant(
    c.env.SESSION_SECRET,
    c.req.param("token"),
  );
  if (!grant || grant.m !== "PUT")
    throw new ApiError(403, "Invalid or expired upload link");
  if (!(await active(c.env, grant)))
    throw new ApiError(403, "Upload link job is no longer active");
  const name = c.req.param("name");
  if (!HOST_FILE_NAME.test(name))
    throw new ApiError(400, "File name must look like name.glb or name.ply");
  const length = Number(c.req.header("Content-Length"));
  if (
    !c.req.header("Content-Length") ||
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
