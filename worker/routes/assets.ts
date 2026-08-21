import { Hono } from "hono";
import type { AppEnv } from "../env";
import { notFound, forbidden, badRequest } from "../lib/errors";
import { storeAsset } from "../services/generation";

const assets = new Hono<AppEnv>();

/** Uploads are capped well under the Workers request body limit. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const ALLOWED_UPLOAD_TYPES = new Map<string, string>([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["application/pdf", "pdf"],
  ["model/stl", "stl"],
  ["model/gltf-binary", "glb"],
  ["application/octet-stream", "bin"],
]);

/**
 * Direct-to-R2 upload.
 *
 * Replaces the client's base64-into-localStorage approach, which broke on the
 * ~5MB origin storage quota and inflated every attachment by a third when it
 * was then embedded in a message body.
 */
assets.post("/api/assets", async (c) => {
  const contentType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
  const extension = ALLOWED_UPLOAD_TYPES.get(contentType);
  if (!extension) {
    throw badRequest(`Unsupported content type: ${contentType || "none"}`);
  }

  const declaredLength = Number(c.req.header("content-length") ?? "0");
  if (declaredLength > MAX_UPLOAD_BYTES) {
    throw badRequest(`File exceeds the ${MAX_UPLOAD_BYTES / 1024 / 1024}MB limit`);
  }

  const body = await c.req.arrayBuffer();
  if (body.byteLength === 0) throw badRequest("Empty upload");
  if (body.byteLength > MAX_UPLOAD_BYTES) {
    throw badRequest(`File exceeds the ${MAX_UPLOAD_BYTES / 1024 / 1024}MB limit`);
  }

  const asset = await storeAsset(c, body, contentType, extension);
  return c.json({ key: asset.key, url: asset.url, size: body.byteLength }, 201);
});

/**
 * Serve an asset.
 *
 * Keys are namespaced by user id and checked against the caller, so a guessed
 * key belonging to someone else is refused rather than served.
 */
assets.get("/api/assets/*", async (c) => {
  const key = new URL(c.req.url).pathname.replace(/^\/api\/assets\//, "");
  if (!key) throw notFound("Asset not found");

  const userId = c.get("userId");
  if (!key.startsWith(`users/${userId}/`)) {
    throw forbidden("Not your asset");
  }

  const object = await c.env.BUCKET.get(key);
  if (!object) throw notFound("Asset not found");

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  // Assets are per-user; a shared cache must not serve one user's render to
  // another even though the URL is unguessable.
  headers.set("Cache-Control", "private, max-age=31536000, immutable");

  return new Response(object.body, { headers });
});

export default assets;
