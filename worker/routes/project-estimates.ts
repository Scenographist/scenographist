import { withStorageRoom } from "../services/storage-limit";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { clientEstimate, clientEstimateCsv, estimateSchema, type EstimateVersion } from "../../shared/project-estimates";
import { hashToken } from "../auth/session";
import type { AppEnv, Env } from "../env";
import { badRequest, notFound } from "../lib/errors";
import { clientEstimatePdf, estimatePrefix } from "../services/project-estimate-files";
import { ownedProject, parseBody } from "./projects";

const routes = new Hono<AppEnv>();
const path = "/api/projects/:id/estimates";
const looksLikeId = /^[a-f0-9]{64}$/;

async function readEstimate(bucket: Env["BUCKET"], prefix: string, id: string): Promise<EstimateVersion> {
  if (!looksLikeId.test(id)) throw notFound("Estimate not found");
  const item = await bucket.get(prefix + id);
  if (!item) throw notFound("Estimate not found");
  return { id, createdAt: item.uploaded.toISOString(), estimate: estimateSchema.parse(await item.json()) };
}

routes.use(path, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});
routes.use(`${path}/*`, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});

routes.get(path, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const prefix = estimatePrefix(userId, projectId);
  const cursor = c.req.query("cursor");
  if (cursor && cursor.length > 4096) throw badRequest("Invalid estimate cursor");
  const listing = await c.env.BUCKET.list({ prefix, cursor, limit: 50, include: ["customMetadata"] });
  return c.json({
    versions: listing.objects.map(item => ({
      id: item.key.slice(prefix.length), label: item.customMetadata?.label ?? "Saved estimate",
      asOf: item.customMetadata?.asOf ?? null, createdAt: item.uploaded.toISOString(),
    })).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    cursor: listing.truncated ? listing.cursor : null,
  });
});

routes.post(path, bodyLimit({ maxSize: 256 * 1024 }), async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const estimate = await parseBody(await c.req.json().catch(() => null), estimateSchema);
  const prefix = estimatePrefix(userId, projectId);
  if (estimate.previousId) await readEstimate(c.env.BUCKET, prefix, estimate.previousId);
  const bytes = JSON.stringify(estimate);
  const id = await hashToken(bytes);
  const key = prefix + id;
  const put = () => c.env.BUCKET.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" },
    customMetadata: { label: estimate.label, asOf: estimate.asOf },
  });
  // Saving the same version again stores nothing new.
  const inserted = await c.env.BUCKET.head(key) ? await put() : await withStorageRoom(c.env, userId, new TextEncoder().encode(bytes).byteLength, put);
  // If removal raced this write, the dedicated read will deny it and the
  // newly written object is removed instead of retaining a private orphan.
  try {
    await ownedProject(c.env.DB, projectId, userId);
  } catch (error) {
    if (inserted) await c.env.BUCKET.delete(key);
    throw error;
  }
  return c.json(await readEstimate(c.env.BUCKET, prefix, id), inserted ? 201 : 200);
});

routes.get(`${path}/:estimateId`, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  return c.json(await readEstimate(c.env.BUCKET, estimatePrefix(userId, projectId), c.req.param("estimateId")));
});

routes.get(`${path}/:estimateId/handoff/:format`, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id"), format = c.req.param("format");
  await ownedProject(c.env.DB, projectId, userId);
  if (format !== "csv" && format !== "pdf") throw notFound("Estimate format not found");
  const { estimate } = await readEstimate(c.env.BUCKET, estimatePrefix(userId, projectId), c.req.param("estimateId"));
  const client = clientEstimate(estimate);
  if (!client.rows.length) throw badRequest("Choose at least one line for the client handoff");
  const headers = new Headers({
    "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/pdf",
    "Content-Disposition": `attachment; filename="project-estimate.${format}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  return new Response(format === "csv" ? clientEstimateCsv(client) : await clientEstimatePdf(client), { headers });
});

export default routes;
