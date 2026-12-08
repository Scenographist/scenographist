import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parse, stringify } from "smol-toml";
import { SECRET_NAMES, inspect } from "./preflight";

export function localConfiguration(root: string) {
  if (!inspect({ root, target: "local" }).report.ok)
    throw new Error("Invalid local configuration");
  const config = parse(
    readFileSync(join(root, "wrangler.toml"), "utf8"),
  ) as Record<string, any>;
  delete config.ai;
  delete config.env;
  delete config.account_id;
  delete config.routes;
  config.workers_dev = false;
  config.preview_urls = false;
  config.main = resolve(root, config.main);
  config.assets.directory = resolve(root, config.assets.directory);
  for (const db of config.d1_databases ?? [])
    db.migrations_dir = resolve(root, db.migrations_dir ?? "migrations");
  // Local emulation only. Reject new binding types until explicitly reviewed
  // rather than accidentally carrying a remote service into the developer loop.
  for (const key of [
    "services",
    "ai_search",
    "hyperdrive",
    "vectorize",
    "browser",
    "dispatch_namespaces",
    "containers",
    "workflows",
    "vpc_services",
    "secrets_store_secrets",
  ])
    delete config[key];
  function removeRemote(value: any): void {
    if (!value || typeof value !== "object") return;
    delete value.remote;
    for (const item of Object.values(value)) removeRemote(item);
  }
  removeRemote(config);
  config.unsafe = {
    bindings: (config.unsafe?.bindings ?? []).filter(
      (binding: any) => binding.type === "ratelimit",
    ),
  };
  config.vars = { ENVIRONMENT: "development" };
  const permitted = [
    "name",
    "main",
    "compatibility_date",
    "compatibility_flags",
    "assets",
    "observability",
    "vars",
    "workers_dev",
    "preview_urls",
    "d1_databases",
    "r2_buckets",
    "queues",
    "durable_objects",
    "migrations",
    "unsafe",
  ];
  return Object.fromEntries(
    permitted
      .filter((key) => Object.hasOwn(config, key))
      .map((key) => [key, config[key]]),
  );
}
export function localEnvironment(input: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {
    ...input,
    WRANGLER_SEND_METRICS: "false",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
  };
  for (const key of [
    ...SECRET_NAMES,
    "SAM3D_ENDPOINT",
    "AI_GATEWAY_ID",
    "PUBLIC_ORIGIN",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_API_KEY",
    "CLOUDFLARE_EMAIL",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_ENV",
  ])
    delete env[key];
  for (const key of Object.keys(env))
    if (key.startsWith("CF_") || key.startsWith("CLOUDFLARE_")) delete env[key];
  env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
  return env;
}
export function prepareLocal(root: string, temporary: string) {
  const configPath = join(temporary, "wrangler.toml");
  writeFileSync(configPath, stringify(localConfiguration(root)));
  writeFileSync(
    join(temporary, ".dev.vars"),
    `SESSION_SECRET=${randomBytes(32).toString("hex")}\n`,
    { mode: 0o600 },
  );
  const env = localEnvironment(process.env);
  env.WRANGLER_LOG_PATH = join(temporary, "logs");
  return {
    configPath,
    env,
    wrangler: join(root, "node_modules/wrangler/bin/wrangler.js"),
  };
}
export async function local(root = process.cwd()) {
  const temporary = mkdtempSync(join(tmpdir(), "scenographist-local-"));
  try {
    const prepared = prepareLocal(root, temporary);
    const child = spawn(
      process.execPath,
      [
        prepared.wrangler,
        "dev",
        "--local",
        "--config",
        prepared.configPath,
        "--persist-to",
        join(root, ".wrangler/state"),
      ],
      { cwd: temporary, env: prepared.env, stdio: "inherit" },
    );
    const stop = (signal: NodeJS.Signals) => child.kill(signal);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const code = await new Promise<number>((done) => {
      child.once("error", () => done(1));
      child.once("exit", (code) => done(code ?? 0));
    });
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    process.exitCode = code;
  } catch {
    console.error(
      "Local Worker setup failed; configuration details are suppressed.",
    );
    process.exitCode = 1;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await local();
