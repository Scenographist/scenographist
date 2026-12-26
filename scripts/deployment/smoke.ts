/**
 * GET-only runtime smoke of one deployment (#474).
 *
 * A deployment passes only when it is the expected build and that build runs:
 *
 * 1. `/api/health` answers ok for the expected environment;
 * 2. the anonymous API is denied (401);
 * 3. the root is the application shell, not a maintenance or placeholder page;
 * 4. `/build.json` and the shell name the expected build id;
 * 5. the entry script the shell loads is served as JavaScript and its SHA-256
 *    is the expected build's;
 * 6. a deep link returns the same shell, and a browser opening that deep link
 *    mounts the application without an uncaught error. Hydration runs unless
 *    the caller passes `hydrate: null`; leaving the field out does not skip it.
 *
 * Every failure is a SmokeError with its own code and a fixed message: no URL,
 * response body or exception detail is printed.
 */
import { pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { expectedRelease, probeReleasePair } from "./release-probe";
import { API_BUILD_HEADER, RELEASE_CONTRACT, type ReleaseRecord } from "../../shared/release";
import { readFileSync } from "node:fs";
import {
  BUILD_CONTRACT,
  describeShell,
  parseBuildManifest,
  readBuildManifest,
  sha256Hex,
  type BuildManifest,
} from "./build-manifest";

export const SMOKE_MESSAGES = {
  SMOKE_EXPECTED_PAIR: "Pass the local frontend release and the exact prepared API release declaration.",
  SMOKE_RELEASE_PAIR: "The frontend/API pair could not be verified against its contracts or build identity.",
  SMOKE_HEALTH: "The health endpoint did not answer ok.",
  SMOKE_SCHEMA: "The database is missing a migration this Worker needs. Apply the migrations before using this release.",
  SMOKE_ENVIRONMENT: "The health endpoint reports a different environment than expected.",
  SMOKE_ANONYMOUS_API: "The anonymous API request was not denied with 401.",
  SMOKE_SHELL:
    "The root is not the application shell (a maintenance or placeholder page, or no mount element and module script).",
  SMOKE_PAGE_HEADERS:
    "The application shell came without its security headers, or with a policy that lets other sites frame it (client/public/_headers was not deployed or is overridden).",
  SMOKE_BUILD_ID: "The deployment does not report the expected build id.",
  SMOKE_STALE_BUNDLE:
    "The shell or its entry script belongs to a different build (stale bundle): the entry or its SHA-256 does not match the expected build.",
  SMOKE_BROKEN_SCRIPT:
    "The entry script is broken: it is missing, is not served as JavaScript, or failed while the page loaded.",
  SMOKE_DEEP_LINK: "A deep link did not return the application shell of the expected build.",
  SMOKE_NOT_HYDRATED: "The deep link loaded but the application did not mount into a rendered #root.",
  SMOKE_HYDRATION_UNAVAILABLE:
    "The hydration check could not start a browser. Install Chromium for Playwright, or pass --static-only to leave hydration out explicitly.",
  SMOKE_EXPECTED_BUILD:
    "No valid expected build was given. Build the client and pass its build.json (default dist/public/build.json).",
} as const;
export type SmokeCode = keyof typeof SMOKE_MESSAGES;

export class SmokeError extends Error {
  constructor(readonly code: SmokeCode, readonly releasePair?: Awaited<ReturnType<typeof probeReleasePair>>) {
    super(SMOKE_MESSAGES[code]);
    this.name = "SmokeError";
  }
}

/** What a browser saw at the deep link. */
export interface Hydration {
  /** The mount element is rendered (not hidden or removed) and has children. */
  mounted: boolean;
  /** Uncaught page errors while loading. */
  errors: number;
  /** The build id the loaded document carries. */
  buildId: string | null;
}
export type HydrationProbe = (url: URL) => Promise<Hydration>;

export interface ReleaseExpectation {
  /** The build that was deployed: the local dist/public/build.json. */
  build?: Pick<BuildManifest, "buildId" | "entry" | "entrySha256">;
  /** Optional strict pin to the actual prepared pair, including the API build time. */
  frontendRelease?: ReleaseRecord;
  apiRelease?: ReleaseRecord;
  /**
   * Opens the deep link in a browser. Omitted: headless Chromium (browserHydration).
   * Only an explicit null leaves hydration out, and the result then says "not-run".
   */
  hydrate?: HydrationProbe | null;
  /** A client-side route with no static file behind it. */
  deepLink?: string;
}

export const DEFAULT_DEEP_LINK = "/projects";
const HTML_LIMIT = 1024 * 1024;
const ASSET_LIMIT = 64 * 1024 * 1024;

async function readBounded(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > limit) throw new Error("Response body too large");
      parts.push(part.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
const utf8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const isHtml = (response: Response) =>
  response.status === 200 && !!response.headers.get("Content-Type")?.includes("text/html");

/** The security headers the app's page must carry; set in client/public/_headers. */
export const PAGE_HEADERS = ["Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy", "Strict-Transport-Security"] as const;

export async function smoke(
  origin: string,
  expectedEnvironment = "production",
  request: typeof fetch = fetch,
  release: ReleaseExpectation = {},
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
  let build: BuildManifest;
  try {
    build = parseBuildManifest({ ...release.build, contract: BUILD_CONTRACT });
  } catch {
    throw new SmokeError("SMOKE_EXPECTED_BUILD");
  }
  let expectedApi: ReleaseRecord | undefined, expectedFrontend: ReleaseRecord | undefined;
  try {
    if (release.apiRelease) expectedApi = expectedRelease(release.apiRelease, "api");
    if (release.frontendRelease) expectedFrontend = expectedRelease(release.frontendRelease, "frontend");
  } catch { throw new SmokeError("SMOKE_EXPECTED_PAIR"); }
  const deepLink = release.deepLink ?? DEFAULT_DEEP_LINK;
  if (!/^\/[A-Za-z0-9/_-]+$/.test(deepLink) || deepLink.startsWith("/api/"))
    throw new Error("Invalid smoke deep link");
  const result = {
    releasePair: null as Awaited<ReturnType<typeof probeReleasePair>> | null,
    health: false,
    unauthorized: false,
    spa: false,
    /** What the host sent with the app's page. */
    pageHeaders: {} as Partial<Record<(typeof PAGE_HEADERS)[number], string | null>>,
    buildId: false,
    asset: false,
    deepLink: false,
    /** "not-run": hydration was explicitly left out; only the shell of the deep link was checked. */
    hydration: "not-run" as "passed" | "not-run",
  };
  const get = (path: string) =>
    request(new URL(path, base), {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

  const health = await get("/api/health");
  if (health.status !== 200 || !health.headers.get("Content-Type")?.includes("application/json")) {
    await health.body?.cancel();
    throw new SmokeError("SMOKE_HEALTH");
  }
  if (!health.body) throw new Error("No health body");
  const data = JSON.parse(utf8(await readBounded(health, 64 * 1024))) as {
    status?: string;
    environment?: string;
    schema?: string;
  };
  if (data.status !== "ok") throw new SmokeError("SMOKE_HEALTH");
  if (data.environment !== expectedEnvironment) throw new SmokeError("SMOKE_ENVIRONMENT");
  // Absent or unknown is not a failure: an earlier Worker does not report it.
  if (data.schema === "behind") throw new SmokeError("SMOKE_SCHEMA");
  result.health = true;

  const projects = await get("/api/projects");
  await projects.body?.cancel();
  if (projects.status !== 401 || !projects.headers.get("Content-Type")?.includes("application/json"))
    throw new SmokeError("SMOKE_ANONYMOUS_API");
  result.unauthorized = true;

  // The root must be the application shell: a 200 HTML maintenance page is not one.
  const page = await get("/");
  if (!isHtml(page)) {
    await page.body?.cancel();
    throw new SmokeError("SMOKE_SHELL");
  }
  const shell = describeShell(utf8(await readBounded(page, HTML_LIMIT)));
  if (!shell.mount || !shell.entry) throw new SmokeError("SMOKE_SHELL");
  result.spa = true;

  // The page's own security headers (#1266): the host must really send them, not only the repository hold them.
  for (const name of PAGE_HEADERS) result.pageHeaders[name] = page.headers.get(name);
  const policy = result.pageHeaders["Content-Security-Policy"] ?? "";
  if (
    !/(^|;)\s*frame-ancestors '(none|self)'\s*(;|$)/.test(policy) ||
    !/(^|;)\s*script-src 'self'/.test(policy) ||
    result.pageHeaders["X-Content-Type-Options"] !== "nosniff" ||
    !result.pageHeaders["Referrer-Policy"] ||
    !result.pageHeaders["Strict-Transport-Security"]
  )
    throw new SmokeError("SMOKE_PAGE_HEADERS");

  // The deployed build id: the static manifest and the shell must both name it.
  const manifestResponse = await get("/build.json");
  let deployed: BuildManifest | null = null;
  if (manifestResponse.status === 200) {
    try {
      deployed = parseBuildManifest(JSON.parse(utf8(await readBounded(manifestResponse, 64 * 1024))));
    } catch {
      deployed = null;
    }
  } else await manifestResponse.body?.cancel();
  if (!deployed || deployed.buildId !== build.buildId || shell.buildId !== build.buildId)
    throw new SmokeError("SMOKE_BUILD_ID");
  result.buildId = true;

  result.releasePair = await probeReleasePair(base,request);
  if (result.releasePair.frontend.artifactId && result.releasePair.frontend.artifactId !== build.buildId)
    result.releasePair = {...result.releasePair,state:"incompatible",reason:"frontend_artifact_mismatch"};
  const pair = result.releasePair;
  const sameRelease = (pin: ReleaseRecord, actual: ReleaseRecord) =>
    Object.entries(pin).every(([key, value]) => value === actual[key as keyof ReleaseRecord]);
  const healthStamp = health.headers.get(API_BUILD_HEADER);
  const mismatch =
    pair.state === "incompatible" ? pair.reason :
    expectedApi && pair.state === "unknown" ? pair.reason :
    expectedApi && !sameRelease(expectedApi, pair.api) ? "api_expected_release_mismatch" :
    expectedFrontend && !sameRelease(expectedFrontend, pair.frontend) ? "frontend_expected_release_mismatch" :
    healthStamp && healthStamp !== pair.apiBuild ? "api_response_build_mismatch" :
    expectedApi && (pair.apiBinding !== "confirmed" || !healthStamp) ? "api_response_build_unknown" : null;
  if (mismatch) throw new SmokeError("SMOKE_RELEASE_PAIR", {
    ...pair,
    state: pair.state === "unknown" || mismatch === "api_response_build_unknown" ? "unknown" : "incompatible",
    reason: mismatch,
  });

  // The entry script: the one this build produced, served as JavaScript, byte-identical.
  // The shell must name it exactly as the build did: the same path with a query
  // or fragment (`?v=old`) is another URL, which a cache may answer differently.
  if (shell.entry !== build.entry || deployed.entry !== build.entry)
    throw new SmokeError("SMOKE_STALE_BUNDLE");
  const asset = await get(build.entry);
  if (asset.status !== 200 || !/\b(java|ecma)script\b/i.test(asset.headers.get("Content-Type") ?? "")) {
    await asset.body?.cancel();
    throw new SmokeError("SMOKE_BROKEN_SCRIPT");
  }
  const code = await readBounded(asset, ASSET_LIMIT);
  if (code.length === 0) throw new SmokeError("SMOKE_BROKEN_SCRIPT");
  if (sha256Hex(code) !== build.entrySha256 || deployed.entrySha256 !== build.entrySha256)
    throw new SmokeError("SMOKE_STALE_BUNDLE");
  result.asset = true;

  // A deep link has no static file: it must come back as this build's shell.
  const deep = await get(deepLink);
  if (!isHtml(deep)) {
    await deep.body?.cancel();
    throw new SmokeError("SMOKE_DEEP_LINK");
  }
  const deepShell = describeShell(utf8(await readBounded(deep, HTML_LIMIT)));
  if (!deepShell.mount || deepShell.entry !== shell.entry || deepShell.buildId !== build.buildId)
    throw new SmokeError("SMOKE_DEEP_LINK");
  result.deepLink = true;

  const hydrate = release.hydrate === undefined ? browserHydration : release.hydrate;
  if (hydrate) {
    const seen = await hydrate(new URL(deepLink, base));
    // An uncaught error is a failure even when something was rendered first.
    if (seen.errors > 0) throw new SmokeError("SMOKE_BROKEN_SCRIPT");
    if (!seen.mounted) throw new SmokeError("SMOKE_NOT_HYDRATED");
    if (seen.buildId !== build.buildId) throw new SmokeError("SMOKE_BUILD_ID");
    result.hydration = "passed";
  }
  return result;
}

/**
 * Open the deep link in headless Chromium (Playwright) and report whether the
 * application mounted. Only GET requests leave the browser: anything else the
 * page attempts is aborted, so the smoke stays read-only.
 */
export const browserHydrationFor = (mountTimeoutMs = 20_000): HydrationProbe => async (url) => {
  let browser: import("@playwright/test").Browser;
  try {
    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    });
  } catch {
    throw new SmokeError("SMOKE_HYDRATION_UNAVAILABLE");
  }
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    let errors = 0;
    page.on("pageerror", () => errors++);
    await page.route("**/*", (route) =>
      route.request().method() === "GET" ? route.continue() : route.abort(),
    );
    let mounted = false;
    try {
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
      // Rendered, not only present: a hidden or detached #root has no client rects.
      const rendered = () => {
        const root = document.getElementById("root");
        return !!root && root.childElementCount > 0 && root.getClientRects().length > 0
          && !root.querySelector("[data-app-load-error]");
      };
      await page.waitForFunction(rendered, undefined, { timeout: mountTimeoutMs });
      // Let the document finish loading, so an error thrown after the first
      // render is counted and a page that then removes #root is seen.
      await page.waitForLoadState("load", { timeout: mountTimeoutMs });
      mounted = await page.evaluate(rendered);
    } catch {
      mounted = false;
    }
    const buildId = await page
      .evaluate(() => document.querySelector('meta[name="scenographist-build"]')?.getAttribute("content") ?? null)
      .catch(() => null);
    return { mounted, errors, buildId };
  } finally {
    await browser.close().catch(() => {});
  }
};
export const browserHydration = browserHydrationFor();

export function parseSmokeArgs(args: string[]) {
  const positional: string[] = [];
  let buildFile = "dist/public/build.json",
    staticOnly = false, apiReleaseFile: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--build" && args[i + 1] && !args[i + 1].startsWith("--")) buildFile = args[++i];
    else if (args[i] === "--api-release" && args[i + 1] && !args[i + 1].startsWith("--")) apiReleaseFile = args[++i];
    else if (args[i] === "--static-only") staticOnly = true;
    else if (args[i].startsWith("--")) throw new Error("Unsupported smoke argument");
    else positional.push(args[i]);
  }
  if (positional.length < 1 || positional.length > 2) throw new Error("Usage: smoke <origin> [environment]");
  return { origin: positional[0], environment: positional[1] ?? "production", buildFile, staticOnly,
    ...(apiReleaseFile ? { apiReleaseFile } : {}) };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const args = parseSmokeArgs(process.argv.slice(2));
    let build: BuildManifest;
    try {
      build = readBuildManifest(resolve(args.buildFile));
    } catch {
      throw new SmokeError("SMOKE_EXPECTED_BUILD");
    }
    let pins: Pick<ReleaseExpectation, "frontendRelease" | "apiRelease"> = {};
    if (args.apiReleaseFile) {
      try {
        const front = JSON.parse(readFileSync(join(dirname(resolve(args.buildFile)), "release.json"), "utf8"));
        const api = JSON.parse(readFileSync(resolve(args.apiReleaseFile), "utf8"));
        if (front.contract !== RELEASE_CONTRACT || api.contract !== RELEASE_CONTRACT)
          throw new Error("Unexpected release contract");
        pins = {
          frontendRelease: expectedRelease(front.release, "frontend"),
          apiRelease: expectedRelease(api.release, "api"),
        };
      } catch { throw new SmokeError("SMOKE_EXPECTED_PAIR"); }
    }
    const result = await smoke(args.origin, args.environment, fetch, {
      build, ...pins,
      hydrate: args.staticOnly ? null : browserHydration,
    });
    console.log(JSON.stringify({releasePair:result.releasePair,pageHeaders:result.pageHeaders}));
    if (result.releasePair?.state !== "compatible") {
      console.error("ERROR RELEASE_ATTRIBUTION_UNKNOWN: source attribution is incomplete; deployment acceptance is not established.");
      process.exitCode = 1;
    }
    const qualified = !!args.apiReleaseFile && result.releasePair?.state === "compatible" && result.hydration === "passed";
    if (args.apiReleaseFile && !qualified) {
      console.error("ERROR RELEASE_HYDRATION_REQUIRED: a paired release requires a hydrated deep link.");
      process.exitCode = 1;
    }
    console.log(
      `GET-only ${qualified ? "paired smoke passed" : "structural checks passed"} for build ${build.buildId}; release attribution ${result.releasePair?.state ?? "unknown"}: health environment, unauthenticated API denial, application shell, build id, entry script SHA-256 and deep-link shell. ${
        result.hydration === "passed"
          ? "A browser opened the deep link and the application mounted."
          : "Hydration was NOT run (--static-only): no browser executed the entry script."
      } No database/provider write or inference was tested.`,
    );
  } catch (error) {
    if (error instanceof SmokeError && error.releasePair) console.error(JSON.stringify({releasePair:error.releasePair}));
    console.error(
      error instanceof SmokeError
        ? `ERROR ${error.code}: ${error.message} URLs, response bodies and exception details are suppressed.`
        : "ERROR SMOKE: Runtime checks failed. URLs, response bodies and exception details are suppressed.",
    );
    process.exitCode = 1;
  }
}
