import { spawn } from "node:child_process";

/** Trust only the readiness announcement from the child we started, never a
 * response from an assumed port (which could belong to another application). */
export async function startLocalWorker(options: {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}) {
  const child = spawn(options.command, options.args, {
    cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
  // Drain, but never publish subprocess logs (even on failure).
  child.stderr.resume();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 2_000);
      try { await exited; } finally { clearTimeout(force); }
    }
  };
  try {
    const origin = await new Promise<string>((resolve, reject) => {
      let output = "";
      child.once("error", () => reject(new Error("Local drill Worker could not start")));
      child.once("exit", () => reject(new Error("Local drill Worker exited before readiness")));
      timer = setTimeout(() => reject(new Error("Local drill Worker readiness timed out")), options.timeoutMs ?? 60_000);
      child.stdout.on("data", (chunk: Buffer) => {
        output = (output + chunk.toString()).replace(/\x1b\[[0-9;]*m/g, "").slice(-4096);
        const match = /Ready on (http:\/\/127\.0\.0\.1:\d+)\/?\r?\n/.exec(output);
        if (match && Number(new URL(match[1]).port) > 0) resolve(match[1]);
      });
    });
    return { origin, stop, exited };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
    child.stdout.removeAllListeners("data");
    child.stdout.resume();
  }
}
