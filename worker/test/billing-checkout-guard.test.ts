import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import app from "../index";
import { fundWallet, json, registerUser, requestAs, resetDatabase, TEST_ORIGIN } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const prices = ["studio", "production"].map(tier => ({
  id: `price_${tier}_fixture`, active: true, unit_amount: 1234, currency: "usd", lookup_key: tier,
  recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
  product: { id: `prod_${tier}_fixture`, name: "Synthetic plan", active: true, metadata: { tier } },
}));

it("refuses checkout before any Stripe request when payment confirmation is unconfigured", async () => {
  const provider = vi.fn();
  vi.stubGlobal("fetch", provider);
  await resetDatabase();
  const user = await registerUser("no-webhook@example.test");
  const payload = json("POST", { priceId: "price_studio_fixture" });
  const headers = new Headers(payload.headers);
  headers.set("Cookie", user.cookie);
  const response = await app.fetch(new Request(`${TEST_ORIGIN}/api/stripe/checkout`, {
    ...payload, headers,
  }), { ...env, STRIPE_WEBHOOK_SECRET: undefined });
  expect(response.status).toBe(503);
  expect(provider).not.toHaveBeenCalled();
});

it("uses one provider intent for concurrent checkout and retry after the provider reply is lost", async () => {
  await resetDatabase();
  const user = await registerUser("checkout-serial@example.test");
  const keys: string[] = [];
  const bodies: string[] = [];
  const sessions = new Map<string, { id: string; url: string }>();
  let dropFirstReply = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://api.stripe.com/v1/prices")) return Response.json({ data: prices });
    if (url !== "https://api.stripe.com/v1/checkout/sessions") throw new Error("Unexpected synthetic Stripe request");
    const key = new Headers(init?.headers).get("Idempotency-Key");
    if (!key) throw new Error("No idempotency boundary");
    keys.push(key);
    bodies.push(String(init?.body));
    if (!sessions.has(key)) sessions.set(key, { id: "cs_test_synthetic_one", url: "https://checkout.stripe.com/c/pay/synthetic" });
    if (dropFirstReply) {
      dropFirstReply = false;
      throw new Error("Synthetic lost acknowledgement");
    }
    return Response.json(sessions.get(key));
  }));
  const start = (priceId: string) => requestAs(user, "/api/stripe/checkout", json("POST", { priceId }));
  expect((await start("price_other")).status).toBe(400);
  expect(keys).toHaveLength(0);
  expect((await start("price_studio_fixture")).status).toBeGreaterThanOrEqual(500);
  expect((await start("price_production_fixture")).status).toBe(409);
  const rotated = json("POST", { priceId: "price_studio_fixture" });
  const headers = new Headers(rotated.headers);
  headers.set("Cookie", user.cookie);
  const afterRotation = await app.fetch(new Request(`${TEST_ORIGIN}/api/stripe/checkout`, {
    ...rotated, headers,
  }), { ...env, STRIPE_SECRET_KEY: "sk_test_rotated_synthetic" });
  expect(afterRotation.status).toBe(503);
  expect(keys).toHaveLength(1);
  const second = await Promise.all([start("price_studio_fixture"), start("price_studio_fixture")]);
  for (const response of second) {
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/synthetic" });
  }
  expect(new Set(keys).size).toBe(1);
  expect(new Set(bodies).size).toBe(1);
  // Back from Stripe the person sees the top of the Studio home, as after signing in.
  const sent = new URLSearchParams(bodies[0]);
  expect([sent.get("success_url"), sent.get("cancel_url")]).toEqual(["success", "cancelled"].map((result) => `${TEST_ORIGIN}/dashboard?checkout=${result}`));
  expect(sessions.size).toBe(1);
  await start("price_studio_fixture");
  expect(sessions.size).toBe(1);
});

it("lists each product once with its prices, to anyone, and sends the key only to Stripe", async () => {
  const [studio, production] = prices;
  const yearly = { ...studio, id: "price_studio_yearly", recurring: { ...studio.recurring, interval: "year" } };
  const asked = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ data: [studio, production, yearly, { ...studio, id: "price_unexpanded", product: "prod_studio_fixture" }] }));
  vi.stubGlobal("fetch", asked);
  const get = (path: string) => app.fetch(new Request(`http://localhost${path}`), env);
  const listed = await get("/api/stripe/products");
  expect(listed.status).toBe(200);
  const body = await listed.text();
  const { data } = JSON.parse(body) as { data: { id: string; metadata: object; prices: { id: string; unit_amount: number }[] }[] };
  expect(data.map((p) => [p.id, p.prices.map((x) => x.id)])).toEqual([
    ["prod_studio_fixture", ["price_studio_fixture", "price_studio_yearly"]],
    ["prod_production_fixture", ["price_production_fixture"]],
  ]);
  expect(data[0]).toMatchObject({ metadata: { tier: "studio" }, prices: [{ unit_amount: 1234 }, { unit_amount: 1234 }] });
  const raw = await get("/api/stripe/prices");
  expect(raw.status).toBe(200);
  expect(body + (await raw.text())).not.toContain(env.STRIPE_SECRET_KEY);
  expect(asked.mock.calls.every(([url]) => new URL(url).host === "api.stripe.com")).toBe(true);
});

it("starts checkout only for an active monthly price of a paid plan", async () => {
  await resetDatabase();
  const user = await registerUser("checkout-price@example.test");
  const [plan] = prices, monthly = plan.recurring;
  const priced = (id: string, change: object, product: object = {}) => ({ ...plan, id, ...change, product: { ...plan.product, ...product } });
  const listed = [
    priced("price_yearly", { recurring: { ...monthly, interval: "year" } }),
    priced("price_quarterly", { recurring: { ...monthly, interval_count: 3 } }),
    priced("price_metered", { recurring: { ...monthly, usage_type: "metered" } }),
    priced("price_one_time", { recurring: null }),
    priced("price_archived", { active: false }),
    priced("price_zero", { unit_amount: 0 }),
    priced("price_wrong_key", { lookup_key: "production" }),
    priced("price_free_plan", { lookup_key: "concept" }, { metadata: { tier: "concept" } }),
    priced("price_no_plan", {}, { metadata: {} }),
    priced("price_retired_product", {}, { active: false }),
  ];
  const sessions = vi.fn(() => Response.json({ id: "cs_test_synthetic", url: "https://checkout.stripe.com/c/pay/synthetic" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.startsWith("https://api.stripe.com/v1/prices") ? Response.json({ data: [...listed, plan] }) : sessions())));
  const start = async (priceId: string) => (await requestAs(user, "/api/stripe/checkout", json("POST", { priceId }))).status;
  for (const { id } of listed) expect([id, await start(id)]).toEqual([id, 400]);
  expect(sessions).not.toHaveBeenCalled();
  expect(await start(plan.id)).toBe(200);
  expect(sessions).toHaveBeenCalledTimes(1);
});

it("takes the same one price as the pages, in any order, and none when two claim the plan", async () => {
  await resetDatabase();
  const [plan] = prices;
  const legacy = { ...plan, id: "price_legacy", lookup_key: "legacy", product: { ...plan.product, id: "prod_legacy" } };
  const second = { ...plan, id: "price_second", unit_amount: 1, product: { ...plan.product, id: "prod_second" } };
  let listed: object[] = [];
  const sessions = vi.fn(() => Response.json({ id: "cs_test_synthetic", url: "https://checkout.stripe.com/c/pay/synthetic" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.startsWith("https://api.stripe.com/v1/prices") ? Response.json({ data: listed }) : sessions())));
  const user = await registerUser("checkout-one-offer@example.test");
  const start = async (priceId: string) => (await requestAs(user, "/api/stripe/checkout", json("POST", { priceId }))).status;
  for (listed of [[plan, second], [second, plan]])
    for (const id of [plan.id, second.id]) expect([id, await start(id)]).toEqual([id, 400]);
  expect(sessions).not.toHaveBeenCalled();
  const orders = [[legacy, plan], [plan, legacy]];
  for (listed of orders) expect(await start(legacy.id)).toBe(400);
  for (listed of orders) expect(await start(plan.id)).toBe(200);
});

it("refuses a Production checkout with a valid price, before and after one was started", async () => {
  await resetDatabase();
  const user = await registerUser("checkout-production@example.test");
  const sessions = vi.fn(() => Response.json({ id: "cs_test_synthetic", url: "https://checkout.stripe.com/c/pay/synthetic" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.startsWith("https://api.stripe.com/v1/prices") ? Response.json({ data: prices }) : sessions())));
  const start = (priceId: string) => requestAs(user, "/api/stripe/checkout", json("POST", { priceId }));
  expect((await start("price_production_fixture")).status).toBe(400);
  expect(sessions).not.toHaveBeenCalled();
  const key = `billing-checkouts/${user.id}`;
  expect(await env.BUCKET.get(key)).toBeNull();

  // An attempt an earlier version started an hour ago or less: its payment page is not handed out again.
  expect((await start("price_studio_fixture")).status).toBe(200);
  const stored = await (await env.BUCKET.get(key))!.json<object>();
  await env.BUCKET.put(key, JSON.stringify({ ...stored, priceId: "price_production_fixture" }));
  const resumed = await start("price_production_fixture");
  expect(resumed.status).toBe(400);
  expect(await resumed.text()).not.toContain("checkout.stripe.com");
  expect(sessions).toHaveBeenCalledTimes(1);
});

it("exposes only the signed-in workspace balance and distinguishes an unfunded wallet", async () => {
  await resetDatabase();
  const funded = await registerUser("workspace-funded@example.test");
  const other = await registerUser("workspace-unfunded@example.test");
  await fundWallet(funded.id, 10000000);
  const { reserveWorkspaceCredits } = await import("../services/workspace-credits");
  expect(await reserveWorkspaceCredits(env.DB, funded.id, "fixture-job", { id: "quote", version: "fixture-v1", capMicrocredits: 2500000 })).toBe("reserved");
  const balance = await requestAs(funded, "/api/billing/credits");
  expect(balance.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await balance.json()).toEqual({ status: "funded", unit: "microcredits", available: 7500000, reserved: 2500000, spent: 0, debt: 0, frozen: false,
    lots: [{ origin: "adjustment", remaining: 10000000, expiresAt: null }], held: { count: 0, items: [] } });
  expect(await (await requestAs(other, "/api/billing/credits")).json()).toEqual({ status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null });
  expect((await app.fetch(new Request("http://localhost/api/billing/credits"), env)).status).toBe(401);
});

/**
 * #132, and why closed #757 need not be recovered. Pages offer a paid plan only
 * while its price is loaded (#870). That is as strict as also asking whether
 * checkout is ready, because the price list needs the same settings: there is
 * no setup in which a price loads and checkout is reported as not ready.
 */
it.each([
  ["both", "sk_test_synthetic", "whsec_synthetic", true],
  ["no webhook secret", "sk_test_synthetic", undefined, false],
  ["a blank webhook secret", "sk_test_synthetic", " ", false],
  ["no API key", undefined, "whsec_synthetic", false],
  ["a blank API key", " ", "whsec_synthetic", false],
  ["neither", undefined, undefined, false],
  ["the two swapped", "whsec_synthetic", "sk_test_synthetic", false],
  ["a publishable key", "pk_test_synthetic", "whsec_synthetic", false],
  ["a restricted test key", "rk_test_synthetic", "whsec_synthetic", true],
  ["a live key nobody approved", "sk_live_synthetic", "whsec_synthetic", false],
  ["a live key and any other word", "sk_live_synthetic", "whsec_synthetic", false, "yes"],
  ["an approved live key", "sk_live_synthetic", "whsec_synthetic", true, "on"],
  ["a test key where people pay", "sk_test_synthetic", "whsec_synthetic", false, "on"],
] as [string, string | undefined, string | undefined, boolean, string?][])("prices, readiness and checkout agree with %s", async (_name, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, ready, STRIPE_LIVE) => {
  const provider = vi.fn(async (url: string) => Response.json(url.includes("/v1/prices")
    ? { data: prices } : { id: "cs_test_synthetic", url: "https://checkout.stripe.com/c/pay/synthetic" }));
  vi.stubGlobal("fetch", provider);
  await resetDatabase();
  const user = await registerUser("readiness@example.test");
  const settings = { ...env, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_LIVE };
  const call = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    return app.fetch(new Request(TEST_ORIGIN + path, { ...init, headers }), settings);
  };
  const { capabilities } = (await (await call("/api/capabilities")).json()) as { capabilities: { id: string; state: string }[] };
  const listed = await call("/api/stripe/products");
  const checkout = await call("/api/stripe/checkout", json("POST", { priceId: "price_studio_fixture" }));
  expect([capabilities.find((c) => c.id === "billing.checkout")?.state === "available", listed.status === 200, checkout.status === 200])
    .toEqual([ready, ready, ready]);
  if (!ready) expect(provider).not.toHaveBeenCalled();
});

it("replaces a completed checkout only once this customer's own subscription has ended", async () => {
  await resetDatabase();
  const user = await registerUser("checkout-replace@example.test");
  await env.DB.prepare("UPDATE users SET stripe_customer_id = 'cus_own' WHERE id = ?").bind(user.id).run();
  let created = 0, session: object = {}, subscription: object = {};
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.startsWith("https://api.stripe.com/v1/prices")) return Response.json({ data: prices });
    if (url === "https://api.stripe.com/v1/checkout/sessions") return Response.json({ id: `cs_test_${++created}`, url: `https://checkout.stripe.com/c/pay/${created}` });
    return Response.json(url.includes("/subscriptions/") ? subscription : session);
  }));
  const start = async () => (await requestAs(user, "/api/stripe/checkout", json("POST", { priceId: "price_studio_fixture" }))).status;
  expect(await start()).toBe(200);
  const key = `billing-checkouts/${user.id}`;
  const stored = await (await env.BUCKET.get(key))!.json<object>();
  await env.BUCKET.put(key, JSON.stringify({ ...stored, expiresAt: Math.floor(Date.now() / 1000) - 1 }));
  const complete = { id: "cs_test_1", status: "complete", customer: "cus_own", subscription: "sub_1" };
  const ended = { id: "sub_1", customer: "cus_own", status: "canceled" };
  for (const [checkout, sub] of [
    [{ ...complete, status: "open" }, ended],
    [{ ...complete, customer: "cus_other" }, ended],
    [complete, { ...ended, status: "active" }],
    [complete, { ...ended, status: "past_due" }],
    [complete, { ...ended, customer: "cus_other" }],
  ]) {
    session = checkout; subscription = sub;
    expect([checkout, sub, await start()]).toEqual([checkout, sub, 409]);
  }
  expect(created).toBe(1);
  session = complete; subscription = ended;
  expect(await start()).toBe(200);
  expect(created).toBe(2);
});

/** One account whose first checkout lost Stripe's reply, with a Stripe that remembers what it created. */
async function lostReply(email: string, { customer = null as string | null, arrived = true } = {}) {
  await resetDatabase();
  const user = await registerUser(email);
  if (customer) await env.DB.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ?").bind(customer, user.id).run();
  const stripe = { created: [] as Record<string, unknown>[], lists: [] as URL[], keys: [] as string[], subscription: {}, lose: true,
    list: null as null | ((url: URL) => object) };
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/v1/prices") return Response.json({ data: prices });
    if (url.pathname.startsWith("/v1/subscriptions/")) return Response.json(stripe.subscription);
    if (init?.method !== "POST") {
      const one = url.pathname.split("/")[4];
      if (one) {
        const session = stripe.created.find((s) => s.id === one);
        return Response.json(session ?? { error: { code: "resource_missing" } }, { status: session ? 200 : 404 });
      }
      stripe.lists.push(url);
      return Response.json(stripe.list ? stripe.list(url) : { data: stripe.created, has_more: false });
    }
    const lose = stripe.lose;
    stripe.lose = false;
    const operation = new Headers(init.headers).get("Idempotency-Key")!;
    stripe.keys.push(operation);
    if (lose && !arrived) throw new Error("Synthetic request that never arrived");
    const repeated = stripe.created.find((session) => session.operation === operation);
    if (repeated) return Response.json(repeated);
    const id = `cs_test_${stripe.created.length + 1}`;
    stripe.created.push({ id, operation, url: `https://checkout.stripe.com/c/pay/${id}`, mode: "subscription", status: "open", customer: null, subscription: null, metadata: { userId: user.id } });
    if (lose) throw new Error("Synthetic lost acknowledgement");
    return Response.json(stripe.created.at(-1));
  }));
  const start = async (secret?: string) => {
    const init = json("POST", { priceId: "price_studio_fixture" }), headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    return (await app.fetch(new Request(`${TEST_ORIGIN}/api/stripe/checkout`, { ...init, headers }), secret ? { ...env, STRIPE_SECRET_KEY: secret } : env)).status;
  };
  const key = `billing-checkouts/${user.id}`;
  const attempt = async () => (await env.BUCKET.get(key))!.json<{ expiresAt: number; session: object | null }>();
  /** As if the attempt had begun this many seconds ago. */
  const age = async (seconds: number) =>
    env.BUCKET.put(key, JSON.stringify({ ...await attempt(), expiresAt: Math.floor(Date.now() / 1000) + 3600 - seconds }));
  expect(await start()).toBe(504);
  expect((await attempt()).session).toBeNull();
  return { user, stripe, start, attempt, age };
}

it.each([["created a page", true], ["never got the request", false]])("lets a buyer try again an hour after a lost reply when Stripe %s", async (_name, arrived) => {
  const { stripe, start, attempt, age } = await lostReply("checkout-lost@example.test", { arrived });
  const { expiresAt } = await attempt();
  if (arrived) {
    await age(3601);
    // The clock alone releases nothing: Stripe still has an open page.
    expect(await start()).toBe(409);
    stripe.created[0].status = "expired";
  }
  await age(3601);
  expect(await start()).toBe(200);
  expect(new Set(stripe.keys).size).toBe(2);
  expect((await attempt()).session).toMatchObject({ id: stripe.created.at(-1)!.id });
  const asked = stripe.lists.at(-1)!.searchParams;
  expect(Number(asked.get("created[lte]")) - Number(asked.get("created[gte]"))).toBe(3900);
  expect(Math.abs(Number(asked.get("created[lte]")) - (expiresAt - 3601))).toBeLessThan(60);
});

it("repeats the same request within the hour, and does not ask what became of it", async () => {
  const { stripe, start, age } = await lostReply("checkout-lost-soon@example.test");
  await age(3500);
  await start();
  expect(new Set(stripe.keys).size).toBe(1);
  expect(stripe.lists).toEqual([]);
});

it("keeps a lost checkout closed while Stripe's answer is missing, cut short or shows a purchase", async () => {
  const { stripe, start, age } = await lostReply("checkout-lost-unknown@example.test", { customer: "cus_own" });
  const own = { ...stripe.created[0] }, complete = { ...own, status: "complete", customer: "cus_own", subscription: "sub_1" };
  const other = { ...own, id: "cs_test_other", metadata: { userId: "someone-else" } };
  await age(90_000);
  stripe.subscription = { id: "sub_1", customer: "cus_own", status: "active" };
  for (const answer of [
    {}, { data: [] }, { data: null, has_more: false }, { data: [], has_more: true }, { data: [other], has_more: true },
    { data: [own], has_more: false }, { data: [{ ...own, status: null }], has_more: false },
    { data: [complete], has_more: false }, { data: [{ ...complete, customer: "cus_other" }], has_more: false },
    { data: [{ ...own, status: "expired" }, complete], has_more: false },
  ]) {
    stripe.list = () => answer;
    expect([answer, await start()]).toEqual([answer, 409]);
  }
  expect(stripe.keys).toHaveLength(1);
  // A page on the second list page counts too.
  stripe.list = (url) => url.searchParams.get("starting_after") === "cs_test_other" ? { data: [own], has_more: false } : { data: [other], has_more: true };
  expect(await start()).toBe(409);
  // Other people's pages, and this person's own purchase of credits, say nothing about this one.
  stripe.list = () => ({ data: [other, { ...complete, mode: "payment" }], has_more: false });
  expect(await start()).toBe(200);
  expect(stripe.created).toHaveLength(2);
});

it("opens one new checkout when two tabs try again at once", async () => {
  const { stripe, start, age } = await lostReply("checkout-lost-tabs@example.test", { arrived: false });
  await age(3601);
  expect((await Promise.all([start(), start()])).sort()).toEqual([200, 200]);
  expect(new Set(stripe.keys.slice(1)).size).toBe(1);
});

it("keeps working after the Stripe key is replaced, but not with a key of another account", async () => {
  const { stripe, start, age, attempt } = await lostReply("checkout-rotated@example.test");
  const replaced = "sk_test_replaced_synthetic";
  // The first request could still count, and Stripe may not recognise it under another key.
  expect(await start(replaced)).toBe(503);
  expect(stripe.keys).toHaveLength(1);
  stripe.created[0].status = "expired";
  await age(3601);
  expect(await start(replaced)).toBe(200);
  // A stored page is resumed with either key of the account.
  const stored = await attempt();
  expect(await start()).toBe(200);
  expect(await attempt()).toEqual(stored);
  const page = stripe.created.pop()!;
  for (const seconds of [0, 3601]) {
    await age(seconds);
    expect(await start("sk_test_other_account")).toBe(503);
  }
  stripe.created.push({ ...page, status: "expired" });
  expect(await start()).toBe(200);
});

it("says on every device whether a payment is still being confirmed, and only then", async () => {
  await resetDatabase();
  const user = await registerUser("checkout-status@example.test");
  const other = await registerUser("checkout-status-other@example.test");
  const key = `billing-checkouts/${user.id}`;
  let session: object = {};
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://api.stripe.com/v1/prices")) return Response.json({ data: prices });
    if (url === "https://api.stripe.com/v1/checkout/sessions") return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/1" });
    asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    return Response.json(session, { status: "error" in session ? 500 : 200 });
  }));
  const read = async (who = user) => {
    const response = await requestAs(who, "/api/billing/status");
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
    return await response.json() as { pendingCheckout: string };
  };
  expect(await read()).toEqual({ tier: "concept", status: null, pendingCheckout: "none" });
  expect((await requestAs(user, "/api/stripe/checkout", json("POST", { priceId: "price_studio_fixture" }))).status).toBe(200);
  for (const [stripe, expected] of [
    [{ id: "cs_test_1", status: "open" }, "open"],
    [{ id: "cs_test_1", status: "complete" }, "confirming"],
    [{ id: "cs_test_1", status: "expired" }, "none"],
    [{ id: "cs_test_1", status: null }, "unknown"],
    [{ id: "cs_test_other", status: "complete" }, "unknown"],
    [{ error: { message: "synthetic" } }, "unknown"],
  ] as const) {
    session = stripe;
    expect([stripe, (await read()).pendingCheckout]).toEqual([stripe, expected]);
  }
  expect(new Set(asked)).toEqual(new Set(["GET /v1/checkout/sessions/cs_test_1"]));

  // The other account learns nothing, and Stripe is not asked for it.
  session = { id: "cs_test_1", status: "complete" };
  asked.length = 0;
  expect(await read(other)).toEqual({ tier: "concept", status: null, pendingCheckout: "none" });
  // Reading changed nothing: a second purchase of another plan is still refused.
  expect((await requestAs(user, "/api/stripe/checkout", json("POST", { priceId: "price_production_fixture" }))).status).toBe(409);

  // Once the webhook has recorded a plan since the checkout began, it is over. An older record settles nothing.
  const began = (await (await env.BUCKET.get(key))!.json<{ expiresAt: number }>()).expiresAt - 3600;
  const record = (tier: string, status: string, at: number) =>
    env.DB.prepare("UPDATE users SET subscription_tier = ?, subscription_status = ?, subscription_event_at = ? WHERE id = ?").bind(tier, status, at, user.id).run();
  expect(asked).toEqual([]);
  await record("concept", "canceled", began - 1);
  expect(await read()).toEqual({ tier: "concept", status: "canceled", pendingCheckout: "confirming" });
  asked.length = 0;
  await record("studio", "active", began + 5);
  expect(await read()).toEqual({ tier: "studio", status: "active", pendingCheckout: "none" });
  await record("concept", "canceled", began + 9);
  expect(await read()).toEqual({ tier: "concept", status: "canceled", pendingCheckout: "none" });
  expect(asked).toEqual([]);

  // No page was handed out, another Stripe account's attempt, and a damaged record.
  await env.DB.prepare("UPDATE users SET subscription_event_at = NULL WHERE id = ?").bind(user.id).run();
  const stored = await (await env.BUCKET.get(key))!.json<object>();
  for (const [value, expected] of [[{ ...stored, session: null }, "open"], [{ ...stored, credentialDigest: "x" }, "unknown"], [{ odd: true }, "unknown"]] as const) {
    await env.BUCKET.put(key, JSON.stringify(value));
    expect((await read()).pendingCheckout).toBe(expected);
  }
  expect(asked).toEqual([]);
  expect((await app.fetch(new Request("http://localhost/api/billing/status"), env)).status).toBe(401);
});
