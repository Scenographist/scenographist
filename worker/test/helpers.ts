/**
 * Test helpers.
 *
 * Users are created through the real registration endpoint rather than by
 * inserting rows, so every test exercises the actual auth path — including the
 * session cookie it issues.
 */
import { env } from "cloudflare:test";
import app from "../index";
import { generateToken, hashToken, SESSION_COOKIE } from "../auth/session";
import { flushTelemetry } from "../middleware/telemetry";

/**
 * admin_audit is append-only in every environment: migration 0013 installs
 * triggers that abort UPDATE and DELETE. A test reset is the one legitimate
 * reason to empty it, so the reset drops the delete trigger, clears the table
 * and reinstalls the trigger from the migration's own SQL (read from the
 * TEST_MIGRATIONS binding, so the definition is never copied here). Tests
 * therefore always run with the same triggers production has.
 */
/** Migration text of a trigger, so a reset can drop it and put it back. */
function migrationTrigger(name: string): string {
  const trigger = (env.TEST_MIGRATIONS ?? [])
    .flatMap((migration) => migration.queries)
    .find((query) => new RegExp(`CREATE TRIGGER ${name}\\b`).test(query));
  if (!trigger) throw new Error(`${name} trigger not found in migrations`);
  return trigger;
}

/** Append-only admin tables can only be cleared by a test reset. */
async function resetAdminHistory(): Promise<void> {
  const audit = migrationTrigger("admin_audit_no_delete");
  const grants = migrationTrigger("admin_grants_no_delete");
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER IF EXISTS admin_audit_no_delete"),
    env.DB.prepare("DROP TRIGGER IF EXISTS admin_grants_no_delete"),
    env.DB.prepare("DELETE FROM admin_audit"),
    env.DB.prepare("DELETE FROM admin_grants"),
    env.DB.prepare(audit),
    env.DB.prepare(grants),
  ]);
}

/** Clear all data between tests. Order respects foreign keys. */
export async function resetDatabase(): Promise<void> {
  // Telemetry writes run after their response; let them land before clearing.
  await flushTelemetry();
  await resetAdminHistory();
  await env.DB.prepare("UPDATE telemetry_control SET enabled=1 WHERE name='TELEMETRY'").run();
  const tables = [
    "request_rollups",
    "request_errors",
    "auth_events",
    "review_decisions",
    "review_comments",
    "review_viewpoints",
    "review_links",
    "export_files",
    "export_packages",
    "mcp_proposals",
    "scene_links",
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
  const res = await app.fetch(new Request(`${TEST_ORIGIN}${path}`, { ...init, headers }), env);
  // Deterministic for tests that read the rollups; production never waits.
  await flushTelemetry();
  return res;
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

/** The origin `request()` sends every request to. */
export const TEST_ORIGIN = "https://example.com";

/**
 * JSON body helper for POST/PATCH/PUT. It sends the same-origin `Origin`
 * header a browser would, which the admin CSRF guard requires.
 */
export function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN },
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

/**
 * Link a Google identity to a user and open a Google-authenticated session
 * for them without calling Google: the session row is inserted directly, as
 * the callback would after a successful exchange. Returns the same user with
 * the new session's cookie; the user's other sessions are untouched.
 */
export async function googleSessionFor(user: TestUser, googleSub: string): Promise<TestUser> {
  await env.DB.prepare("UPDATE users SET google_id = ? WHERE id = ?").bind(googleSub, user.id).run();
  const token = generateToken();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at, auth_method, auth_subject) VALUES (?, ?, ?, 'google', ?)",
  )
    .bind(await hashToken(token), user.id, Math.floor(Date.now() / 1000) + 3600, googleSub)
    .run();
  return { ...user, cookie: `${SESSION_COOKIE}=${token}` };
}

/**
 * Make a user a super admin, standing in for the bootstrap: links the Google
 * identity, inserts an active grant bound to it and returns a
 * Google-authenticated session. No audit row is written.
 */
export async function makeSuperAdmin(user: TestUser, googleSub: string): Promise<TestUser> {
  const session = await googleSessionFor(user, googleSub);
  await env.DB.prepare(
    // The first fixture admin stands in for the bootstrap grant; later ones are
    // issued by an existing admin, as the bootstrap-once trigger requires.
    `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
     VALUES (?, ?, ?, (SELECT user_id FROM admin_grants ORDER BY granted_at LIMIT 1), ?, 'test fixture')`,
  )
    .bind(crypto.randomUUID(), user.id, googleSub, new Date().toISOString())
    .run();
  return session;
}
