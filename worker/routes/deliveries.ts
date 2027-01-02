/**
 * Receipts beyond one package (#1097).
 *
 *   GET /api/projects/:id/receipts                 who received what, newest first (owner; 404 otherwise)
 *   GET /api/receipt-verification?digest=<sha256>  anyone: is this the digest of a receipt made here, is it
 *                                                  revoked, and what are its files' digests. No names, dates or paths.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { badRequest, notFound } from "../lib/errors";
import { projectDeliveries, verifyDigest } from "../services/export/receipt-index";
import { ownedProject } from "./projects";

const app = new Hono<AppEnv>();
app.get("/api/projects/:id/receipts", async (c) => {
  const userId = c.get("userId"), project = await ownedProject(c.env.DB, c.req.param("id"), userId), before = c.req.query("before");
  const at = before ? /^(\d{4}-[0-9T:.-]+Z)~([\w-]{1,100})~(\d{1,6})$/.exec(before) : null;
  if (before && !at) throw badRequest("Invalid page");
  c.header("Cache-Control", "private, no-store");
  return c.json(await projectDeliveries(c.env, userId, project.id, at ? { issuedAt: at[1], packageId: at[2], sequence: Number(at[3]) } : undefined));
});
app.get("/api/receipt-verification", async (c) => {
  const digest = c.req.query("digest") ?? "";
  if (!/^[a-f0-9]{64}$/.test(digest)) throw badRequest("Give a SHA-256 digest: 64 characters, 0 to 9 and a to f");
  c.header("Cache-Control", "no-store");
  const found = await verifyDigest(c.env, digest);
  if (!found) throw notFound("No receipt has this digest");
  return c.json(found);
});
export default app;
