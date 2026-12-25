/** #580: a change made with a session cookie is refused when another site sent it. */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, registerUser, request, requestAs, resetDatabase, TEST_ORIGIN, type TestUser } from "./helpers";

const PASSWORD = "test-password-123";
// Another site, a sibling subdomain, another scheme or port, and what a sandboxed frame sends.
const OTHERS = ["https://attacker.example.test", "https://sub.example.com", "http://example.com", "https://example.com:8443", "null"];
let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("origin@example.test"); });

const from = (init: RequestInit, origin?: string) => {
  const headers = new Headers(init.headers);
  if (origin === undefined) headers.delete("Origin"); else headers.set("Origin", origin);
  return { ...init, headers };
};
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const task = json("POST", { title: "Task" });

describe("a signed-in change", () => {
  it.each(OTHERS)("from %s is refused and changes nothing", async origin => {
    const made = await (await requestAs(user, "/api/tasks", task)).json() as { id: string };
    expect((await requestAs(user, "/api/tasks", from(task, origin))).status).toBe(403);
    expect((await requestAs(user, `/api/tasks/${made.id}`, from({ method: "DELETE" }, origin))).status).toBe(403);
    expect((await requestAs(user, "/api/logout", from({ method: "POST" }, origin))).status).toBe(403);
    expect(await count("tasks")).toBe(1);
    expect((await requestAs(user, "/api/auth/user")).status).toBe(200);
  });

  it.each([["this site", TEST_ORIGIN], ["a client that is not a browser", undefined]])("from %s works", async (_name, origin) => {
    expect((await requestAs(user, "/api/tasks", from(task, origin))).status).toBe(201);
  });

  it("reading is not affected", async () => {
    expect((await requestAs(user, "/api/tasks", from({}, OTHERS[0]))).status).toBe(200);
  });
});

it("another site cannot sign a visitor in or register an account", async () => {
  const users = await count("users"), sessions = await count("sessions");
  for (const [path, email] of [["login", "origin@example.test"], ["register", "new@example.test"]])
    expect((await request(`/api/auth/${path}`, from(json("POST", { email, password: PASSWORD }), OTHERS[0]))).status, path).toBe(403);
  expect([await count("users"), await count("sessions")]).toEqual([users, sessions]);
  expect((await request("/api/auth/login", json("POST", { email: "origin@example.test", password: PASSWORD }))).status).toBe(200);
});

it("requests that carry their own credential are still accepted from another site", async () => {
  for (const path of ["/api/oauth/token", "/api/mcp", "/api/stripe/webhook"])
    expect((await request(path, from(json("POST", {}), OTHERS[0]))).status, path).not.toBe(403);
});
