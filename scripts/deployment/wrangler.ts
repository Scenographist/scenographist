/** Runs Wrangler for the deployment tools. Its output never reaches the operator: it may quote data or settings. */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { SECRET_NAMES } from "./preflight";

export interface Result { code: number; stdout: string }
/** Runs `wrangler <args>`. */
export type Wrangler = (args: string[]) => Promise<Result>;

export function operationEnvironment(
  input: NodeJS.ProcessEnv,
  accountId: string,
) {
  const env: NodeJS.ProcessEnv = {
    ...input,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    WRANGLER_SEND_METRICS: "false",
    // Its debug log would hold the signed address of a remote export.
    WRANGLER_WRITE_LOGS: "false",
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

const OUTPUT_LIMIT = 8 * 1024 * 1024;
export const wranglerIn = (root: string, cwd: string, env: NodeJS.ProcessEnv): Wrangler => args =>
  new Promise(done => {
    // No terminal: Wrangler then does not wait for an answer to its questions.
    const child = spawn(process.execPath, [resolve(root, "node_modules/wrangler/bin/wrangler.js"), ...args], {
      cwd, env, stdio: ["ignore", "pipe", "ignore"],
    });
    const parts: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (part: Buffer) => {
      size += part.length;
      if (size > OUTPUT_LIMIT) child.kill();
      else parts.push(part);
    });
    child.once("error", () => done({ code: 1, stdout: "" }));
    child.once("close", code => done({ code: size > OUTPUT_LIMIT ? 1 : code ?? 1, stdout: Buffer.concat(parts).toString("utf8") }));
  });
