/**
 * Handoff packages (#20). Plan returns the exact file tree without writing;
 * create freezes the scene, inserts one export_files row per planned file and
 * enqueues one message per file plus a final message. Packages and files are
 * readable only by their owner (404 otherwise).
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import type { Scene } from "../../shared/scene";
import { parseBody } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { ownedScene, sceneRequest } from "../services/scene";
import { id, now } from "../lib/ids";
import { badRequest, notFound } from "../lib/errors";
import { inspectRig, MvrValidationError } from "../../shared/export/mvr";
import { inspectIfc, IfcValidationError } from "../services/export/ifc-geometry";
import { loadExtras, planPackage } from "../services/export/manifest";
import { markHandedOff } from "../services/export/handler";
import { PACK_KINDS, type PackKind } from "../services/export/registry";
import { ENGINE_TARGETS } from "../services/export/contributors";
import { contentType } from "../services/export/handler";
import type { QueueBody } from "../queue";
import { ownedTake } from "../services/takes";

export const exportRequestSchema = z
  .object({
    kind: z.enum(PACK_KINDS as [PackKind, ...PackKind[]]),
    options: z
      .object({
        target: z.enum(ENGINE_TARGETS).optional(),
        /** Export a take's snapshot (#10) instead of the live scene. */
        takeId: z.string().min(1).max(100).optional(),
      })
      .strict()
      .prefault({}),
  })
  .strict();

async function snapshot(env: Env, userId: string, sceneId: string, takeId?: string) {
  if (takeId) {
    const take = await ownedTake(env, userId, takeId);
    if (take.scene_id !== sceneId) throw notFound("Take not found");
    return JSON.parse(take.snapshot) as Scene;
  }
  const res = await sceneRequest(env, userId, sceneId, "/snapshot");
  if (!res.ok) throw notFound("Scene not found");
  return (await res.json()) as Scene;
}

async function plan(env: Env, userId: string, sceneId: string, body: z.infer<typeof exportRequestSchema>) {
  await ownedScene(env.DB, sceneId, userId);
  const scene = await snapshot(env, userId, sceneId, body.options.takeId);
  if (body.kind === "stage") {
    try { inspectRig(scene); }
    catch (error) {
      if (error instanceof MvrValidationError) throw badRequest(error.message);
      throw error;
    }
  }
  if(body.kind==='bim') {
    try {inspectIfc(scene);}catch(error){if(error instanceof IfcValidationError)throw badRequest(error.message);throw error;}
  }
  const extras = await loadExtras({ env, userId, sceneId, options: body.options, scene }, body.kind);
  return { scene, plan: planPackage(scene, body.kind, extras) };
}

const exportsApp = new Hono<AppEnv>();

exportsApp.post("/api/scenes/:id/exports/plan", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), exportRequestSchema);
  const { plan: result } = await plan(c.env, c.get("userId"), c.req.param("id"), body);
  return c.json(result);
});

exportsApp.post("/api/scenes/:id/exports", rateLimit("RL_GENERATION"), async (c) => {
  const userId = c.get("userId"),
    sceneId = c.req.param("id");
  const body = await parseBody(await c.req.json().catch(() => null), exportRequestSchema);
  const { scene, plan: result } = await plan(c.env, userId, sceneId, body);
  const packageId = id("exp");
  const prefix = `users/${userId}/exports/${packageId}/`;
  const time = now();
  const files = result.files.map((f) => ({ ...f, id: id("expf"), r2Key: prefix + f.path }));
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO export_packages (id, user_id, scene_id, kind, options, snapshot, status, r2_prefix, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      packageId,
      userId,
      sceneId,
      body.kind,
      JSON.stringify(body.options),
      JSON.stringify(scene),
      files.length ? "queued" : "succeeded",
      prefix,
      time,
      time,
    ),
    ...files.map((f) =>
      c.env.DB.prepare(
        "INSERT INTO export_files (id, package_id, path, writer, size_bytes, fidelity, r2_key, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')",
      ).bind(f.id, packageId, f.path, f.writer, f.estimatedBytes, f.fidelity, f.r2Key),
    ),
  ]);
  const messages: QueueBody[] = [
    ...files.map((f) => ({ kind: "export" as const, packageId, fileId: f.id })),
    { kind: "export" as const, packageId, final: true as const },
  ];
  // A package with no files is already succeeded; the scene is handed off now.
  if (!files.length) await markHandedOff(c.env, packageId);
  const queue = c.env.GENERATION_QUEUE;
  for (let i = 0; i < messages.length; i += 100)
    await queue.sendBatch(messages.slice(i, i + 100).map((body) => ({ body })));
  return c.json({ id: packageId, status: files.length ? "queued" : "succeeded" }, 202);
});

async function ownedPackage(db: D1Database, packageId: string, userId: string) {
  const row = await db
    .prepare("SELECT * FROM export_packages WHERE id = ? AND user_id = ?")
    .bind(packageId, userId)
    .first<{ id: string; scene_id: string; kind: string; options: string; status: string; error: string | null; created_at: string; updated_at: string }>();
  if (!row) throw notFound("Package not found");
  return row;
}

exportsApp.get("/api/exports/:id", async (c) => {
  const pkg = await ownedPackage(c.env.DB, c.req.param("id"), c.get("userId"));
  const { results } = await c.env.DB.prepare(
    "SELECT path, writer, size_bytes, fidelity, status, error FROM export_files WHERE package_id = ? ORDER BY path",
  )
    .bind(pkg.id)
    .all<{ path: string; writer: string; size_bytes: number | null; fidelity: string; status: string; error: string | null }>();
  return c.json({
    id: pkg.id,
    sceneId: pkg.scene_id,
    kind: pkg.kind,
    options: JSON.parse(pkg.options),
    status: pkg.status,
    error: pkg.error,
    createdAt: pkg.created_at,
    updatedAt: pkg.updated_at,
    files: results.map((f) => ({
      path: f.path,
      writer: f.writer,
      sizeBytes: f.size_bytes,
      fidelity: f.fidelity,
      status: f.status,
      error: f.error,
      url: f.status === "succeeded" ? `/api/exports/${pkg.id}/files/${f.path}` : null,
    })),
  });
});

exportsApp.get("/api/exports/:id/files/*", async (c) => {
  const pkg = await ownedPackage(c.env.DB, c.req.param("id"), c.get("userId"));
  const path = decodeURIComponent(
    new URL(c.req.url).pathname.replace(/^\/api\/exports\/[^/]+\/files\//, ""),
  );
  const file = await c.env.DB.prepare(
    "SELECT r2_key FROM export_files WHERE package_id = ? AND path = ? AND status = 'succeeded'",
  )
    .bind(pkg.id, path)
    .first<{ r2_key: string }>();
  if (!file) throw notFound("File not found");
  const object = await c.env.BUCKET.get(file.r2_key);
  if (!object) throw notFound("File not found");
  const headers = new Headers();
  headers.set("Content-Type", contentType(path));
  headers.set("Content-Disposition", `attachment; filename="${path.split("/").pop()}"`);
  headers.set("Cache-Control", "private, max-age=0");
  return new Response(object.body, { headers });
});

export default exportsApp;
