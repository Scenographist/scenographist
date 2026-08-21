import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import path from "path";

// Migrations are read here (in Node) and handed to the test worker as a
// binding, because the test runtime has no filesystem access.
const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      // Everything runs against local miniflare emulation. The default in this
      // pool version is to proxy bindings to real Cloudflare resources, which
      // needs an API token and would make the suite hit live infrastructure.
      remoteBindings: false,
      miniflare: {
        bindings: {
          ENVIRONMENT: "test",
          SESSION_SECRET: "test-secret",
          STRIPE_SECRET_KEY: "sk_test_not_a_real_key",
          STRIPE_WEBHOOK_SECRET: "whsec_test_secret",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  resolve: {
    alias: {
      "@shared": path.resolve(import.meta.dirname, "shared"),
    },
  },
  test: {
    include: ["worker/**/*.test.ts"],
    setupFiles: ["worker/test/setup.ts"],
  },
});
