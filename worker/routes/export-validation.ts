/**
 * Separate checks on handoff packages (#1099).
 *
 * Owner routes (404 to anyone else):
 *   GET  /api/exports/:id/validation            results that still hold, and what they add up to
 *   GET  /api/exports/:id/validation/:result    the tool's own report
 *   POST /api/exports/:id/validation            ask for a check; opens the package to the runner for a day
 *
 * Runner routes, with EXPORT_VALIDATION_SECRET as a bearer token (503 while it is not set):
 *   GET  /api/validation-runner/exports/:id          paths, sizes and digests
 *   GET  /api/validation-runner/exports/:id/files/*  one file
 *   POST /api/validation-runner/exports/:id/results  one result
 */
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../env";
import { validationReportSchema, type RunnerManifest } from "../../shared/export/package-validation";
import { ApiError, notFound, unauthorized } from "../lib/errors";
import { rateLimit } from "../middleware/rateLimit";
import { loadPackage } from "../services/export/receipts";
import { openRequest, packageForRunner, packageValidation, recordValidation, requestValidation, runnerSecret } from "../services/export/validation";
import { secretMatches } from "../services/readiness";
import { parseBody } from "./projects";

export const MAX_REPORT_BYTES = 256 * 1024;

const app = new Hono<AppEnv>();
const owner = "/api/exports/:id/validation", runner = "/api/validation-runner/exports/:id";
const noStore = createMiddleware<AppEnv>(async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
app.use(owner, noStore);
app.use(`${owner}/*`, noStore);

app.get(owner, async (c) => {
  const { pkg, files } = await loadPackage(c.env, c.get("userId"), c.req.param("id"));
  return c.json({ available: !!runnerSecret(c.env), request: await openRequest(c.env, pkg.id), ...(await packageValidation(c.env, pkg, files)) });
});
app.get(`${owner}/:result`, async (c) => {
  const { pkg } = await loadPackage(c.env, c.get("userId"), c.req.param("id"));
  const key = await c.env.DB.prepare("SELECT report_key FROM export_validations WHERE id = ? AND package_id = ?").bind(c.req.param("result"), pkg.id).first<string>("report_key");
  const report = key && await c.env.BUCKET.get(key);
  if (!report) throw notFound("Report not found");
  return c.json(validationReportSchema.parse(await report.json()));
});
app.post(owner, rateLimit("RL_GENERATION"), async (c) => {
  const { pkg } = await loadPackage(c.env, c.get("userId"), c.req.param("id"));
  return c.json(await requestValidation(c.env, pkg), 202);
});

app.use("/api/validation-runner/*", noStore, async (c, next) => {
  const secret = runnerSecret(c.env);
  if (!secret) throw new ApiError(503, "No separate checker is set up here.");
  if (!(await secretMatches(/^Bearer (.+)$/.exec(c.req.header("Authorization") ?? "")?.[1], secret))) throw unauthorized();
  await next();
});
app.get(runner, async (c) => {
  const { pkg, files, digests, packageSha256 } = await packageForRunner(c.env, c.req.param("id"));
  return c.json({
    packageId: pkg.id, packageSha256,
    files: files.map((f) => ({ path: f.path, bytes: digests.get(f.path)!.bytes, sha256: digests.get(f.path)!.sha256 })),
  } satisfies RunnerManifest);
});
app.get(`${runner}/files/*`, async (c) => {
  const { files } = await packageForRunner(c.env, c.req.param("id"));
  const path = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/api\/validation-runner\/exports\/[^/]+\/files\//, ""));
  const file = files.find((f) => f.path === path), object = file && await c.env.BUCKET.get(file.r2_key);
  if (!object) throw notFound("File not found");
  return new Response(object.body, { headers: { "Content-Type": "application/octet-stream" } });
});
app.post(`${runner}/results`, bodyLimit({ maxSize: MAX_REPORT_BYTES }), async (c) => {
  const report = await parseBody(await c.req.json().catch(() => null), validationReportSchema);
  return c.json(await recordValidation(c.env, c.req.param("id"), report), 201);
});

export default app;
