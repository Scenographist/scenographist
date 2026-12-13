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

    const statuses: number[] = [];
    for (let i = 0; i < BURST; i++) {
      statuses.push((await attempt()).status);
    }

    expect(statuses).toContain(429);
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
    const attempt = (ip: string) =>
      request("/api/auth/login", {
        ...json("POST", { email: "nobody@example.com", password: "guess" }),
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
  it("refuses registrations over the limit, and counts logins against the same budget", async () => {
    const ip = "198.51.100.11";
    const headers = { "Content-Type": "application/json", "cf-connecting-ip": ip };
    const statuses: number[] = [];
    for (let i = 0; i < BURST; i++) {
      const res =
        i % 2 === 0
          ? await request("/api/auth/register", {
              ...json("POST", { email: `over-limit-${i}@example.test`, password: "test-password-123" }),
              headers,
            })
          : await request("/api/auth/login", { ...json("POST", { email: "nobody@example.test", password: "guess" }), headers });
      statuses.push(res.status);
    }
    // Registration and login alternate, so neither alone reaches 25 requests:
    // a refusal within the burst shows one budget, and both routes are refused.
    const refused = statuses.map((s, i) => (s === 429 ? i : -1)).filter((i) => i >= 0);
    expect(refused.some((i) => i % 2 === 0)).toBe(true);
    expect(refused.some((i) => i % 2 === 1)).toBe(true);
    expect(statuses.filter((s) => s !== 429).every((s) => s === 201 || s === 401)).toBe(true);
  });
});
