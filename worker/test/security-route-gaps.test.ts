/**
 * Security-sensitive routes that no Worker test had reached or seen succeed (#606,
 * scripts/intelligence/route-execution.ts): the X sign-in callback, the Stripe
 * portal and the OAuth preflights; and the state check that both sign-ins rely on. Every provider is a stub; nothing leaves the test.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { authenticatorFor } from "../middleware/auth";
import { json, registerUser, request, requestAs, resetDatabase } from "./helpers";

type Settings = { X_CLIENT_ID?: string; X_CLIENT_SECRET?: string; STRIPE_SECRET_KEY?: string; GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string };
const settings = env as unknown as Settings;
const saved = { ...settings };

beforeEach(resetDatabase);
afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ["X_CLIENT_ID", "X_CLIENT_SECRET", "STRIPE_SECRET_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const) {
    if (saved[key] === undefined) delete settings[key];
    else settings[key] = saved[key];
  }
});

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.endsWith("=")).join("; ");
const users = async () => (await env.DB.prepare("SELECT id, email, twitter_id, auth_provider FROM users ORDER BY created_at").all()).results;

describe("X sign-in", () => {
  beforeEach(() => {
    settings.X_CLIENT_ID = "synthetic-x-id";
    settings.X_CLIENT_SECRET = "synthetic-x-secret";
  });

  async function start() {
    const res = await request("/api/auth/twitter", { redirect: "manual" });
    expect(res.status).toBe(302);
    const target = new URL(res.headers.get("Location")!);
    return { cookies: cookiesOf(res), state: target.searchParams.get("state")!, challenge: target.searchParams.get("code_challenge")!, target };
  }
  const callback = (query: string, cookies = "") => request(`/api/auth/twitter/callback${query}`, { redirect: "manual", headers: { Cookie: cookies } });

  function provider(profile: unknown = { data: { id: "x-1", name: "Ada Lovelace" } }, tokenStatus = 200, profileStatus = 200, token: unknown = { access_token: "stub" }) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://api.twitter.com/2/oauth2/token") return Response.json(token, { status: tokenStatus });
      if (url.startsWith("https://api.twitter.com/2/users/me")) return Response.json(profile, { status: profileStatus });
      throw new Error(`unexpected outbound request to ${new URL(url).host}`);
    });
  }

  it("signs in once the state matches, and sends the verifier behind its own challenge", async () => {
    const { cookies, state, challenge, target } = await start();
    expect([target.origin, target.searchParams.get("code_challenge_method")]).toEqual(["https://twitter.com", "S256"]);
    const outbound = provider();
    const res = await callback(`?code=stub-code&state=${state}`, cookies);
    expect([res.status, res.headers.get("Location")]).toEqual([302, "/dashboard"]);

    const [, init] = outbound.mock.calls[0]!;
    const sent = init!.body as URLSearchParams;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sent.get("code_verifier")!)));
    expect(btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")).toBe(challenge);
    expect(sent.get("code")).toBe("stub-code");
    expect(new Headers(init!.headers).get("Authorization")).toBe(`Basic ${btoa("synthetic-x-id:synthetic-x-secret")}`);

    const [user] = await users();
    expect(user).toMatchObject({ email: null, twitter_id: "x-1", auth_provider: "twitter" });
    const me = await request("/api/auth/user", { headers: { Cookie: cookiesOf(res) } });
    expect([me.status, ((await me.json()) as { id: string }).id]).toEqual([200, user!.id]);
  });

  it("asks nobody and signs nobody in without the state this browser was given", async () => {
    const { cookies, state } = await start();
    const outbound = provider();
    const withoutVerifier = cookies.split("; ").filter((c) => !c.startsWith("oauth_verifier=")).join("; ");
    for (const [query, sent] of [
      [`?code=c&state=${state}x`, cookies],
      ["?code=c", cookies],
      [`?code=c&state=${state}`, ""],
      [`?state=${state}`, cookies],
      [`?code=c&state=${state}`, withoutVerifier],
      ["?code=c&state=", "oauth_state=; oauth_verifier=v"],
    ] as const) {
      const res = await callback(query, sent);
      expect([res.status, res.headers.get("Location")], query).toEqual([302, "/login?error=twitter_failed"]);
      expect(cookiesOf(res), "no session").toBe("");
    }
    expect(outbound).not.toHaveBeenCalled();
    expect(await users()).toEqual([]);
  });

  it("clears the state, so a callback cannot be used twice in one browser", async () => {
    const { cookies, state } = await start();
    provider();
    const cleared = (await callback(`?code=c&state=${state}`, cookies)).headers.getSetCookie().filter((c) => /^oauth_(state|verifier)=;/.test(c) && /Max-Age=0/i.test(c));
    expect(cleared).toHaveLength(2);
  });

  it("creates no account when X refuses the code or names nobody", async () => {
    for (const reply of [[undefined, 400], [undefined, 200, 401], [{}, 200], [undefined, 200, 200, {}]] as Parameters<typeof provider>[]) {
      const { cookies, state } = await start();
      const outbound = provider(...reply);
      const res = await callback(`?code=c&state=${state}`, cookies);
      expect(res.headers.get("Location")).toBe("/login?error=twitter_failed");
      outbound.mockRestore();
    }
    expect(await users()).toEqual([]);
  });

  it("returns the same person to the same account and joins no other", async () => {
    await registerUser("ada@example.com");
    for (const id of ["x-1", "x-1", "x-2"]) {
      const { cookies, state } = await start();
      const outbound = provider({ data: { id, name: "ada@example.com" } });
      expect((await callback(`?code=c&state=${state}`, cookies)).headers.get("Location")).toBe("/dashboard");
      outbound.mockRestore();
    }
    expect((await users()).map((u) => u.twitter_id).sort()).toEqual([null, "x-1", "x-2"].sort());
  });

  it("is refused while X sign-in has only half its settings", async () => {
    delete settings.X_CLIENT_SECRET;
    const outbound = provider();
    const res = await callback("?code=c&state=s", "oauth_state=s; oauth_verifier=v");
    expect([res.status, res.headers.get("Location")]).toEqual([302, "/login?error=twitter_unavailable"]);
    expect(outbound).not.toHaveBeenCalled();
  });
});

describe("OAuth state", () => {
  it("refuses a Google callback this browser did not start, before asking Google", async () => {
    settings.GOOGLE_CLIENT_ID = "synthetic-google-id";
    settings.GOOGLE_CLIENT_SECRET = "synthetic-google-secret";
    const started = await request("/api/auth/google", { redirect: "manual" });
    const state = new URL(started.headers.get("Location")!).searchParams.get("state")!;
    const outbound = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected outbound request"));
    for (const [query, cookies] of [[`?code=c&state=${state}x`, cookiesOf(started)], ["?code=c", cookiesOf(started)], [`?code=c&state=${state}`, ""], ["?code=c", ""]] as const) {
      const res = await request(`/api/auth/google/callback${query}`, { redirect: "manual", headers: { Cookie: cookies } });
      expect([res.status, res.headers.get("Location")]).toEqual([302, "/login?error=google_failed"]);
      expect(cookiesOf(res), "no session").toBe("");
    }
    expect(outbound).not.toHaveBeenCalled();
    expect(await users()).toEqual([]);
  });

  it.each(["google", "twitter"])("brings a cancelled or broken %s sign-in back to the form, never to JSON (#1120)", async (provider) => {
    for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "X_CLIENT_ID", "X_CLIENT_SECRET"] as const) settings[name] = "synthetic";
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const outbound = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("synthetic network failure"));
    const visit = async (query: (state: string) => string) => {
      const started = await request(`/api/auth/${provider}`, { redirect: "manual" });
      const state = new URL(started.headers.get("Location")!).searchParams.get("state")!;
      const res = await request(`/api/auth/${provider}/callback?${query(state)}`, { redirect: "manual", headers: { Cookie: cookiesOf(started) } });
      expect([res.status, res.headers.get("Content-Type"), await res.text()]).toEqual([302, null, ""]);
      expect(cookiesOf(res), "no session, and the state is used up").toBe("");
      return res.headers.get("Location");
    };
    expect(await visit((state) => `error=access_denied&state=${state}`)).toBe(`/login?error=${provider}_cancelled`);
    expect(await visit((state) => `error=server_error&state=${state}`)).toBe(`/login?error=${provider}_failed`);
    // Not from a sign-in this browser started, so nothing it says is repeated.
    expect(await visit((state) => `error=access_denied&state=${state}x`)).toBe(`/login?error=${provider}_failed`);
    expect(outbound).not.toHaveBeenCalled();
    expect(await visit((state) => `code=c&state=${state}`)).toBe(`/login?error=${provider}_failed`);
    expect(outbound).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalled();
    // A provider that answers with a page instead of JSON.
    outbound.mockImplementation(async () => new Response("<html>", { status: 200 }));
    expect(await visit((state) => `code=c&state=${state}`)).toBe(`/login?error=${provider}_failed`);
    expect(await users()).toEqual([]);
  });

  it.each([["production", true], ["development", false]])("keeps it from scripts, and to HTTPS in production (%s)", async (ENVIRONMENT, secure) => {
    const res = await app.fetch(new Request("https://example.com/api/auth/twitter"), { ...env, ENVIRONMENT, X_CLIENT_ID: "id", X_CLIENT_SECRET: "secret" } as typeof env);
    const set = res.headers.getSetCookie().filter((c) => c.startsWith("oauth_"));
    expect(set).toHaveLength(2);
    for (const cookie of set) {
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; SameSite=Lax/);
      expect(/; Secure/.test(cookie)).toBe(secure);
    }
  });
});

describe("billing portal", () => {
  it("opens the caller's own Stripe account, whatever customer the body names", async () => {
    settings.STRIPE_SECRET_KEY = ["sk", "test", "synthetic"].join("_");
    const alice = await registerUser("alice@example.com");
    await env.DB.prepare("UPDATE users SET stripe_customer_id = 'cus_alice' WHERE email = 'alice@example.com'").run();
    const outbound = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "bps_1", url: "https://billing.stripe.com/p/session/stub" }));
    const res = await requestAs(alice, "/api/stripe/portal", json("POST", { customerId: "cus_victim", customer: "cus_victim" }));
    expect([res.status, await res.json()]).toEqual([200, { url: "https://billing.stripe.com/p/session/stub" }]);
    expect(outbound).toHaveBeenCalledTimes(1);
    const [url, init] = outbound.mock.calls[0]!;
    const sent = new URLSearchParams(String(init!.body));
    expect(String(url)).toBe("https://api.stripe.com/v1/billing_portal/sessions");
    expect(sent.get("customer")).toBe("cus_alice");
    expect(new URL(sent.get("return_url")!).pathname).toBe("/dashboard");
  });
});

describe("OAuth preflights", () => {
  it.each(["/api/oauth/token", "/api/oauth/revoke", "/api/oauth/register"])("%s allows any site to POST, without credentials", async (path) => {
    const res = await request(path, { method: "OPTIONS", headers: { Origin: "https://client.example", "Access-Control-Request-Method": "POST" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe("POST");
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });
});

describe("the authenticator a path selects", () => {
  it("covers /api/mcp and everything below it, and no other name that starts the same", () => {
    expect(authenticatorFor("/api/mcp")?.name).toBe("bearer");
    expect(authenticatorFor("/api/mcp/tools")?.name).toBe("bearer");
    for (const path of ["/api/mcpfoo", "/api/mcp-tools", "/api/reviews", "/api/scenes"]) expect(authenticatorFor(path)).toBeUndefined();
  });
});
