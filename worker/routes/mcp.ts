/**
 * Remote MCP endpoint (#21): Streamable HTTP, stateless, JSON responses.
 * Authenticated by the bearer authenticator (middleware/auth.ts AUTHENTICATORS)
 * and limited by RL_MCP; exempt from RL_DEFAULT. See docs/mcp.md.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { rateLimit } from "../middleware/rateLimit";
import { unauthorized, correlateRpcError } from "../lib/errors";
import { handleRpc, READ_TOOLS, SUPPORTED_PROTOCOLS } from "../services/mcp/server";
import { bearerChallenge, SCOPE_WRITE, serverOrigin } from "../services/oauth";

const mcp = new Hono<AppEnv>();
mcp.use("/api/mcp", rateLimit("RL_MCP"));
mcp.use("/api/mcp", async (c, next) => {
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
  // #142: an OAuth client with only scenes:read that calls an editing tool
  // gets the HTTP challenge MCP clients act on (step-up authorization). App
  // tokens keep the JSON-RPC refusal they always had.
  const call = message as { id?: unknown; method?: unknown; params?: { name?: unknown } } | null;
  if (
    token.oauth &&
    token.access === "read" &&
    call?.method === "tools/call" &&
    typeof call.params?.name === "string" &&
    !READ_TOOLS.has(call.params.name)
  )
    return c.json(
      { jsonrpc: "2.0", id: call.id ?? null, error: { code: -32600, message: "This tool needs the scenes:write scope" } },
      403,
      {
        "WWW-Authenticate": bearerChallenge(serverOrigin(c.env, c.req.url), {
          error: "insufficient_scope",
          scope: `scenes:read ${SCOPE_WRITE}`,
          description: "Editing scenes needs the scenes:write scope",
        }),
      },
    );
  const response = await handleRpc({ env: c.env, userId: c.get("userId"), token }, message);
  if (!response) return c.body(null, 202);
  const correlationId=c.get("correlationId");
  if(response.error && correlationId) return c.json({...response,error:correlateRpcError(response.error,correlationId)});
  return c.json(response);
});

// No server-initiated stream and no session to end.
mcp.on(["GET", "DELETE"], "/api/mcp", (c) =>
  c.json({ error: "Method not allowed" }, 405, { Allow: "POST" }),
);

export default mcp;
