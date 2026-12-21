import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { parse, stringify } from "smol-toml";
import { SmokeError, browserHydration, smoke } from "./smoke";
import { readBuildManifest } from "./build-manifest";
import { buildRelease } from "./release-build";
import { expectedRelease } from "./release-probe";
import { RELEASE_CONTRACT, type ReleaseRecord } from "../../shared/release";
import { prepareLocal } from "./local";

function preparePages(
  root: string,
  temporary: string,
  workerConfig: string,
  apiRelease: ReleaseRecord,
) {
  const source = join(root, "cloudflare-pages");
  const pages = join(temporary, "pages");
  const config = parse(readFileSync(join(source, "wrangler.toml"), "utf8"));
  if (
    typeof config.pages_build_output_dir !== "string" ||
    !Array.isArray(config.services) || config.services.length !== 1
  ) {
    throw new Error("Expected a Pages build directory and one API service binding");
  }
  const binding = config.services[0];
  if (
    !binding || typeof binding !== "object" || !("binding" in binding) ||
    binding.binding !== "SCENOGRAPHIST_API" || !("service" in binding) ||
    typeof binding.service !== "string" || !binding.service ||
    ("remote" in binding && binding.remote)
  ) {
    throw new Error("Expected the local Pages API service binding");
  }

  // Run the checked-in Pages Function and config in an isolated directory so
  // local dev vars or Wrangler state cannot affect the service binding.
  config.pages_build_output_dir = resolve(source, config.pages_build_output_dir);
  cpSync(join(source, "functions"), join(pages, "functions"), { recursive: true });
  writeFileSync(join(pages, "wrangler.toml"), stringify(config));

  // Wrangler's multi-worker runner matches the Pages binding against the
  // local Worker name. The secondary config carries the exact build pin.
  const worker = parse(readFileSync(workerConfig, "utf8"));
  worker.name = binding.service;
  worker.define = { SCENOGRAPHIST_API_RELEASE: JSON.stringify(apiRelease) };
  writeFileSync(workerConfig, stringify(worker));
  return pages;
}

const temporary = mkdtempSync(
  join(tmpdir(), "scenographist-deployment-smoke-"),
);
let child: ReturnType<typeof spawn> | undefined,
  exited = false;
let stage = "initialize";
try {
  const paired = process.env.SCENOGRAPHIST_SMOKE_PAIRED === "1";
  const frontendDocument = paired ? JSON.parse(readFileSync("dist/public/release.json", "utf8")) : null;
  if (paired && frontendDocument?.contract !== RELEASE_CONTRACT) throw new Error("Expected local release document");
  const frontendRelease = paired ? expectedRelease(frontendDocument.release, "frontend") : undefined;
  const apiRelease = paired ? expectedRelease(buildRelease("api"), "api") : undefined;
  const prepared = prepareLocal(process.cwd(), temporary),
    state = join(temporary, ".wrangler/state"),
    restored = join(temporary, "restored");
  const exec = promisify(execFile);
  async function wrangler(args: string[]) {
    return exec(
      process.execPath,
      [prepared.wrangler, ...args, "--config", prepared.configPath],
      {
        cwd: temporary,
        env: { ...prepared.env, CI: "1" },
        maxBuffer: 1024 * 1024,
      },
    );
  }
  await wrangler([
    "d1",
    "migrations",
    "apply",
    "DB",
    "--local",
    "--persist-to",
    state,
  ]);
  await wrangler([
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    state,
    "--command",
    "CREATE TABLE deployment_smoke_witness(value TEXT NOT NULL); INSERT INTO deployment_smoke_witness VALUES ('roundtrip-known');",
  ]);
  const snapshot = join(temporary, "backup.sql");
  stage = "export";
  await wrangler(["d1", "export", "DB", "--local", "--output", snapshot]);
  stage = "restore";
  await wrangler([
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    restored,
    "--file",
    snapshot,
  ]);
  stage = "readback";
  const proof = await wrangler([
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    restored,
    "--command",
    "SELECT value FROM deployment_smoke_witness",
    "--json",
  ]);
  const parsed = JSON.parse(proof.stdout);
  if (
    parsed[0]?.results?.length !== 1 ||
    parsed[0].results[0].value !== "roundtrip-known"
  )
    throw new Error();
  console.log(
    "Local D1 export/restore preserved the exact witness row. This is not a remote or full D1/R2/Durable Object disaster-recovery exercise.",
  );
  stage = paired ? "Pages runtime" : "runtime";
  const pages = apiRelease
    ? preparePages(process.cwd(), temporary, prepared.configPath, apiRelease)
    : undefined;
  const devArgs = pages
    ? ["pages", "dev", "--config", "wrangler.toml", "--config", prepared.configPath]
    : ["dev", "--local", "--config", prepared.configPath];
  const portServer = createServer();
  portServer.listen(0, "127.0.0.1");
  await once(portServer, "listening");
  const address = portServer.address();
  if (!address || typeof address === "string") throw new Error();
  const port = address.port;
  await new Promise<void>((done) => portServer.close(() => done()));
  child = spawn(
    process.execPath,
    [
      prepared.wrangler,
      ...devArgs,
      "--persist-to",
      restored,
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
    ],
    { cwd: pages ?? temporary, env: prepared.env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout?.resume();
  child.stderr?.resume();
  child.once("exit", () => {
    exited = true;
  });
  const started = Date.now();
  let ready = false;
  while (!exited && Date.now() - started < 90_000) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1000),
      });
      await response.body?.cancel();
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((done) => setTimeout(done, 250));
  }
  if (!ready) throw new Error();
  stage = "release";
  // The build this Worker serves: `npm run build` wrote it next to the shell.
  const build = readBuildManifest(join(process.cwd(), "dist/public/build.json"));
  // A browser is used only when asked for (SCENOGRAPHIST_SMOKE_HYDRATE=1 and Chromium for Playwright installed).
  const hydrate = paired || process.env.SCENOGRAPHIST_SMOKE_HYDRATE === "1";
  const result = await smoke(`http://127.0.0.1:${port}`, "development", fetch, {
    build, frontendRelease, apiRelease,
    hydrate: hydrate ? browserHydration : null,
  });
  if (paired) {
    if (result.releasePair?.state !== "compatible" || result.hydration !== "passed") throw new Error("Pair did not qualify");
    console.log(JSON.stringify({ releasePair: result.releasePair, hydration: result.hydration }));
  }
  console.log(
    `Local ${pages ? "Pages and compiled Worker" : "compiled Worker"} smoke passed against restored local D1: health environment, anonymous API denial, application shell, build id ${build.buildId}, entry script SHA-256 and deep-link shell. ${
      result.hydration === "passed"
        ? "A browser opened the deep link and the application mounted."
        : "Hydration was NOT run: no browser executed the entry script (set SCENOGRAPHIST_SMOKE_HYDRATE=1 with Chromium installed)."
    } AI/remote credentials/bindings were excluded.`,
  );
} catch (error) {
  console.error(
    `ERROR LOCAL_SMOKE: Local stage ${stage} failed${error instanceof SmokeError ? ` (${error.code}: ${error.message})` : ""}; raw process details are suppressed.`,
  );
  process.exitCode = 1;
} finally {
  if (child && !exited) {
    const ended = once(child, "exit");
    child.kill("SIGTERM");
    await ended;
  }
  rmSync(temporary, { recursive: true, force: true });
}
