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

  it("rejects a valid signature with a timestamp in the future", async () => {
    const payload = JSON.stringify({ id: "evt_1", type: "customer.subscription.updated" });
    const early = Math.floor(Date.now() / 1000) + 3600;
    expect((await webhook(payload, await stripeSignature(payload, early))).status).toBe(400);
  });

  it("upgrades a user's tier from a signed subscription event", async () => {
    const alice = await registerUser("alice@example.com");

    const payload = JSON.stringify({
      livemode: false,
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
      livemode: false,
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
      livemode: false,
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
      livemode: false,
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
      livemode: false,
      id: "evt_5",
      type: "invoice.payment_succeeded",
      data: { object: {} },
    });
    expect((await webhook(payload, await stripeSignature(payload))).status).toBe(200);
  });
});

describe("webhook replay and ordering (#132)", () => {
  const tierOf = async (id: string) =>
    (await env.DB.prepare("SELECT subscription_tier AS tier, subscription_status AS status FROM users WHERE id = ?")
      .bind(id)
      .first<{ tier: string; status: string }>())!;
  const subscriptionEvent = (id: string, created: number, userId: string, lookupKey: string, status = "active") =>
    JSON.stringify({
      livemode: false,
      id,
      type: "customer.subscription.updated",
      created,
      data: { object: { customer: "cus_synthetic", status, metadata: { userId }, items: { data: [{ price: { lookup_key: lookupKey } }] } } },
    });

  it("changes the stored plan once; a replayed event changes nothing", async () => {
    const alice = await registerUser("alice@example.com");
    const studio = subscriptionEvent("evt_studio", 1_800_000_100, alice.id, "studio");
    expect((await webhook(studio, await stripeSignature(studio))).status).toBe(200);
    expect(await tierOf(alice.id)).toEqual({ tier: "studio", status: "active" });

    // A newer change, then the first event replayed with a fresh valid signature.
    const production = subscriptionEvent("evt_production", 1_800_000_200, alice.id, "production");
    expect((await webhook(production, await stripeSignature(production))).status).toBe(200);
    const replay = await webhook(studio, await stripeSignature(studio));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, duplicate: true });
    expect(await tierOf(alice.id)).toEqual({ tier: "production", status: "active" });
    const ledger = await env.DB.prepare("SELECT id FROM stripe_events ORDER BY id").all<{ id: string }>();
    expect(ledger.results.map((r) => r.id)).toEqual(["evt_production", "evt_studio"]);
  });

  it("a signed test-mode update reaches the customer's next account read; its replay leaves that read identical", async () => {
    const alice = await registerUser("alice@example.com");
    const read = async () => (await (await requestAs(alice, "/api/auth/user")).json()) as Record<string, unknown>;
    expect(await read()).toMatchObject({ subscriptionTier: "concept", subscriptionStatus: null, stripeCustomerId: null });

    const update = JSON.stringify({
      id: "evt_test_readback",
      object: "event",
      livemode: false,
      type: "customer.subscription.updated",
      created: 1_800_000_400,
      data: { object: { object: "subscription", livemode: false, customer: "cus_test_synthetic", status: "active", metadata: { userId: alice.id }, items: { data: [{ price: { lookup_key: "studio" } }] } } },
    });
    const first = await webhook(update, await stripeSignature(update));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true });
    const after = await read();
    expect(after).toMatchObject({ subscriptionTier: "studio", subscriptionStatus: "active", stripeCustomerId: "cus_test_synthetic" });

    // Same event id, freshly signed: acknowledged as a duplicate, the customer read is byte-for-byte unchanged.
    const replay = await webhook(update, await stripeSignature(update, Math.floor(Date.now() / 1000) + 1));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, duplicate: true });
    expect(await read()).toEqual(after);
    const receipts = await env.DB.prepare("SELECT COUNT(*) AS n FROM stripe_events WHERE id = ?").bind("evt_test_readback").first<{ n: number }>();
    expect(receipts?.n).toBe(1);
  });

  it("ignores an older event that arrives after a newer one", async () => {
    const alice = await registerUser("alice@example.com");
    const cancelled = JSON.stringify({
      livemode: false,
      id: "evt_deleted",
      type: "customer.subscription.deleted",
      created: 1_800_000_300,
      data: { object: { customer: "cus_synthetic", metadata: { userId: alice.id } } },
    });
    expect((await webhook(cancelled, await stripeSignature(cancelled))).status).toBe(200);
    expect(await tierOf(alice.id)).toEqual({ tier: "concept", status: "canceled" });
    // Created earlier, delivered later, different id: must not reinstate the plan.
    const late = subscriptionEvent("evt_late", 1_800_000_250, alice.id, "production");
    expect((await webhook(late, await stripeSignature(late))).status).toBe(200);
    expect(await tierOf(alice.id)).toEqual({ tier: "concept", status: "canceled" });
  });

  it("accepts any matching v1 signature while a secret is rolled, and refuses an event with no id", async () => {
    const alice = await registerUser("alice@example.com");
    const event = subscriptionEvent("evt_roll", 1_800_000_400, alice.id, "studio");
    const valid = await stripeSignature(event);
    const [t, v1] = valid.split(",");
    expect((await webhook(event, `${t},v1=${"0".repeat(64)},${v1}`)).status).toBe(200);
    expect((await tierOf(alice.id)).tier).toBe("studio");
    const noId = JSON.stringify({ livemode: false, type: "customer.subscription.updated", data: { object: {} } });
    expect((await webhook(noId, await stripeSignature(noId))).status).toBe(400);
  });
});
