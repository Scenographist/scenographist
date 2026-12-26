import { withdraw } from "../services/withdrawals";
import { isOwnerSceneMedia } from "../lib/scene-media-access";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { notFound, forbidden, badRequest } from "../lib/errors";
import { storeAsset } from "../services/generation";
import { ApiError } from "../lib/errors";
import { id, now } from "../lib/ids";
import { MAX_SPLAT_BYTES, SPLAT_EXTENSIONS } from "../../shared/world";
import { ownedProject } from "./projects";
import { projectFilePrefix, projectThumbnailKey, putProjectFile, toProjectFile, cleanFileName, usableProjectFile } from "../services/projectFiles";
import { forgetProjectFile, indexProjectFile, listProjectFiles } from "../services/project-file-index";
import { listProjectResources } from "../services/project-resources";
import { findFileReferences } from "../services/file-references";
import { deleteUnusedAsset, isUploadedAsset } from "../services/unused-assets";
import { MAX_THUMBNAIL_BYTES, type FileOrigin } from "../../shared/files";
import { readProjectFileBody } from "../lib/projectFileBody";
import { projectFileRevoked, refuseUnscannedUpload, requireCleanUpload } from "../services/file-scan";
import { requireStorageRoom } from "../services/storage-limit";
import { UPLOAD_TYPES, requireUploadType } from "../lib/uploadContent";
import { userRoot } from "../lib/storage-keys";

const assets = new Hono<AppEnv>();

/**
 * Direct-to-R2 upload.
 *
 * Replaces the client's base64-into-localStorage approach, which broke on the
 * ~5MB origin storage quota and inflated every attachment by a third when it
 * was then embedded in a message body.
 */
assets.post("/api/assets", async (c) => {
  const contentType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
  const extension = UPLOAD_TYPES.get(contentType);
  if (!extension) {
    throw badRequest(`Unsupported content type: ${contentType || "none"}`);
  }

  const body = await readProjectFileBody(c.req.raw);
  requireUploadType(body, contentType);
  await requireStorageRoom(c.env, c.get("userId"), body.byteLength);
  await requireCleanUpload(c.env, body, contentType);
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
  refuseUnscannedUpload(c.env);
  await requireStorageRoom(c.env, userId, length);
  const key = `${userRoot(userId)}worlds/scans/${id("scan")}.${extension}`;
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
  if (!key.startsWith(userRoot(userId))) {
    throw forbidden("Not your asset");
  }
  if (!isOwnerSceneMedia(userId, key)) throw notFound("Asset not found");

  // The session check above runs on every read. no-cache lets the browser keep
  // the bytes and ask again; a matching ETag answers 304 with no body, so a
  // large scene asset crosses the wire once. A Range request is a resume of an
  // interrupted read and is served as bytes, not as a 304.
  const cached = c.req.header("If-None-Match");
  if (cached && !c.req.header("Range")) {
    const head = await c.env.BUCKET.head(key);
    if (!head) throw notFound("Asset not found");
    if (etagMatches(cached, head.httpEtag))
      return new Response(null, { status: 304, headers: { etag: head.httpEtag, "Cache-Control": SCENE_ASSET_CACHE } });
  }

  const media = await readMedia(c.env.BUCKET, key, c.req.raw);
  if (media instanceof Response) return media;
  const { object, range } = media;
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Cache-Control", SCENE_ASSET_CACHE);
  headers.set("X-Content-Type-Options", "nosniff");
  return mediaResponse(object, headers, range);
});

/** Remove an uploaded reference image that nothing uses (#1103). */
assets.delete("/api/assets/*", async (c) => {
  const key = new URL(c.req.url).pathname.replace(/^\/api\/assets\//, "");
  const userId = c.get("userId");
  if (!key.startsWith(`users/${userId}/`)) throw forbidden("Not your asset");
  if (!isUploadedAsset(userId, key) || !(await c.env.BUCKET.head(key))) throw notFound("Asset not found");
  const usedBy = await deleteUnusedAsset(c.env, userId, key);
  if (usedBy.length) throw new ApiError(409, "This image is still used, so it was kept.", { reason: "file_in_use", usedBy });
  return c.body(null, 204);
});

const SCENE_ASSET_CACHE = "private, no-cache";

function etagMatches(header: string, etag: string) {
  const bare = (t: string) => t.trim().replace(/^W\//, "");
  return header.split(",").some((t) => t.trim() === "*" || bare(t) === bare(etag));
}

async function readMedia(bucket: R2Bucket, key: string, request: Request, missing = "Asset not found") {
  // Resolve a single range against stored size; R2 may otherwise return a
  // zero-length 206 for an offset beyond EOF. Invalid/multipart ranges are
  // ignored (full response), as permitted by HTTP Range semantics.
  const ranged = request.headers.get("Range");
  let requested: { offset: number; length: number } | undefined;
  if (ranged) {
    const head = await bucket.head(key);
    if (!head) throw notFound(missing);
    const ifRange = request.headers.get("If-Range");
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
  const object = await bucket.get(key, requested ? { range: requested } : undefined);
  if (!object) throw notFound(missing);

  return { object, range: requested };
}

function mediaResponse(object: R2ObjectBody, headers: Headers, range?: { offset: number; length: number }) {
  headers.set("Accept-Ranges", "bytes");
  if (range) {
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
    headers.set("Content-Length", String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
}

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
  return cleanFileName(name);
}


assets.get("/api/projects/:id/files", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const { files, next } = await listProjectFiles(c.env, userId, projectId, {
    origin: c.req.query("origin"), cursor: c.req.query("cursor"), limit: c.req.query("limit"),
  });
  // Without a limit the whole list comes back, as before paging.
  if (next) c.header("X-Next-Cursor", next);
  return c.json(files);
});

/** What a person's own upload may call itself. The server sets `import` and `generated`. */
function uploadOrigin(value: string | undefined): FileOrigin {
  if (value === undefined || value === "upload") return "upload";
  if (value === "markup" || value === "sketch" || value === "chat-attachment") return value;
  throw badRequest("Unknown file origin");
}
async function uploadSource(c: Context<AppEnv>, projectId: string): Promise<string | undefined> {
  const source = c.req.header("x-source-file");
  if (source === undefined) return undefined;
  if (!FILE_ID.test(source) || !(await usableProjectFile(c.env, c.get("userId"), projectId, source)))
    throw badRequest("The file this was made from is not in this project");
  return source;
}

assets.post("/api/projects/:id/files", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const contentType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
  if (!UPLOAD_TYPES.has(contentType)) throw badRequest(`Unsupported content type: ${contentType || "none"}`);
  const body = await readProjectFileBody(c.req.raw);
  const { file, created } = await putProjectFile(c.env, { userId, projectId, bytes: body, contentType, name: fileName(c.req.header("x-filename")),
    origin: uploadOrigin(c.req.header("x-origin")), sourceFileId: await uploadSource(c, projectId) });
  return c.json(file, created ? 201 : 200);
});

assets.get("/api/projects/:id/files/:fileId", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id"), fileId = c.req.param("fileId");
  await ownedProject(c.env.DB, projectId, userId);
  if (!FILE_ID.test(fileId)) throw notFound("File not found");
  if (await projectFileRevoked(c.env, userId, projectId, fileId)) throw notFound("File not found");
  const key = filePrefix(userId, projectId) + fileId;
  if (c.req.query("variant") !== undefined) {
    if (c.req.query("variant") !== "thumb") throw badRequest("Unknown variant");
    // A picture that outlived its file is never served.
    if (!(await c.env.BUCKET.head(key))) throw notFound("File not found");
    const small = await c.env.BUCKET.get(projectThumbnailKey(userId, projectId, fileId));
    if (!small) throw notFound("This file has no small picture");
    return mediaResponse(small, new Headers({
      "Content-Type": small.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    }));
  }
  const media = await readMedia(c.env.BUCKET, key, c.req.raw, "File not found");
  if (media instanceof Response) return media;
  const { object, range } = media;
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  // Account changes and session revocation must reach the ownership gate even
  // when the same browser previously downloaded these immutable bytes.
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  const name = (object.customMetadata?.filename ?? fileId).replace(/["\\]/g, "");
  headers.set("Content-Disposition", `${c.req.query("download") ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`);
  return mediaResponse(object, headers, range);
});

assets.delete("/api/projects/:id/files/:fileId", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id"), fileId = c.req.param("fileId");
  await ownedProject(c.env.DB, projectId, userId);
  if (!FILE_ID.test(fileId)) throw notFound("File not found");
  const key = filePrefix(userId, projectId) + fileId;
  if (!(await c.env.BUCKET.head(key))) {
    // An interrupted deletion may have removed the bytes and not the listing.
    await forgetProjectFile(c.env, userId, projectId, fileId);
    throw notFound("File not found");
  }
  if (c.req.query("confirm") !== "used") {
    const usedBy = await findFileReferences(c.env, userId, fileId, projectId);
    if (usedBy.length) throw new ApiError(409, "This file is still used. Deleting it leaves those places without it.", { reason: "file_in_use", usedBy });
  }
  await withdraw(c.env, userId, { kind: "file", id: fileId, projectId }, () => c.env.BUCKET.delete(key));
  await forgetProjectFile(c.env, userId, projectId, fileId);
  return c.body(null, 204);
});

/** Everything the project holds, not only its files (#1084). */
assets.get("/api/projects/:id/resources", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  return c.json(await listProjectResources(c.env, userId, projectId, {
    kind: c.req.query("kind"), cursor: c.req.query("cursor"), limit: c.req.query("limit"),
  }));
});

/** What uses a file, so a person can see it before choosing to delete. */
assets.get("/api/projects/:id/files/:fileId/uses", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id"), fileId = c.req.param("fileId");
  await ownedProject(c.env.DB, projectId, userId);
  if (!FILE_ID.test(fileId) || !(await c.env.BUCKET.head(filePrefix(userId, projectId) + fileId))) throw notFound("File not found");
  return c.json({ usedBy: await findFileReferences(c.env, userId, fileId, projectId) });
});

/**
 * The small picture of an image, made by the browser that uploaded it (#1102).
 * Only its owner ever sees it, so it needs no image service.
 */
assets.put("/api/projects/:id/files/:fileId/thumbnail", async (c) => {
  const userId = c.get("userId"), projectId = c.req.param("id"), fileId = c.req.param("fileId");
  await ownedProject(c.env.DB, projectId, userId);
  if (!FILE_ID.test(fileId)) throw notFound("File not found");
  const file = await usableProjectFile(c.env, userId, projectId, fileId);
  if (!file) throw notFound("File not found");
  if (!file.httpMetadata?.contentType?.startsWith("image/")) throw badRequest("Only images have a small picture");
  const contentType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
  if (!["image/png", "image/jpeg", "image/webp"].includes(contentType)) throw badRequest(`Unsupported content type: ${contentType || "none"}`);
  if (Number(c.req.header("content-length") ?? 0) > MAX_THUMBNAIL_BYTES) throw new ApiError(413, "The small picture is too large");
  const body = await readProjectFileBody(c.req.raw);
  if (body.byteLength > MAX_THUMBNAIL_BYTES) throw new ApiError(413, "The small picture is too large");
  requireUploadType(body, contentType);
  await requireStorageRoom(c.env, userId, body.byteLength);
  await requireCleanUpload(c.env, body, contentType);
  const key = projectThumbnailKey(userId, projectId, fileId);
  await c.env.BUCKET.put(key, body, { httpMetadata: { contentType, cacheControl: "private, no-store" }, customMetadata: { userId, projectId } });
  // The file may have been deleted while its picture was on the way.
  if (!(await c.env.BUCKET.head(filePrefix(userId, projectId) + fileId))) {
    await c.env.BUCKET.delete(key);
    throw notFound("File not found");
  }
  await indexProjectFile(c.env, userId, toProjectFile(projectId, file));
  await c.env.DB.prepare("UPDATE project_files SET thumbnail = 1 WHERE project_id = ? AND user_id = ? AND id = ?").bind(projectId, userId, fileId).run();
  return c.body(null, 204);
});

export default assets;
