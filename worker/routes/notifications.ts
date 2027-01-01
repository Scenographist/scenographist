/** The owner's notices (#1093). Every route reads or changes only the signed-in account's own. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { badRequest, notFound } from "../lib/errors";
import { listNotices, markNoticeRead, markNoticesRead, unreadNotices } from "../services/notifications";

const readSchema = z.object({ through: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict();
const notifications = new Hono<AppEnv>();
notifications.get("/api/notifications", async (c) => {
  const since = c.req.query("since");
  if (since !== undefined && !/^\d{1,15}$/.test(since)) throw badRequest("since: a position from an earlier answer");
  c.header("Cache-Control", "no-store");
  return c.json(await listNotices(c.env, c.get("userId"), since === undefined ? null : Number(since)));
});
notifications.post("/api/notifications/read", async (c) => {
  const body = readSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw badRequest("through: the position of the newest notice shown");
  await markNoticesRead(c.env, c.get("userId"), body.data.through);
  return c.json({ unread: await unreadNotices(c.env, c.get("userId")) });
});
notifications.post("/api/notifications/:id/read", async (c) => {
  if (!(await markNoticeRead(c.env, c.get("userId"), c.req.param("id")))) throw notFound("Notice not found");
  return c.json({ unread: await unreadNotices(c.env, c.get("userId")) });
});
export default notifications;
