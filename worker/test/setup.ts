/**
 * Applies D1 migrations once per test worker.
 *
 * The migrations are read from disk in vitest.config.ts and passed in as the
 * TEST_MIGRATIONS binding, since the test runtime has no filesystem access.
 * `applyD1Migrations` is idempotent — it tracks applied migrations in the same
 * table wrangler uses.
 */
import { env, applyD1Migrations } from "cloudflare:test";

if (!env.TEST_MIGRATIONS) {
  throw new Error("TEST_MIGRATIONS binding missing — check vitest.config.ts");
}

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Reuse S03's pending #127 guard: runtime tests cannot spend AI credits.
env.AI.run = async () => { throw new Error("Live Workers AI is disabled in tests; inject a recorded model"); };
