/**
 * Rate limiting via Cloudflare's rate-limit bindings.
 *
 * Two things this fixes versus the Express version:
 *
 *  1. That limiter kept counters in a per-process Map, so they reset on every
 *     restart and were not shared across instances. These bindings are enforced
 *     at the edge across every colo.
 *  2. It derived the client IP from the `X-Forwarded-For` header, which a
 *     client can simply set to a fresh value per request to get a new bucket.
 *     `cf-connecting-ip` is stamped by Cloudflare itself and cannot be spoofed
 *     by the caller.
 *
 * Authenticated requests are keyed by user id so one abusive account cannot
 * exhaust the budget for everyone behind a shared NAT, and vice versa.
 */
import { createMiddleware } from "hono/factory";
import type { AppEnv, Env } from "../env";
import { tooManyRequests } from "../lib/errors";

type LimiterName = "RL_AUTH" | "RL_GENERATION" | "RL_DEFAULT";

export function rateLimit(binding: LimiterName) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const limiter = c.env[binding as keyof Env] as Env["RL_DEFAULT"] | undefined;

    // Rate-limit bindings are not available in some local/test configurations;
    // failing open there is intentional so tests don't depend on them, but in
    // production the binding is always present.
    if (!limiter?.limit) {
      return next();
    }

    const userId = c.get("userId");
    const key = userId
      ? `user:${userId}`
      : `ip:${c.req.header("cf-connecting-ip") ?? "unknown"}`;

    const { success } = await limiter.limit({ key: `${binding}:${key}` });
    if (!success) {
      throw tooManyRequests();
    }

    await next();
  });
}
