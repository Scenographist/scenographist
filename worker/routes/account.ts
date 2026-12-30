/** What the signed-in account may do, and how much of it is used (#1272). */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { accountEntitlements } from "../services/entitlements";

const account = new Hono<AppEnv>();

account.get("/api/account/entitlements", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json(await accountEntitlements(c.env, c.get("userId")));
});

export default account;
