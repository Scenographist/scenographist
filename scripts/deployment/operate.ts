import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { argumentsFor, runPreflight, render } from "./cli";
import { exitCode } from "./preflight";
import { migrate, MigrateError } from "./migrate";
import { operationEnvironment, wranglerIn } from "./wrangler";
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
              // For the sitemap (help-pages.ts); search engines have no business in preview.
              env: options.target === "production" ? { PUBLIC_ORIGIN: options.intent.publicOrigin } : {},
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
        : [], // See migrate.ts.
    where: [...tail, "--remote"],
  };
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
    if (operation === "deploy" && report.applied?.pending.length) {
      console.error(
        `ERROR APPLIED_PENDING: The database lacks ${report.applied.pending.length} migration(s) this Worker needs. Run npm run db:migrate:remote for this target first. Nothing was deployed.`,
      );
      process.exitCode = 1;
      return;
    }
    if (operation === "migrate") {
      const { root, target, intent, backupDir } = p.options;
      const done = await migrate({
        root, target, backupDir, where: p.where, databaseId: intent!.databaseId,
        wrangler: wranglerIn(root, root, operationEnvironment(process.env, intent!.accountId)),
      });
      console.log(
        done
          ? `Applied ${done.applied.join(", ")}. To go back to just before, use Time Travel bookmark ${done.bookmark} (recorded in ${done.record}); read docs/deployment.md first.`
          : "Nothing to apply: the database already has every migration.",
      );
      return;
    }
    // Running this explicit, verified-target operator command is a deployment
    // action. CI tests plans/failed preflights only; it never runs
    // a successful remote operation. No provisioning subcommands exist here; an explicitly declared initial deploy creates the selected Worker.
    for (const [index, command] of p.commands.entries()) {
      if (index === 1 && p.apiRelease) writeApiBuildRecord(p.options.root, p.apiRelease);
      const code = await new Promise<number>((resolveCode) => {
        const child = spawn(command.file, command.args, {
          cwd: p.options.root,
          stdio: ["inherit", "pipe", "pipe"],
          env: { ...operationEnvironment(process.env, p.options.intent!.accountId), ...command.env },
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
  } catch (error) {
    process.exitCode = 1;
    if (error instanceof MigrateError) {
      console.error(`ERROR ${error.code}: ${error.message}`);
      return;
    }
    console.error(
      "ERROR TARGET_REQUIRED: Use an explicit preview/production target, reviewed intent and --online. Initial deploys also require a protected JSON secrets file. No operation was started.",
    );
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await operate(process.argv[2], process.argv.slice(3));
