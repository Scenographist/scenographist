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
import { verifyHostGrant } from "../lib/hostUrls";

export const MAX_HOST_UPLOAD_BYTES = 100 * 1024 * 1024;
export const HOST_FILE_NAME = /^[A-Za-z0-9_-]{1,60}\.(glb|ply)$/;
const TYPES: Record<string, string> = { glb: "model/gltf-binary", ply: "application/octet-stream" };

const hostFiles = new Hono<AppEnv>();

hostFiles.get("/api/host-files/:token", async (c) => {
  const grant = await verifyHostGrant(c.env.SESSION_SECRET, c.req.param("token"));
  if (!grant || grant.m !== "GET") throw new ApiError(403, "Invalid or expired file link");
  const object = await c.env.BUCKET.get(grant.k);
  if (!object) throw new ApiError(404, "File not found");
  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
      "Content-Length": String(object.size),
      "Cache-Control": "private, no-store",
    },
  });
});

hostFiles.put("/api/host-files/:token/:name", async (c) => {
  const grant = await verifyHostGrant(c.env.SESSION_SECRET, c.req.param("token"));
  if (!grant || grant.m !== "PUT") throw new ApiError(403, "Invalid or expired upload link");
  const name = c.req.param("name");
  if (!HOST_FILE_NAME.test(name)) throw new ApiError(400, "File name must look like name.glb or name.ply");
  const length = Number(c.req.header("Content-Length"));
  if (!c.req.header("Content-Length") || !Number.isFinite(length)) throw new ApiError(411, "Content-Length is required");
  if (length > MAX_HOST_UPLOAD_BYTES) throw new ApiError(413, "Files can be at most 100 MB");
  if (!c.req.raw.body) throw new ApiError(400, "Empty upload");
  const key = `${grant.p}${name}`;
  if (await c.env.BUCKET.head(key)) throw new ApiError(409, "File already uploaded");
  const ext = name.split(".").pop()!;
  const body = c.req.raw.body.pipeThrough(new FixedLengthStream(length));
  await c.env.BUCKET.put(key, body, {
    httpMetadata: { contentType: TYPES[ext], cacheControl: "private, max-age=31536000, immutable" },
    customMetadata: { source: "host" },
  });
  return c.json({ key, bytes: length }, 201);
});

export default hostFiles;
