import { describe, it, expect, beforeEach } from "vitest";
import { resetDatabase, request, json } from "./helpers";

beforeEach(resetDatabase);

/**
 * The Express limiter kept counters in a per-process Map keyed off the
 * client-supplied X-Forwarded-For header. These tests pin the two properties
 * that fixed: auth endpoints are actually throttled, and the key comes from
 * cf-connecting-ip rather than anything the caller controls.
 */
/**
 * The auth limit is 10 per 60s and the window is *fixed*, not sliding: a burst
 * that straddles a boundary is counted against two separate windows. Fifteen
 * requests can therefore split 8/7 and never trip it — which made an earlier
 * version of this test flaky. Twenty-five guarantees more than ten land inside
 * some single window no matter where the boundary falls.
 */
const BURST = 25;

describe("rate limiting", () => {
  it("throttles repeated login attempts from one address", async () => {
    const ip = "198.51.100.7";
    const attempt = () =>
      request("/api/auth/login", {
        ...json("POST", { email: "nobody@example.com", password: "guess" }),
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": ip,
        },
      });

    const answers: Response[] = [];
    for (let i = 0; i < BURST; i++) answers.push(await attempt());

    const refused = answers.filter((res) => res.status === 429);
    expect(refused.length).toBeGreaterThan(0);
    // The refusal says when to try again (#1271); other answers do not.
    for (const res of answers) expect(res.headers.get("Retry-After")).toBe(res.status === 429 ? "60" : null);
  });

  it("does not let a spoofed X-Forwarded-For buy a fresh bucket", async () => {
    const ip = "198.51.100.8";
    const attempt = (forwarded: string) =>
      request("/api/auth/login", {
        ...json("POST", { email: "nobody@example.com", password: "guess" }),
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": ip,
          // A caller rotating this header defeated the old limiter entirely.
          "X-Forwarded-For": forwarded,
        },
      });

    const statuses: number[] = [];
    for (let i = 0; i < BURST; i++) {
      statuses.push((await attempt(`10.0.0.${i}`)).status);
    }

    expect(statuses).toContain(429);
  });

  it("keeps separate buckets for separate addresses", async () => {
    // Another account for each address: one account has its own limit (account-protection.test.ts).
    const attempt = (ip: string) =>
      request("/api/auth/login", {
        ...json("POST", { email: `nobody-${ip}@example.com`, password: "guess" }),
        headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
      });

    // Exhaust one address.
    for (let i = 0; i < BURST; i++) await attempt("198.51.100.9");

    // An unrelated address is unaffected: it gets a normal auth failure.
    expect((await attempt("198.51.100.10")).status).toBe(401);
  });
});

// #460: the e2e fixture paces registrations instead of relaxing this limit.
describe("registration shares the auth limit", () => {
  // Registration and login alternate, ten of each: neither route alone goes
  // over 10, so a refusal here can only come from a budget the two share.
  const alternate = async (ip: string) => {
    const headers = { "Content-Type": "application/json", "cf-connecting-ip": ip };
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) {
      const res =
        i % 2 === 0
          ? await request("/api/auth/register", {
              ...json("POST", { email: `over-limit-${ip}-${i}@example.test`, password: "test-password-123" }),
              headers,
            })
          : await request("/api/auth/login", { ...json("POST", { email: `nobody-${ip}@example.test`, password: "guess" }), headers });
      statuses.push(res.status);
    }
    return statuses;
  };

  it("spends one budget of ten on registrations and logins together, and denies the eleventh", async () => {
    let statuses = await alternate("198.51.100.11");
    // Within one window the first refusal is exactly the eleventh request
    // (index 10), whichever route it went to; with a budget per route all twenty
    // would be served. The window is fixed (see above), so a burst that crosses
    // a boundary is refused later or not at all. That can happen once a minute
    // at most: a second address straight afterwards lies inside one window.
    if (statuses.indexOf(429) !== 10) statuses = await alternate("198.51.100.12");
    const first = statuses.indexOf(429);
    expect(first).toBe(10);
    expect(statuses.slice(0, first).every((s, i) => s === (i % 2 === 0 ? 201 : 401))).toBe(true);
    // Both routes are refused once the shared budget is spent.
    const refused = statuses.map((s, i) => (s === 429 ? i % 2 : -1));
    expect(refused).toContain(0);
    expect(refused).toContain(1);
  });
});
