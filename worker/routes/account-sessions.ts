/** Where the signed-in account is signed in, and a way to end the others (#1265). Browser sessions only: connected apps are in Connect. */
import { Hono } from "hono";
import { z } from "zod";
import { currentSessionId } from "../auth/session";
import type { AppEnv } from "../env";
import { parseBody } from "./projects";

const sessions = new Hono<AppEnv>();

/** No identifier, address or device: none is stored, and the stored id is the digest of a secret. */
sessions.get("/api/account/sessions", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id = ? AS current, auth_method AS method, created_at, expires_at FROM sessions
      WHERE user_id = ? AND expires_at > unixepoch() ORDER BY current DESC, created_at DESC LIMIT 100`,
  ).bind(await currentSessionId(c), c.get("userId")).all<{ current: number; method: string | null; created_at: string; expires_at: number }>();
  c.header("Cache-Control", "private, no-store");
  return c.json({
    sessions: results.map((s) => ({
      current: s.current === 1, method: s.method,
      signedInAt: new Date(`${s.created_at.replace(" ", "T")}Z`).toISOString(), expiresAt: new Date(s.expires_at * 1000).toISOString(),
    })),
  });
});

sessions.post("/api/account/sessions/end-others", async (c) => {
  await parseBody(await c.req.json().catch(() => null), z.object({}).strict());
  const ended = await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ? RETURNING expires_at > unixepoch() AS live")
    .bind(c.get("userId"), await currentSessionId(c)).all<{ live: number }>();
  return c.json({ ended: ended.results.filter((s) => s.live).length });
});

export default sessions;
