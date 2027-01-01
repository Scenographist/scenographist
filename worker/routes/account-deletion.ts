/** Ask for, look at or cancel the deletion of the signed-in account (#1116). */
import { Hono } from "hono";
import { deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../env";
import { SESSION_COOKIE, sessionStartedAt } from "../auth/session";
import { badRequest } from "../lib/errors";
import { rateLimit } from "../middleware/rateLimit";
import { cancelDeletion, deletionStatus, requestDeletion } from "../services/account-deletion";

const routes = new Hono<AppEnv>();
// It checks a password, so it gets the sign-in limit.
routes.on("POST", "/api/account/deletion", rateLimit("RL_AUTH"));

const requestSchema = z.object({ confirm: z.literal("delete my account"), password: z.string().min(1).max(200).optional() }).strict();

routes.get("/api/account/deletion", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await deletionStatus(c.env, c.get("userId")));
});

routes.post("/api/account/deletion", async (c) => {
  const parsed = requestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest("Type “delete my account” to confirm. Nothing was changed.");
  const pending = await requestDeletion(c.env, c.get("userId"), await sessionStartedAt(c), parsed.data.password);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json(pending, 202);
});

routes.post("/api/account/deletion/cancel", async (c) => c.json(await cancelDeletion(c.env, c.get("userId"))));

export default routes;
