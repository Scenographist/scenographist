/**
 * Bindings available to every Worker request.
 *
 * Anything secret (SESSION_SECRET, GOOGLE_CLIENT_SECRET, STRIPE_*, MESHY_API_KEY,
 * TRIPO_API_KEY, WORLDLABS_API_KEY)
 * is set via `wrangler secret put` and arrives here as a plain string; it is
 * never checked into wrangler.toml.
 */

/** Cloudflare's rate limiter binding shape (not yet in @cloudflare/workers-types). */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  SCENE_GRAPH: DurableObjectNamespace;
  DB: D1Database;
  BUCKET: R2Bucket;
  AI: Ai;
  ASSETS: Fetcher;

  GENERATION_QUEUE: Queue<import("./queue").GenerationMessage>;
  GENERATION_JOB: DurableObjectNamespace;

  RL_AUTH: RateLimiter;
  RL_GENERATION: RateLimiter;
  RL_DEFAULT: RateLimiter;

  ENVIRONMENT: string;

  SESSION_SECRET: string;

  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;

  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;

  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;

  /** Third-party text/image-to-3D provider (Meshy). */
  MESHY_API_KEY?: string;
  /** Second mesh provider (Tripo v3, #9). Runs only once its register row is confirmed. */
  TRIPO_API_KEY?: string;
  /** World Labs World API (#12). Runs only once its register row is confirmed. */
  WORLDLABS_API_KEY?: string;

  /** Optional AI Gateway id; when set, Workers AI calls are routed through it. */
  AI_GATEWAY_ID?: string;

  /** Test-only: D1 migrations, read from disk in vitest.config.ts. */
  TEST_MIGRATIONS?: import("@cloudflare/vitest-pool-workers").D1Migration[];
}

/** Values middleware attaches to the request context. */
export interface Variables {
  userId: string;
  user: SessionUser;
}

export interface SessionUser {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
  subscriptionTier: "concept" | "studio" | "production";
  stripeCustomerId: string | null;
}

export type AppEnv = { Bindings: Env; Variables: Variables };
