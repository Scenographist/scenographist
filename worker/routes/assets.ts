import { Hono } from "hono";
import type { AppEnv } from "../env";
import { notFound, forbidden, badRequest } from "../lib/errors";
import { storeAsset } from "../services/generation";
import { ApiError } from "../lib/errors";
import { id, now } from "../lib/ids";
import { MAX_SPLAT_BYTES, SPLAT_EXTENSIONS } from "../../shared/world";
import { ownedProject } from "./projects";
import { projectFilePrefix } from "../services/projectFiles";
import type { ProjectFile } from "../../shared/files";
import { readProjectFileBody } from "../lib/projectFileBody";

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
 * Splat upload for Scan worlds (#12): one streamed PUT with a required
 * Content-Length, piped to R2 without buffering. The mechanism and the 100 MB
 * limit are recorded on issue #12 (the lowest Workers request body limit).
 */
assets.put("/api/worlds/scans/upload", async (c) => {
  const filename = c.req.query("filename") ?? "";
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  if (!(SPLAT_EXTENSIONS as readonly string[]).includes(extension))
    throw badRequest(`Splat files must be ${SPLAT_EXTENSIONS.join(", ")}`);
  const limit = `Splat files can be at most ${MAX_SPLAT_BYTES / 1024 / 1024} MB`;
  const header = c.req.header("content-length");
  if (!header) throw new ApiError(411, `Content-Length is required. ${limit}`);
  const length = Number(header);
  if (!Number.isSafeInteger(length) || length <= 0) throw badRequest("Empty upload");
  if (length > MAX_SPLAT_BYTES) throw new ApiError(413, limit);
  const body = c.req.raw.body;
  if (!body) throw badRequest("Empty upload");
  const userId = c.get("userId");
  const key = `users/${userId}/worlds/scans/${id("scan")}.${extension}`;
  // A FixedLengthStream gives R2 the known length it needs and fails the put
  // if the body is longer or shorter than declared.
  const sized = new FixedLengthStream(length);
  // Both sides settle before answering: a transfer cut short rejects the pipe
  // and the put, and neither rejection is left unhandled (#131).
  const [stored, piped] = await Promise.allSettled([
    c.env.BUCKET.put(key, sized.readable, {
      httpMetadata: { contentType: "application/octet-stream", cacheControl: "private, max-age=31536000, immutable" },
      customMetadata: { userId, createdAt: now(), filename: filename.slice(0, 200) },
    }),
    body.pipeTo(sized.writable),
  ]);
  if (stored.status === "rejected" || piped.status === "rejected") {
    // R2 never commits a put whose stream failed; delete in case it did.
    await c.env.BUCKET.delete(key);
    throw badRequest(`Upload ended before its declared length of ${length} bytes; send the whole file again`);
  }
  return c.json({ key, size: stored.value?.size ?? length, format: extension }, 201);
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

  // Resolve a single range against stored size; R2 may otherwise return a
  // zero-length 206 for an offset beyond EOF. Invalid/multipart ranges are
  // ignored (full response), as permitted by HTTP Range semantics.
  const ranged = c.req.header("range");
  let requested: { offset: number; length: number } | undefined;
  if (ranged) {
    const head = await c.env.BUCKET.head(key);
    if (!head) throw notFound("Asset not found");
    const ifRange = c.req.header("if-range");
    const match = /^bytes=(\d*)-(\d*)$/.exec(ranged);
    if (match && (!ifRange || ifRange === head.httpEtag)) {
      const suffix = match[1] === "", first = Number(match[1]), last = Number(match[2]);
      const offset = suffix ? Math.max(0, head.size - last) : first;
      const end = suffix || match[2] === "" ? head.size - 1 : Math.min(last, head.size - 1);
      if ((!match[1] && !match[2]) || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || offset >= head.size || end < offset || (suffix && last === 0))
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${head.size}`, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" } });
      requested = { offset, length: end - offset + 1 };
    }
  }
  const object = await c.env.BUCKET.get(key, requested ? { range: requested } : undefined);
  if (!object) throw notFound("Asset not found");

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  // Assets are per-user; a shared cache must not serve one user's render to
  // another even though the URL is unguessable.
  headers.set("Cache-Control", "private, max-age=31536000, immutable");
  const range = object.range as { offset?: number; length?: number } | undefined;
  if (requested && range && "offset" in range) {
    const offset = range.offset ?? 0,
      length = range.length ?? object.size - offset;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
});

/**
 * Project files (#152): the Files screen's uploads, stored in R2 under the
 * owner's project. The key is the SHA-256 of the bytes, so a retried or
 * repeated upload of the same file into the same project is one object. An
 * interrupted transfer never reaches `put`, so it leaves nothing behind.
 * Every route first checks that the caller owns the project: another user
 * gets 404, as for the project itself.
 */
const filePrefix = projectFilePrefix;
const FILE_ID = /^[0-9a-f]{64}$/;

function fileName(raw: string | undefined): string {
  let name = "";
  try { name = decodeURIComponent(raw ?? ""); } catch { name = raw ?? ""; }
  // Control characters and path separators never reach metadata or headers.
  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 200);
  return name || "Untitled";
}

function toProjectFile(projectId: string, object: R2Object): ProjectFile {
  const id = object.key.slice(object.key.lastIndexOf("/") + 1);
  return {
    id,
    projectId,
    name: object.customMetadata?.filename ?? id,
    contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
    size: object.size,
    createdAt: object.customMetadata?.createdAt ?? object.uploaded.toISOString(),
    url: `/api/projects/${projectId}/files/${id}`,
  };
}

assets.get("/api/projects/:id/files", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const files: ProjectFile[] = [];
  let cursor: string | undefined;
  do {
    const page = await c.env.BUCKET.list({
      prefix: filePrefix(userId, projectId), cursor,
      include: ["customMetadata", "httpMetadata"],
    });
    for (const object of page.objects) files.push(toProjectFile(projectId, object));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  files.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return c.json(files);
});

assets.post("/api/projects/:id/files", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const contentType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
  if (!ALLOWED_UPLOAD_TYPES.has(contentType)) throw badRequest(`Unsupported content type: ${contentType || "none"}`);
  const body = await readProjectFileBody(c.req.raw);
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = filePrefix(userId, projectId) + digest;
  const existing = await c.env.BUCKET.head(key);
  if (existing) return c.json(toProjectFile(projectId, existing), 200);
  const stored = await c.env.BUCKET.put(key, body, {
    httpMetadata: { contentType, cacheControl: "private, no-store" },
    customMetadata: { userId, projectId, filename: fileName(c.req.header("x-filename")), createdAt: now() },
  });
  return c.json(toProjectFile(projectId, stored!), 201);
});

assets.get("/api/projects/:id/files/:fileId", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id"), fileId = c.req.param("fileId");
  await ownedProject(c.env.DB, projectId, userId);
  if (!FILE_ID.test(fileId)) throw notFound("File not found");
  const object = await c.env.BUCKET.get(filePrefix(userId, projectId) + fileId);
  if (!object) throw notFound("File not found");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  // Account changes and session revocation must reach the ownership gate even
  // when the same browser previously downloaded these immutable bytes.
  headers.set("Cache-Control", "private, no-store");
  headers.set("Content-Length", String(object.size));
  headers.set("X-Content-Type-Options", "nosniff");
  const name = (object.customMetadata?.filename ?? fileId).replace(/["\\]/g, "");
  headers.set("Content-Disposition", `${c.req.query("download") ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`);
  return new Response(object.body, { headers });
});

assets.delete("/api/projects/:id/files/:fileId", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id"), fileId = c.req.param("fileId");
  await ownedProject(c.env.DB, projectId, userId);
  if (!FILE_ID.test(fileId)) throw notFound("File not found");
  const key = filePrefix(userId, projectId) + fileId;
  if (!(await c.env.BUCKET.head(key))) throw notFound("File not found");
  await c.env.BUCKET.delete(key);
  return c.body(null, 204);
});

export default assets;
