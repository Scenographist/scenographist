import { describe, it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import { resetDatabase, registerUser, request, requestAs, json } from "./helpers";

beforeEach(resetDatabase);

/**
 * One test per critical finding from the build audit, named after the finding
 * so a future regression is obvious from the failure output alone.
 *
 * These overlap other suites deliberately: the point is that each original
 * defect has a test that fails loudly if it ever comes back.
 */

describe("CRITICAL 1: every API endpoint was unauthenticated", () => {
  it("refuses to list projects without a session", async () => {
    // The Express build returned every project in the system here, to anyone.
    const res = await request("/api/projects");
    expect(res.status).toBe(401);
  });

  it("refuses to spend AI budget without a session", async () => {
    const res = await request("/api/generate", json("POST", { prompt: "a set", mode: "Image" }));
    expect(res.status).toBe(401);
  });

  it("scopes every listing to the caller", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");

    await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "Alice's", category: "set-design", chatType: "concept" }),
    );
    await requestAs(alice, "/api/tasks", json("POST", { title: "Alice's task" }));

    expect(await (await requestAs(bob, "/api/projects")).json()).toEqual([]);
    expect(await (await requestAs(bob, "/api/tasks")).json()).toEqual([]);
  });

  it("stores an ownership column, without which scoping is impossible", async () => {
    // The root cause was schema-level: Project/Task had no owner field, so no
    // middleware could have scoped them.
    const alice = await registerUser("alice@example.com");
    await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "P", category: "set-design", chatType: "concept" }),
    );

    const row = await env.DB.prepare("SELECT user_id FROM projects LIMIT 1").first<{
      user_id: string;
    }>();
    expect(row?.user_id).toBe(alice.id);
  });
});

describe("CRITICAL 2: anyone could open anyone's Stripe billing portal", () => {
  it("never honours a customerId from the request body", async () => {
    const alice = await registerUser("alice@example.com");

    // Give Alice a real billing account so the only thing under test is which
    // customer id the handler chooses.
    await env.DB.prepare("UPDATE users SET stripe_customer_id = 'cus_alice' WHERE id = ?")
      .bind(alice.id)
      .run();

    const res = await requestAs(
      alice,
      "/api/stripe/portal",
      json("POST", { customerId: "cus_victim" }),
    );

    // The Stripe key in tests is fake, so the upstream call fails — but the
    // failure must never be about cus_victim.
    expect(await res.text()).not.toContain("cus_victim");
  });

  it("refuses the portal to an anonymous caller", async () => {
    const res = await request("/api/stripe/portal", json("POST", { customerId: "cus_victim" }));
    expect(res.status).toBe(401);
  });
});

describe("CRITICAL 3: subscription tiers were never enforced", () => {
  it("refuses a production project without a production subscription", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "P", category: "film-scenography", chatType: "production" }),
    );
    expect(res.status).toBe(403);
  });

  it("does not let a client self-promote its tier at registration", async () => {
    const res = await request(
      "/api/auth/register",
      json("POST", {
        email: "sneaky@example.com",
        password: "password-123456",
        subscriptionTier: "production",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("does not let a client self-promote by patching a project", async () => {
    const alice = await registerUser("alice@example.com");
    const created = (await (
      await requestAs(
        alice,
        "/api/projects",
        json("POST", { title: "P", category: "set-design", chatType: "concept" }),
      )
    ).json()) as { id: string };

    const res = await requestAs(
      alice,
      `/api/projects/${created.id}`,
      json("PATCH", { chatType: "production" }),
    );
    expect(res.status).toBe(400);
  });
});

describe("CRITICAL 4: the create-project flow posted to a nonexistent endpoint", () => {
  it("returns a JSON 404 for the endpoint the client used to call", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/projects/proj-1/messages",
      json("POST", { content: "hello" }),
    );

    expect(res.status).toBe(404);
    // Critically, not the SPA shell with a 200 — that is what let the broken
    // call go unnoticed.
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("supports the real project -> chat -> message sequence the client now uses", async () => {
    const alice = await registerUser("alice@example.com");

    const project = (await (
      await requestAs(
        alice,
        "/api/projects",
        json("POST", { title: "Hamlet", category: "stage-design", chatType: "concept" }),
      )
    ).json()) as { id: string };

    const chat = (await (
      await requestAs(alice, `/api/projects/${project.id}/chats`, json("POST", { title: "Hamlet" }))
    ).json()) as { id: string };

    expect(chat.id).toBeTruthy();

    // The message endpoint exists and is reachable for this chat. It calls
    // Workers AI, which is unavailable in local tests, so assert only that the
    // route resolves rather than 404s.
    const res = await requestAs(
      alice,
      `/api/chats/${chat.id}/messages`,
      json("POST", { content: "A minimal stage with vertical monoliths" }),
    );
    expect(res.status).not.toBe(404);
  });
});

describe("HIGH: auth endpoints had no rate limiting", () => {
  it("throttles a login burst", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      const res = await request("/api/auth/login", {
        ...json("POST", { email: "nobody@example.com", password: "guess" }),
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.200" },
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});

describe("HIGH: unvalidated PATCH bodies were merged into stored records", () => {
  it("rejects an injected id on a project update", async () => {
    const alice = await registerUser("alice@example.com");
    const project = (await (
      await requestAs(
        alice,
        "/api/projects",
        json("POST", { title: "P", category: "set-design", chatType: "concept" }),
      )
    ).json()) as { id: string };

    const res = await requestAs(
      alice,
      `/api/projects/${project.id}`,
      json("PATCH", { id: "proj-hijacked", title: "X" }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects reassigning a task to another project via PATCH", async () => {
    const alice = await registerUser("alice@example.com");
    const bob = await registerUser("bob@example.com");

    const bobsProject = (await (
      await requestAs(
        bob,
        "/api/projects",
        json("POST", { title: "Bob's", category: "set-design", chatType: "concept" }),
      )
    ).json()) as { id: string };

    const task = (await (
      await requestAs(alice, "/api/tasks", json("POST", { title: "T" }))
    ).json()) as { id: string };

    const res = await requestAs(
      alice,
      `/api/tasks/${task.id}`,
      json("PATCH", { projectId: bobsProject.id }),
    );
    expect(res.status).toBe(400);
  });
});
