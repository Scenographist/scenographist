/**
 * Remote MCP endpoint (#21): Streamable HTTP, stateless, JSON responses.
 * Authenticated by the bearer authenticator (middleware/auth.ts AUTHENTICATORS)
 * and limited by RL_MCP; exempt from RL_DEFAULT. See docs/mcp.md.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { accountPlan, choiceRefusal } from "../services/entitlements";
import { countRequest, rateLimit } from "../middleware/rateLimit";
import { unauthorized, correlateRpcError } from "../lib/errors";
import { handleRpc, SUPPORTED_PROTOCOLS } from "../services/mcp/server";
import { OAuthScopeRequired } from "../services/mcp/access";
import { audit, bearerChallenge, serverOrigin } from "../services/oauth";

const mcp = new Hono<AppEnv>();
mcp.use("/api/mcp", rateLimit("RL_MCP"));
mcp.use("/api/mcp", async (c, next) => {
  // A web page on another site must not reach this endpoint (2025-11-25
  // transport). Assistants call it from a server or a program, without Origin.
  const from = c.req.header("Origin");
  if (from !== undefined && from !== serverOrigin(c.env, c.req.url) && from !== new URL(c.req.url).origin)
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed" } }, 403);
  // The stateless 2025 transport accepts headerless legacy clients, but an
  // explicit unsupported revision must fail before parsing or dispatching RPC.
  const version = c.req.header("MCP-Protocol-Version");
  if (version !== undefined && !SUPPORTED_PROTOCOLS.includes(version))
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Unsupported MCP protocol version" } }, 400);
  await next();
});

mcp.post("/api/mcp", async (c) => {
  const token = c.get("apiToken");
  if (!token) throw unauthorized();
  let message: unknown;
  try {
    message = await c.req.json();
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (Array.isArray(message))
    return c.json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batches are not supported" } },
      400,
    );
  const userId = c.get("userId");
  // On every call, so a change of plan applies to the next one (#1277).
  const refusal = choiceRefusal(await accountPlan(c.env.DB, userId), "connector.kinds", token.oauthClientId ? "assistant" : token.clientKind);
  if (refusal) {
    const id = (message as { id?: unknown } | null)?.id;
    if (id === undefined) return c.body(null, 202);
    const error = { code: -32001, message: refusal.message, data: refusal.details };
    return c.json({ jsonrpc: "2.0", id, error: correlateRpcError(error, c.get("correlationId") ?? "") });
  }
  try {
    const response = await handleRpc({ env: c.env, userId, token, origin: serverOrigin(c.env, c.req.url), admit: () => countRequest(c, "RL_GENERATION") }, message);
    if (!response) return c.body(null, 202);
    const correlationId = c.get("correlationId");
    if (response.error && correlationId)
      return c.json({ ...response, error: correlateRpcError(response.error, correlationId) });
    return c.json(response);
  } catch (error) {
    if (!(error instanceof OAuthScopeRequired)) throw error;
    await audit(c.env, {
      event: "access",
      outcome: "refused",
      userId,
      clientId: token.oauthClientId,
      tokenId: token.id,
      reason: "insufficient_scope",
    });
    return c.json(
      { jsonrpc: "2.0", id: error.requestId, error: { code: -32600, message: error.message } },
      403,
      {
        "WWW-Authenticate": bearerChallenge(serverOrigin(c.env, c.req.url), {
          error: "insufficient_scope",
          scope: error.scope,
          description: error.message,
        }),
      },
    );
  }
});

// No server-initiated stream and no session to end.
mcp.on(["GET", "DELETE"], "/api/mcp", (c) =>
  c.json({ error: "Method not allowed" }, 405, { Allow: "POST" }),
);

export default mcp;
