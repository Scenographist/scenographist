/**
 * API tokens, Live link state and MCP proposals (#21). Session-cookie routes
 * only: they are not under /api/mcp, so a bearer token gets 401 here, cannot
 * mint another token and cannot approve its own paid proposal.
 */
import { spentByToken } from "../services/mcp/proposals";
import { noRoom, requireEntitlement, room } from "../services/entitlements";
import { recordRevoked } from "../services/withdrawals";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { parseBody } from "./projects";
import { currentSessionId, hashToken } from "../auth/session";
import { randomToken } from "../auth/oauth";
import { id as prefixedId, now } from "../lib/ids";
import { badRequest, notFound, unauthorized } from "../lib/errors";
import {
  applyProposal,
  listProposals,
  rejectProposal,
} from "../services/mcp/proposals";
import { countRequest } from "../middleware/rateLimit";
import { shownPriceSchema } from "../services/job-credits";
import { ownedScene } from "../services/scene";
import { CONNECTION_KINDS } from "../../shared/connector-applications";
import { EXTRA_SCOPE_IDS, extraScopes, storedScopes } from "../../shared/connector-scopes";
import { liveProject, liveScene } from "../db/deleted";
import { CONNECTION_ENDS, liveLinkState, shownKind, storedKind } from "../services/mcp/linkState";
import { acceptInbound, listInbound, offerChanges, rejectInbound } from "../services/mcp/liveExchange";
import { audit, revokeGrant } from "../services/oauth";

const TOKEN_MAX_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const createTokenSchema = z
  .object({
    label: z.string().trim().min(1).max(100),
    clientKind: z.enum(CONNECTION_KINDS),
    sceneId: z.string().min(1).max(200).nullable().optional(),
    /** #142: limit the token to one project's scenes. */
    projectId: z.string().min(1).max(200).nullable().optional(),
    /** #142: "read" can only list and read scenes. Defaults to "write", as before. */
    access: z.enum(["read", "write"]).optional(),
    /** #1287: permissions beyond scenes. None unless asked for. */
    scopes: z.array(z.enum(EXTRA_SCOPE_IDS)).max(EXTRA_SCOPE_IDS.length).optional(),
    /** Lets the token itself confirm calls that spend credits (apply_proposal). */
    allowSpending: z.boolean().optional(),
    /** The most credits the token may spend by itself, in all and in one UTC day (#1264). Omit for no limit of its own. */
    spendLimitTotal: z.number().int().min(0).max(1_000_000).optional(),
    spendLimitDay: z.number().int().min(0).max(1_000_000).optional(),
    expiresInDays: z.number().int().min(1).max(TOKEN_MAX_DAYS).optional(),
  })
  .strict();
const approveSchema = z
  .object({
    rows: z.array(z.number().int().min(0)).min(1).max(50).optional(),
    /** What the app showed for each paid row, in order. */
    prices: z.array(shownPriceSchema).max(50).optional(),
  })
  .strict();

const exchangeSchema = z.object({ sceneId: z.string().min(1).max(200) }).strict();
const acceptSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    returnDigest: z.string().regex(/^[a-f0-9]{64}$/),
    changes: z.array(z.object({ id: z.string().min(1).max(100), field: z.enum(["name", "position_m", "rotation_deg", "materialId"]) }).strict()).min(1).max(1000),
  })
  .strict();

interface TokenRow {
  id: string;
  label: string;
  client_kind: string;
  application: string | null;
  scene_id: string | null;
  project_id: string | null;
  access: "read" | "write";
  scopes: string;
  allow_spending: number;
  spend_limit_total: number | null;
  spend_limit_day: number | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /** Null only for historical application tokens. */
  expires_at?: string | null;
  oauth_client_id?: string | null;
}
const toToken = (r: TokenRow) => ({
  id: r.id,
  label: r.label,
  clientKind: shownKind(r),
  sceneId: r.scene_id,
  projectId: r.project_id,
  access: r.access,
  scopes: storedScopes(r.scopes, r.access),
  allowSpending: r.allow_spending === 1,
  spendLimitTotal: r.spend_limit_total,
  spendLimitDay: r.spend_limit_day,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
  /**
   * #142: when the grant ends, null for historical app tokens. For an OAuth grant this is
   * its live refresh token's expiry: the hour-long access token rotates on
   * refresh, so its own expiry would show a usable connection as expired.
   */
  expiresAt: r.expires_at ?? null,
  /** #142: true for a grant a client obtained through OAuth. */
  oauth: !!r.oauth_client_id,
});

const tokens = new Hono<AppEnv>();

tokens.post("/api/tokens", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), createTokenSchema);
  const userId = c.get("userId");
  if (body.sceneId) await ownedScene(c.env.DB, body.sceneId, userId);
  if (body.projectId) {
    const project = await c.env.DB.prepare(`SELECT 1 AS ok FROM projects WHERE id = ? AND user_id = ? AND ${liveProject("projects.id")}`)
      .bind(body.projectId, userId)
      .first();
    if (!project) throw notFound("Project not found");
    if (body.sceneId) {
      const inProject = await c.env.DB.prepare("SELECT 1 AS ok FROM scenes WHERE id = ? AND project_id = ?")
        .bind(body.sceneId, body.projectId)
        .first();
      if (!inProject) throw badRequest("The scene is not in that project");
    }
  }
  // Spending is a write; a read token cannot confirm paid calls.
  if (body.access === "read" && body.allowSpending) throw badRequest("A read-only token cannot spend credits");
  if (!body.allowSpending && (body.spendLimitTotal !== undefined || body.spendLimitDay !== undefined)) throw badRequest("A spending limit needs a token that may spend");
  const access = body.access ?? "write";
  const scopes = extraScopes(body.scopes ?? [], access);
  if (body.scopes?.some((s) => !scopes.includes(s))) throw badRequest("A read-only token cannot start new work");
  await requireEntitlement(c.env, userId, "connector.kinds", storedKind(body.clientKind).client_kind);
  const account = await requireEntitlement(c.env, userId, "token.count", 1);
  const free = room(account, "token.count");
  const secret = `sgt_${randomToken()}`;
  const createdAt = now();
  const row: TokenRow = {
    id: prefixedId("tok"),
    label: body.label,
    ...storedKind(body.clientKind),
    scene_id: body.sceneId ?? null,
    project_id: body.projectId ?? null,
    access,
    scopes: scopes.join(" "),
    allow_spending: body.allowSpending ? 1 : 0,
    spend_limit_total: body.spendLimitTotal ?? null,
    spend_limit_day: body.spendLimitDay ?? null,
    created_at: createdAt,
    expires_at: new Date(Date.parse(createdAt) + (body.expiresInDays ?? TOKEN_MAX_DAYS) * DAY_MS).toISOString(),
    last_used_at: null,
    revoked_at: null,
  };
  // Ending all of a person's access must not leave a token made at that moment.
  const inserted = await c.env.DB.prepare(
    `INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, application, scene_id, project_id, access, scopes, allow_spending, spend_limit_total, spend_limit_day, created_at, expires_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ?) AND ${free.sql}`,
  )
    .bind(
      row.id,
      userId,
      await hashToken(secret),
      row.label,
      row.client_kind,
      row.application,
      row.scene_id,
      row.project_id,
      row.access,
      row.scopes,
      row.allow_spending,
      row.spend_limit_total,
      row.spend_limit_day,
      row.created_at,
      row.expires_at,
      await currentSessionId(c),
      userId,
      ...free.args,
    )
    .run();
  if (!inserted.meta.changes) throw await noRoom(c.env, account, "token.count") ?? unauthorized();
  // The secret is returned once; only its hash is stored.
  c.header("Cache-Control", "private, no-store");
  return c.json({ ...toToken(row), token: secret }, 201);
});

/**
 * Tokens with what the Connect directory (#141) shows per connection: the
 * last time a tool call through it reached a scene (scene_links.last_seen_at;
 * last_used_at is touched by any authenticated request, even a refused one)
 * and how many scenes hold a refused conflict.
 */
tokens.get("/api/tokens", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.label, t.client_kind, t.application, t.scene_id, t.project_id, t.access, t.scopes, t.allow_spending, t.spend_limit_total, t.spend_limit_day,
            ${spentByToken()} AS spent,
            t.created_at, t.last_used_at, t.revoked_at, t.oauth_client_id,
            ${CONNECTION_ENDS} AS expires_at,
            (SELECT MAX(l.last_seen_at) FROM scene_links l WHERE l.token_id = t.id AND l.user_id = t.user_id) AS last_exchange_at,
            (SELECT COUNT(*) FROM scene_links l WHERE l.token_id = t.id AND l.user_id = t.user_id AND l.conflicts <> '[]' AND ${liveScene("l.scene_id")}) AS conflict_scenes
       FROM api_tokens t WHERE t.user_id = ? ORDER BY t.created_at DESC`,
  )
    .bind(c.get("userId"))
    .all<TokenRow & { spent: number; last_exchange_at: string | null; conflict_scenes: number }>();
  return c.json(
    results.map((r) => ({ ...toToken(r), spentByToken: r.spent, lastExchangeAt: r.last_exchange_at, conflictScenes: r.conflict_scenes })),
  );
});

tokens.delete("/api/tokens/:id", async (c) => {
  const result = await c.env.DB.prepare(
    "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
  )
    .bind(now(), c.req.param("id"), c.get("userId"))
    .run();
  if (!result.meta.changes) throw notFound("Token not found");
  // #142: an OAuth grant's refresh tokens end with it.
  const grant = await c.env.DB.prepare("SELECT oauth_client_id FROM api_tokens WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ oauth_client_id: string | null }>();
  if (grant?.oauth_client_id) {
    await revokeGrant(c.env, c.req.param("id"));
    await audit(c.env, {
      event: "revoke",
      outcome: "granted",
      userId: c.get("userId"),
      clientId: grant.oauth_client_id,
      tokenId: c.req.param("id"),
      reason: "revoked_in_app",
    });
  } else await recordRevoked(c.env, c.get("userId"), { kind: "api-token", id: c.req.param("id") });
  return c.body(null, 204);
});

tokens.get("/api/live-links", async (c) => {
  const userId = c.get("userId");
  const sceneId = c.req.query("sceneId") || null;
  if (sceneId) await ownedScene(c.env.DB, sceneId, userId);
  return c.json({ clients: await liveLinkState(c.env, userId, sceneId) });
});

/**
 * #1126. push: tell the tool that the scene's changes since its last read are
 * waiting for it. pull: read what the tool returned, compared with the scene as
 * it is now. Neither changes the scene.
 */
tokens.post("/api/live-links/:id/push", async (c) => {
  const { sceneId } = await parseBody(await c.req.json().catch(() => null), exchangeSchema);
  return c.json(await offerChanges(c.env, c.get("userId"), c.req.param("id"), sceneId));
});
tokens.post("/api/live-links/:id/pull", async (c) => {
  const { sceneId } = await parseBody(await c.req.json().catch(() => null), exchangeSchema);
  c.header("Cache-Control", "private, no-store");
  return c.json(await listInbound(c.env, c.get("userId"), c.req.param("id"), sceneId));
});
tokens.post("/api/live-links/changes/:id/accept", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), acceptSchema);
  return c.json(await acceptInbound(c.env, c.get("userId"), c.req.param("id"), body));
});
tokens.post("/api/live-links/changes/:id/reject", async (c) => c.json(await rejectInbound(c.env, c.get("userId"), c.req.param("id"))));

// Paid MCP calls waiting for the user (tokens without allowSpending).
tokens.get("/api/live-links/proposals", async (c) => {
  const userId = c.get("userId");
  const sceneId = c.req.query("sceneId") || null;
  if (sceneId) await ownedScene(c.env.DB, sceneId, userId);
  return c.json({ proposals: await listProposals(c.env, userId, sceneId) });
});

tokens.post("/api/live-links/proposals/:id/approve", async (c) => {
  const body = await parseBody((await c.req.json().catch(() => ({}))) ?? {}, approveSchema);
  return c.json(await applyProposal(c.env, c.get("userId"), c.req.param("id"), {
    ...body,
    admit: () => countRequest(c, "RL_GENERATION"),
  }), 201);
});

tokens.post("/api/live-links/proposals/:id/reject", async (c) => {
  return c.json(await rejectProposal(c.env, c.get("userId"), c.req.param("id")));
});

export default tokens;
