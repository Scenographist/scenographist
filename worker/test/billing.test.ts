import { describe, it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import { resetDatabase, registerUser, request, requestAs, json, setTier } from "./helpers";

beforeEach(resetDatabase);

const WEBHOOK_SECRET = "whsec_test_secret";

/** Sign a payload the way Stripe does, so the verifier is exercised for real. */
async function stripeSignature(payload: string, timestamp = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  );
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

function webhook(payload: string, signature: string) {
  return request("/api/stripe/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": signature },
    body: payload,
  });
}

describe("subscription tier enforcement", () => {
  it("refuses a production project on the free tier", async () => {
    const alice = await registerUser("alice@example.com");

    const res = await requestAs(
      alice,
      "/api/projects",
      json("POST", {
        title: "Big budget film set",
        category: "film-scenography",
        chatType: "production",
      }),
    );

    expect(res.status).toBe(403);
  });

  it("refuses a studio project on the free tier", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "S", category: "set-design", chatType: "studio" }),
    );
    expect(res.status).toBe(403);
  });

  it("allows a concept project on the free tier", async () => {
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "C", category: "set-design", chatType: "concept" }),
    );
    expect(res.status).toBe(201);
  });

  it("allows a production project once the tier is actually held", async () => {
    const alice = await registerUser("alice@example.com");
    await setTier(alice.id, "production");

    const res = await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "P", category: "film-scenography", chatType: "production" }),
    );
    expect(res.status).toBe(201);
  });

  it("lets a higher tier create a lower-tier project", async () => {
    const alice = await registerUser("alice@example.com");
    await setTier(alice.id, "production");

    const res = await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "C", category: "set-design", chatType: "concept" }),
    );
    expect(res.status).toBe(201);
  });
});

describe("billing portal", () => {
  it("refuses an anonymous caller", async () => {
    const res = await request("/api/stripe/portal", json("POST", { customerId: "cus_victim" }));
    expect(res.status).toBe(401);
  });

  it("ignores a customerId supplied in the body", async () => {
    // The Express version passed this straight to Stripe, so anyone holding a
    // cus_… id could open that customer's portal. The user here has no billing
    // account, so the only correct outcome is a refusal — never a session for
    // the id they asked for.
    const alice = await registerUser("alice@example.com");
    const res = await requestAs(
      alice,
      "/api/stripe/portal",
      json("POST", { customerId: "cus_someone_elses_account" }),
    );

    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain("cus_someone_elses_account");
  });
});

describe("checkout", () => {
  for (const status of ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]) {
    it(`refuses a second subscription while one is ${status}`, async () => {
      const alice = await registerUser("alice@example.com");
      await env.DB.prepare("UPDATE users SET subscription_status = ?, stripe_customer_id = ? WHERE email = ?")
        .bind(status, "cus_alice", "alice@example.com")
        .run();
      const res = await requestAs(alice, "/api/stripe/checkout", json("POST", { priceId: "price_studio" }));
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("already have a subscription");
    });
  }

  it("reports the recorded subscription status to the signed-in user", async () => {
    const alice = await registerUser("alice@example.com");
    const before = (await (await requestAs(alice, "/api/auth/user")).json()) as { subscriptionStatus: unknown };
    expect(before.subscriptionStatus).toBeNull();
    await env.DB.prepare("UPDATE users SET subscription_status = 'past_due' WHERE email = ?").bind("alice@example.com").run();
    const after = (await (await requestAs(alice, "/api/auth/user")).json()) as { subscriptionStatus: unknown };
    expect(after.subscriptionStatus).toBe("past_due");
  });
});

describe("stripe webhook", () => {
  it("rejects a request with no signature", async () => {
    const res = await request("/api/stripe/webhook", json("POST", { type: "test" }));
    expect(res.status).toBe(400);
  });

  it("rejects a forged signature", async () => {
    const payload = JSON.stringify({ id: "evt_1", type: "customer.subscription.updated" });
    const res = await webhook(payload, `t=${Math.floor(Date.now() / 1000)},v1=deadbeef`);
    expect(res.status).toBe(400);
  });

  it("rejects a valid signature with a stale timestamp", async () => {
    const payload = JSON.stringify({ id: "evt_1", type: "customer.subscription.updated" });
    const stale = Math.floor(Date.now() / 1000) - 3600;
    const res = await webhook(payload, await stripeSignature(payload, stale));
    expect(res.status).toBe(400);
  });

  it("upgrades a user's tier from a signed subscription event", async () => {
    const alice = await registerUser("alice@example.com");

    const payload = JSON.stringify({
      id: "evt_1",
      type: "customer.subscription.updated",
      data: {
        object: {
          customer: "cus_alice",
          status: "active",
          metadata: { userId: alice.id },
          items: { data: [{ price: { lookup_key: "production" } }] },
        },
      },
    });

    const res = await webhook(payload, await stripeSignature(payload));
    expect(res.status).toBe(200);

    const row = await env.DB.prepare(
      "SELECT subscription_tier, stripe_customer_id FROM users WHERE id = ?",
    )
      .bind(alice.id)
      .first<{ subscription_tier: string; stripe_customer_id: string }>();

    expect(row?.subscription_tier).toBe("production");
    expect(row?.stripe_customer_id).toBe("cus_alice");

    // And the upgrade is real: the tier gate now lets the project through.
    const project = await requestAs(
      alice,
      "/api/projects",
      json("POST", { title: "P", category: "film-scenography", chatType: "production" }),
    );
    expect(project.status).toBe(201);
  });

  it("does not grant a tier for a past_due subscription", async () => {
    const alice = await registerUser("alice@example.com");

    const payload = JSON.stringify({
      id: "evt_2",
      type: "customer.subscription.updated",
      data: {
        object: {
          customer: "cus_alice",
          status: "past_due",
          metadata: { userId: alice.id },
          items: { data: [{ price: { lookup_key: "production" } }] },
        },
      },
    });

    expect((await webhook(payload, await stripeSignature(payload))).status).toBe(200);

    const row = await env.DB.prepare("SELECT subscription_tier FROM users WHERE id = ?")
      .bind(alice.id)
      .first<{ subscription_tier: string }>();
    expect(row?.subscription_tier).toBe("concept");
  });

  it("downgrades on cancellation", async () => {
    const alice = await registerUser("alice@example.com");
    await setTier(alice.id, "production");
    await env.DB.prepare("UPDATE users SET stripe_customer_id = 'cus_alice' WHERE id = ?")
      .bind(alice.id)
      .run();

    const payload = JSON.stringify({
      id: "evt_3",
      type: "customer.subscription.deleted",
      data: { object: { customer: "cus_alice", metadata: { userId: alice.id } } },
    });

    expect((await webhook(payload, await stripeSignature(payload))).status).toBe(200);

    const row = await env.DB.prepare("SELECT subscription_tier FROM users WHERE id = ?")
      .bind(alice.id)
      .first<{ subscription_tier: string }>();
    expect(row?.subscription_tier).toBe("concept");
  });

  it("falls back to the free tier for an unrecognised price", async () => {
    const alice = await registerUser("alice@example.com");

    const payload = JSON.stringify({
      id: "evt_4",
      type: "customer.subscription.updated",
      data: {
        object: {
          customer: "cus_alice",
          status: "active",
          metadata: { userId: alice.id },
          items: { data: [{ price: { lookup_key: "some_unknown_price" } }] },
        },
      },
    });

    expect((await webhook(payload, await stripeSignature(payload))).status).toBe(200);

    const row = await env.DB.prepare("SELECT subscription_tier FROM users WHERE id = ?")
      .bind(alice.id)
      .first<{ subscription_tier: string }>();
    expect(row?.subscription_tier).toBe("concept");
  });

  it("acknowledges an unhandled event type without erroring", async () => {
    const payload = JSON.stringify({
      id: "evt_5",
      type: "invoice.payment_succeeded",
      data: { object: {} },
    });
    expect((await webhook(payload, await stripeSignature(payload))).status).toBe(200);
  });
});
