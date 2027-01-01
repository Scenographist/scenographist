/**
 * Versioned connections (#1124): Speckle read-only import. Owner only.
 *
 *   GET    /api/connections                       the caller's connections, for the directory
 *   POST   /api/connections                       add one; its token is stored encrypted and never returned
 *   DELETE /api/connections/:id                   revoke: forgets the token, keeps the receipts
 *   POST   /api/connections/:id/previews          read one exact version; writes nothing to the scene
 *   POST   /api/connections/:id/previews/:previewId/decision   accept or decline, once
 *
 * Off by default. While off everything answers 503 connector_disabled, except
 * revoking: a person can always take back a token they gave.
 *
 * Adding a connection and reading a version need "other apps" in the plan
 * (connector.kinds). Deciding on a preview that was already read does not.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { ApiError } from "../lib/errors";
import { rateLimit } from "../middleware/rateLimit";
import { parseBody } from "./projects";
import { requireEntitlement } from "../services/entitlements";
import { finishPreview, startPreview } from "../services/speckle-exchange";
import { speckleHosts, speckleImportEnabled, type Refusal, type RefusalReason, type SpeckleReadClient } from "../services/speckle-import";
import { connectionToken, createConnection, exchangeDeps, listConnections, requireConnection, revokeConnection } from "../services/speckle-store";

/** Builds the reader for one connection. Tests pass a fake; null means this build has none. */
export type SpeckleClientFor = (env: Env, token: string | null) => SpeckleReadClient | null;

const id = z.string().min(1).max(200);
const createSchema = z.object({
  connector: z.literal("speckle"),
  label: z.string().trim().min(1).max(200),
  host: z.string().trim().toLowerCase().min(1).max(253),
  projectId: id.nullable().default(null),
  sceneId: id.nullable().default(null),
  /** A read-only Speckle token. Leave it out for a public model. */
  token: z.string().trim().min(1).max(500).regex(/^[\x21-\x7e]+$/, "Not a token").optional(),
  expiresInDays: z.number().int().min(1).max(365).optional(),
}).strict();
const metres = z.number().finite().min(-10_000).max(10_000);
const previewSchema = z.object({
  sceneId: id, projectId: id, modelId: id, versionId: id,
  originOffset: z.object({ x: metres, y: metres, z: metres }).strict(),
}).strict();
const decisionSchema = z.object({ decision: z.enum(["accept", "decline"]) }).strict();

const words: Record<RefusalReason, string> = {
  connector_disabled: "Importing from Speckle is switched off.",
  host_not_allowed: "This Speckle server is not approved for import.",
  not_owner: "Not found",
  connection_revoked: "This connection has ended. Connect again to import.",
  version_not_selected: "Choose one exact version of the model.",
  version_mismatch: "Speckle returned a different version from the one chosen. Nothing was imported.",
  unsupported_source_application: "Only versions sent from Revit or Rhino can be imported.",
  source_unavailable: "The model could not be read from Speckle. Nothing was imported.",
  unknown_units: "The model does not say which units it uses, so its sizes are not known.",
  duplicate_source_id: "Two elements in this version have the same id.",
  too_large: "This version is too large to import.",
  malformed_source: "This version could not be read.",
  patch_too_large: "This version changes too much to import at once.",
  scene_violation: "This version does not fit the scene's rules, for example its size.",
  preview_expired: "This preview has expired. Preview the version again.",
  preview_stale: "The scene has changed since the preview. Preview the version again.",
};
const ACCESS_REFUSED = "Speckle did not accept this connection's access. Its token may have been revoked. Nothing was imported.";
function refused(r: Refusal): never {
  const noAccess = r.reason === "source_unavailable" && (r.detail as { cause?: string } | undefined)?.cause === "access_refused";
  throw new ApiError(r.status as 400, noAccess ? ACCESS_REFUSED : words[r.reason], {
    reason: r.reason,
    ...(r.error ? { error: r.error } : {}),
    ...(r.detail === undefined ? {} : { detail: r.detail }),
    ...(r.currentRevision === undefined ? {} : { currentRevision: r.currentRevision }),
  });
}

/** How many skipped elements an answer names. The count is always complete. */
const SKIPPED_SHOWN = 100;

export function createConnectionRoutes(clientFor: SpeckleClientFor) {
  const app = new Hono<AppEnv>();
  const requireOn = (c: Context<AppEnv>) => {
    c.header("Cache-Control", "private, no-store");
    if (!speckleImportEnabled(c.env)) refused({ ok: false, status: 503, reason: "connector_disabled", error: null });
  };

  app.get("/api/connections", async (c) => {
    requireOn(c);
    return c.json({ connections: await listConnections(c.env, c.get("userId")) });
  });

  app.post("/api/connections", async (c) => {
    requireOn(c);
    const { expiresInDays, connector: _connector, ...body } = await parseBody(await c.req.json().catch(() => null), createSchema);
    if (!speckleHosts(c.env).includes(body.host)) refused({ ok: false, status: 503, reason: "host_not_allowed", error: null });
    await requireEntitlement(c.env, c.get("userId"), "connector.kinds", "other");
    return c.json(await createConnection(c.env, c.get("userId"), {
      ...body, expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000).toISOString() : null,
    }), 201);
  });

  app.delete("/api/connections/:id", async (c) => {
    await revokeConnection(c.env, c.get("userId"), c.req.param("id"));
    return c.body(null, 204);
  });

  app.post("/api/connections/:id/previews", rateLimit("RL_GENERATION"), async (c) => {
    requireOn(c);
    const userId = c.get("userId");
    const connection = await requireConnection(c.env, userId, c.req.param("id"));
    const { sceneId, ...selection } = await parseBody(await c.req.json().catch(() => null), previewSchema);
    await requireEntitlement(c.env, userId, "connector.kinds", "other");
    const result = await startPreview(exchangeDeps(c.env), sceneId, { ...selection, host: connection.host }, {
      userId, connection, enabled: true, allowedHosts: speckleHosts(c.env),
      client: clientFor(c.env, await connectionToken(c.env, userId, connection.connectionId)),
    });
    if (!result.ok) return refused(result);
    return c.json({ preview: result.preview, skipped: { count: result.skipped.length, elements: result.skipped.slice(0, SKIPPED_SHOWN) } }, 201);
  });

  app.post("/api/connections/:id/previews/:previewId/decision", async (c) => {
    requireOn(c);
    const userId = c.get("userId");
    const connection = await requireConnection(c.env, userId, c.req.param("id"));
    const { decision } = await parseBody(await c.req.json().catch(() => null), decisionSchema);
    const result = await finishPreview(exchangeDeps(c.env), c.req.param("previewId"), decision, { userId, connection });
    if ("ok" in result) return refused(result);
    return c.json(result);
  });
  return app;
}
