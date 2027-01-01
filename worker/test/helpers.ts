/**
 * Test helpers.
 *
 * Users are created through the real registration endpoint rather than by
 * inserting rows, so every test exercises the actual auth path — including the
 * session cookie it issues.
 */
import { planMatrix, type EntitlementKey, type PlanId, type PlanValue } from "../../shared/plans";
import { env } from "cloudflare:test";
import app from "../index";
import { generateToken, hashToken, SESSION_COOKIE } from "../auth/session";
import { flushTelemetry } from "../middleware/telemetry";
import { DELETED_DAYS } from "../../shared/schema";
import { sweepDeleted } from "../services/deletions";

/**
 * admin_audit is append-only and admin_grants history is permanent in every
 * environment: migration 0013 installs triggers that abort deleting either. A
 * test reset is the one legitimate reason to empty them, so the reset drops
 * the delete triggers, clears both tables and reinstalls the triggers from the
 * migration's own SQL (read from the TEST_MIGRATIONS binding, so the
 * definitions are never copied here). Tests therefore always run with the
 * same triggers production has.
 */
export function migrationTrigger(name: string): string {
  const trigger = (env.TEST_MIGRATIONS ?? [])
    .flatMap((migration) => migration.queries)
    .find((query) => new RegExp(`CREATE TRIGGER ${name}\\b`).test(query));
  if (!trigger) throw new Error(`${name} trigger not found in migrations`);
  return trigger;
}

async function resetAdminTables(): Promise<void> {
  const guards: [table: string, trigger: string][] = [
    ["admin_audit", "admin_audit_no_delete"],
    ["admin_grants", "admin_grants_no_delete"],
    ["credit_postings", "credit_postings_no_delete"],
    ["credit_ledger", "credit_ledger_no_delete"],
    ["workspace_credit_reservations", "credit_reservations_no_delete"],
    ["credit_disputes", "credit_disputes_no_delete"],
  ];
  await env.DB.batch(
    guards.flatMap(([table, trigger]) => [
      env.DB.prepare(`DROP TRIGGER IF EXISTS ${trigger}`),
      env.DB.prepare(`DELETE FROM ${table}`),
      env.DB.prepare(migrationTrigger(trigger)),
    ]),
  );
}

/** Clear all data between tests. Order respects foreign keys. */
export async function resetDatabase(): Promise<void> {
  // Telemetry writes run after their response; let them land before clearing.
  await flushTelemetry();
  await resetAdminTables();
  await env.DB.prepare("UPDATE telemetry_control SET enabled=1 WHERE name='TELEMETRY'").run();
  await env.DB.prepare("DELETE FROM scheduled_runs WHERE task <> '*'").run();
  const tables = [
    "credit_lots",
    "workspace_credit_wallets",
    "service_notices",
    "service_switches",
    "dead_letters",
    "alert_state",
    "request_rollups",
    "request_errors",
    "auth_events",
    "review_decisions",
    "review_take_comments",
    "notifications",
    "review_comments",
    "review_viewpoints",
    "review_links",
    "export_repairs",
    "export_dispatches",
    "export_files",
    "export_packages",
    "connector_receipts",
    "connector_previews",
    "connector_connections",
    "live_link_receivers",
    "live_link_inbox",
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
    "scene_creations",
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
    "stripe_pending_events",
    "stripe_events",
    "sessions",
    "password_resets",
    "users",
  ];
  for (const table of tables) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
}

/** Bring an account's unreserved, unspent and reserved total to `microcredits` received, through the ledger. */
export async function fundWallet(userId: string, microcredits: number): Promise<void> {
  const now = await env.DB.prepare("SELECT funded_microcredits AS n FROM workspace_credit_wallets WHERE user_id = ?").bind(userId).first<number>("n");
  const change = microcredits - (now ?? 0);
  if (change)
    await env.DB.prepare(`INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, actor_user_id, reason, created_at)
      VALUES (?, 'adjustment', ?, ?, 'test', 'test', unixepoch())`).bind(userId, change, `test:${crypto.randomUUID()}`).run();
}

/** Deliver a synthetic Stripe event, signed with the test secret. */
export async function sendStripeEvent(event: object, headers: Record<string, string> = {}): Promise<Response> {
  const body = JSON.stringify(event), timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("whsec_test_secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  const signature = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return request("/api/stripe/webhook", { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": `t=${timestamp},v1=${signature}`, ...headers }, body });
}

/** Make reservations look older, or without a date (null): all of them, or one. Neither their date nor a settled one can change, so the guards are lifted for this statement only. */
export async function ageReservations(seconds: number | null, jobId: string | null = null): Promise<void> {
  const guards = ["credit_reservation_final", "credit_reservation_agreed"];
  await env.DB.batch([
    ...guards.map((name) => env.DB.prepare(`DROP TRIGGER ${name}`)),
    env.DB.prepare("UPDATE workspace_credit_reservations SET created_at = created_at - ?1 WHERE ?2 IS NULL OR job_id = ?2").bind(seconds, jobId),
    ...guards.map((name) => env.DB.prepare(migrationTrigger(name))),
  ]);
}

/** Let the recovery period of everything in Recently deleted pass, and delete it for good. */
export async function expireDeleted(): Promise<void> {
  const { failed } = await sweepDeleted(env, Date.now() + (DELETED_DAYS + 1) * 86_400_000);
  if (failed) throw new Error(`${failed} final deletions failed`);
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
  tier: PlanId,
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

/** The admin services' actor for the session `user` holds, as the admin routes build it. */
export const adminActor = async (user: TestUser, googleSub: string) =>
  ({ userId: user.id, googleSub, sessionId: await hashToken(user.cookie.split(";")[0].slice(user.cookie.indexOf("=") + 1)) });

/**
 * Make a user a super admin: links the Google identity, inserts an active
 * grant bound to it and returns a Google-authenticated session. No audit row
 * is written. The first fixture stands in for the bootstrap (granted_by
 * NULL); later ones are issued by an existing usable grant, because the
 * migration's triggers allow only one bootstrap and only usable issuers.
 */
export async function makeSuperAdmin(user: TestUser, googleSub: string): Promise<TestUser> {
  const session = await googleSessionFor(user, googleSub);
  await env.DB.prepare(
    `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
     VALUES (?, ?, ?, (SELECT g.user_id FROM admin_grants g JOIN users u ON u.id = g.user_id
                        WHERE g.revoked_at IS NULL AND u.google_id = g.google_sub LIMIT 1),
             ?, 'test fixture')`,
  )
    .bind(crypto.randomUUID(), user.id, googleSub, new Date().toISOString())
    .run();
  return session;
}

/** Give a plan a made-up value for one test file. Returns a function that restores it. */
export function setPlanValue<K extends EntitlementKey>(plan: PlanId, key: K, value: PlanValue<K>): () => void {
  const values = planMatrix[plan] as Record<EntitlementKey, unknown>, before = values[key];
  values[key] = value;
  return () => { values[key] = before; };
}
