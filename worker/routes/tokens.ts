/**
 * API tokens, Live link state and MCP proposals (#21). Session-cookie routes
 * only: they are not under /api/mcp, so a bearer token gets 401 here, cannot
 * mint another token and cannot approve its own paid proposal.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { parseBody } from "./projects";
import { hashToken } from "../auth/session";
import { randomToken } from "../auth/oauth";
import { id as prefixedId, now } from "../lib/ids";
import { notFound } from "../lib/errors";
import {
  applyProposal,
  listProposals,
  rejectProposal,
} from "../services/mcp/proposals";
import { ownedScene } from "../services/scene";
import { liveLinkState } from "../services/mcp/linkState";

const createTokenSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    clientKind: z.enum(["blender", "unreal", "unity", "other"]),
    sceneId: z.string().min(1).max(200).nullable().optional(),
    /** Lets the token itself confirm calls that spend credits (apply_proposal). */
    allowSpending: z.boolean().optional(),
  })
  .strict();
const approveSchema = z
  .object({ rows: z.array(z.number().int().min(0)).min(1).max(50).optional() })
  .strict();

interface TokenRow {
  id: string;
  label: string;
  client_kind: string;
  scene_id: string | null;
  allow_spending: number;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}
const toToken = (r: TokenRow) => ({
  id: r.id,
  label: r.label,
  clientKind: r.client_kind,
  sceneId: r.scene_id,
  allowSpending: r.allow_spending === 1,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
});

const tokens = new Hono<AppEnv>();

tokens.post("/api/tokens", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), createTokenSchema);
  const userId = c.get("userId");
  if (body.sceneId) await ownedScene(c.env.DB, body.sceneId, userId);
  const secret = `sgt_${randomToken()}`;
  const row: TokenRow = {
    id: prefixedId("tok"),
    label: body.label,
    client_kind: body.clientKind,
    scene_id: body.sceneId ?? null,
    allow_spending: body.allowSpending ? 1 : 0,
    created_at: now(),
    last_used_at: null,
    revoked_at: null,
  };
  await c.env.DB.prepare(
    "INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, scene_id, allow_spending, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      row.id,
      userId,
      await hashToken(secret),
      row.label,
      row.client_kind,
      row.scene_id,
      row.allow_spending,
      row.created_at,
    )
    .run();
  // The secret is returned once; only its hash is stored.
  return c.json({ ...toToken(row), token: secret }, 201);
});

tokens.get("/api/tokens", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, label, client_kind, scene_id, allow_spending, created_at, last_used_at, revoked_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC",
  )
    .bind(c.get("userId"))
    .all<TokenRow>();
  return c.json(results.map(toToken));
});

tokens.delete("/api/tokens/:id", async (c) => {
  const result = await c.env.DB.prepare(
    "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
  )
    .bind(now(), c.req.param("id"), c.get("userId"))
    .run();
  if (!result.meta.changes) throw notFound("Token not found");
  return c.body(null, 204);
});

tokens.get("/api/live-links", async (c) => {
  const userId = c.get("userId");
  const sceneId = c.req.query("sceneId") || null;
  if (sceneId) await ownedScene(c.env.DB, sceneId, userId);
  return c.json({ clients: await liveLinkState(c.env, userId, sceneId) });
});

// Paid MCP calls waiting for the user (tokens without allowSpending).
tokens.get("/api/live-links/proposals", async (c) => {
  const userId = c.get("userId");
  const sceneId = c.req.query("sceneId") || null;
  if (sceneId) await ownedScene(c.env.DB, sceneId, userId);
  return c.json({ proposals: await listProposals(c.env, userId, sceneId) });
});

tokens.post("/api/live-links/proposals/:id/approve", async (c) => {
  const body = await parseBody((await c.req.json().catch(() => ({}))) ?? {}, approveSchema);
  return c.json(await applyProposal(c.env, c.get("userId"), c.req.param("id"), body.rows), 201);
});

tokens.post("/api/live-links/proposals/:id/reject", async (c) => {
  return c.json(await rejectProposal(c.env, c.get("userId"), c.req.param("id")));
});

export default tokens;
