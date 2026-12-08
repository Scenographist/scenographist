import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resetDatabase, request, json } from "./helpers";
let previous: string;
beforeEach(async () => {
  await resetDatabase();
  previous = env.ENVIRONMENT;
  env.ENVIRONMENT = "production";
});
afterEach(() => {
  env.ENVIRONMENT = previous;
});
it("boots in production mode with migrated local D1 and denies anonymous project access", async () => {
  const health = await request("/api/health");
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({
    status: "ok",
    environment: "production",
  });
  expect((await request("/api/projects")).status).toBe(401);
  const schema = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','scenes','generation_jobs') ORDER BY name",
  ).all<{ name: string }>();
  expect(schema.results.map((x) => x.name)).toEqual([
    "generation_jobs",
    "scenes",
    "users",
  ]);
});
it("sets secure HttpOnly session cookies under the preview/production runtime policy", async () => {
  const registered = await request(
    "/api/auth/register",
    json("POST", {
      email: "deploy-smoke@example.test",
      password: "test-password-123",
    }),
  );
  expect(registered.status).toBe(201);
  const cookie = registered.headers.get("Set-Cookie")!;
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/Secure/i);
  expect(cookie).toMatch(/SameSite=Lax/i);
});
