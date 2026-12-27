/** GET /api/feed: the signed-in account's own live channel (#1144). `after` is the last number the page saw. */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { currentSessionId } from "../auth/session";
import { rateLimit } from "../middleware/rateLimit";

const live = new Hono<AppEnv>();
// Every page load opens one, so it must not spend the requests the page itself needs.
live.get("/api/feed", rateLimit("RL_DEFAULT", "feed"), async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") return c.json({ error: "WebSocket upgrade required" }, 426);
  // An explicit cross-site Origin may not use a signed-in browser's session.
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "Origin not allowed" }, 403);
  const session = await currentSessionId(c);
  if (!session) return c.json({ error: "Sign in to see live progress" }, 401);
  if (!c.env.USER_FEED) return c.json({ error: "Live progress is not set up here" }, 503);
  const after = c.req.query("after");
  const url = new URL("https://feed/live");
  if (after !== undefined) url.searchParams.set("after", after);
  const userId = c.get("userId");
  return c.env.USER_FEED.get(c.env.USER_FEED.idFromName(userId)).fetch(
    new Request(url, { headers: { Upgrade: "websocket", "X-User-Id": userId, "X-Session-Id": session } }),
  );
});
export default live;
