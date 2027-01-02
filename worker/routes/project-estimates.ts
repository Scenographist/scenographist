import { withStorageRoom } from "../services/storage-limit";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { clientEstimate, clientEstimateCsv, estimateSchema } from "../../shared/project-estimates";
import { hashToken } from "../auth/session";
import type { AppEnv, Env } from "../env";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { clientEstimatePdf, estimatePrefix, readEstimate } from "../services/project-estimate-files";
import { listDecisions, recordDecision } from "../services/estimate-decisions";
import { requireTakeComponents } from "../services/estimate-components";
import { decisionInputSchema } from "../../shared/estimate-decisions";
import { createEstimateLink, estimateDownloads, listEstimateLinks, revokeEstimateLink } from "../services/estimate-links";
import { MAX_LINK_HOURS, sharingOn } from "../services/export/links";
import { recordRevoked } from "../services/withdrawals";
import { rateLimit } from "../middleware/rateLimit";
import { ownedProject, parseBody } from "./projects";

const routes = new Hono<AppEnv>();
const path = "/api/projects/:id/estimates";
async function archivedIds(env: Env, projectId: string) {
  const { results } = await env.DB.prepare("SELECT estimate_id FROM project_estimate_archives WHERE project_id = ?").bind(projectId).all<{ estimate_id: string }>();
  return new Set(results.map(r => r.estimate_id));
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
  // Archived versions are left out, or listed alone with ?archived=true.
  const archived = await archivedIds(c.env, projectId), wanted = c.req.query("archived") === "true";
  const listing = await c.env.BUCKET.list({ prefix, cursor, limit: 50, include: ["customMetadata"] });
  return c.json({
    versions: listing.objects.map(item => ({
      id: item.key.slice(prefix.length), label: item.customMetadata?.label ?? "Saved estimate",
      asOf: item.customMetadata?.asOf ?? null, createdAt: item.uploaded.toISOString(),
    })).filter(v => archived.has(v.id) === wanted).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    cursor: listing.truncated ? listing.cursor : null,
  });
});

routes.post(path, bodyLimit({ maxSize: 256 * 1024 }), async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const estimate = await parseBody(await c.req.json().catch(() => null), estimateSchema);
  const prefix = estimatePrefix(userId, projectId);
  await requireTakeComponents(c.env, userId, projectId, estimate);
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
  // Saving a version again puts it back on the list.
  await c.env.DB.prepare("DELETE FROM project_estimate_archives WHERE project_id = ? AND estimate_id = ?").bind(projectId, id).run();
  return c.json(await readEstimate(c.env.BUCKET, prefix, id), inserted ? 201 : 200);
});

routes.get(`${path}/:estimateId`, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  return c.json(await readEstimate(c.env.BUCKET, estimatePrefix(userId, projectId), c.req.param("estimateId")));
});

// Off the list, and back on it (#1097). The estimate itself is kept, and versions that follow it still open it.
routes.post(`${path}/:estimateId/archive`, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const { id } = await readEstimate(c.env.BUCKET, estimatePrefix(userId, projectId), c.req.param("estimateId"));
  await c.env.DB.prepare("INSERT INTO project_estimate_archives (project_id, estimate_id, archived_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
    .bind(projectId, id, new Date().toISOString()).run();
  return c.body(null, 204);
});
routes.delete(`${path}/:estimateId/archive`, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const { id } = await readEstimate(c.env.BUCKET, estimatePrefix(userId, projectId), c.req.param("estimateId"));
  await c.env.DB.prepare("DELETE FROM project_estimate_archives WHERE project_id = ? AND estimate_id = ?").bind(projectId, id).run();
  return c.body(null, 204);
});
// What the owner decided on one saved version (#572). A version never changes, so a decision cannot drift from its terms.
routes.get(`${path}/:estimateId/decisions`, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const { id } = await readEstimate(c.env.BUCKET, estimatePrefix(userId, projectId), c.req.param("estimateId"));
  return c.json({ decisions: await listDecisions(c.env, userId, projectId, id) });
});
routes.post(`${path}/:estimateId/decisions`, bodyLimit({ maxSize: 8 * 1024 }), async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const input = await parseBody(await c.req.json().catch(() => null), decisionInputSchema);
  const prefix = estimatePrefix(userId, projectId);
  const version = await readEstimate(c.env.BUCKET, prefix, c.req.param("estimateId"));
  const previous = version.estimate.previousId ? await readEstimate(c.env.BUCKET, prefix, version.estimate.previousId) : undefined;
  return c.json(await recordDecision(c.env, userId, projectId, version, previous, input), 201);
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

// Links that open the client copy without an account (#1097). Recipients use /api/package-links/:token.
const links = `${path}/:estimateId/links`;
const newLinkSchema = z.object({
  recipient: z.string().trim().min(1).max(200),
  // No default: how long a link should last is the owner's to say each time.
  expiresInHours: z.number().positive().max(MAX_LINK_HOURS),
  password: z.string().min(4).max(200).optional(),
}).strict();
async function ownEstimate(c: Context<AppEnv>) {
  const userId = c.get("userId"), projectId = c.req.param("id")!;
  await ownedProject(c.env.DB, projectId, userId);
  const { id } = await readEstimate(c.env.BUCKET, estimatePrefix(userId, projectId), c.req.param("estimateId")!);
  return { userId, projectId, id };
}
routes.post(links, rateLimit("RL_GENERATION"), bodyLimit({ maxSize: 4096 }), async c => {
  const { userId, projectId, id } = await ownEstimate(c);
  if (!sharingOn(c.env)) throw new ApiError(503, "Links to estimates are not turned on here.");
  return c.json(await createEstimateLink(c.env, userId, projectId, id, await parseBody(await c.req.json().catch(() => null), newLinkSchema)), 201);
});
routes.get(links, async c => {
  const { projectId, id } = await ownEstimate(c);
  return c.json({ available: sharingOn(c.env), links: await listEstimateLinks(c.env, projectId, id) });
});
routes.get(`${links}/:linkId`, async c => {
  const { projectId, id } = await ownEstimate(c);
  const link = (await listEstimateLinks(c.env, projectId, id)).find(l => l.id === c.req.param("linkId"));
  if (!link) throw notFound("Link not found");
  return c.json({ link, downloads: await estimateDownloads(c.env, link.id) });
});
routes.delete(`${links}/:linkId`, async c => {
  const { userId, projectId, id } = await ownEstimate(c);
  const link = await revokeEstimateLink(c.env, projectId, id, c.req.param("linkId"));
  await recordRevoked(c.env, userId, { kind: "estimate-link", id: link.id });
  return c.json({ link });
});

export default routes;
