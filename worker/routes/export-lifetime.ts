/**
 * DELETE /api/exports/:id (#1098): the owner deletes a handoff package, with its
 * files and receipts. One with a receipt that is still current answers 409
 * until the caller repeats the request with ?confirm=true.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { deletePackage } from "../services/export/lifetime";

const app = new Hono<AppEnv>();
app.delete("/api/exports/:id", async (c) => {
  await deletePackage(c.env, c.get("userId"), c.req.param("id"), c.req.query("confirm") === "true");
  return c.body(null, 204);
});
export default app;
