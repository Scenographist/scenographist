/**
 * #146: sign-in permission stays independent of document access. Google
 * sign-in asks for exactly `openid email profile`; a Drive connector must use
 * its own, separate grant and never widen this one.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { request } from "./helpers";

beforeEach(() => {
  env.GOOGLE_CLIENT_ID = "synthetic-client-id";
  env.GOOGLE_CLIENT_SECRET = "synthetic-client-secret";
});
afterEach(() => {
  delete (env as { GOOGLE_CLIENT_ID?: string }).GOOGLE_CLIENT_ID;
  delete (env as { GOOGLE_CLIENT_SECRET?: string }).GOOGLE_CLIENT_SECRET;
});

it("requests only openid, email and profile at Google sign-in", async () => {
  const res = await request("/api/auth/google", { redirect: "manual" });
  expect(res.status).toBe(302);
  const target = new URL(res.headers.get("Location")!);
  expect(target.origin).toBe("https://accounts.google.com");
  expect(target.searchParams.get("scope")!.split(" ").sort()).toEqual(["email", "openid", "profile"]);
  // No offline access or incremental grant rides along with sign-in.
  expect(target.searchParams.get("access_type")).toBeNull();
  expect(target.searchParams.get("include_granted_scopes")).toBeNull();
});
