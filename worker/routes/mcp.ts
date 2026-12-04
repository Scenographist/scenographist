/**
 * Remote MCP endpoint (#21): Streamable HTTP, stateless, JSON responses.
 * Authenticated by the bearer authenticator (middleware/auth.ts AUTHENTICATORS)
 * and limited by RL_MCP; exempt from RL_DEFAULT. See docs/mcp.md.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { rateLimit } from "../middleware/rateLimit";
import { unauthorized } from "../lib/errors";
import { handleRpc } from "../services/mcp/server";

const mcp = new Hono<AppEnv>();
mcp.use("/api/mcp", rateLimit("RL_MCP"));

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
  const response = await handleRpc({ env: c.env, userId: c.get("userId"), token }, message);
  if (!response) return c.body(null, 202);
  return c.json(response);
});

// No server-initiated stream and no session to end.
mcp.on(["GET", "DELETE"], "/api/mcp", (c) =>
  c.json({ error: "Method not allowed" }, 405, { Allow: "POST" }),
);

export default mcp;
