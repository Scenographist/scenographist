/**
 * Super admin access (#126) and the operations overview (#128).
 *
 * Every address here is synthetic (example.test). The bootstrap secret is a
 * hash computed in the test from one of those synthetic addresses.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app, { createApp } from "../index";
import { findPrivateShape, redactPrivate, REDACTED } from "../../shared/admin";
import { hashToken, SESSION_COOKIE } from "../auth/session";
import { flushTelemetry } from "../middleware/telemetry";
import { AUDIT_PAGE_SIZE } from "../services/admin/audit";
import {
  adminActor,
  googleSessionFor,
  json,
  makeSuperAdmin,
  migrationTrigger,
  registerUser,
  request,
  requestAs,
  requestWithBearer,
  resetDatabase,
  setTier,
  type TestUser,
} from "./helpers";
import { createScene } from "./scene-fixtures";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { bearerAuth } from "../auth/bearer";
import { grantAdmin, revokeAdmin } from "../services/admin/grants";
import { evaluateCapabilities } from "../services/capabilities";

type TestEnv = typeof env;

beforeEach(resetDatabase);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const OPERATOR = "first-operator@example.test";
const sha256 = hashToken;

/** Every admin route, including paths no handler serves. */
const ADMIN_ROUTES: { method: "GET" | "POST"; path: string; body?: unknown }[] = [
  { method: "GET", path: "/api/admin/overview" },
  { method: "GET", path: "/api/admin/recovery" },
  { method: "GET", path: "/api/admin/incidents/some-correlation-id" },
  { method: "GET", path: "/api/admin/audit" },
  { method: "GET", path: "/api/admin/grants" },
  { method: "POST", path: "/api/admin/grants", body: { userId: "someone", reason: "test" } },
  { method: "POST", path: "/api/admin/grants/someone/revoke", body: { reason: "test" } },
  { method: "POST", path: "/api/admin/users/someone/end-access", body: { reason: "test" } },
  { method: "GET", path: "/api/admin/world-copies" },
  { method: "POST", path: "/api/admin/world-copies", body: { digest: "0".repeat(64), reason: "test" } },
  { method: "GET", path: "/api/admin/notices" },
  { method: "GET", path: "/api/admin/switches" },
  { method: "POST", path: "/api/admin/switches", body: { name: "checkout", scope: "all", paused: true } },
  { method: "POST", path: "/api/admin/notices", body: { severity: "info", area: "Exports", body: "test" } },
  { method: "POST", path: "/api/admin/notices/some-id/end", body: {} },
  { method: "GET", path: "/api/admin" },
  { method: "GET", path: "/api/admin/not-a-route" },
];
const init = (route: (typeof ADMIN_ROUTES)[number]): RequestInit =>
  route.body ? json(route.method, route.body) : { method: route.method };

const count = async (sql: string, ...binds: unknown[]) =>
  (await env.DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n;
const auditRows = (action?: string) =>
  action
    ? count("SELECT COUNT(*) AS n FROM admin_audit WHERE action = ?", action)
    : count("SELECT COUNT(*) AS n FROM admin_audit");

/** A session row inserted directly, with whatever method the test needs. */
async function sessionWith(user: TestUser, method: string | null, subject: string | null) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, expires_at, auth_method, auth_subject) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(await hashToken(token), user.id, Math.floor(Date.now() / 1000) + 3600, method, subject)
    .run();
  return { ...user, cookie: `${SESSION_COOKIE}=${token}` };
}

/**
 * Sign in through the real Google routes with Google itself stubbed: the
 * token exchange and the userinfo call are answered locally.
 */
type GoogleProfile = { sub: string; email?: string; email_verified?: boolean };

async function googleSignIn(testEnv: TestEnv, profile: GoogleProfile) {
  const res = await googleCallback(testEnv, profile);
  const session = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  expect(res.headers.get("location")).toBe("/dashboard");
  expect(session).toBeTruthy();
  const user = await env.DB.prepare("SELECT id FROM users WHERE google_id = ?")
    .bind(profile.sub)
    .first<{ id: string }>();
  return { id: user!.id, email: profile.email ?? "", cookie: session! } satisfies TestUser;
}

/** The Google callback's raw response, with Google itself stubbed. */
async function googleCallback(testEnv: TestEnv, profile: GoogleProfile): Promise<Response> {
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}-${crypto.randomUUID()}`;
  const start = await app.fetch(
    new Request("https://example.com/api/auth/google", { headers: { "cf-connecting-ip": ip } }),
    testEnv,
  );
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const cookies = start.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  const outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://oauth2.googleapis.com/token"))
      return Response.json({ access_token: "stub-access-token" });
    if (url.startsWith("https://openidconnect.googleapis.com/v1/userinfo"))
      return Response.json(profile);
    throw new Error(`unexpected outbound request to ${new URL(url).host}`);
  });
  const res = await app.fetch(
    new Request(`https://example.com/api/auth/google/callback?code=stub&state=${state}`, {
      headers: { Cookie: cookies, "cf-connecting-ip": ip },
    }),
    testEnv,
  );
  outbound.mockRestore();
  await flushTelemetry();
  return res;
}

async function googleEnv(extra: Record<string, string> = {}): Promise<TestEnv> {
  return {
    ...env,
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    SUPER_ADMIN_BOOTSTRAP_SHA256: await sha256(OPERATOR),
    ...extra,
  } as TestEnv;
}

describe("super admin access", () => {
  it("refuses anonymous callers, ordinary users, bearer tokens and review tokens on every admin route", async () => {
    const user = await registerUser("ordinary@example.test");
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");

    // MCP bearer tokens: an ordinary user's and, more to the point, the admin's own.
    const tokenOf = async (owner: TestUser) => {
      const res = await requestAs(owner, "/api/tokens", json("POST", { label: "tool", clientKind: "other" }));
      expect(res.status).toBe(201);
      return ((await res.json()) as { token: string }).token;
    };
    const userBearer = await tokenOf(user);
    const adminBearer = await tokenOf(admin);

    // A review-link token for a scene the admin owns.
    const scene = await createScene(admin);
    expect((await requestAs(admin, `/api/scenes/${scene.id}/takes`, json("POST", {}))).status).toBe(201);
    const linkRes = await requestAs(admin, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "comment" }));
    expect(linkRes.status).toBe(201);
    const reviewToken = ((await linkRes.json()) as { token: string }).token;

    for (const route of ADMIN_ROUTES) {
      const label = `${route.method} ${route.path}`;
      const withHeaders = (headers: Record<string, string>) => {
        const base = init(route);
        return { ...base, headers: { ...(base.headers as Record<string, string>), ...headers } };
      };

      const anonymous = await request(route.path, init(route));
      expect(anonymous.status, `anonymous ${label}`).toBe(401);
      expect(anonymous.headers.get("x-correlation-id")).toBeTruthy();
      expect(((await anonymous.json()) as { correlationId: string }).correlationId).toBe(
        anonymous.headers.get("x-correlation-id"),
      );

      const ordinary = await requestAs(user, route.path, init(route));
      expect(ordinary.status, `ordinary ${label}`).toBe(403);
      const body = (await ordinary.json()) as { error: string; correlationId: string };
      expect(body.error).toBe("Super admin access required");
      expect(body.correlationId).toBe(ordinary.headers.get("x-correlation-id"));

      for (const bearer of [userBearer, adminBearer])
        expect((await requestWithBearer(bearer, route.path, init(route))).status, `bearer ${label}`).toBe(401);

      const reviewHeaders: Record<string, string>[] = [
        { Authorization: `Bearer ${reviewToken}` },
        { "X-Review-Grant": reviewToken },
        { Cookie: `${SESSION_COOKIE}=${reviewToken}` },
      ];
      for (const headers of reviewHeaders)
        expect((await request(route.path, withHeaders(headers))).status, `review token ${label}`).toBe(401);
      expect(
        (await request(`${route.path}?token=${reviewToken}&grant=${reviewToken}`, init(route))).status,
        `review token in query ${label}`,
      ).toBe(401);
      // A path that starts under another authenticator's prefix and climbs
      // out is the admin path by the time any authenticator is chosen, so the
      // bearer or review credential is never even consulted.
      const tail = route.path.replace(/^\/api/, "");
      for (const escape of [
        `/api/mcp/..${tail}`,
        `/api/mcp/%2e%2e${tail}`,
        `/api/review/${reviewToken}/../..${tail}`,
      ]) {
        const escaped = await requestWithBearer(adminBearer, escape, init(route));
        expect(escaped.status, `prefix escape ${escape}`).toBe(401);
      }
    }

    // The admin's Google session reaches the real routes.
    expect((await requestAs(admin, "/api/admin/overview")).status).toBe(200);
    expect((await requestAs(admin, "/api/admin/grants")).status).toBe(200);
    expect((await requestAs(admin, "/api/admin/audit")).status).toBe(200);
    expect((await requestAs(admin, "/api/admin/not-a-route")).status).toBe(404);
  });

  it("is a property of the Google session, not of the account", async () => {
    const password = await registerUser("admin@example.test");
    const google = await makeSuperAdmin(password, "sub-admin");

    expect((await requestAs(google, "/api/admin/overview")).status).toBe(200);
    expect((await requestAs(google, "/api/admin/fleet")).status).toBe(200);
    // The same account, signed in with its password.
    expect((await requestAs(password, "/api/admin/overview")).status).toBe(403);
    expect((await requestAs(password, "/api/admin/fleet")).status).toBe(403);
    const again = await request(
      "/api/auth/login",
      json("POST", { email: "admin@example.test", password: "test-password-123" }),
    );
    expect(again.status).toBe(200);
    const relogged = { ...password, cookie: (again.headers.get("set-cookie") ?? "").split(";")[0] };
    expect((await requestAs(relogged, "/api/admin/overview")).status).toBe(403);

    // Sessions that predate the migration, X sessions, and a Google session
    // authenticated as a different subject are all ordinary users.
    for (const [method, subject] of [
      [null, null],
      ["password", "sub-admin"],
      ["twitter", "sub-admin"],
      ["google", null],
      ["google", "sub-somebody-else"],
    ] as const) {
      const session = await sessionWith(password, method, subject);
      expect((await requestAs(session, "/api/admin/overview")).status, `${method}/${subject}`).toBe(403);
    }

    // The flag the client reads follows the session too.
    const flag = async (who: TestUser) =>
      ((await (await requestAs(who, "/api/auth/user")).json()) as { isSuperAdmin: boolean }).isSuperAdmin;
    expect(await flag(google)).toBe(true);
    expect(await flag(password)).toBe(false);
    expect(await flag(await registerUser("ordinary@example.test"))).toBe(false);

    // If the account's Google identity changes, the old grant stops matching.
    await env.DB.prepare("UPDATE users SET google_id = 'sub-relinked' WHERE id = ?").bind(password.id).run();
    expect((await requestAs(google, "/api/admin/overview")).status).toBe(403);
    expect(await flag(google)).toBe(false);
    expect((await requestAs(await sessionWith(password, "google", "sub-relinked"), "/api/admin/overview")).status).toBe(403);
  });

  it("grants and revokes with a reason, audits each once, and revocation reaches an open session", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const second = await googleSessionFor(await registerUser("second@example.test"), "sub-second");
    const passwordOnly = await registerUser("password-only@example.test");
    expect((await requestAs(second, "/api/admin/overview")).status).toBe(403);
    // That refusal is the only audit row so far.
    expect(await auditRows()).toBe(1);
    expect(await auditRows("admin.denied")).toBe(1);

    // A reason is required: missing, blank and over-long reasons change nothing.
    for (const body of [
      { userId: second.id },
      { userId: second.id, reason: "   " },
      { userId: second.id, reason: "x".repeat(501) },
      { reason: "no user" },
      { userId: second.id, reason: "ok", extra: true },
    ])
      expect((await requestAs(admin, "/api/admin/grants", json("POST", body))).status).toBe(400);
    expect((await requestAs(admin, `/api/admin/grants/${second.id}/revoke`, json("POST", {}))).status).toBe(400);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(1);
    expect(await auditRows()).toBe(1);

    // The target must exist and have a linked Google identity.
    for (const userId of [passwordOnly.id, "no-such-user"]) {
      const refused = await requestAs(admin, "/api/admin/grants", json("POST", { userId, reason: "try" }));
      expect(refused.status).toBe(400);
    }
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'admin.grant' AND outcome = 'refused'")).toBe(2);
    // Free text that named nobody is not copied into the trail.
    expect(
      (await env.DB.prepare("SELECT target FROM admin_audit WHERE outcome = 'refused' ORDER BY target").all()).results,
    ).toEqual([{ target: "(unknown user)" }, { target: passwordOnly.id }].sort((a, b) => a.target.localeCompare(b.target)));

    // Grant.
    const granted = await requestAs(
      admin,
      "/api/admin/grants",
      json("POST", { userId: second.id, reason: "  On-call cover  " }),
    );
    expect(granted.status).toBe(201);
    expect(((await granted.json()) as { grant: Record<string, unknown> }).grant).toMatchObject({
      userId: second.id,
      grantedBy: admin.id,
      revokedAt: null,
      revokedBy: null,
      reason: "On-call cover",
    });
    const grantAudit = await env.DB.prepare(
      "SELECT * FROM admin_audit WHERE action = 'admin.grant' AND outcome = 'success'",
    ).all<Record<string, string>>();
    expect(grantAudit.results).toHaveLength(1);
    expect(grantAudit.results[0]).toMatchObject({
      actor_user_id: admin.id,
      target: second.id,
      reason: "On-call cover",
      correlation_id: granted.headers.get("x-correlation-id"),
    });
    // The session that was refused a moment ago is now an admin session.
    expect((await requestAs(second, "/api/admin/overview")).status).toBe(200);
    // A second active grant for the same user is refused.
    expect(
      (await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason: "again" }))).status,
    ).toBe(409);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE revoked_at IS NULL")).toBe(2);

    const list = (await (await requestAs(admin, "/api/admin/grants")).json()) as {
      grants: Record<string, unknown>[];
    };
    expect(list.grants).toHaveLength(2);
    for (const grant of list.grants)
      expect(Object.keys(grant).sort()).toEqual(
        ["grantedAt", "grantedBy", "reason", "revokedAt", "revokedBy", "userId"].sort(),
      );

    // Revoke: the already-open session ends, and a new sign-in is an ordinary one.
    const revoked = await requestAs(
      admin,
      `/api/admin/grants/${second.id}/revoke`,
      json("POST", { reason: "Cover ended" }),
    );
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { grant: Record<string, unknown> }).grant).toMatchObject({
      userId: second.id,
      revokedBy: admin.id,
    });
    expect((await requestAs(second, "/api/admin/overview")).status).toBe(401);
    const subject = await env.DB.prepare("SELECT google_id FROM users WHERE id = ?").bind(second.id).first<string>("google_id");
    const again = await sessionWith(second, "google", subject);
    expect((await requestAs(again, "/api/admin/overview")).status).toBe(403);
    expect((await requestAs(again, "/api/admin/grants", json("POST", { userId: second.id, reason: "back" }))).status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'admin.revoke' AND outcome = 'success'")).toBe(1);
    const stored = await env.DB.prepare("SELECT revoke_reason FROM admin_grants WHERE user_id = ?")
      .bind(second.id)
      .first<{ revoke_reason: string }>();
    expect(stored!.revoke_reason).toBe("Cover ended");

    // Nothing left to revoke for that user; the last active grant stays.
    expect(
      (await requestAs(admin, `/api/admin/grants/${second.id}/revoke`, json("POST", { reason: "twice" }))).status,
    ).toBe(404);
    const last = await requestAs(admin, `/api/admin/grants/${admin.id}/revoke`, json("POST", { reason: "leaving" }));
    expect(last.status).toBe(409);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE revoked_at IS NULL")).toBe(1);
    expect((await requestAs(admin, "/api/admin/overview")).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'admin.revoke' AND outcome = 'refused'")).toBe(1);

    // A revoked user can be granted again; the history keeps both rows.
    expect(
      (await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason: "Back on call" }))).status,
    ).toBe(201);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE user_id = ?", second.id)).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'admin.grant' AND outcome = 'success'")).toBe(2);
  });

  it("audits denied attempts once per user per minute and never audits reads", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const user = await registerUser("ordinary@example.test");
    const other = await registerUser("other@example.test");

    // Reads by an admin leave no trace in the audit trail.
    for (const path of ["/api/admin/overview", "/api/admin/grants", "/api/admin/audit", "/api/admin/incidents/x"])
      await requestAs(admin, path);
    expect(await auditRows()).toBe(0);

    const first = await requestAs(user, "/api/admin/overview");
    expect(first.status).toBe(403);
    expect(await auditRows("admin.denied")).toBe(1);
    const row = await env.DB.prepare("SELECT * FROM admin_audit").first<Record<string, string | null>>();
    expect(row).toMatchObject({
      actor_user_id: user.id,
      action: "admin.denied",
      target: "GET /api/admin/overview",
      reason: null,
      outcome: "denied",
      correlation_id: first.headers.get("x-correlation-id"),
    });

    // A burst from the same user is still refused but adds no rows...
    for (const route of ADMIN_ROUTES) expect((await requestAs(user, route.path, init(route))).status).toBe(403);
    expect(await auditRows("admin.denied")).toBe(1);
    // ...another user gets a row of their own, naming the route pattern
    // rather than whatever the caller put in the path...
    expect((await requestAs(other, "/api/admin/incidents/someone@example.test")).status).toBe(403);
    expect(await auditRows("admin.denied")).toBe(2);
    expect(
      await env.DB.prepare("SELECT target FROM admin_audit WHERE actor_user_id = ?").bind(other.id).first(),
    ).toEqual({ target: "GET /api/admin/incidents/:correlationId" });
    // ...and anonymous callers have no actor to record.
    expect((await request("/api/admin/overview")).status).toBe(401);
    expect(await auditRows()).toBe(2);

    // After the window the same user's next refusal is recorded again.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61_000);
    expect((await requestAs(user, "/api/admin/overview")).status).toBe(403);
    expect(await auditRows("admin.denied")).toBe(3);
  });

  it("keeps the audit trail append-only at the database", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const second = await googleSessionFor(await registerUser("second@example.test"), "sub-second");
    await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason: "audit me" }));
    expect(await auditRows()).toBe(1);

    await expect(env.DB.prepare("UPDATE admin_audit SET reason = 'rewritten'").run()).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare("DELETE FROM admin_audit").run()).rejects.toThrow(/append-only/);
    await expect(
      env.DB.prepare("INSERT OR REPLACE INTO admin_audit (id, at, action, outcome) SELECT id, at, 'x', 'x' FROM admin_audit").run(),
    ).rejects.toThrow(/append-only/);
    const row = await env.DB.prepare("SELECT reason FROM admin_audit").first<{ reason: string }>();
    expect(row!.reason).toBe("audit me");

    // The test reset is the one place that empties it, and it puts the guard back.
    await resetDatabase();
    expect(await auditRows()).toBe(0);
    await env.DB.prepare("INSERT INTO admin_audit (id, at, action, outcome) VALUES ('a', 'now', 'x', 'x')").run();
    await expect(env.DB.prepare("DELETE FROM admin_audit").run()).rejects.toThrow(/append-only/);
  });

  it("lists the audit trail with filters and pagination", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const base = Date.parse("2026-11-01T00:00:00.000Z");
    const total = AUDIT_PAGE_SIZE + 10;
    await env.DB.batch(
      Array.from({ length: total }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO admin_audit (id, at, actor_user_id, action, target, reason, outcome, correlation_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          `audit-${String(i).padStart(3, "0")}`,
          // Pairs share a timestamp, so the cursor must break ties by id.
          new Date(base + Math.floor(i / 2) * 60_000).toISOString(),
          i % 3 === 0 ? "actor-a" : "actor-b",
          i % 2 === 0 ? "admin.grant" : "admin.denied",
          `target-${i}`,
          i % 2 === 0 ? "because" : null,
          i % 2 === 0 ? "success" : "denied",
          `corr-${i}`,
        ),
      ),
    );
    type Page = { entries: Record<string, string | null>[]; nextCursor: string | null };
    const page = async (query = "") =>
      (await (await requestAs(admin, `/api/admin/audit${query}`)).json()) as Page;

    const first = await page();
    expect(first.entries).toHaveLength(AUDIT_PAGE_SIZE);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(Object.keys(first.entries[0]).sort()).toEqual(
      ["action", "actorUserId", "at", "correlationId", "id", "outcome", "reason", "target"].sort(),
    );
    expect(first.entries[0].id).toBe(`audit-${String(total - 1).padStart(3, "0")}`);
    const second = await page(`?cursor=${first.nextCursor}`);
    expect(second.entries).toHaveLength(10);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.entries, ...second.entries].map((e) => e.id);
    expect(new Set(ids).size).toBe(total);
    expect(ids).toEqual([...ids].sort().reverse());

    const byActor = await page("?actor=actor-a");
    expect(byActor.entries).toHaveLength(Math.ceil(total / 3));
    expect(byActor.entries.every((e) => e.actorUserId === "actor-a")).toBe(true);
    const byAction = await page("?action=admin.denied&actor=actor-a");
    expect(byAction.entries.every((e) => e.action === "admin.denied" && e.actorUserId === "actor-a")).toBe(true);
    expect(byAction.entries).toHaveLength(10);
    // Minutes 5..9 inclusive of the lower bound, exclusive of the upper: ten rows.
    const from = new Date(base + 5 * 60_000).toISOString();
    const to = new Date(base + 10 * 60_000).toISOString();
    const ranged = await page(`?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(ranged.entries).toHaveLength(10);
    expect(ranged.entries.every((e) => e.at! >= from && e.at! < to)).toBe(true);

    expect((await requestAs(admin, "/api/admin/audit?from=yesterday")).status).toBe(400);
    expect((await requestAs(admin, "/api/admin/audit?cursor=%%%")).status).toBe(400);
    // Listing wrote nothing.
    expect(await auditRows()).toBe(total);
  });
});

describe("first-operator bootstrap", () => {
  it("fires once, only for the matching verified Google identity", async () => {
    const testEnv = await googleEnv();
    const logged: string[] = [];
    for (const level of ["log", "warn", "error", "info"] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    const grants = () => count("SELECT COUNT(*) AS n FROM admin_grants");

    // Password registration with the operator's address is an ordinary account.
    const registered = await app.fetch(
      new Request("https://example.com/api/auth/register", {
        ...json("POST", { email: OPERATOR, password: "test-password-123" }),
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.9" },
      }),
      testEnv,
    );
    expect(registered.status).toBe(201);
    const passwordSession: TestUser = {
      id: ((await registered.json()) as { id: string }).id,
      email: OPERATOR,
      cookie: (registered.headers.get("set-cookie") ?? "").split(";")[0],
    };
    expect(await grants()).toBe(0);
    expect((await requestAs(passwordSession, "/api/admin/overview")).status).toBe(403);

    // An unverified claim to the address, and a verified different address: nothing.
    await googleSignIn(testEnv, { sub: "sub-unverified", email: OPERATOR, email_verified: false });
    await googleSignIn(testEnv, { sub: "sub-stranger", email: "stranger@example.test", email_verified: true });
    expect(await grants()).toBe(0);
    expect(await auditRows("admin.bootstrap")).toBe(0);

    // The verified operator, with Google's own capitalisation of the address.
    const operator = await googleSignIn(testEnv, {
      sub: "sub-operator",
      email: "First-Operator@Example.test",
      email_verified: true,
    });
    expect(operator.id).toBe(passwordSession.id); // linked to the existing account
    expect(await grants()).toBe(1);
    const grant = await env.DB.prepare("SELECT * FROM admin_grants").first<Record<string, string | null>>();
    expect(grant).toMatchObject({ user_id: operator.id, google_sub: "sub-operator", granted_by: null, revoked_at: null });
    const audit = await env.DB.prepare("SELECT * FROM admin_audit WHERE action = 'admin.bootstrap'").all<
      Record<string, string | null>
    >();
    expect(audit.results).toHaveLength(1);
    expect(audit.results[0]).toMatchObject({ actor_user_id: operator.id, target: operator.id, outcome: "success" });
    expect(audit.results[0].correlation_id).toBeTruthy();

    // The Google session is an admin. The session from before the link has ended
    // (#1259), and a password session on the same account would not be an admin
    // either; nor is a stranger.
    expect((await requestAs(operator, "/api/admin/overview")).status).toBe(200);
    expect((await requestAs(passwordSession, "/api/admin/overview")).status).toBe(401);
    expect((await requestAs(await sessionWith(operator, "password", null), "/api/admin/overview")).status).toBe(403);
    expect((await requestAs(await registerUser("ordinary@example.test"), "/api/admin/overview")).status).toBe(403);

    // Signing in again does not grant again or audit again.
    const again = await googleSignIn(testEnv, { sub: "sub-operator", email: OPERATOR, email_verified: true });
    expect((await requestAs(again, "/api/admin/overview")).status).toBe(200);
    expect(await grants()).toBe(1);
    expect(await auditRows("admin.bootstrap")).toBe(1);

    // Neither the address nor its hash reached a log line, a grant, the audit
    // trail or an admin response.
    const hash = await sha256(OPERATOR);
    const responses = await Promise.all(
      ["/api/admin/overview", "/api/admin/grants", "/api/admin/audit"].map(async (path) =>
        (await requestAs(operator, path)).text(),
      ),
    );
    const stored = JSON.stringify([
      (await env.DB.prepare("SELECT * FROM admin_grants").all()).results,
      (await env.DB.prepare("SELECT * FROM admin_audit").all()).results,
    ]);
    for (const text of [...logged, ...responses, stored]) {
      expect(text.toLowerCase()).not.toContain(OPERATOR);
      expect(text.toLowerCase()).not.toContain(hash);
    }
  });

  it("never fires again once any grant has existed, even a revoked one", async () => {
    const testEnv = await googleEnv();
    const earlier = await googleSessionFor(await registerUser("earlier@example.test"), "sub-earlier");
    await env.DB.prepare(
      `INSERT INTO admin_grants (id, user_id, google_sub, granted_at, reason, revoked_at, revoked_by, revoke_reason)
       VALUES ('g-old', ?, 'sub-earlier', '2026-01-01T00:00:00.000Z', 'old', '2026-01-02T00:00:00.000Z', ?, 'gone')`,
    )
      .bind(earlier.id, earlier.id)
      .run();

    const operator = await googleSignIn(testEnv, { sub: "sub-operator", email: OPERATOR, email_verified: true });
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(1);
    expect(await auditRows("admin.bootstrap")).toBe(0);
    expect((await requestAs(operator, "/api/admin/overview")).status).toBe(403);
  });

  it("does nothing when the secret is absent or malformed", async () => {
    for (const value of [undefined, "", "not-a-hash", (await sha256(OPERATOR)).slice(0, 40)]) {
      const testEnv = await googleEnv({ SUPER_ADMIN_BOOTSTRAP_SHA256: value as string });
      const operator = await googleSignIn(testEnv, { sub: "sub-operator", email: OPERATOR, email_verified: true });
      expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(0);
      expect((await requestAs(operator, "/api/admin/overview")).status).toBe(403);
    }
    // An upper-case hash of the right address is accepted: the secret is normalised.
    const testEnv = await googleEnv({ SUPER_ADMIN_BOOTSTRAP_SHA256: (await sha256(OPERATOR)).toUpperCase() });
    const operator = await googleSignIn(testEnv, { sub: "sub-operator", email: OPERATOR, email_verified: true });
    expect((await requestAs(operator, "/api/admin/overview")).status).toBe(200);
  });
});

/* ---------------------------------------------------------------------------
 * Review hardening: CSRF, atomic audit, usable grants, identity linking
 * ------------------------------------------------------------------------ */

/**
 * Make every audit insert for `action` fail while `run` executes, standing in
 * for an audit write that fails mid-operation. The trigger is test-only and
 * dropped afterwards.
 */
async function withFailingAudit<T>(action: string, run: () => Promise<T>): Promise<T> {
  await env.DB.prepare(
    `CREATE TRIGGER test_admin_audit_fails BEFORE INSERT ON admin_audit
     WHEN NEW.action = '${action}'
     BEGIN SELECT RAISE(ABORT, 'stub: audit insert failed'); END`,
  ).run();
  try {
    return await run();
  } finally {
    await env.DB.prepare("DROP TRIGGER IF EXISTS test_admin_audit_fails").run();
  }
}

describe("admin CSRF guard", () => {
  const grantBody = (userId: string) => JSON.stringify({ userId, reason: "On-call cover" });

  it("refuses state-changing requests from another origin, without an origin, or without JSON", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const second = await googleSessionFor(await registerUser("second@example.test"), "sub-second");
    const grants = () => count("SELECT COUNT(*) AS n FROM admin_grants");
    const post = (headers: Record<string, string>, body = grantBody(second.id)) =>
      requestAs(admin, "/api/admin/grants", { method: "POST", headers, body });

    // A foreign origin: refused, nothing written.
    for (const origin of ["https://attacker.example.test", "http://example.com", "https://example.com:8443", "null"]) {
      const res = await post({ Origin: origin, "Content-Type": "application/json" });
      expect(res.status, origin).toBe(403);
    }
    // No origin at all: refused.
    expect((await post({ "Content-Type": "application/json" })).status).toBe(403);
    expect(await grants()).toBe(1);
    // Same origin, but a body a plain form could send: refused as unsupported.
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"])
      expect((await post({ Origin: "https://example.com", "Content-Type": type })).status, type).toBe(415);
    expect((await post({ Origin: "https://example.com" })).status).toBe(415);
    expect(await grants()).toBe(1);
    // None of those reached the grant code, so none left an audit row.
    expect(await auditRows()).toBe(0);

    // Revocation is guarded the same way.
    const revoke = await requestAs(admin, `/api/admin/grants/${admin.id}/revoke`, {
      method: "POST",
      headers: { Origin: "https://attacker.example.test", "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "forged" }),
    });
    expect(revoke.status).toBe(403);

    // The same request from this origin with a JSON body succeeds.
    const ok = await post({ Origin: "https://example.com", "Content-Type": "application/json; charset=utf-8" });
    expect(ok.status).toBe(201);
    expect(await grants()).toBe(2);

    // Reads are not affected.
    expect((await requestAs(admin, "/api/admin/grants")).status).toBe(200);
  });
});

describe("admin hardening", () => {
  it("rolls a revocation back when its audit row cannot be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const second = await makeSuperAdmin(await registerUser("second@example.test"), "sub-second");

    const res = await withFailingAudit("admin.revoke", () =>
      requestAs(admin, `/api/admin/grants/${second.id}/revoke`, json("POST", { reason: "Cover ended" })),
    );
    expect(res.status).toBe(500);
    // No privilege change without its audit row.
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE user_id = ? AND revoked_at IS NULL", second.id)).toBe(1);
    expect(await auditRows("admin.revoke")).toBe(0);
    expect((await requestAs(second, "/api/admin/overview")).status).toBe(200);

    // With the audit working again the same revocation goes through, once.
    const retried = await requestAs(admin, `/api/admin/grants/${second.id}/revoke`, json("POST", { reason: "Cover ended" }));
    expect(retried.status).toBe(200);
    expect(await auditRows("admin.revoke")).toBe(1);
  });

  it("creates no bootstrap grant when its audit row cannot be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const testEnv = await googleEnv();
    // The sign-in itself still succeeds; only the grant is withheld.
    const operator = await withFailingAudit("admin.bootstrap", () =>
      googleSignIn(testEnv, { sub: "sub-operator", email: OPERATOR, email_verified: true }),
    );
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(0);
    expect(await auditRows()).toBe(0);
    expect((await requestAs(operator, "/api/admin/overview")).status).toBe(403);

    // Nothing was left behind that blocks a later, working bootstrap.
    const again = await googleSignIn(testEnv, { sub: "sub-operator", email: OPERATOR, email_verified: true });
    expect((await requestAs(again, "/api/admin/overview")).status).toBe(200);
    expect(await auditRows("admin.bootstrap")).toBe(1);
  });

  it("records concurrent denied requests from one user exactly once", async () => {
    const user = await registerUser("ordinary@example.test");
    const results = await Promise.all(
      Array.from({ length: 12 }, () => requestAs(user, "/api/admin/overview")),
    );
    for (const res of results) expect(res.status).toBe(403);
    expect(await auditRows("admin.denied")).toBe(1);
  });

  it("counts only usable grants when refusing to revoke the last one", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    // A second active grant whose user has since changed Google identity: it
    // can no longer open an admin session.
    const stale = await makeSuperAdmin(await registerUser("stale@example.test"), "sub-stale");
    await env.DB.prepare("UPDATE users SET google_id = 'sub-stale-replaced' WHERE id = ?").bind(stale.id).run();
    expect((await requestAs(stale, "/api/admin/overview")).status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE revoked_at IS NULL")).toBe(2);

    // The admin is the only usable grant, so it cannot be revoked.
    const self = await requestAs(admin, `/api/admin/grants/${admin.id}/revoke`, json("POST", { reason: "leaving" }));
    expect(self.status).toBe(409);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE user_id = ? AND revoked_at IS NULL", admin.id)).toBe(1);
    expect((await requestAs(admin, "/api/admin/overview")).status).toBe(200);
    expect(
      await count("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'admin.revoke' AND outcome = 'refused'"),
    ).toBe(1);

    // The unusable grant can be revoked: a usable one remains.
    const cleanup = await requestAs(admin, `/api/admin/grants/${stale.id}/revoke`, json("POST", { reason: "Identity changed" }));
    expect(cleanup.status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE revoked_at IS NULL")).toBe(1);
  });

  it("rejects reasons that contain an email address", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const second = await googleSessionFor(await registerUser("second@example.test"), "sub-second");
    for (const reason of [
      "requested by second@example.test",
      "per lead @ example.test",
      "contact: Someone@Sub.Example.Test today",
    ]) {
      const res = await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason }));
      expect(res.status, reason).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/email address/);
      const revoke = await requestAs(admin, `/api/admin/grants/${admin.id}/revoke`, json("POST", { reason }));
      expect(revoke.status, reason).toBe(400);
    }
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(1);
    expect(await auditRows()).toBe(0);
    // An "@" that is not followed by a domain is ordinary text.
    for (const reason of ["paged @oncall", "cover 2 @ 3pm"])
      expect(
        (await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason }))).status,
        reason,
      ).not.toBe(400);
  });

  it("refuses reasons carrying storage keys, tokens or signed URLs, and redacts them on readback", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const second = await googleSessionFor(await registerUser("second@example.test"), "sub-second");
    // Synthetic values in the codebase's real key layouts (worker/routes/exports.ts,
    // worker/routes/assets.ts, worker/durable/GenerationJob.ts).
    const refused: [string, RegExp][] = [
      [`see users/${second.id}/models/job-1a2b3c4d.glb`, /storage key or file path/],
      [`package users/${second.id}/exports/pkg-0001/`, /storage key or file path/],
      ["broken exports/pkg-0001/manifest.json", /storage key or file path/],
      ["layout at /tmp/job-77/layout.json", /storage key or file path/],
      ["scenes/scene-1234/graph.json was wrong", /storage key or file path/],
      ["leaked Bearer sgt_AbCdEf0123456789ghIJkl", /token, session value or secret/],
      ["token sgt_ZyXwVu9876543210tsRQpo", /token, session value or secret/],
      ["session=6f1d2c3b4a59687766554433", /token, session value or secret/],
      ["hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", /token, session value or secret/],
      ["key Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZg", /token, session value or secret/],
      ["https://files.example.test/obj?X-Amz-Signature=abc123", /URL with a query string/],
    ];
    for (const [reason, message] of refused) {
      const res = await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason }));
      expect(res.status, reason).toBe(400);
      expect(((await res.json()) as { error: string }).error, reason).toMatch(message);
      const revoke = await requestAs(admin, `/api/admin/grants/${admin.id}/revoke`, json("POST", { reason }));
      expect(revoke.status, reason).toBe(400);
    }
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(1);
    expect(await auditRows()).toBe(0);

    // Plain prose, user ids, dates, doc paths and "@handles" are accepted.
    for (const reason of [
      "paged @oncall",
      `cover for ${admin.id} during rotation 2026-12-09`,
      "per docs/super-admin.md recovery section",
      "Ticket-OPS-2026-12-09-rotation",
    ]) {
      const res = await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason }));
      expect(res.status, reason).toBe(201);
      expect(((await res.json()) as { grant: { reason: string } }).grant.reason).toBe(reason);
      expect((await requestAs(admin, `/api/admin/grants/${second.id}/revoke`, json("POST", { reason }))).status).toBe(200);
    }

    // Rows written before the check, or by the recovery SQL, are redacted on the way out.
    const legacy = `legacy users/${second.id}/models/job-9.glb for ops@example.test via https://x.example.test/a?sig=1`;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
         VALUES ('legacy-grant', ?, 'sub-second', ?, ?, ?)`,
      ).bind(second.id, admin.id, new Date().toISOString(), legacy),
      env.DB.prepare(
        `INSERT INTO admin_audit (id, at, actor_user_id, action, target, reason, outcome)
         VALUES ('legacy-audit', ?, ?, 'admin.grant', ?, ?, 'success')`,
      ).bind(new Date().toISOString(), admin.id, second.id, legacy),
    ]);
    const grants = (await (await requestAs(admin, "/api/admin/grants")).json()) as { grants: { reason: string }[] };
    const audit = (await (await requestAs(admin, "/api/admin/audit")).json()) as { entries: { id: string; reason: string }[] };
    const redacted = "legacy [redacted] for [redacted] via [redacted]";
    expect(grants.grants.find((g) => g.reason.startsWith("legacy"))!.reason).toBe(redacted);
    expect(audit.entries.find((e) => e.id === "legacy-audit")!.reason).toBe(redacted);
    for (const text of [JSON.stringify(grants), JSON.stringify(audit)]) {
      expect(text).not.toContain("models/job-9.glb");
      expect(text).not.toContain("ops@example.test");
      expect(text).not.toContain("sig=1");
    }
  });

  it("refuses non-canonical spellings of private shapes and redacts them on readback", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const second = await googleSessionFor(await registerUser("second@example.test"), "sub-second");
    const id = second.id;
    const refused: [string, RegExp][] = [
      [`users%2F${id}%2Fmodels%2Fjob.glb`, /storage key or file path/],
      [`users\\${id}\\models\\job.glb`, /storage key or file path/],
      [`users\u2215${id}\u2215models\u2215job.glb`, /storage key or file path/],
      [`users\uFF0F${id}\uFF0Fmodels\uFF0Fjob.glb`, /storage key or file path/],
      [`users / ${id} / models / job.glb`, /storage key or file path/],
      [`users/ ${id}/models/job.glb`, /storage key or file path/],
      ["ops\uFF20example.test", /email address/],
      ["ops%40example.test", /email address/],
      ["ops@example[.]test", /email address/],
      ["sk_live_abcdef1234567890ab", /token, session value or secret/],
      [`ghp_${"a".repeat(36)}`, /token, session value or secret/],
      [[..."Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZg"].join("\u200B"), /token, session value or secret/],
      ["https://x.example.test/a%3FX-Amz-Signature%3Dabc", /URL with a query string/],
    ];
    for (const [reason, message] of refused) {
      const res = await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason }));
      expect(res.status, reason).toBe(400);
      expect(((await res.json()) as { error: string }).error, reason).toMatch(message);
    }
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(1);
    expect(await auditRows()).toBe(0);

    // Prose that only looks like a key prefix, and version paths, are accepted.
    for (const reason of [
      "users/admins/support teams need it",
      "Covering models/layouts/worlds work",
      "needs read/write access to v2/config.json",
    ]) {
      const res = await requestAs(admin, "/api/admin/grants", json("POST", { userId: second.id, reason }));
      expect(res.status, reason).toBe(201);
      expect(((await res.json()) as { grant: { reason: string } }).grant.reason).toBe(reason);
      expect((await requestAs(admin, `/api/admin/grants/${second.id}/revoke`, json("POST", { reason: "rotation" }))).status).toBe(200);
    }

    // Legacy rows in those spellings are redacted on the way out.
    const legacy = refused.map(([text]) => text);
    await env.DB.batch(
      legacy.map((text, n) =>
        env.DB.prepare(
          `INSERT INTO admin_audit (id, at, actor_user_id, action, target, reason, outcome)
           VALUES (?, ?, ?, 'admin.grant', ?, ?, 'success')`,
        ).bind(`legacy-${n}`, new Date().toISOString(), admin.id, text, text),
      ),
    );
    const audit = (await (await requestAs(admin, "/api/admin/audit")).json()) as {
      entries: { id: string; target: string; reason: string }[];
    };
    for (let n = 0; n < legacy.length; n++) {
      const entry = audit.entries.find((e) => e.id === `legacy-${n}`)!;
      expect(findPrivateShape(entry.reason), legacy[n]).toBeNull();
      expect(findPrivateShape(entry.target), legacy[n]).toBeNull();
      expect(entry.reason, legacy[n]).toContain(REDACTED);
    }
    const body = JSON.stringify(audit);
    expect(body).not.toContain(`models%2Fjob`);
    expect(body).not.toContain(`${id}/models`);
    expect(body).not.toContain("sk_live");
    // There is no target filter: a guessed raw value narrows nothing, so it
    // cannot confirm what a redacted row holds.
    const guessed = (await (
      await requestAs(admin, `/api/admin/audit?target=${encodeURIComponent(legacy[0])}`)
    ).json()) as { entries: { id: string }[] };
    expect(guessed.entries.map((e) => e.id)).toEqual(audit.entries.map((e) => e.id));
  });

  it("leaves every registered API route pattern untouched by the detector", () => {
    const routes = [...new Set(createApp().routes.map((r) => r.path))].filter((p) => p.startsWith("/api/"));
    expect(routes).toContain("/api/worlds/scans/upload");
    for (const route of routes) {
      expect(findPrivateShape(route), route).toBeNull();
      expect(redactPrivate(route), route).toBe(route);
    }
  });
});

describe("Google sign-in linking", () => {
  it("links by verified address only an account with no Google identity, and never re-binds one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const testEnv = await googleEnv({ SUPER_ADMIN_BOOTSTRAP_SHA256: "" });
    const bound = await registerUser("bound@example.test");
    await env.DB.prepare("UPDATE users SET google_id = 'sub-original' WHERE id = ?").bind(bound.id).run();
    const users = await count("SELECT COUNT(*) AS n FROM users");

    // A different Google subject presenting the same verified address.
    const res = await googleCallback(testEnv, { sub: "sub-intruder", email: "bound@example.test", email_verified: true });
    expect(res.headers.get("location")).toBe("/login?error=google_failed");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${SESSION_COOKIE}=`))).toBe(false);
    const row = await env.DB.prepare("SELECT google_id FROM users WHERE id = ?").bind(bound.id).first<{ google_id: string }>();
    expect(row!.google_id).toBe("sub-original");
    expect(await count("SELECT COUNT(*) AS n FROM users")).toBe(users);
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE google_id = 'sub-intruder'")).toBe(0);
    // Counted as a failed Google sign-in.
    expect(await count("SELECT COALESCE(SUM(count), 0) AS n FROM auth_events WHERE kind = 'signin.failure.google'")).toBe(1);

    // The original subject still signs in to the same account.
    expect((await googleSignIn(testEnv, { sub: "sub-original", email: "bound@example.test", email_verified: true })).id).toBe(bound.id);

    // An account with no Google identity yet is linked as before.
    const fresh = await registerUser("fresh@example.test");
    expect((await googleSignIn(testEnv, { sub: "sub-fresh", email: "fresh@example.test", email_verified: true })).id).toBe(fresh.id);
  });
});

/* ---------------------------------------------------------------------------
 * Operations overview
 * ------------------------------------------------------------------------ */

type Overview = {
  contractVersion: number;
  generatedAt: string;
  sections: Record<
    "api" | "queue" | "providers" | "usage" | "storage" | "exports" | "auth" | "connectors",
    { status: string; asOf: string; sourceAsOf: string | null; reason: string | null; data?: any }
  >;
};
const SECTION_NAMES = ["api", "queue", "providers", "usage", "storage", "exports", "auth", "connectors", "capabilities", "schedule"];

/** Strings no admin response may ever contain. */
const PRIVATE = {
  email: "private-owner@example.test",
  firstName: "Zebulon-PRIVATE-FIRSTNAME",
  lastName: "PRIVATE-LASTNAME",
  projectTitle: "PRIVATE-PROJECT-TITLE",
  sceneTitle: "PRIVATE-SCENE-TITLE",
  graph: "PRIVATE-GRAPH-CONTENT",
  prompt: "PRIVATE-PROMPT a glass staircase",
  refined: "PRIVATE-REFINED-PROMPT",
  r2Key: "users/PRIVATE-R2-KEY/models/model.glb",
  jobError: "PRIVATE-JOB-ERROR",
  exportError: "PRIVATE-EXPORT-ERROR",
  exportPrefix: "users/PRIVATE-EXPORT-PREFIX/",
  snapshot: "PRIVATE-SNAPSHOT",
  comment: "PRIVATE-COMMENT-BODY",
  author: "PRIVATE-REVIEWER-NAME",
  tokenLabel: "PRIVATE-TOKEN-LABEL",
  tokenHash: "privatetokenhash0123456789",
  providerJob: "PRIVATE-PROVIDER-JOB-ID",
  providerKey: "PRIVATE-PROVIDER-SECRET-VALUE",
};

const MINUTE = 60_000,
  HOUR = 60 * MINUTE,
  DAY = 24 * HOUR;

/**
 * A platform-wide fixture relative to `now`: jobs in each state across both
 * workloads, failed exports, stale queued work and counters for every section.
 * Returns the ids the assertions name.
 */
async function seedPlatform(now: number, admin: TestUser) {
  const iso = (agoMs: number) => new Date(now - agoMs).toISOString();
  /** SQLite's own "YYYY-MM-DD HH:MM:SS" shape, which older rows carry. */
  const sqlite = (agoMs: number) => iso(agoMs).slice(0, 19).replace("T", " ");

  const owner = await registerUser(PRIVATE.email);
  const veteran = await registerUser("veteran@example.test");
  await setTier(owner.id, "studio");
  await setTier(veteran.id, "production");
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET first_name = ?, last_name = ? WHERE id = ?").bind(
      PRIVATE.firstName,
      PRIVATE.lastName,
      owner.id,
    ),
    env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?").bind(sqlite(10 * DAY), veteran.id),
    // One session that has already expired.
    env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('expired', ?, ?)").bind(
      veteran.id,
      Math.floor(now / 1000) - 10,
    ),
    env.DB.prepare(
      "INSERT INTO projects (id, user_id, title, category, chat_type) VALUES ('proj-1', ?, ?, 'stage-design', 'concept')",
    ).bind(owner.id, PRIVATE.projectTitle),
    ...["scene-1", "scene-2"].map((id) =>
      env.DB.prepare(
        `INSERT INTO scenes (id, user_id, project_id, title, discipline, bounds, graph, created_at, updated_at)
         VALUES (?, ?, 'proj-1', ?, 'stage', '{}', ?, ?, ?)`,
      ).bind(id, owner.id, PRIVATE.sceneTitle, JSON.stringify({ note: PRIVATE.graph }), iso(DAY), iso(DAY)),
    ),
  ]);

  const job = (
    id: string,
    status: string,
    provider: string,
    credits: number,
    createdAt: string,
    finishedAt: string | null,
  ) =>
    env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, kind, status, prompt, refined_prompt, provider,
                                    provider_job_id, r2_key, error, scene_id, cost_credits,
                                    created_at, updated_at, started_at, finished_at)
       VALUES (?, ?, 'object', ?, ?, ?, ?, ?, ?, ?, 'scene-1', ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      owner.id,
      status,
      PRIVATE.prompt,
      PRIVATE.refined,
      provider,
      PRIVATE.providerJob,
      PRIVATE.r2Key,
      status === "failed" ? PRIVATE.jobError : null,
      credits,
      createdAt,
      finishedAt ?? createdAt,
      status === "queued" ? null : createdAt,
      finishedAt,
    );
  await env.DB.batch([
    job("job-queued-stale", "queued", "meshy", 20, iso(20 * MINUTE), null),
    job("job-queued-fresh", "queued", "tripo", 5, iso(MINUTE), null),
    job("job-running", "running", "meshy", 30, iso(5 * MINUTE), null),
    job("job-ok-meshy", "succeeded", "meshy", 20, iso(2 * HOUR), iso(HOUR)),
    job("job-ok-tripo", "succeeded", "tripo", 10, sqlite(3 * HOUR), sqlite(2 * HOUR)),
    job("job-failed-tripo", "failed", "tripo", 5, iso(3 * HOUR), iso(3 * HOUR)),
    job("job-failed-old", "failed", "worldlabs", 124, iso(2 * DAY), iso(2 * DAY)),
    job("job-ok-ancient", "succeeded", "meshy", 30, iso(40 * DAY), iso(40 * DAY)),
  ]);
  // Retry chains (migration 0012): the fresh queued job is a retry of the
  // failed tripo job (still awaiting its run); the succeeded meshy job is a
  // retry of the old worldlabs failure; the ancient one retried long ago.
  await env.DB.batch([
    env.DB.prepare("UPDATE generation_jobs SET retry_of = 'job-failed-tripo' WHERE id = 'job-queued-fresh'"),
    env.DB.prepare("UPDATE generation_jobs SET superseded_by = 'job-queued-fresh' WHERE id = 'job-failed-tripo'"),
    env.DB.prepare("UPDATE generation_jobs SET retry_of = 'job-failed-old' WHERE id = 'job-ok-meshy'"),
    env.DB.prepare("UPDATE generation_jobs SET superseded_by = 'job-ok-meshy' WHERE id = 'job-failed-old'"),
    env.DB.prepare("UPDATE generation_jobs SET retry_of = 'job-long-gone' WHERE id = 'job-ok-ancient'"),
  ]);

  const exported = (id: string, kind: string, status: string, createdAt: string, updatedAt: string) =>
    env.DB.prepare(
      `INSERT INTO export_packages (id, user_id, scene_id, kind, snapshot, status, error, r2_prefix, created_at, updated_at)
       VALUES (?, ?, 'scene-1', ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      owner.id,
      kind,
      PRIVATE.snapshot,
      status,
      status === "failed" ? PRIVATE.exportError : null,
      PRIVATE.exportPrefix,
      createdAt,
      updatedAt,
    );
  await env.DB.batch([
    exported("exp-queued", "previs", "queued", iso(15 * MINUTE), iso(15 * MINUTE)),
    exported("exp-running", "engine", "running", iso(2 * MINUTE), iso(MINUTE)),
    exported("exp-ok", "previs", "succeeded", iso(2 * HOUR), iso(HOUR)),
    exported("exp-failed-recent", "bim", "failed", iso(3 * HOUR), iso(2 * HOUR)),
    exported("exp-failed-week", "stage", "failed", sqlite(3 * DAY), sqlite(3 * DAY)),
    exported("exp-failed-old", "stage", "failed", iso(10 * DAY), iso(10 * DAY)),
  ]);

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO takes (id, scene_id, user_id, number, name, summary, snapshot, scene_revision, created_at)
       VALUES ('take-1', 'scene-1', ?, 1, 'Take', 'summary', ?, 0, ?)`,
    ).bind(owner.id, PRIVATE.snapshot, iso(DAY)),
    env.DB.prepare(
      `INSERT INTO review_links (id, user_id, scene_id, take_id, take_name, scene_revision, token_hash, access)
       VALUES ('link-1', ?, 'scene-1', 'take-1', 'Take', 0, ?, 'comment')`,
    ).bind(owner.id, `${PRIVATE.tokenHash}-link`),
    env.DB.prepare(
      `INSERT INTO review_comments (id, link_id, user_id, scene_id, author_name, body)
       VALUES ('comment-1', 'link-1', ?, 'scene-1', ?, ?)`,
    ).bind(owner.id, PRIVATE.author, PRIVATE.comment),
    ...(
      [
        ["tok-used", iso(HOUR), null],
        ["tok-idle", null, null],
        ["tok-stale", iso(3 * DAY), null],
        ["tok-revoked", iso(2 * HOUR), iso(HOUR)],
      ] as const
    ).map(([id, lastUsed, revoked]) =>
      env.DB.prepare(
        `INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, last_used_at, revoked_at)
         VALUES (?, ?, ?, ?, 'blender', ?, ?)`,
      ).bind(id, owner.id, `${PRIVATE.tokenHash}-${id}`, PRIVATE.tokenLabel, lastUsed, revoked),
    ),
  ]);

  // Telemetry: replace whatever the setup requests above recorded with known rows.
  await flushTelemetry();
  const minute = (agoMs: number) => new Date(now - agoMs).toISOString().slice(0, 16);
  const rollup = (agoMs: number, route: string, cls: string, n: number, total: number, max: number) =>
    env.DB.prepare(
      "INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(minute(agoMs), route, cls, n, total, max);
  const event = (agoMs: number, kind: string, n: number) =>
    env.DB.prepare("INSERT INTO auth_events (minute, kind, count) VALUES (?, ?, ?)").bind(minute(agoMs), kind, n);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM request_rollups"),
    env.DB.prepare("DELETE FROM request_errors"),
    env.DB.prepare("DELETE FROM auth_events"),
    rollup(5 * MINUTE, "/api/scenes", "2xx", 8, 400, 120),
    rollup(5 * MINUTE, "/api/scenes", "5xx", 2, 600, 400),
    rollup(10 * MINUTE, "/api/projects", "4xx", 3, 30, 15),
    rollup(10 * MINUTE, "/api/mcp", "4xx", 3, 30, 12),
    rollup(10 * MINUTE, "/api/mcp", "5xx", 1, 50, 50),
    // Outside the hour (but inside the day, for the connector count)...
    rollup(3 * HOUR, "/api/projects", "2xx", 100, 9000, 999),
    rollup(3 * HOUR, "/api/mcp", "4xx", 2, 20, 10),
    // ...and outside the day.
    rollup(2 * DAY, "/api/mcp", "5xx", 40, 400, 10),
    env.DB.prepare(
      `INSERT INTO request_errors (correlation_id, at, route, status, duration_ms, job_id, export_id) VALUES
         ('corr-job', ?1, '/api/jobs', 500, 321, 'job-failed-tripo', NULL),
         ('corr-export', ?2, '/api/exports', 502, 45, NULL, 'exp-failed-recent'),
         ('corr-plain', ?3, '/api/scenes', 500, 7, NULL, NULL),
         ('corr-gone', ?3, '/api/jobs', 500, 7, 'job-deleted', NULL),
         ('corr-old', ?4, '/api/scenes', 500, 9, NULL, NULL)`,
    ).bind(iso(5 * MINUTE), iso(6 * MINUTE), iso(2 * HOUR), iso(2 * DAY)),
    event(HOUR, "signin.success.password", 5),
    event(HOUR, "signin.success.google", 2),
    event(2 * HOUR, "signin.failure.password", 3),
    event(2 * HOUR, "rate_limited.RL_AUTH", 1),
    event(2 * HOUR, "rate_limited.RL_DEFAULT", 7),
    event(2 * DAY, "signin.success.password", 50),
  ]);
  return { owner, veteran, admin };
}

const overviewWith = async (admin: TestUser, testEnv: TestEnv = env) => {
  const res = await app.fetch(
    new Request("https://example.com/api/admin/overview", {
      headers: { Cookie: admin.cookie, "cf-connecting-ip": crypto.randomUUID() },
    }),
    testEnv,
  );
  await flushTelemetry();
  expect(res.status).toBe(200);
  return (await res.json()) as Overview;
};

/** D1 that refuses any statement matching the pattern; everything else is real. */
function failingDb(pattern: RegExp): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare")
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error("stub: D1 source unavailable");
          return target.prepare(sql);
        };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("operations overview", () => {
  let admin: TestUser;
  let now: number;

  beforeEach(async () => {
    admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    // Freeze the clock so ages and windows are exact.
    now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    await seedPlatform(now, admin);
  });

  it("matches the seeded fixture exactly, section by section", async () => {
    const configured = {
      ...env,
      MESHY_API_KEY: PRIVATE.providerKey,
      TRIPO_API_KEY: PRIVATE.providerKey,
    } as TestEnv;
    const overview = await overviewWith(admin, configured);
    const s = overview.sections;
    expect(overview.contractVersion).toBe(3);
    expect(overview.generatedAt).toBe(new Date(now).toISOString());
    expect(Object.keys(s).sort()).toEqual([...SECTION_NAMES].sort());
    for (const name of SECTION_NAMES) expect(s[name as keyof typeof s].asOf).toBe(new Date(now).toISOString());
    // sourceAsOf: the newest timestamp in each section's own data, not query time.
    const second = (agoMs: number) => new Date(Math.floor((now - agoMs) / 1000) * 1000).toISOString();
    const minuteStart = (agoMs: number) => `${new Date(now - agoMs).toISOString().slice(0, 16)}:00.000Z`;
    expect(s.api.sourceAsOf).toBe(minuteStart(5 * MINUTE));
    expect(s.auth.sourceAsOf).toBe(minuteStart(HOUR));
    // The queued retry and the running export were both last touched a minute ago.
    expect(s.queue.sourceAsOf).toBe(second(MINUTE));
    expect(s.exports.sourceAsOf).toBe(second(MINUTE));
    expect(s.providers.sourceAsOf).toBe(second(MINUTE));
    expect(s.storage.sourceAsOf).toBe(new Date(now).toISOString());
    // Rows written during setup (registration, token creation) carry the
    // database clock, so these two are checked to the second's neighbourhood.
    for (const name of ["usage", "connectors"] as const)
      expect(Math.abs(Date.parse(s[name].sourceAsOf!) - now), name).toBeLessThan(10_000);

    expect(s.api.status).toBe("degraded");
    expect(s.api.reason).toMatch(/3 server error/);
    expect(s.api.data).toEqual({
      windowMinutes: 60,
      requests: 17,
      errors5xx: 3,
      errors4xx: 6,
      p50Ms: 50,
      maxMs: 400,
      byRoute: [
        { route: "/api/scenes", requests: 10, errors5xx: 2, avgMs: 100 },
        { route: "/api/mcp", requests: 4, errors5xx: 1, avgMs: 20 },
        { route: "/api/projects", requests: 3, errors5xx: 0, avgMs: 10 },
      ],
      recentErrors: [
        { correlationId: "corr-job", route: "/api/jobs", status: 500, at: new Date(now - 5 * MINUTE).toISOString() },
        { correlationId: "corr-export", route: "/api/exports", status: 502, at: new Date(now - 6 * MINUTE).toISOString() },
        expect.objectContaining({ at: new Date(now - 2 * HOUR).toISOString() }),
        expect.objectContaining({ at: new Date(now - 2 * HOUR).toISOString() }),
      ],
    });

    expect(s.queue.status).toBe("degraded");
    expect(s.queue.data).toEqual({
      workloads: [
        // Retries: two continuations created in the day (the queued one and the
        // succeeded meshy job), one of them still queued; the 40-day-old one
        // is outside the window.
        { workload: "generation", queued: 2, running: 1, oldestQueuedSeconds: 1200, failedLast24h: 1, succeededLast24h: 2, blockedLast24h: 0, interruptedLast24h: 0, cancelledLast24h: 0, retriedLast24h: 2, awaitingRetry: 1 },
        // Export retries are queue-message retries, not recorded in D1: null, not 0.
        { workload: "export", queued: 1, running: 1, oldestQueuedSeconds: 900, failedLast24h: 1, succeededLast24h: 1, blockedLast24h: null, interruptedLast24h: null, cancelledLast24h: 0, retriedLast24h: null, awaitingRetry: null },
      ],
    });

    expect(s.providers.status).toBe("degraded");
    const byId = Object.fromEntries((s.providers.data.providers as any[]).map((p) => [p.id, p]));
    expect(Object.keys(byId).sort()).toEqual(["meshy", "sam3d", "tripo", "workersai", "workersai-vision", "worldlabs"]);
    expect(byId.meshy).toEqual({ id: "meshy", status: "ok", configured: true, reason: null, failedLast24h: 0, succeededLast24h: 1 });
    expect(byId.tripo).toEqual({ id: "tripo", status: "ok", configured: true, reason: null, failedLast24h: 1, succeededLast24h: 1 });
    // Its secret is absent: its own status is unavailable, with the reason and
    // no outcome counts at all (null, not 0), so it cannot read as a healthy idle provider.
    expect(byId.worldlabs).toEqual({
      id: "worldlabs",
      status: "unavailable",
      configured: false,
      reason: "not configured",
      failedLast24h: null,
      succeededLast24h: null,
    });
    expect(byId.sam3d).toEqual({
      id: "sam3d",
      status: "unavailable",
      configured: false,
      reason: "not configured",
      failedLast24h: null,
      succeededLast24h: null,
    });

    expect(s.usage).toMatchObject({ status: "ok", reason: null });
    expect(s.usage.data).toEqual({
      users: 3,
      newUsers7d: 2,
      scenes: 2,
      jobsLast24h: 6,
      creditsLast24h: 90,
      creditsLast30d: 214,
      tiers: { concept: 1, studio: 1, production: 1 },
    });

    expect(s.storage).toMatchObject({ status: "ok", reason: null });
    expect(s.storage.data).toEqual({ d1: { ok: true, latencyMs: 0 }, r2: { ok: true, latencyMs: 0 } });

    expect(s.exports.status).toBe("degraded");
    expect(s.exports.data).toEqual({
      failedLast24h: 1,
      succeededLast24h: 1,
      cancelledLast24h: 0,
      queued: 1,
      oldestQueuedSeconds: 900,
      recentFailures: [
        { packageId: "exp-failed-recent", kind: "bim", at: new Date(now - 2 * HOUR).toISOString() },
        { packageId: "exp-failed-week", kind: "stage", at: new Date(Math.floor((now - 3 * DAY) / 1000) * 1000).toISOString() },
      ],
    });

    expect(s.auth.status).toBe("degraded");
    // Sessions: the admin's password and Google sessions plus one each for the two users.
    expect(s.auth.data).toEqual({
      signInsLast24h: 7,
      failedSignInsLast24h: 3,
      rateLimitedLast24h: 1,
      activeSessions: 4,
    });

    expect(s.connectors.status).toBe("degraded");
    expect(s.connectors.data).toEqual({
      activeTokens: 3,
      revokedTokens: 1,
      tokensUsedLast24h: 1,
      mcpErrorsLast24h: 6,
    });
  });

  it("draws every window boundary where documented", async () => {
    const SECOND = 1000;
    const iso = (agoMs: number) => new Date(now - agoMs).toISOString();
    const minute = (agoMs: number) => new Date(now - agoMs).toISOString().slice(0, 16);
    const inside = (windowMs: number) => windowMs - SECOND;
    const outside = (windowMs: number) => windowMs + SECOND;
    const owner = await registerUser("boundary-owner@example.test");
    const veteran = await registerUser("boundary-veteran@example.test");
    const job = (id: string, status: string, provider: string, credits: number, createdAgo: number, finishedAgo: number | null) =>
      env.DB.prepare(
        `INSERT INTO generation_jobs (id, user_id, kind, status, prompt, provider, cost_credits,
                                      created_at, updated_at, finished_at)
         VALUES (?, ?, 'object', ?, 'boundary', ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        owner.id,
        status,
        provider,
        credits,
        iso(createdAgo),
        iso(finishedAgo ?? createdAgo),
        finishedAgo === null ? null : iso(finishedAgo),
      );
    const exported = (id: string, status: string, createdAgo: number, updatedAgo: number) =>
      env.DB.prepare(
        `INSERT INTO export_packages (id, user_id, scene_id, kind, snapshot, status, r2_prefix, created_at, updated_at)
         VALUES (?, ?, 'scene-1', 'stage', '{}', ?, 'users/x/', ?, ?)`,
      ).bind(id, owner.id, status, iso(createdAgo), iso(updatedAgo));
    const rollup = (agoMs: number, route: string, cls: string, n: number) =>
      env.DB.prepare(
        "INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(minute(agoMs), route, cls, n, n * 10, 10);
    const token = (id: string, usedAgo: number) =>
      env.DB.prepare(
        `INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, last_used_at)
         VALUES (?, ?, ?, 'boundary', 'blender', ?)`,
      ).bind(id, owner.id, `hash-${id}`, iso(usedAgo));

    await env.DB.batch([
      env.DB.prepare("DELETE FROM generation_jobs"),
      env.DB.prepare("DELETE FROM export_packages"),
      env.DB.prepare("DELETE FROM api_tokens"),
      // Users: one created just inside the 7-day window, one just outside.
      env.DB.prepare("UPDATE users SET created_at = ?").bind(iso(40 * DAY)),
      env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?").bind(iso(inside(7 * DAY)), owner.id),
      env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?").bind(iso(outside(7 * DAY)), veteran.id),

      // 24 hours, by creation (jobs, credits) and by completion (outcomes).
      job("j-created-in-24h", "succeeded", "meshy", 1, inside(DAY), HOUR),
      // Created before the day began but finished inside it: an outcome of the
      // day, but not a job or a credit of the day.
      job("j-created-before-finished-in", "succeeded", "meshy", 10, outside(DAY), inside(DAY)),
      job("j-finished-out-24h", "failed", "tripo", 100, 25 * HOUR, outside(DAY)),
      // 30 days, by creation.
      job("j-in-30d", "failed", "worldlabs", 1000, inside(30 * DAY), inside(30 * DAY)),
      job("j-out-30d", "succeeded", "meshy", 10000, outside(30 * DAY), outside(30 * DAY)),
      // Queued between 10 and 15 minutes: stale.
      job("j-queued-12m", "queued", "meshy", 0, 12 * MINUTE, null),

      // Exports: failures just inside and outside 24 hours and 7 days, and a
      // queued export exactly 10 minutes old, which is not yet stale.
      exported("e-failed-in-24h", "failed", inside(DAY), inside(DAY)),
      exported("e-failed-out-24h", "failed", outside(DAY), outside(DAY)),
      exported("e-failed-in-7d", "failed", inside(7 * DAY), inside(7 * DAY)),
      exported("e-failed-out-7d", "failed", outside(7 * DAY), outside(7 * DAY)),
      exported("e-queued-10m", "queued", 10 * MINUTE, 10 * MINUTE),

      // Rollups: the minute exactly 60 minutes ago is outside the window, the
      // next one is inside. Likewise for the 24-hour MCP count.
      env.DB.prepare("DELETE FROM request_rollups"),
      env.DB.prepare("DELETE FROM request_errors"),
      env.DB.prepare("DELETE FROM auth_events"),
      rollup(60 * MINUTE, "/api/projects", "2xx", 7),
      rollup(59 * MINUTE, "/api/projects", "2xx", 3),
      rollup(DAY, "/api/mcp", "5xx", 5),
      rollup(DAY - MINUTE, "/api/mcp", "4xx", 2),
      env.DB.prepare(
        `INSERT INTO request_errors (correlation_id, at, route, status, duration_ms) VALUES
           ('err-in-24h', ?, '/api/projects', 500, 1),
           ('err-out-24h', ?, '/api/projects', 500, 1)`,
      ).bind(iso(inside(DAY)), iso(outside(DAY))),
      env.DB.prepare("INSERT INTO auth_events (minute, kind, count) VALUES (?, 'signin.failure.password', 50)").bind(
        minute(DAY),
      ),
      env.DB.prepare("INSERT INTO auth_events (minute, kind, count) VALUES (?, 'signin.success.google', 4)").bind(
        minute(DAY - MINUTE),
      ),
      token("tok-in-24h", inside(DAY)),
      token("tok-out-24h", outside(DAY)),
    ]);
    // Retries count by the continuation's creation: just inside the day
    // counts, just outside does not; the queued one is also awaiting its run.
    await env.DB.batch([
      env.DB.prepare("UPDATE generation_jobs SET retry_of = 'j-finished-out-24h' WHERE id = 'j-created-in-24h'"),
      env.DB.prepare("UPDATE generation_jobs SET retry_of = 'j-out-30d' WHERE id = 'j-created-before-finished-in'"),
      env.DB.prepare("UPDATE generation_jobs SET retry_of = 'j-in-30d' WHERE id = 'j-queued-12m'"),
    ]);

    const configured = { ...env, MESHY_API_KEY: "boundary-key", TRIPO_API_KEY: "boundary-key" } as TestEnv;
    const s = (await overviewWith(admin, configured)).sections;

    expect(s.api.data).toMatchObject({ requests: 3, errors5xx: 0 });
    expect(s.api.data.recentErrors.map((e: { correlationId: string }) => e.correlationId)).toEqual(["err-in-24h"]);
    expect(s.api.status).toBe("ok");

    expect(s.queue.status).toBe("degraded");
    expect(s.queue.reason).toBe("oldest queued generation work has waited over 10 minutes");
    expect(s.queue.data.workloads).toEqual([
      { workload: "generation", queued: 1, running: 0, oldestQueuedSeconds: 720, failedLast24h: 0, succeededLast24h: 2, blockedLast24h: 0, interruptedLast24h: 0, cancelledLast24h: 0, retriedLast24h: 2, awaitingRetry: 1 },
      { workload: "export", queued: 1, running: 0, oldestQueuedSeconds: 600, failedLast24h: 1, succeededLast24h: 0, blockedLast24h: null, interruptedLast24h: null, cancelledLast24h: 0, retriedLast24h: null, awaitingRetry: null },
    ]);

    const byId = Object.fromEntries((s.providers.data.providers as any[]).map((p) => [p.id, p]));
    expect(byId.meshy).toMatchObject({ failedLast24h: 0, succeededLast24h: 2 });
    expect(byId.tripo).toMatchObject({ status: "ok", failedLast24h: 0, succeededLast24h: 0 });
    // Its secret is not set: no counts, whatever the jobs say.
    expect(byId.worldlabs).toMatchObject({ status: "unavailable", failedLast24h: null, succeededLast24h: null });

    expect(s.usage.data).toMatchObject({
      newUsers7d: 1,
      // The job created just inside the day and the queued one; not the one
      // created just before the day began, though it finished inside it.
      jobsLast24h: 2,
      creditsLast24h: 1,
      creditsLast30d: 1 + 10 + 100 + 1000,
    });

    expect(s.exports.data).toEqual({
      failedLast24h: 1,
      succeededLast24h: 0,
      cancelledLast24h: 0,
      queued: 1,
      oldestQueuedSeconds: 600,
      recentFailures: [
        { packageId: "e-failed-in-24h", kind: "stage", at: iso(inside(DAY)) },
        { packageId: "e-failed-out-24h", kind: "stage", at: iso(outside(DAY)) },
        { packageId: "e-failed-in-7d", kind: "stage", at: iso(inside(7 * DAY)) },
      ],
    });

    expect(s.auth.data).toMatchObject({ signInsLast24h: 4, failedSignInsLast24h: 0, rateLimitedLast24h: 0 });
    expect(s.connectors.data).toMatchObject({ tokensUsedLast24h: 1, mcpErrorsLast24h: 2 });
    expect(s.connectors.status).toBe("ok");
  });

  it("reports healthy sections as ok", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM generation_jobs WHERE status IN ('queued','failed')"),
      env.DB.prepare("DELETE FROM export_packages WHERE status IN ('queued','failed')"),
      env.DB.prepare("DELETE FROM request_rollups WHERE status_class = '5xx'"),
      env.DB.prepare("DELETE FROM auth_events WHERE kind LIKE 'rate_limited.%'"),
    ]);
    const s = (await overviewWith(admin)).sections;
    for (const name of ["api", "queue", "usage", "storage", "exports", "auth", "connectors"] as const)
      expect(s[name], name).toMatchObject({ status: "ok", reason: null });
    expect(s.queue.data.workloads[0]).toMatchObject({ queued: 0, oldestQueuedSeconds: null, failedLast24h: 0 });
    expect(s.exports.data).toMatchObject({ queued: 0, oldestQueuedSeconds: null, recentFailures: [] });
    expect(s.api.data).toMatchObject({ errors5xx: 0, requests: 14 });
  });

  it("reads unavailable, not zero, when telemetry is off or empty, and the rest still loads", async () => {
    const off = (await overviewWith(admin, { ...env, TELEMETRY: "off" } as TestEnv)).sections;
    for (const name of ["api", "auth"] as const) {
      expect(off[name]).toMatchObject({ status: "unavailable", reason: "telemetry is switched off" });
      expect(off[name]).not.toHaveProperty("data");
    }
    expect(off.connectors.data).toMatchObject({ activeTokens: 3, mcpErrorsLast24h: null });
    for (const name of ["queue", "providers", "usage", "storage", "exports", "connectors"] as const)
      expect(off[name].data, name).toBeDefined();
    // The switch also stopped this request from being recorded.
    expect(await count("SELECT COALESCE(SUM(count), 0) AS n FROM request_rollups WHERE route = '/api/admin'")).toBe(0);

    await env.DB.batch([
      env.DB.prepare("DELETE FROM request_rollups"),
      env.DB.prepare("DELETE FROM auth_events"),
    ]);
    const empty = (await overviewWith(admin)).sections;
    expect(empty.api).toEqual({
      status: "unavailable",
      asOf: new Date(now).toISOString(),
      sourceAsOf: null,
      reason: "no request telemetry recorded yet",
    });
    expect(empty.auth).toMatchObject({ status: "unavailable", reason: "no sign-in telemetry recorded yet" });
    expect(empty.auth).not.toHaveProperty("data");
    expect(empty.connectors.data.mcpErrorsLast24h).toBeNull();
    expect(empty.usage.data.users).toBe(3);
    expect(empty.queue.data.workloads).toHaveLength(2);
  });

  it("tells stale collection from a measured zero: no rollup inside the window reads degraded with null figures", async () => {
    // Telemetry is on, but the newest rollup is two hours old.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM request_rollups"),
      env.DB.prepare(
        "INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms) VALUES (?, '/api/projects', '2xx', 4, 40, 10)",
      ).bind(new Date(now - 2 * HOUR).toISOString().slice(0, 16)),
    ]);
    const api = (await overviewWith(admin)).sections.api;
    expect(api.status).toBe("degraded");
    expect(api.reason).toBe("no telemetry in the last 60 minutes");
    expect(api.asOf).toBe(new Date(now).toISOString());
    expect(api.sourceAsOf).toBe(`${new Date(now - 2 * HOUR).toISOString().slice(0, 16)}:00.000Z`);
    expect(api.data).toMatchObject({
      windowMinutes: 60,
      requests: null,
      errors5xx: null,
      errors4xx: null,
      p50Ms: null,
      maxMs: null,
      byRoute: null,
    });
    // The 24-hour error sample is its own source and still loads.
    expect(api.data.recentErrors.map((e: { correlationId: string }) => e.correlationId)).toContain("corr-job");

    // A rollup inside the window makes a zero a measurement again.
    await env.DB.prepare(
      "INSERT INTO request_rollups (minute, route, status_class, count, total_ms, max_ms) VALUES (?, '/api/projects', '4xx', 1, 5, 5)",
    )
      .bind(new Date(now - 30 * MINUTE).toISOString().slice(0, 16))
      .run();
    const fresh = (await overviewWith(admin)).sections.api;
    expect(fresh).toMatchObject({ status: "ok", reason: null });
    // (The first overview request above is itself counted, as a 2xx.)
    expect(fresh.data).toMatchObject({ errors5xx: 0, errors4xx: 1 });
    expect(fresh.data.requests).toBeGreaterThanOrEqual(1);
  });

  it("isolates a failing source to its own sections", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = (await overviewWith(admin, { ...env, DB: failingDb(/export_packages/) } as TestEnv)).sections;
    for (const name of ["queue", "exports"] as const) {
      expect(broken[name]).toMatchObject({ status: "unavailable", reason: "source query failed" });
      expect(broken[name]).not.toHaveProperty("data");
    }
    expect(broken.usage).toMatchObject({ status: "ok" });
    expect(broken.api.data.requests).toBe(17);
    expect(broken.connectors.data.activeTokens).toBe(3);
    expect(errors).toHaveBeenCalled();

    // A failing probe degrades storage without hiding the probe that works.
    const noBucket = {
      ...env,
      BUCKET: { head: async () => Promise.reject(new Error("stub: R2 down")) },
    } as unknown as TestEnv;
    const storage = (await overviewWith(admin, noBucket)).sections.storage;
    expect(storage).toMatchObject({ status: "degraded", reason: "R2 probe failed" });
    expect(storage.data).toEqual({ d1: { ok: true, latencyMs: 0 }, r2: { ok: false, latencyMs: null } });

    const noDb = (await overviewWith(admin, { ...env, DB: failingDb(/^SELECT 1$/) } as TestEnv)).sections.storage;
    expect(noDb.data.d1).toEqual({ ok: false, latencyMs: null });
  });

  it("drills into an incident by correlation id, linking the job or export by id only", async () => {
    const incident = async (id: string) => requestAs(admin, `/api/admin/incidents/${id}`);
    expect(await (await incident("corr-job")).json()).toEqual({
      correlationId: "corr-job",
      route: "/api/jobs",
      status: 500,
      at: new Date(now - 5 * MINUTE).toISOString(),
      durationMs: 321,
      job: { id: "job-failed-tripo", kind: "object", status: "failed" },
      export: null,
    });
    expect(await (await incident("corr-export")).json()).toMatchObject({
      status: 502,
      job: null,
      export: { id: "exp-failed-recent", kind: "bim", status: "failed" },
    });
    expect(await (await incident("corr-plain")).json()).toMatchObject({ job: null, export: null });
    // The job row has since been deleted: the sample still loads.
    expect(await (await incident("corr-gone")).json()).toMatchObject({ job: null });
    const missing = await incident("corr-unknown");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { correlationId: string }).correlationId).toBe(
      missing.headers.get("x-correlation-id"),
    );
  });

  it("never returns private content in any admin response", async () => {
    const configured = { ...env, MESHY_API_KEY: PRIVATE.providerKey, TRIPO_API_KEY: PRIVATE.providerKey } as TestEnv;
    const second = await googleSessionFor(await registerUser("second-private@example.test"), "sub-second");
    const call = async (path: string, requestInit: RequestInit = {}) => {
      const headers = new Headers(requestInit.headers);
      headers.set("Cookie", admin.cookie);
      headers.set("cf-connecting-ip", crypto.randomUUID());
      const res = await app.fetch(new Request(`https://example.com${path}`, { ...requestInit, headers }), configured);
      await flushTelemetry();
      return { path, status: res.status, text: await res.text() };
    };
    const responses = [
      await call("/api/admin/overview"),
      await call("/api/admin/recovery"),
      await call("/api/admin/incidents/corr-job"),
      await call("/api/admin/incidents/corr-export"),
      await call("/api/admin/incidents/corr-unknown"),
      await call("/api/admin/grants", json("POST", { userId: second.id, reason: "cover" })),
      await call("/api/admin/grants", json("POST", { userId: "no-such-user", reason: "cover" })),
      await call(`/api/admin/grants/${second.id}/revoke`, json("POST", { reason: "done" })),
      await call(`/api/admin/grants/${admin.id}/revoke`, json("POST", { reason: "last" })),
      await call("/api/admin/grants"),
      await call("/api/admin/audit"),
      await call("/api/admin/not-a-route"),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 404, 201, 400, 200, 409, 200, 200, 404]);

    const forbiddenStrings = [
      ...Object.values(PRIVATE),
      "admin@example.test",
      "second-private@example.test",
      "veteran@example.test",
      "sub-admin",
      "sub-second",
      "test-secret", // SESSION_SECRET in the test bindings
    ];
    // Names a field must not have, unless its value is a plain count.
    const suspectKey = /e-?mail|name|prompt|title|token|hash|secret|password|comment|body|label|key|prefix|snapshot|graph|sub$/i;
    // The one exception: a capability's label in the #132 readiness section is
    // fixed product text from the server's own list, never user content.
    const fixedLabels = new Set(evaluateCapabilities(configured).capabilities.map((c) => c.label));
    const capabilityRow = /\.sections\.capabilities\.data\.capabilities\.\d+$/;
    const walk = (value: unknown, path: string) => {
      if (typeof value === "string") {
        expect(value, path).not.toMatch(/@/);
        expect(value, path).not.toMatch(/^users\//);
        return;
      }
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (key === "label" && capabilityRow.test(path))
          expect(fixedLabels.has(child as string), `${path}.label must be a fixed capability label`).toBe(true);
        else if (suspectKey.test(key))
          expect(child === null || typeof child === "number", `${path}.${key} must be a count`).toBe(true);
        walk(child, `${path}.${key}`);
      }
    };
    for (const response of responses) {
      for (const text of forbiddenStrings)
        expect(response.text.includes(text), `${response.path} leaked ${text.slice(0, 12)}…`).toBe(false);
      walk(JSON.parse(response.text), response.path);
    }
  });
});

/* ---------------------------------------------------------------------------
 * Safeguards ported from #165 (see docs/super-admin.md, "Ported from #165")
 * ------------------------------------------------------------------------ */

describe("grant invariants enforced by the database", () => {
  const usable = (sub: string) =>
    env.DB.prepare(
      `SELECT g.id FROM admin_grants g JOIN users u ON u.id = g.user_id
        WHERE g.google_sub = ? AND g.revoked_at IS NULL AND u.google_id = g.google_sub`,
    )
      .bind(sub)
      .first<{ id: string }>();
  const insertGrant = (userId: string, sub: string, grantedBy: string | null) =>
    env.DB.prepare(
      `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
       VALUES (?, ?, ?, ?, ?, 'raw insert')`,
    )
      .bind(crypto.randomUUID(), userId, sub, grantedBy, new Date().toISOString())
      .run();
  const revokeRaw = (grantId: string, by: string | null, reason: string | null = "raw revoke") =>
    env.DB.prepare(
      "UPDATE admin_grants SET revoked_at = ?, revoked_by = ?, revoke_reason = ? WHERE id = ?",
    )
      .bind(new Date().toISOString(), by, reason, grantId)
      .run();

  it("allows one bootstrap ever, bound to the user's own subject, issued and revoked only by usable grants", async () => {
    const first = await googleSessionFor(await registerUser("first@example.test"), "sub-first");
    const second = await googleSessionFor(await registerUser("second@example.test"), "sub-second");
    const third = await googleSessionFor(await registerUser("third@example.test"), "sub-third");
    const ordinary = await registerUser("ordinary@example.test");

    // The subject must be the one the user holds now.
    await expect(insertGrant(first.id, "sub-someone-else", null)).rejects.toThrow(/subject does not match/);
    await expect(insertGrant(ordinary.id, "sub-ordinary", null)).rejects.toThrow(/subject does not match/);
    // A reason is required at the database as well as in the API.
    await expect(
      env.DB.prepare(
        "INSERT INTO admin_grants (id, user_id, google_sub, granted_at, reason) VALUES ('x', ?, 'sub-first', 'now', '   ')",
      )
        .bind(first.id)
        .run(),
    ).rejects.toThrow(/CHECK/);

    await insertGrant(first.id, "sub-first", null); // the bootstrap
    const firstGrant = (await usable("sub-first"))!.id;
    // A second unissued grant is refused, whoever it is for.
    await expect(insertGrant(second.id, "sub-second", null)).rejects.toThrow(/bootstrap is closed/);
    // An issuer without a usable grant is refused.
    await expect(insertGrant(second.id, "sub-second", ordinary.id)).rejects.toThrow(/issuer has no usable grant/);
    await insertGrant(second.id, "sub-second", first.id);
    const secondGrant = (await usable("sub-second"))!.id;

    // Revocation needs a revoker who holds a usable grant, and a reason.
    await expect(revokeRaw(secondGrant, ordinary.id)).rejects.toThrow(/revoker has no usable grant/);
    await expect(revokeRaw(secondGrant, null)).rejects.toThrow(/immutable except for one revocation|revoker has no usable grant/);
    await expect(revokeRaw(secondGrant, first.id, " ")).rejects.toThrow(/immutable except for one revocation/);
    await revokeRaw(secondGrant, first.id);

    // A revocation is final and the original columns never change.
    await expect(
      env.DB.prepare("UPDATE admin_grants SET revoked_at = NULL WHERE id = ?")
        .bind(secondGrant)
        .run(),
    ).rejects.toThrow(/immutable except for one revocation/);
    await expect(
      env.DB.prepare("UPDATE admin_grants SET reason = 'rewritten' WHERE id = ?").bind(firstGrant).run(),
    ).rejects.toThrow(/SQLITE_CONSTRAINT_TRIGGER/);
    await expect(
      env.DB.prepare("UPDATE admin_grants SET user_id = ?, revoked_at = 'now', revoked_by = ?, revoke_reason = 'r' WHERE id = ?")
        .bind(third.id, first.id, firstGrant)
        .run(),
    ).rejects.toThrow(/SQLITE_CONSTRAINT_TRIGGER/);
    expect(
      await env.DB.prepare("SELECT user_id, reason, revoked_at FROM admin_grants WHERE id = ?").bind(firstGrant).first(),
    ).toEqual({ user_id: first.id, reason: "raw insert", revoked_at: null });

    // The last usable grant cannot be revoked, not even by its holder.
    await expect(revokeRaw(firstGrant, first.id)).rejects.toThrow(/admin_last_usable_grant/);

    // History is permanent, and so are the accounts it names.
    await expect(env.DB.prepare("DELETE FROM admin_grants").run()).rejects.toThrow(/history is permanent/);
    await expect(env.DB.prepare("DELETE FROM users WHERE id = ?").bind(second.id).run()).rejects.toThrow(/FOREIGN KEY/);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE revoked_at IS NULL")).toBe(1);
  });

  it("refuses INSERT OR REPLACE, which would delete a row without firing the delete or update triggers", async () => {
    const a = await googleSessionFor(await registerUser("a@example.test"), "sub-a");
    const b = await googleSessionFor(await registerUser("b@example.test"), "sub-b");
    await insertGrant(a.id, "sub-a", null); // the bootstrap
    const bootstrap = (await usable("sub-a"))!.id;
    await insertGrant(b.id, "sub-b", a.id);
    const bGrant = (await usable("sub-b"))!.id;
    await revokeRaw(bGrant, a.id, "rotation");
    const snapshot = async () =>
      (await env.DB.prepare("SELECT * FROM admin_grants ORDER BY id").all()).results;
    const before = await snapshot();
    const replace = (id: string, userId: string, sub: string, by: string) =>
      env.DB.prepare(
        `INSERT OR REPLACE INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
         VALUES (?, ?, ?, ?, ?, 'replace')`,
      )
        .bind(id, userId, sub, by, new Date().toISOString())
        .run();

    // (a) Un-revoking b by replacing its revoked row under the same id.
    await expect(replace(bGrant, b.id, "sub-b", a.id)).rejects.toThrow(/admin grant id already exists/);
    // (b) Replacing a's active bootstrap row through the partial unique index.
    await expect(replace("new", a.id, "sub-a", a.id)).rejects.toThrow(/UNIQUE/);
    // The upsert form is refused the same way.
    await expect(
      env.DB.prepare(
        `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
         VALUES (?, ?, 'sub-b', ?, 'now', 'upsert')
         ON CONFLICT (id) DO UPDATE SET revoked_at = NULL`,
      )
        .bind(bGrant, b.id, a.id)
        .run(),
    ).rejects.toThrow(/admin grant id already exists/);
    expect(await snapshot()).toEqual(before);
    expect((await usable("sub-a"))!.id).toBe(bootstrap);
    expect(await usable("sub-b")).toBeNull();
  });

  it("follows the documented manual recovery and leaves every trigger in place", async () => {
    // The only admin's Google identity changed: their grant is no longer usable.
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    await env.DB.prepare("UPDATE users SET google_id = 'sub-admin-new' WHERE id = ?").bind(admin.id).run();
    const restored = await googleSessionFor(admin, "sub-admin-new");
    expect((await requestAs(restored, "/api/admin/overview")).status).toBe(403);

    const relaxed = ["admin_grants_bootstrap_once", "admin_grants_revoker", "admin_grants_last_usable"];
    const triggers = () =>
      count("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'admin_grants_%'");
    const before = await triggers();
    expect(before).toBe(9);
    // The statements docs/super-admin.md gives, with the trigger text read from
    // the migration exactly as the procedure says to copy it.
    await env.DB.batch([
      ...relaxed.map((name) => env.DB.prepare(`DROP TRIGGER ${name}`)),
      env.DB.prepare(
        `UPDATE admin_grants SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), revoked_by = user_id,
                revoke_reason = 'manual recovery' WHERE user_id = ? AND revoked_at IS NULL`,
      ).bind(admin.id),
      env.DB.prepare(
        `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
           SELECT lower(hex(randomblob(16))), id, google_id, NULL,
                  strftime('%Y-%m-%dT%H:%M:%fZ','now'), 'manual recovery: TICKET-1'
             FROM users WHERE id = ? AND google_id IS NOT NULL`,
      ).bind(admin.id),
      env.DB.prepare(
        `INSERT INTO admin_audit (id, at, actor_user_id, action, target, reason, outcome)
           VALUES (lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ','now'), NULL,
                   'admin.grant', ?, 'manual recovery: TICKET-1', 'success')`,
      ).bind(admin.id),
      ...relaxed.map((name) => env.DB.prepare(migrationTrigger(name))),
    ]);
    expect(await triggers()).toBe(before);
    expect((await requestAs(restored, "/api/admin/overview")).status).toBe(200);
    // And they are enforcing again.
    const other = await googleSessionFor(await registerUser("other@example.test"), "sub-other");
    await expect(
      env.DB.prepare(
        "INSERT INTO admin_grants (id, user_id, google_sub, granted_at, reason) VALUES ('again', ?, 'sub-other', 'now', 'r')",
      )
        .bind(other.id)
        .run(),
    ).rejects.toThrow(/bootstrap is closed/);
  });
});

describe("actor authority inside each mutation", () => {
  it("refuses a grant or revocation from an actor revoked after the gate let the request in", async () => {
    const a = await makeSuperAdmin(await registerUser("a@example.test"), "sub-a");
    const b = await makeSuperAdmin(await registerUser("b@example.test"), "sub-b");
    const c = await makeSuperAdmin(await registerUser("c@example.test"), "sub-c");
    const target = await googleSessionFor(await registerUser("target@example.test"), "sub-target");
    // b revokes a. a's request has already passed requireSuperAdmin, so the
    // services are called directly, exactly as the route handler would.
    expect((await requestAs(b, `/api/admin/grants/${a.id}/revoke`, json("POST", { reason: "rotation" }))).status).toBe(200);
    const stale = { ...(await adminActor(a, "sub-a")), correlationId: "in-flight" };

    await expect(grantAdmin(env, stale, target.id, "late grant")).rejects.toMatchObject({ status: 403 });
    await expect(revokeAdmin(env, stale, c.id, "late revoke")).rejects.toMatchObject({ status: 403 });
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE user_id = ?", target.id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE user_id = ? AND revoked_at IS NULL", c.id)).toBe(1);
    expect(
      (await env.DB.prepare("SELECT action, outcome FROM admin_audit WHERE correlation_id = 'in-flight' ORDER BY action").all())
        .results,
    ).toEqual([
      { action: "admin.grant", outcome: "refused" },
      { action: "admin.revoke", outcome: "refused" },
    ]);

    // Authority is decided before the target is looked at: the same stale
    // actor gets 403, audited as refused, for a target that does not exist,
    // has no Google identity, already holds a grant, or holds none to revoke.
    const unlinked = await registerUser("unlinked@example.test");
    const ordered = { ...stale, correlationId: "in-flight-ordered" };
    await expect(grantAdmin(env, ordered, "no-such-user", "late grant")).rejects.toMatchObject({ status: 403 });
    await expect(grantAdmin(env, ordered, unlinked.id, "late grant")).rejects.toMatchObject({ status: 403 });
    await expect(grantAdmin(env, ordered, c.id, "late grant")).rejects.toMatchObject({ status: 403 });
    await expect(revokeAdmin(env, ordered, target.id, "late revoke")).rejects.toMatchObject({ status: 403 });
    expect(
      (await env.DB.prepare("SELECT action, outcome FROM admin_audit WHERE correlation_id = 'in-flight-ordered' ORDER BY action").all())
        .results,
    ).toEqual([
      { action: "admin.grant", outcome: "refused" },
      { action: "admin.grant", outcome: "refused" },
      { action: "admin.grant", outcome: "refused" },
      { action: "admin.revoke", outcome: "refused" },
    ]);

    // A session subject other than the grant's is no authority either.
    const wrongSubject = await adminActor(b, "sub-not-b");
    await expect(grantAdmin(env, wrongSubject, target.id, "wrong subject")).rejects.toMatchObject({ status: 403 });
    // The same actor with the right subject succeeds.
    expect((await grantAdmin(env, await adminActor(b, "sub-b"), target.id, "on call")).userId).toBe(target.id);
  });

  it("serializes concurrent cross-revocations and leaves exactly one usable grant", async () => {
    const a = await makeSuperAdmin(await registerUser("a@example.test"), "sub-a");
    const b = await makeSuperAdmin(await registerUser("b@example.test"), "sub-b");
    const results = await Promise.all([
      requestAs(a, `/api/admin/grants/${b.id}/revoke`, json("POST", { reason: "cross" })),
      requestAs(b, `/api/admin/grants/${a.id}/revoke`, json("POST", { reason: "cross" })),
    ]);
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 403 || s === 409)).toHaveLength(1);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE revoked_at IS NULL")).toBe(1);
  });

  it("serializes concurrent self-revocations and duplicate grants", async () => {
    const a = await makeSuperAdmin(await registerUser("a@example.test"), "sub-a");
    const b = await makeSuperAdmin(await registerUser("b@example.test"), "sub-b");
    const self = await Promise.all([
      requestAs(a, `/api/admin/grants/${a.id}/revoke`, json("POST", { reason: "leaving" })),
      requestAs(b, `/api/admin/grants/${b.id}/revoke`, json("POST", { reason: "leaving" })),
    ]);
    expect(self.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE revoked_at IS NULL")).toBe(1);

    const remaining = self[0].status === 200 ? b : a;
    const target = await googleSessionFor(await registerUser("target@example.test"), "sub-target");
    const dup = await Promise.all(
      [1, 2].map(() => requestAs(remaining, "/api/admin/grants", json("POST", { userId: target.id, reason: "dup" }))),
    );
    expect(dup.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants WHERE user_id = ? AND revoked_at IS NULL", target.id)).toBe(1);
  });
});

describe("admin boundary hardening from #165", () => {
  it("refuses an admin cookie that arrives with an Authorization header", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const token = (await (await requestAs(admin, "/api/tokens", json("POST", { label: "tool", clientKind: "other" }))).json()) as {
      token: string;
    };
    for (const authorization of [`Bearer ${token.token}`, "Basic eDp5"])
      expect((await requestAs(admin, "/api/admin/overview", { headers: { Authorization: authorization } })).status).toBe(403);
    expect((await requestAs(admin, "/api/admin/overview")).status).toBe(200);
  });

  it("classifies percent-encoded admin paths exactly as it routes them", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    const ordinary = await registerUser("ordinary@example.test");
    for (const path of ["/api/%61dmin/overview", "/ap%69/admin/overview", "/api/admin/%6Fverview"]) {
      expect((await request(path)).status, `anonymous ${path}`).toBe(401);
      expect((await requestAs(ordinary, path)).status, `ordinary ${path}`).toBe(403);
      expect((await requestAs(admin, path)).status, `admin ${path}`).toBe(200);
    }
  });

  it("requires a well-formed Google subject and a boolean email_verified", async () => {
    const testEnv = await googleEnv();
    for (const sub of ["", "has space", "x".repeat(256)]) {
      const res = await googleCallback(testEnv, { sub, email: OPERATOR, email_verified: true });
      expect(res.headers.get("location"), JSON.stringify(sub)).toBe("/login?error=google_failed");
    }
    // A string "true" is not verification: no bootstrap, and no linking by address.
    const password = await registerUser(OPERATOR);
    const stringly = await googleSignIn(testEnv, {
      sub: "sub-stringly",
      email: OPERATOR,
      email_verified: "true" as unknown as boolean,
    });
    expect(stringly.id).not.toBe(password.id);
    expect(await count("SELECT COUNT(*) AS n FROM admin_grants")).toBe(0);
  });
});

describe("privileged identity redaction", () => {
  const profileFields = (user: Record<string, unknown>) => ({
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    profileImageUrl: user.profileImageUrl,
  });
  const redacted = { email: null, firstName: null, lastName: null, profileImageUrl: null };

  it("hides a privileged account's profile from account, MCP and take responses, also after revocation", async () => {
    const admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
    let passwordSession = await registerUser("delegate@example.test");
    await env.DB.prepare("UPDATE users SET first_name = 'Private', last_name = 'Person', profile_image_url = 'https://img.example.test/a.png' WHERE id = ?")
      .bind(passwordSession.id)
      .run();
    let delegate = await googleSessionFor(passwordSession, "sub-delegate");
    const ordinary = await registerUser("ordinary@example.test");

    // Before any grant the delegate's own profile is returned as usual.
    const plain = (await (await requestAs(delegate, "/api/auth/user")).json()) as Record<string, unknown>;
    expect(plain.email).toBe("delegate@example.test");

    expect((await requestAs(admin, "/api/admin/grants", json("POST", { userId: delegate.id, reason: "cover" }))).status).toBe(201);
    expect((await requestAs(admin, `/api/admin/grants/${delegate.id}/revoke`, json("POST", { reason: "done" }))).status).toBe(200);

    // Revoking ended both sessions, so the person signs in again each way.
    delegate = await sessionWith(delegate, "google", "sub-delegate");
    passwordSession = await sessionWith(passwordSession, "password", null);

    // Google session, password session and password login: all redacted.
    for (const session of [delegate, passwordSession]) {
      const account = (await (await requestAs(session, "/api/auth/user")).json()) as Record<string, unknown>;
      expect(profileFields(account)).toEqual(redacted);
      expect(account.isSuperAdmin).toBe(false);
    }
    const login = await request("/api/auth/login", json("POST", { email: "delegate@example.test", password: "test-password-123" }));
    expect(login.status).toBe(200);
    const loginText = await login.text();
    expect(loginText).not.toContain("delegate@example.test");
    expect(loginText).not.toContain("Private");

    // An MCP token's user context is redacted the same way.
    const mcp = new Hono<AppEnv>();
    mcp.use("/whoami", bearerAuth);
    mcp.get("/whoami", (c) => c.json(c.get("user")));
    const tokenOf = async (owner: TestUser) =>
      ((await (await requestAs(owner, "/api/tokens", json("POST", { label: "tool", clientKind: "other" }))).json()) as { token: string }).token;
    const whoami = async (owner: TestUser) =>
      (await (
        await mcp.fetch(new Request("https://example.com/whoami", { headers: { Authorization: `Bearer ${await tokenOf(owner)}` } }), env)
      ).json()) as Record<string, unknown>;
    expect(profileFields(await whoami(delegate))).toEqual(redacted);
    expect(profileFields(await whoami(admin))).toEqual(redacted);
    // An ordinary account keeps its profile in every context.
    expect((await whoami(ordinary)).email).toBe("ordinary@example.test");
    expect(((await (await requestAs(ordinary, "/api/auth/user")).json()) as { email: string }).email).toBe("ordinary@example.test");

    // Take author metadata uses a neutral label for a privileged account.
    for (const [owner, expected] of [
      [delegate, "Operator"],
      [ordinary, "ordinary@example.test"],
    ] as const) {
      const scene = await createScene(owner);
      const created = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", {}));
      expect(created.status).toBe(201);
      const takeId = ((await created.json()) as { id: string }).id;
      const listed = (await (await requestAs(owner, `/api/scenes/${scene.id}/takes`)).json()) as
        | { author: string }[]
        | { takes: { author: string }[] };
      const items = Array.isArray(listed) ? listed : listed.takes;
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) expect(item.author).toBe(expected);
      const one = await requestAs(owner, `/api/takes/${takeId}`);
      expect(((await one.json()) as { author: string }).author).toBe(expected);
    }
  });
});
