/**
 * Rate limiting via Cloudflare's rate-limit bindings.
 *
 * Two things this fixes versus the Express version:
 *
 *  1. That limiter kept counters in a per-process Map, so they reset on every
 *     restart. These bindings survive one. Each Cloudflare location counts for
 *     itself and not to the unit, so they slow abuse down; they are not an
 *     exact quota. An exact limit is counted in the database.
 *  2. It derived the client IP from the `X-Forwarded-For` header, which a
 *     client can simply set to a fresh value per request to get a new bucket.
 *     `cf-connecting-ip` is stamped by Cloudflare itself and cannot be spoofed
 *     by the caller.
 *
 * Authenticated requests are keyed by user id so one abusive account cannot
 * exhaust the budget for everyone behind a shared NAT, and vice versa.
 */
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv, Env } from "../env";
import { serviceUnavailable, tooManyRequests } from "../lib/errors";
import { recordAuthEvent } from "./telemetry";

export type LimiterName =
  | "RL_AUTH"
  | "RL_GENERATION"
  | "RL_DEFAULT"
  | "RL_REVIEW"
  | "RL_REVIEW_STRICT"
  | "RL_REVIEW_ASSETS"
  | "RL_MCP";

/**
 * Prefixes that never spend the global RL_DEFAULT budget; each applies its own
 * limiter instead (review links key by link id + IP, package links by IP, MCP and the live channel by user, service
 * notices by IP in counters of their own).
 */
export const DEFAULT_LIMIT_EXEMPT = ["/api/review/", "/api/package-links/", "/api/mcp", "/api/feed", "/api/notices"];

export function exemptFromDefaultLimit(pathname: string) {
  return DEFAULT_LIMIT_EXEMPT.some(
    (p) =>
      pathname.startsWith(p) &&
      (p.endsWith("/") || pathname.length === p.length || pathname[p.length] === "/"),
  );
}

/** The window of every limiter in wrangler.toml. After it, a request has room again. */
export const PERIOD_SECONDS = 60;

/**
 * Spend one unit of a limiter. A connector tool that starts work spends the
 * same `user:<id>` budget as the app's route for it (#1287).
 */
export async function withinLimit(env: Env, binding: LimiterName, key: string): Promise<boolean> {
  const limiter = env[binding as keyof Env] as Env["RL_DEFAULT"] | undefined;
  // Only local development and tests may run without the binding. Anywhere else a
  // missing one is a release mistake: refuse rather than run without a limit.
  if (!limiter?.limit) {
    if (!["development", "test"].includes(env.ENVIRONMENT)) {
      console.error(`Rate limiter ${binding} is not bound`);
      throw serviceUnavailable("This is not available right now. Please try again later.");
    }
    return true;
  }
  return (await limiter.limit({ key: `${binding}:${key}` })).success;
}

/**
 * Refuse a request over the limit.
 *
 * `scope` gives a route its own counters inside a shared limiter, so it has
 * the limiter's rate without spending the budget of the routes that share it.
 */
export function rateLimit(binding: LimiterName, scope?: string) {
  return createMiddleware<AppEnv>(async (c, next) => {
    await countRequest(c, binding, scope);
    await next();
  });
}

/** Count this request, or refuse it. For a route that only knows later whether the limit applies. */
export async function countRequest(c: Context<AppEnv>, binding: LimiterName, scope?: string) {
  const limiter = c.env[binding as keyof Env] as Env["RL_DEFAULT"] | undefined;

  // Only local development and tests may run without the binding. Anywhere else a
  // missing one is a release mistake: refuse rather than run without a limit.
  if (!limiter?.limit) {
    if (!["development", "test"].includes(c.env.ENVIRONMENT)) {
      console.error(`Rate limiter ${binding} is not bound`);
      throw serviceUnavailable("This is not available right now. Please try again later.");
    }
    return;
  }

  const userId = c.get("userId");
  const review = c.get("review");
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  // Review links: reviewers behind one address share a link, so key by the
  // link and the address together rather than by address alone.
  const key = review
    ? `link:${review.linkId}:ip:${ip}`
    : userId
      ? `user:${userId}`
      : `ip:${ip}`;

  const { success } = await limiter.limit({ key: `${binding}:${scope ? `${scope}:` : ""}${key}` });
  if (!success) {
    // Counted by limiter name only (#127); the key never leaves this function.
    c.header("Retry-After", String(PERIOD_SECONDS));
    // A scoped route is not counted: the count would read as the routes it
    // shares the limiter with (the admin overview shows RL_AUTH as refused
    // sign-ins), and the table accepts no other names.
    if (!scope) recordAuthEvent(c, `rate_limited.${binding}`);
    throw tooManyRequests();
  }
}
