import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import { mkdtempSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { localConfiguration, localEnvironment, prepareLocal } from "./local";
test("default developer config is local-only without AI, provider credentials or public routes", () => {
  const root = resolve(import.meta.dirname, "../.."),
    config = localConfiguration(root);
  for (const key of [
    "ai",
    "env",
    "account_id",
    "routes",
    "services",
    "hyperdrive",
    "browser",
  ])
    assert.equal(config[key], undefined);
  assert.equal(config.workers_dev, false);
  assert.deepEqual(config.vars, { ENVIRONMENT: "development" });
  assert.equal(config.main, resolve(root, "worker/index.ts"));
  assert.equal(
    config.d1_databases[0].migrations_dir,
    resolve(root, "migrations"),
  );
});
test("local child does not inherit provider or Cloudflare API credentials", () => {
  const env = localEnvironment({
    PATH: "/bin",
    SESSION_SECRET: "PRIVATE",
    // The first-operator bootstrap digest (#126) never reaches a local Worker.
    SUPER_ADMIN_BOOTSTRAP_SHA256: "PRIVATE",
    MESHY_API_KEY: "PRIVATE",
    TRIPO_API_KEY: "PRIVATE",
    SAM3D_API_KEY: "PRIVATE",
    CLOUDFLARE_API_TOKEN: "PRIVATE",
    CLOUDFLARE_ENV: "production",
    CF_API_TOKEN: "PRIVATE",
    CF_ACCOUNT_ID: "PRIVATE",
  });
  assert.equal(env.PATH, "/bin");
  assert(!Object.values(env).includes("PRIVATE"));
  assert.equal(env.CLOUDFLARE_ENV, undefined);
  assert.equal(env.WRANGLER_SEND_METRICS, "false");
});

test("temporary local signing key is private and newline-terminated", () => {
  const temporary = mkdtempSync(join(tmpdir(), "s08-local-key-"));
  try {
    prepareLocal(resolve(import.meta.dirname, "../.."), temporary);
    const path = join(temporary, ".dev.vars");
    assert.equal(
      /^SESSION_SECRET=[a-f0-9]{64}\n$/.test(readFileSync(path, "utf8")),
      true,
    );
    assert.equal(statSync(path).mode & 0o077, 0);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
