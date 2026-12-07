/**
 * Build sheet routes (#24). Session-only, owner-only (another user's scene,
 * object or piece is 404). Nothing here enqueues a job, writes generation_jobs
 * or calls a provider or model.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { parseBody } from "./projects";
import { getSheet, setDimensionChecked, STEP_UNAVAILABLE_REASON, type ReadySheet } from "../services/buildsheet/sheet";
import { rebuildExact, rebuildSchema } from "../services/buildsheet/rebuild";
import { cutListCsv } from "../services/buildsheet/csv";
import { drawingPdf } from "../services/buildsheet/drawing";
import { stepFile } from "../services/buildsheet/step";
import { ApiError } from "../lib/errors";
import "../services/buildsheet/register";

const base = "/api/scenes/:id/objects/:objectId/build-sheet";
const routes = new Hono<AppEnv>();

async function readySheet(c: { env: AppEnv["Bindings"]; get(k: "userId"): string; req: { param(k: string): string } }) {
  const sheet = await getSheet(c.env, c.get("userId"), c.req.param("id"), c.req.param("objectId"));
  if (sheet.state !== "ready") throw new ApiError(409, sheet.reason, { state: sheet.state });
  return sheet;
}
const fileName = (sheet: ReadySheet, ext: string) =>
  `${sheet.piece.name.replace(/[^A-Za-z0-9._-]+/g, "-")}-build-sheet.${ext}`;

routes.get(base, async (c) =>
  c.json(await getSheet(c.env, c.get("userId"), c.req.param("id"), c.req.param("objectId"))),
);

routes.patch(`${base}/dimensions/:key`, async (c) => {
  const body = await parseBody(
    await c.req.json().catch(() => null),
    z.object({ checked: z.boolean() }).strict(),
  );
  await setDimensionChecked(c.env, c.get("userId"), c.req.param("id"), c.req.param("objectId"), c.req.param("key"), body.checked);
  return c.json(await getSheet(c.env, c.get("userId"), c.req.param("id"), c.req.param("objectId")));
});

routes.post(`${base}/rebuild-exact`, async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), rebuildSchema);
  const response = await rebuildExact(c.env, c.get("userId"), c.req.param("id"), c.req.param("objectId"), body);
  // Lock, geometry and revision violations come back exactly as scene-graph returned them.
  if (!response.ok) return response;
  return c.json(await getSheet(c.env, c.get("userId"), c.req.param("id"), c.req.param("objectId")));
});

routes.get(`${base}.csv`, async (c) => {
  const sheet = await readySheet(c);
  return c.body(
    cutListCsv({
      sceneTitle: sheet.scene.title,
      pieceName: sheet.piece.name,
      fidelity: sheet.piece.fidelity,
      parts: sheet.parts,
      dimensions: sheet.dimensions,
    }),
    200,
    {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName(sheet, "csv")}"`,
      "Cache-Control": "private, no-store",
    },
  );
});

routes.get(`${base}.pdf`, async (c) => {
  const sheet = await readySheet(c);
  return new Response(await drawingPdf(sheet), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName(sheet, "pdf")}"`,
      "Cache-Control": "private, no-store",
    },
  });
});

routes.get(`${base}.step`, async (c) => {
  const sheet = await readySheet(c);
  if (!sheet.step.available) return c.json({ error: STEP_UNAVAILABLE_REASON, available: false }, 404);
  const body = stepFile({
    name: sheet.piece.name,
    primitives: sheet.primitives,
    timestamp: new Date().toISOString().slice(0, 19),
    description: `${sheet.scene.title} / ${sheet.piece.name} / take ${sheet.takeName ?? "-"} / ${sheet.uncheckedCount} unchecked dimension(s)`,
  });
  return c.body(body, 200, {
    "Content-Type": "model/step",
    "Content-Disposition": `attachment; filename="${fileName(sheet, "step")}"`,
    "Cache-Control": "private, no-store",
  });
});

export default routes;
