import { describe, it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import { resetDatabase, registerUser, request, requestAs, json } from "./helpers";

beforeEach(resetDatabase);

describe("registration and login", () => {
  it("registers a user and returns a session cookie", async () => {
    const res = await request("/api/auth/register", json("POST", {
      email: "alice@example.com",
      password: "correct-horse-battery",
    }));

    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toMatch(/scenographist_session=/);

    const body = (await res.json()) as { email: string; subscriptionTier: string };
    expect(body.email).toBe("alice@example.com");
    // A brand new account is on the free tier regardless of what it asked for.
    expect(body.subscriptionTier).toBe("concept");
  });

  it("never returns the password hash", async () => {
    const res = await request("/api/auth/register", json("POST", {
      email: "alice@example.com",
      password: "correct-horse-battery",
    }));
    const body = (await res.json()) as Record<string, unknown>;

    expect(body).not.toHaveProperty("passwordHash");
    expect(body).not.toHaveProperty("password_hash");
    expect(JSON.stringify(body)).not.toContain("$2b$");
  });

  it("rejects a duplicate email", async () => {
    await registerUser("alice@example.com");
    const res = await request("/api/auth/register", json("POST", {
      email: "alice@example.com",
      password: "another-password",
    }));
    expect(res.status).toBe(409);
  });

  it("rejects a short password", async () => {
    const res = await request("/api/auth/register", json("POST", {
      email: "alice@example.com",
      password: "short",
    }));
    expect(res.status).toBe(400);
  });

  it("rejects unknown fields rather than silently storing them", async () => {
    const res = await request("/api/auth/register", json("POST", {
      email: "alice@example.com",
      password: "correct-horse-battery",
      subscriptionTier: "production", // an attempt to self-promote at signup
    }));
    expect(res.status).toBe(400);
  });

  it("logs in with correct credentials", async () => {
    await registerUser("alice@example.com", "correct-horse-battery");
    const res = await request("/api/auth/login", json("POST", {
      email: "alice@example.com",
      password: "correct-horse-battery",
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/scenographist_session=/);
  });

  it("rejects a wrong password", async () => {
    await registerUser("alice@example.com", "correct-horse-battery");
    const res = await request("/api/auth/login", json("POST", {
      email: "alice@example.com",
      password: "wrong-password",
    }));
    expect(res.status).toBe(401);
  });

  it("gives the same error for an unknown email as for a wrong password", async () => {
    await registerUser("alice@example.com", "correct-horse-battery");

    const wrongPassword = await request("/api/auth/login", json("POST", {
      email: "alice@example.com",
      password: "wrong-password",
    }));
    const unknownEmail = await request("/api/auth/login", json("POST", {
      email: "nobody@example.com",
      password: "wrong-password",
    }));

    expect(unknownEmail.status).toBe(wrongPassword.status);
    // Each response carries its own correlation id (#127); everything else
    // in the two bodies must be identical.
    const strip = ({ correlationId, ...rest }: Record<string, unknown>) => {
      expect(correlationId).toEqual(expect.any(String));
      return rest;
    };
    expect(strip(await unknownEmail.json())).toEqual(strip(await wrongPassword.json()));
  });

  it("is case-insensitive on email", async () => {
    await registerUser("alice@example.com", "correct-horse-battery");
    const res = await request("/api/auth/login", json("POST", {
      email: "ALICE@example.com",
      password: "correct-horse-battery",
    }));
    expect(res.status).toBe(200);
  });
});

describe("sessions", () => {
  it("returns the current user when authenticated", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(alice, "/api/auth/user");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { email: string }).email).toBe("alice@example.com");
  });

  it("says when the account was created, so Studio can keep an older account's Advanced default", async () => {
    const alice = await registerUser("alice@example.com");
    const body = (await (await requestAs(alice, "/api/auth/user")).json()) as { createdAt?: string };
    expect(Number.isFinite(Date.parse(body.createdAt!))).toBe(true);
    const row = await env.DB.prepare("SELECT created_at FROM users WHERE email = ?").bind("alice@example.com").first<{ created_at: string }>();
    expect(body.createdAt).toBe(row!.created_at);
  });

  it("returns 401 with no cookie", async () => {
    const res = await request("/api/auth/user");
    expect(res.status).toBe(401);
  });

  it("rejects a forged session cookie", async () => {
    await registerUser("alice@example.com");
    const res = await request("/api/auth/user", {
      headers: { Cookie: "scenographist_session=not-a-real-token" },
    });
    expect(res.status).toBe(401);
  });

  it("invalidates the session on logout", async () => {
    const alice = await registerUser("alice@example.com");
    expect((await requestAs(alice, "/api/auth/user")).status).toBe(200);

    const logout = await requestAs(alice, "/api/logout", { method: "POST" });
    expect(logout.status).toBe(200);

    // The same cookie must not work afterwards.
    expect((await requestAs(alice, "/api/auth/user")).status).toBe(401);
  });

  it("stores only a hash of the session token, never the token itself", async () => {
    const alice = await registerUser("alice@example.com");
    const token = alice.cookie.split("=")[1];

    const row = await env.DB.prepare("SELECT id FROM sessions").first<{ id: string }>();

    expect(row).not.toBeNull();
    expect(row!.id).not.toBe(token);
    expect(row!.id).toMatch(/^[0-9a-f]{64}$/); // sha-256 hex
  });
});

describe("session expiry", () => {
  it("refuses an expired session, deletes it, and leaves other sessions alone", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");
    const now = Math.floor(Date.now() / 1000);
    const expire = (at: number) => env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?").bind(at, alice.id).run();
    const sessions = () => env.DB.prepare("SELECT user_id FROM sessions ORDER BY user_id").all<{ user_id: string }>();

    await expire(now + 60);
    expect((await requestAs(alice, "/api/projects")).status).toBe(200);
    await expire(now);
    expect((await requestAs(alice, "/api/projects")).status).toBe(401);
    expect((await sessions()).results).toEqual([{ user_id: bob.id }]);
    expect((await requestAs(bob, "/api/projects")).status).toBe(200);
  });
});
