import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
export async function smoke(
  origin: string,
  expectedEnvironment = "production",
  request: typeof fetch = fetch,
) {
  const base = new URL(origin);
  if (
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    !(
      base.protocol === "https:" ||
      (base.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(base.hostname))
    )
  )
    throw new Error("Invalid smoke origin");
  const result = { health: false, unauthorized: false, spa: false };
  const get = (path: string) =>
    request(new URL(path, base), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  const health = await get("/api/health");
  if (health.status !== 200) throw new Error("Health failed");
  const reader = health.body?.getReader();
  if (!reader) throw new Error("No health body");
  let text = "";
  let bytes = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 64 * 1024) throw new Error("Health body too large");
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const data = JSON.parse(text) as { status?: string; environment?: string };
  result.health =
    data.status === "ok" && data.environment === expectedEnvironment;
  const projects = await get("/api/projects");
  result.unauthorized = projects.status === 401;
  await projects.body?.cancel();
  const page = await get("/");
  result.spa =
    page.status === 200 &&
    !!page.headers.get("Content-Type")?.includes("text/html");
  await page.body?.cancel();
  if (!Object.values(result).every(Boolean))
    throw new Error("Smoke assertions failed");
  return result;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await smoke(process.argv[2], process.argv[3]);
    console.log(
      "GET-only smoke passed: health environment, unauthenticated API denial and SPA. No database/provider write or inference was tested.",
    );
  } catch {
    console.error(
      "ERROR SMOKE: Runtime checks failed. URLs, response bodies and exception details are suppressed.",
    );
    process.exitCode = 1;
  }
}
