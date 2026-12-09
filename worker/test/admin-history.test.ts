/**
 * Grant history is permanent in storage (#126): the triggers in
 * migrations/0017_admin_grant_history.sql. Synthetic users only.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, makeSuperAdmin, registerUser, requestAs, resetDatabase } from "./helpers";

beforeEach(resetDatabase);

const attempt = async (sql: string, ...binds: unknown[]) => {
  try {
    await env.DB.prepare(sql).bind(...binds).run();
    return "allowed";
  } catch (error) {
    return (error as Error).message;
  }
};
const grantOf = (userId: string) =>
  env.DB.prepare("SELECT * FROM admin_grants WHERE user_id = ?").bind(userId).first<Record<string, unknown>>();

describe("admin grant history in storage", () => {
  it("refuses deleting a grant, so bootstrap cannot be reopened", async () => {
    const a = await makeSuperAdmin(await registerUser("a@example.test"), "sub-a");
    expect(await attempt("DELETE FROM admin_grants WHERE user_id = ?", a.id)).toMatch(/keeps its history/);
    expect(await grantOf(a.id)).toBeTruthy();
  });

  it("allows one revocation with actor and reason, and nothing else", async () => {
    const a = await makeSuperAdmin(await registerUser("a@example.test"), "sub-a");
    const b = await makeSuperAdmin(await registerUser("b@example.test"), "sub-b");
    const before = await grantOf(b.id);
    for (const sql of [
      "UPDATE admin_grants SET google_sub = 'sub-other' WHERE user_id = ?",
      "UPDATE admin_grants SET reason = 'rewritten' WHERE user_id = ?",
      "UPDATE admin_grants SET granted_by = NULL WHERE user_id = ?",
      "UPDATE admin_grants SET revoked_at = '2026-12-09T00:00:00Z' WHERE user_id = ?",
      "UPDATE admin_grants SET revoked_at = '2026-12-09T00:00:00Z', revoked_by = 'x', revoke_reason = '  ' WHERE user_id = ?",
    ])
      expect(await attempt(sql, b.id), sql).toMatch(/immutable/);
    expect(await grantOf(b.id)).toEqual(before);

    // The real route still revokes, and the revoked row is then frozen.
    const res = await requestAs(a, `/api/admin/grants/${b.id}/revoke`, json("POST", { reason: "rotation" }));
    expect(res.status).toBe(200);
    expect(await grantOf(b.id)).toMatchObject({ revoked_by: a.id, revoke_reason: "rotation" });
    expect(
      await attempt("UPDATE admin_grants SET revoked_at = NULL, revoked_by = NULL, revoke_reason = NULL WHERE user_id = ?", b.id),
    ).toMatch(/immutable/);
  });

  it("admits only one issuer-less (bootstrap) grant", async () => {
    const a = await registerUser("a@example.test");
    const b = await registerUser("b@example.test");
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET google_id = 'sub-a' WHERE id = ?").bind(a.id),
      env.DB.prepare("UPDATE users SET google_id = 'sub-b' WHERE id = ?").bind(b.id),
    ]);
    const insert = "INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason) VALUES (?, ?, ?, NULL, '2026-12-09T00:00:00Z', 'bootstrap')";
    expect(await attempt(insert, "g1", a.id, "sub-a")).toBe("allowed");
    expect(await attempt(insert, "g2", b.id, "sub-b")).toMatch(/bootstrap already used/);
  });

  it("binds a grant to the Google subject the account holds", async () => {
    const a = await makeSuperAdmin(await registerUser("a@example.test"), "sub-a");
    const b = await registerUser("b@example.test");
    const insert = `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason)
      VALUES ('g', ?, ?, ?, '2026-12-09T00:00:00Z', 'probe')`;
    expect(await attempt(insert, b.id, "sub-b", a.id)).toMatch(/subject does not match/);
    await env.DB.prepare("UPDATE users SET google_id = 'sub-b' WHERE id = ?").bind(b.id).run();
    expect(await attempt(insert, b.id, "sub-other", a.id)).toMatch(/subject does not match/);
    expect(await attempt(insert, b.id, "sub-b", a.id)).toBe("allowed");
  });
});
