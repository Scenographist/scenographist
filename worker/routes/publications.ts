/**
 * Take-scoped Publish (#316). Owner only: another user's take is a 404.
 *
 *   POST /api/takes/:id/publication          seal the take's stored engine files once
 *   GET  /api/takes/:id/publication          the stored publication, its receipt and who acknowledged it
 *   GET  /api/takes/:id/publication/preview  what Publish would seal, before anything is written
 *   GET  /api/takes/:id/publication/files/*  one published file, as stored
 *   GET  /api/takes/:id/publication/archive  the drop: publication.json, receipt.json, files/
 *
 * POST answers 201 with status "applied" the first time and 200 with status
 * "unchanged" after that; every later answer is the stored publication.
 * Nothing here renders, re-seals or sends to an editor.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { parseBody } from "./projects";
import { notFound } from "../lib/errors";
import { contentType } from "../services/export/handler";
import { zipSize, zipStream, type ZipEntry } from "../lib/zip";
import {
  PUBLICATION_JSON,
  RECEIPT_JSON,
  filesKey,
  json,
  publicationPreview,
  publishTake,
  publicationAcknowledgements,
  requirePublication,
  type StoredPublication,
} from "../services/take-publish";

const empty = z.object({}).strict();

const view = (takeId: string, p: StoredPublication, status?: "applied" | "unchanged") => ({
  ...(status ? { status } : {}),
  takeId,
  sceneId: p.sceneId,
  packageId: p.packageId,
  publicationId: p.publicationId,
  digest: p.digest,
  manifest: p.manifest,
  receipt: p.receipt,
  publishedAt: p.createdAt,
  files: p.manifest.files.map((f) => ({ ...f, url: `/api/takes/${takeId}/publication/files/${f.path}` })),
  archiveUrl: `/api/takes/${takeId}/publication/archive`,
});

const publications = new Hono<AppEnv>();

publications.post("/api/takes/:id/publication", async (c) => {
  await parseBody((await c.req.json().catch(() => ({}))) ?? {}, empty);
  const { status, publication } = await publishTake(c.env, c.get("userId"), c.req.param("id"));
  return c.json(view(c.req.param("id"), publication, status), status === "applied" ? 201 : 200);
});

publications.get("/api/takes/:id/publication/preview", async (c) =>
  c.json(await publicationPreview(c.env, c.get("userId"), c.req.param("id"))),
);

publications.get("/api/takes/:id/publication", async (c) => {
  const p = await requirePublication(c.env, c.get("userId"), c.req.param("id"));
  return c.json({ ...view(c.req.param("id"), p), acknowledgements: await publicationAcknowledgements(c.env, c.get("userId"), p.takeId) });
});

publications.get("/api/takes/:id/publication/files/*", async (c) => {
  const p = await requirePublication(c.env, c.get("userId"), c.req.param("id"));
  const path = decodeURIComponent(c.req.path.split("/publication/files/")[1] ?? "");
  const listed = p.manifest.files.find((f) => f.path === path);
  if (!listed) throw notFound(`File not found: publication ${p.publicationId} has no file ${path}.`);
  const object = await c.env.BUCKET.get(filesKey(p.r2Prefix, path));
  if (!object) throw notFound(`File not found: ${path} of publication ${p.publicationId} is no longer stored.`);
  const headers = new Headers();
  headers.set("Content-Type", contentType(path));
  headers.set("Content-Disposition", `attachment; filename="${path.split("/").pop()}"`);
  headers.set("Cache-Control", "private, max-age=0");
  return new Response(object.body, { headers });
});

/** The drop as one ZIP: this route and the connector's short-lived link (#1127) answer the same bytes. */
export async function publicationArchive(env: Env, userId: string, takeId: string, method: string) {
  const p = await requirePublication(env, userId, takeId);
  const stored = (key: string, name: string, size: number): ZipEntry => ({
    name,
    size,
    open: async () => {
      const object = await env.BUCKET.get(key);
      if (!object) throw new Error(`${name} is no longer stored`);
      if (object.size !== size) {
        await object.body.cancel();
        throw new Error(`${name} no longer matches the publication`);
      }
      return object.body;
    },
  });
  const publicationHead = await env.BUCKET.head(p.r2Prefix + PUBLICATION_JSON);
  if (!publicationHead) throw notFound(`Publication ${p.publicationId} is no longer stored.`);
  const receipt = json(p.receipt);
  const entries: ZipEntry[] = [
    stored(p.r2Prefix + PUBLICATION_JSON, PUBLICATION_JSON, publicationHead.size),
    { name: RECEIPT_JSON, size: receipt.byteLength, open: async () => receipt },
    ...p.manifest.files.map((f) => stored(filesKey(p.r2Prefix, f.path), `files/${f.path}`, f.bytes)),
  ];
  const length = zipSize(entries);
  const headers = new Headers();
  headers.set("Content-Type", "application/zip");
  headers.set("Content-Length", String(length));
  headers.set("Content-Disposition", `attachment; filename="scenographist-${p.publicationId}.zip"`);
  headers.set("Cache-Control", "private, no-store");
  if (method === "HEAD") return new Response(null, { headers });
  // The publication's own time, so a retried download is the same bytes.
  const modified = new Date(p.createdAt);
  const { readable, writable } = new FixedLengthStream(length);
  zipStream(entries, isNaN(modified.getTime()) ? new Date(0) : modified)
    .pipeTo(writable)
    .catch((error) => console.error(`Publication ${p.publicationId} ZIP failed:`, error));
  return new Response(readable, { headers });
}
publications.on(["GET", "HEAD"], "/api/takes/:id/publication/archive", (c) =>
  publicationArchive(c.env, c.get("userId"), c.req.param("id"), c.req.method),
);

export default publications;
