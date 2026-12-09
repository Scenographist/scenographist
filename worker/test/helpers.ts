/**
 * Test helpers.
 *
 * Users are created through the real registration endpoint rather than by
 * inserting rows, so every test exercises the actual auth path — including the
 * session cookie it issues.
 */
import { env } from "cloudflare:test";
import app from "../index";

/** Clear all data between tests. Order respects foreign keys. */
export async function resetDatabase(): Promise<void> {
  const tables = [
    "review_decisions",
    "review_comments",
    "review_viewpoints",
    "review_links",
    "export_files",
    "export_packages",
    "mcp_proposals",
    "scene_links",
    "oauth_audit",
    "oauth_refresh_tokens",
    "oauth_codes",
    "oauth_clients",
    "api_tokens",
    "build_dimension_checks",
    "build_parts",
    "build_pieces",
    "breakdowns",
    "scene_commands",
    "takes",
    "scene_operations",
    "scenes",
    "generation_jobs",
    "chat_messages",
    "project_versions",
    "project_chats",
    "tasks",
    "sprints",
    "projects",
    "sessions",
    "users",
  ];
  for (const table of tables) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
}

export interface TestUser {
  id: string;
  email: string;
  cookie: string;
}

/**
 * Issue a request against the Worker.
 *
 * Each request gets a distinct `cf-connecting-ip` unless the caller sets one,
 * so unrelated tests don't share a rate-limit bucket. Tests that exercise the
 * limiter itself pass a fixed IP deliberately.
 */
export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("cf-connecting-ip")) {
    headers.set("cf-connecting-ip", `203.0.113.${Math.floor(Math.random() * 254) + 1}-${crypto.randomUUID()}`);
  }
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
}

/** Issue a request carrying a user's session cookie. */
export async function requestAs(
  user: TestUser,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  return request(path, { ...init, headers });
}

/** Issue a request carrying an API bearer token (MCP prefix only). */
export async function requestWithBearer(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return request(path, { ...init, headers });
}

/** JSON body helper for POST/PATCH/PUT. */
export function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

/** Register a user through the real endpoint and capture its session cookie. */
export async function registerUser(
  email: string,
  password = "test-password-123",
): Promise<TestUser> {
  const res = await request("/api/auth/register", json("POST", { email, password }));

  if (res.status !== 201) {
    throw new Error(`registerUser(${email}) failed: ${res.status} ${await res.text()}`);
  }

  const body = (await res.json()) as { id: string };
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];

  return { id: body.id, email, cookie };
}

/** Set a user's subscription tier directly, standing in for a Stripe webhook. */
export async function setTier(
  userId: string,
  tier: "concept" | "studio" | "production",
): Promise<void> {
  await env.DB.prepare("UPDATE users SET subscription_tier = ? WHERE id = ?")
    .bind(tier, userId)
    .run();
}
