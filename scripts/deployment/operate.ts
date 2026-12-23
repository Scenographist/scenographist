import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { argumentsFor, runPreflight, render } from "./cli";
import { exitCode, SECRET_NAMES } from "./preflight";
import { apiReleaseDefine, buildRelease, writeApiBuildRecord } from "./release-build";

export function plan(operation: string, argv: string[], root = process.cwd()) {
  if (!["deploy", "migrate"].includes(operation)) throw new Error();
  const options = argumentsFor(argv, root);
  if (options.target === "local" || !options.intent || !options.online)
    throw new Error();
  if (
    options.intent.newWorker &&
    operation === "deploy" &&
    (!options.secretsFile || !options.secretNames?.includes("SESSION_SECRET"))
  )
    throw new Error();
  const tail = [
    "--config",
    resolve(root, options.config ?? "wrangler.toml"),
    "--env",
    options.target,
  ];
  const apiRelease = operation === "deploy" ? buildRelease("api", root) : undefined;
  return {
    options,
    apiRelease,
    commands:
      operation === "deploy"
        ? [
            {
              file: process.execPath,
              args: [resolve(root, "node_modules/vite/bin/vite.js"), "build"],
            },
            {
              file: process.execPath,
              args: [
                resolve(root, "node_modules/wrangler/bin/wrangler.js"),
                "deploy",
                ...apiReleaseDefine(root, apiRelease),
                "--name",
                options.intent.workerName,
                ...tail,
                ...(options.secretsFile
                  ? ["--secrets-file", resolve(root, options.secretsFile)]
                  : []),
              ],
            },
          ]
        : [
            {
              file: process.execPath,
              args: [
                resolve(root, "node_modules/wrangler/bin/wrangler.js"),
                "d1",
                "migrations",
                "apply",
                "DB",
                "--remote",
                ...tail,
              ],
            },
          ],
  };
}
export function operationEnvironment(
  input: NodeJS.ProcessEnv,
  accountId: string,
) {
  const env: NodeJS.ProcessEnv = {
    ...input,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    WRANGLER_SEND_METRICS: "false",
  };
  delete env.CF_ACCOUNT_ID;
  delete env.CLOUDFLARE_ENV;
  for (const key of Object.keys(env))
    if (key.startsWith("CF_")) delete env[key];
  for (const key of [
    ...SECRET_NAMES,
    "SAM3D_ENDPOINT",
    "AI_GATEWAY_ID",
    "PUBLIC_ORIGIN",
    "CLOUDFLARE_API_KEY",
    "CLOUDFLARE_EMAIL",
  ])
    delete env[key];
  return env;
}
export async function operate(operation: string, argv: string[]) {
  try {
    const p = plan(operation, argv);
    const report = await runPreflight(p.options);
    console.log(render(report));
    if (exitCode(report) !== 0) {
      process.exitCode = 1;
      return;
    }
    // Running this explicit, verified-target operator command is a deployment
    // or migration action. CI tests plans/failed preflights only; it never runs
    // a successful remote operation. No provisioning subcommands exist here; an explicitly declared initial deploy creates the selected Worker.
    for (const [index, command] of p.commands.entries()) {
      if (index === 1 && p.apiRelease) writeApiBuildRecord(p.options.root, p.apiRelease);
      const code = await new Promise<number>((resolveCode) => {
        const child = spawn(command.file, command.args, {
          cwd: p.options.root,
          stdio: ["inherit", "pipe", "pipe"],
          env: operationEnvironment(process.env, p.options.intent!.accountId),
        });
        // Wrangler may print config/parser input. Never forward that output,
        // including on failure; the caller gets only a fixed stage result.
        child.stdout?.resume();
        child.stderr?.resume();
        child.once("error", () => resolveCode(1));
        child.once("exit", (code) => resolveCode(code ?? 1));
      });
      if (code) {
        console.error(
          "ERROR OPERATION_FAILED: The explicit-target operation failed; raw tool output is suppressed. Inspect protected operator logs separately.",
        );
        process.exitCode = 1;
        return;
      }
    }
    console.log(
      "Explicit-target operation completed. Run the documented runtime smoke and data checks; preflight is not live provider acceptance.",
    );
  } catch {
    console.error(
      "ERROR TARGET_REQUIRED: Use an explicit preview/production target, reviewed intent and --online. Initial deploys also require a protected JSON secrets file. No operation was started.",
    );
    process.exitCode = 1;
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await operate(process.argv[2], process.argv.slice(3));
